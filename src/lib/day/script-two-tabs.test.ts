/**
 * Two tabs of one browser with the same scripts: a change made in one is in the other before it
 * changes something itself. Each tab kept the scripts it read when it was opened, so its next
 * change to a script put the old words back over the other tab's. Two real tabs' worth of the
 * app's own code (script-two-tabs-page.ts), one server with the real one's rules on time.
 */
import assert from 'node:assert/strict';
import { afterEach, beforeEach, describe, it } from 'node:test';
import { Worker } from 'node:worker_threads';
import type { SavedScript } from './scene-scripts';
import type { TabStep } from './__tests__/script-two-tabs-page';

type Listed = { id: string; name: string; source: string };
const text = (words: string) => `INT. KITCHEN - DAY\n\n${words}\n`;
const script = (id: string): SavedScript => ({
  id,
  castId: 'cast-mara',
  name: id,
  source: text('Mara pours coffee.'),
  createdAt: 1,
  updatedAt: 1_000,
});

let held: Map<string, SavedScript>;
let removedAt: Record<string, number>;
/** Requests that changed something, by tab. */
let sent: string[];

function serve(tab: string, url: string, method: string, body?: string): unknown {
  if (method === 'POST') {
    const { script: given } = JSON.parse(body!) as { script: SavedScript };
    sent.push(`${tab} saves ${given.id}`);
    const had = held.get(given.id);
    if (!had || had.updatedAt <= given.updatedAt) held.set(given.id, given);
    return { script: held.get(given.id) };
  }
  if (method === 'DELETE') {
    const params = new URL(url, 'http://localhost').searchParams;
    sent.push(`${tab} deletes ${params.get('id')}`);
    held.delete(params.get('id')!);
    removedAt[params.get('id')!] = Number(params.get('at'));
    return { removed: true };
  }
  return { scripts: [...held.values()].filter(entry => !entry.archivedAt), removedAt };
}

class Tab {
  worker: Worker;
  answer: { done: (value: Listed[]) => void; failed: (error: Error) => void } | null = null;
  constructor(readonly name: string) {
    this.worker = new Worker(new URL('./__tests__/script-two-tabs-page.ts', import.meta.url), {
      workerData: { castcutTab: true },
    });
    this.worker.on('message', message => {
      if (message.request) {
        const { url, method, body, request } = message;
        const answer: TabStep = { do: 'answer', request, body: serve(name, url, method, body) };
        this.worker.postMessage(answer);
      } else if (message.failed) this.answer?.failed(new Error(message.failed));
      else this.answer?.done(message.done);
    });
    this.worker.on('error', error => this.answer?.failed(error as Error));
  }
  do(step: TabStep): Promise<Listed[]> {
    return new Promise<Listed[]>((done, failed) => {
      this.answer = { done, failed };
      this.worker.postMessage(step);
    });
  }
  async names(): Promise<string[]> {
    return (await this.do({ do: 'list' })).map(entry => entry.name).sort();
  }
  /** Its list, once these are the names on it: what the other tab says takes a moment. */
  lists(...names: string[]): Promise<void> {
    return until(async () => assert.deepEqual(await this.names(), names));
  }
}

const wait = (ms: number) => new Promise(done => setTimeout(done, ms));
/** Until this holds; after 10 seconds it fails with what it was then. */
async function until(holds: () => void | Promise<void>): Promise<void> {
  const end = Date.now() + 10_000;
  for (;;) {
    try {
      return await holds();
    } catch (error) {
      if (Date.now() > end) throw error;
    }
    await wait(20);
  }
}

describe('two tabs with the same scripts', () => {
  let a: Tab;
  let b: Tab;
  beforeEach(async () => {
    held = new Map([script('coffee'), script('tea')].map(entry => [entry.id, entry]));
    removedAt = {};
    a = new Tab('A');
    b = new Tab('B');
    await a.do({ do: 'open' });
    await b.do({ do: 'open' });
    sent = [];
  });
  afterEach(async () => {
    await Promise.all([a.worker.terminate(), b.worker.terminate()]);
  });

  it('new words in one stay when the other changes the same script', async () => {
    const coffee = async (tab: Tab) => {
      const { name, source } = (await tab.do({ do: 'list' })).find(entry => entry.id === 'coffee')!;
      return { name, source };
    };
    const source = text('Mara burns the toast.');
    await a.do({ do: 'text', id: 'coffee', to: source });
    await until(async () => assert.deepEqual(await coffee(b), { name: 'coffee', source }));
    await b.do({ do: 'rename', id: 'coffee', to: 'Breakfast' });
    const both = { name: 'Breakfast', source };
    for (const tab of [a, b]) await until(async () => assert.deepEqual(await coffee(tab), both));
    await until(() => {
      const { name, source: words } = held.get('coffee')!;
      assert.deepEqual({ name, source: words }, both);
    });
  });
  it('each is sent to the server once, by the tab that made it', async () => {
    await a.do({ do: 'rename', id: 'coffee', to: 'Breakfast' });
    await b.lists('Breakfast', 'tea');
    await b.do({ do: 'rename', id: 'tea', to: 'Teatime' });
    await a.lists('Breakfast', 'Teatime');
    await b.lists('Breakfast', 'Teatime');
    // Time for one more to be sent, if there were one.
    await wait(300);
    assert.deepEqual(sent, ['A saves coffee', 'B saves tea']);
  });
  it('a script deleted in one leaves the other’s list', async () => {
    await a.do({ do: 'delete', id: 'coffee' });
    await b.lists('tea');
  });
  it('a script archived in one leaves the other’s list, and only that one', async () => {
    await a.do({ do: 'archive', id: 'coffee' });
    await b.lists('tea');
    assert.ok(held.get('coffee')!.archivedAt);
  });
});

/**
 * A script whose save did not reach the server is sent again: with the next save, also one that
 * changes nothing, and by itself after a pause. The app's own store and requests, with a server
 * that can be away.
 */
import assert from 'node:assert/strict';
import { afterEach, beforeEach, describe, it, mock } from 'node:test';
import type { SavedScript } from './scene-scripts';

type Client = typeof import('./scene-script-store-client');
type Call = { method: string; id: string; name?: string; at?: number };

const script = (id: string, updatedAt: number, name: string): SavedScript => ({
  id,
  castId: 'cast-mara',
  name,
  source: 'INT. KITCHEN - DAY\n\nMara pours coffee.\n',
  createdAt: 1,
  updatedAt,
});

let client: Client;
let calls: Call[] = [];
let held: Map<string, SavedScript>;
let removed: Map<string, number>;
/** What the server answers with: ok, a status, away, or a promise to wait for first. */
let server: { status?: number; away?: boolean; wait?: Promise<void> } = {};
let atOnce = 0;
let mostAtOnce = 0;
let load = 0;
const before = { window: globalThis.window, fetch: globalThis.fetch };

const json = (value: unknown, status = 200) =>
  new Response(JSON.stringify(value), {
    status,
    headers: { 'content-type': 'application/json' },
  });

async function answer(url: string, init?: RequestInit): Promise<Response> {
  const method = init?.method ?? 'GET';
  const params = new URL(url, 'http://localhost').searchParams;
  const sent = method === 'POST' ? (JSON.parse(String(init?.body)).script as SavedScript) : null;
  const id = sent?.id ?? params.get('id') ?? '';
  calls.push({
    method,
    id,
    ...(sent ? { name: sent.name } : { at: Number(params.get('at')) }),
  });
  const { status, away, wait } = server;
  atOnce += 1;
  mostAtOnce = Math.max(mostAtOnce, atOnce);
  await wait;
  atOnce -= 1;
  if (away) throw new TypeError('Failed to fetch');
  if (status) return json({ error: 'no' }, status);
  if (sent) {
    const kept = held.get(id);
    if (kept && kept.updatedAt > sent.updatedAt) return json({ script: kept });
    held.set(id, sent);
    return json({ script: sent });
  }
  held.delete(id);
  removed.set(id, Number(params.get('at')));
  return json({ removed: true });
}

/** Whatever is on its way lands. */
const settle = async () => {
  for (let i = 0; i < 40; i += 1) await new Promise(done => setImmediate(done));
};
const later = async (ms: number) => {
  mock.timers.tick(ms);
  await settle();
};
const scripts = () => client.loadSceneScriptStore().scripts;
const save = async (...next: SavedScript[]) => {
  client.applySceneScriptsPatch({ scripts: next });
  await settle();
};
/** A save as Short makes one when only a pose changed: every script as it is. */
const saveNothingNew = () => save(...scripts());
const names = (id: string) => calls.filter(call => call.id === id).map(call => call.name);

describe('a script that did not reach the server', () => {
  beforeEach(async () => {
    mock.timers.enable({ apis: ['setTimeout'] });
    const kept = new Map<string, string>();
    globalThis.window = Object.assign(new EventTarget(), {
      localStorage: {
        getItem: (key: string) => kept.get(key) ?? null,
        setItem: (key: string, value: string) => void kept.set(key, value),
        removeItem: (key: string) => void kept.delete(key),
      },
    }) as unknown as Window & typeof globalThis;
    globalThis.fetch = ((url: string, init?: RequestInit) => answer(url, init)) as typeof fetch;
    calls = [];
    held = new Map();
    removed = new Map();
    server = {};
    atOnce = 0;
    mostAtOnce = 0;
    // A page load of its own: the list of what waits is in memory.
    load += 1;
    client = (await import(`./scene-script-store-client?load=${load}`)) as Client;
    client.clearLocalSceneScripts();
  });
  afterEach(() => {
    mock.timers.reset();
    globalThis.window = before.window;
    globalThis.fetch = before.fetch;
  });

  for (const [what, failing] of [
    ['is away', { away: true }],
    ['answers with an error', { status: 500 }],
    ['is busy', { status: 429 }],
  ] as const) {
    it(`goes with the next save, also one that changes nothing, when the server ${what}`, async () => {
      server = failing;
      await save(script('a', 10, 'New words'));
      assert.equal(held.size, 0);
      server = {};
      await saveNothingNew();
      assert.equal(held.get('a')?.name, 'New words');
      assert.deepEqual(names('a'), ['New words', 'New words']);
    });
  }

  it('goes by itself after a pause, with nothing saved', async () => {
    server = { away: true };
    await save(script('a', 10, 'New words'));
    server = {};
    await later(5_000);
    assert.equal(held.get('a')?.name, 'New words');
    assert.equal(calls.length, 2);
  });

  it('is not tried for ever: the pauses grow and end, then the next save sends it', async () => {
    server = { away: true };
    await save(script('a', 10, 'New words'));
    for (let minute = 0; minute < 60; minute += 1) await later(60_000);
    assert.equal(calls.length, 6);
    server = {};
    await saveNothingNew();
    assert.equal(held.get('a')?.name, 'New words');
  });

  for (const event of ['focus', 'online']) {
    it(`goes after the last pause when the window says ${event}, and only then`, async () => {
      server = { away: true };
      await save(script('a', 10, 'New words'));
      for (let minute = 0; minute < 60; minute += 1) await later(60_000);
      server = {};
      window.dispatchEvent(new Event(event));
      await settle();
      assert.equal(held.get('a')?.name, 'New words');
      const sent = calls.length;
      window.dispatchEvent(new Event(event));
      await settle();
      assert.equal(calls.length, sent);
    });
  }

  it('goes as it is by then, not as it was when it failed', async () => {
    server = { away: true };
    await save(script('a', 10, 'First words'));
    await save(script('a', 20, 'Second words'));
    server = {};
    calls = [];
    await later(5_000);
    assert.deepEqual(names('a'), ['Second words']);
    assert.equal(held.get('a')?.name, 'Second words');
  });

  it('two of them both go, and one that worked is not sent again', async () => {
    await save(script('c', 5, 'Kept'));
    server = { away: true };
    await save(script('a', 10, 'One'), script('b', 11, 'Two'), ...scripts());
    server = {};
    await saveNothingNew();
    assert.equal(held.get('a')?.name, 'One');
    assert.equal(held.get('b')?.name, 'Two');
    assert.deepEqual(names('c'), ['Kept']);
    calls = [];
    await saveNothingNew();
    await later(600_000);
    assert.deepEqual(calls, []);
  });

  it('a deletion goes too, and a script deleted meanwhile is not saved again', async () => {
    await save(script('a', 10, 'One'), script('b', 11, 'Two'));
    server = { away: true };
    await save(script('a', 20, 'One, changed'), script('b', 11, 'Two'));
    client.applySceneScriptsPatch({ scripts: [], removedScriptAt: { a: 30, b: 31 } });
    await settle();
    server = {};
    calls = [];
    await later(5_000);
    assert.deepEqual(calls, [
      { method: 'DELETE', id: 'a', at: 30 },
      { method: 'DELETE', id: 'b', at: 31 },
    ]);
    assert.deepEqual([...held.keys()], []);
  });

  it('one no longer in this browser is not sent, and not as deleted either', async () => {
    server = { away: true };
    await save(script('a', 10, 'One'));
    client.clearLocalSceneScripts();
    server = {};
    calls = [];
    await later(600_000);
    assert.deepEqual(calls, []);
  });

  it('a newer copy on the server stays, and comes here', async () => {
    server = { away: true };
    await save(script('a', 10, 'Here'));
    server = {};
    held.set('a', script('a', 20, 'From the other browser'));
    await later(5_000);
    assert.equal(held.get('a')?.name, 'From the other browser');
    assert.equal(scripts()[0]?.name, 'From the other browser');
  });

  it('refused by the server: not tried by itself, once more with the next save', async () => {
    server = { status: 400 };
    await save(script('a', 10, 'New words'));
    await later(600_000);
    window.dispatchEvent(new Event('focus'));
    await settle();
    assert.equal(calls.length, 1);
    await saveNothingNew();
    assert.equal(calls.length, 2);
    await later(600_000);
    assert.equal(calls.length, 2);
  });

  it('signed out: goes when the window is looked at after signing in again', async () => {
    server = { status: 401 };
    await save(script('a', 10, 'New words'));
    server = {};
    window.dispatchEvent(new Event('focus'));
    await settle();
    assert.equal(held.get('a')?.name, 'New words');
  });

  it('is sent once at a time, however many things ask for it', async () => {
    server = { away: true };
    await save(script('a', 10, 'New words'));
    let open = () => {};
    server = { wait: new Promise<void>(done => (open = done)) };
    calls = [];
    mostAtOnce = 0;
    await saveNothingNew();
    await saveNothingNew();
    window.dispatchEvent(new Event('focus'));
    window.dispatchEvent(new Event('online'));
    await later(600_000);
    assert.equal(calls.length, 1);
    open();
    await settle();
    await later(600_000);
    assert.equal(calls.length, 1);
    assert.equal(mostAtOnce, 1);
    assert.equal(held.get('a')?.name, 'New words');
  });

  it('an older save that lands late does not take a newer one that failed off the list', async () => {
    let open = () => {};
    server = { wait: new Promise<void>(done => (open = done)) };
    await save(script('a', 10, 'First words'));
    server = { away: true };
    await save(script('a', 20, 'Second words'));
    server = {};
    open();
    await settle();
    await later(5_000);
    assert.equal(held.get('a')?.name, 'Second words');
  });

  it('an older save that fails late does not send a newer one that worked again', async () => {
    let open = () => {};
    server = { away: true, wait: new Promise<void>(done => (open = done)) };
    await save(script('a', 10, 'First words'));
    server = {};
    await save(script('a', 20, 'Second words'));
    open();
    await settle();
    calls = [];
    await saveNothingNew();
    await later(600_000);
    assert.deepEqual(calls, []);
  });
});

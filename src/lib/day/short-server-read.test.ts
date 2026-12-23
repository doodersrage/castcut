import assert from 'node:assert/strict';
import { after, beforeEach, describe, it, mock } from 'node:test';
import { installSyncTestBrowser } from '../storage/sync-test-browser';
import type { SavedScript } from './scene-scripts';

/**
 * A Short ahead of its script is written into it by the app itself. An old browser did that before
 * it had read the server's scripts, and its old script replaced another browser's newer one, only
 * because a page was opened. The real modules, with a stand-in server for the scripts.
 */
const server = installSyncTestBrowser();
after(() => server.restore());
mock.timers.enable({ apis: ['setTimeout'] });
after(() => mock.timers.reset());

type Answer = () => Promise<Response>;
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });
let scriptsAnswer: Answer = async () => json({ scripts: [], removedAt: {} });
let healthAnswer: Answer = async () => json({ storage: { enabled: true } });
let asked = 0;
const plain = globalThis.fetch;
globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
  const url = String(input);
  if (url.includes('/api/scene-scripts') && !init?.method) {
    asked += 1;
    return scriptsAnswer();
  }
  if (url.includes('/api/health')) return healthAnswer();
  return plain(input, init);
}) as typeof fetch;

const turns = async () => {
  for (let i = 0; i < 30; i += 1) await Promise.resolve();
  await new Promise(resolve => setImmediate(resolve));
};
const load = async () => ({
  ...(await import('./short-server-read')),
  ...(await import('../storage/sync-status')),
  ...(await import('./scene-script-store-client')),
});
/** An answer given when `open()` is called. */
function held(body: unknown) {
  let open = () => {};
  const gate = new Promise<void>(resolve => (open = resolve));
  return { answer: async () => (await gate, json(body)), open };
}

describe('the server’s copy of a Short, read before the app writes', () => {
  beforeEach(async () => {
    const m = await load();
    m.resetShortServerReadForTests();
    m.resetSceneScriptSyncForTests();
    m.resetSyncStatus();
    asked = 0;
    scriptsAnswer = async () => json({ scripts: [], removedAt: {} });
    healthAnswer = async () => json({ storage: { enabled: true } });
  });

  it('scripts read first: not before the settings are merged in', async () => {
    const m = await load();
    const states: boolean[] = [];
    m.subscribeShortServerRead(() => states.push(m.shortServerRead()));
    await turns();
    assert.equal(m.shortServerRead(), false);
    m.noteStartupPull(true);
    assert.equal(m.shortServerRead(), true);
    assert.deepEqual(states, [true]);
  });

  it('settings read first: not before the scripts', async () => {
    const m = await load();
    const slow = held({ scripts: [], removedAt: {} });
    scriptsAnswer = slow.answer;
    m.subscribeShortServerRead(() => {});
    m.noteStartupPull(true);
    await turns();
    assert.equal(m.shortServerRead(), false);
    slow.open();
    await turns();
    assert.equal(m.shortServerRead(), true);
  });

  it('the scripts can’t be read: asked again, and nothing is written before they are', async () => {
    const m = await load();
    scriptsAnswer = async () => json({}, 500);
    m.subscribeShortServerRead(() => {});
    m.noteStartupPull(true);
    await turns();
    assert.equal(m.shortServerRead(), false);
    scriptsAnswer = async () => json({ scripts: [], removedAt: {} });
    mock.timers.tick(m.SHORT_READ_RETRY_MS);
    await turns();
    assert.equal(asked, 2);
    assert.equal(m.shortServerRead(), true);
  });

  it('server out of reach: nothing is written until it is back, in the same visit', async () => {
    const m = await load();
    scriptsAnswer = async () => Promise.reject(new TypeError('fetch failed'));
    m.subscribeShortServerRead(() => {});
    await turns();
    m.noteStartupPull(false);
    assert.equal(m.shortServerRead(), false);
    scriptsAnswer = async () => json({ scripts: [], removedAt: {} });
    m.noteStartupPull(true);
    assert.equal(m.shortServerRead(), false);
    mock.timers.tick(m.SHORT_READ_RETRY_MS);
    await turns();
    assert.equal(m.shortServerRead(), true);
  });

  it('both slow: nothing is written however long it takes', async () => {
    const m = await load();
    const slow = held({ scripts: [], removedAt: {} });
    scriptsAnswer = slow.answer;
    m.subscribeShortServerRead(() => {});
    await turns();
    mock.timers.tick(10 * m.SHORT_READ_RETRY_MS);
    await turns();
    assert.equal(m.shortServerRead(), false);
    assert.equal(asked, 1);
    slow.open();
    m.noteStartupPull(true);
    await turns();
    assert.equal(m.shortServerRead(), true);
  });

  it('an error while the scripts are merged in counts as not read, and is tried again', async () => {
    const m = await load();
    const { SCENE_SCRIPTS_CHANGED_EVENT } = await import('./scene-script-store');
    const script = {
      id: 'merge-throws',
      castId: 'mara',
      name: 'Short',
      source: 'INT. KITCHEN - DAY\n\nnew\n',
      createdAt: 1,
      updatedAt: 20,
    };
    scriptsAnswer = async () => json({ scripts: [script], removedAt: {} });
    let broken = true;
    const listener = () => {
      if (broken) throw new Error('broken');
    };
    window.addEventListener(SCENE_SCRIPTS_CHANGED_EVENT, listener);
    try {
      assert.equal(await m.syncSceneScriptsWithServer(), false);
      broken = false;
      assert.equal(await m.syncSceneScriptsWithServer(), true);
    } finally {
      window.removeEventListener(SCENE_SCRIPTS_CHANGED_EVENT, listener);
    }
  });

  it('server storage off: nothing to wait for; a 503 from one that has storage is a failure', async () => {
    const m = await load();
    scriptsAnswer = async () => json({ error: 'off' }, 503);
    healthAnswer = async () => json({ storage: { enabled: false } });
    m.subscribeShortServerRead(() => {});
    m.noteStartupPull(true);
    await turns();
    assert.equal(m.shortServerRead(), true);
    m.resetSceneScriptSyncForTests();
    healthAnswer = async () => json({ storage: { enabled: true } });
    assert.equal(await m.syncSceneScriptsWithServer(), false);
  });

  it('once read, this browser holds the server’s newer script', async () => {
    const m = await load();
    const script = (source: string, updatedAt: number) =>
      ({ id: 's1', castId: 'mara', name: 'Short', source, createdAt: 1, updatedAt }) as SavedScript;
    m.applySceneScriptsPatch({ scripts: [script('INT. KITCHEN - DAY\n\nold\n', 10)] });
    scriptsAnswer = async () =>
      json({ scripts: [script('INT. KITCHEN - DAY\n\nnew\n', 20)], removedAt: {} });
    m.subscribeShortServerRead(() => {});
    m.noteStartupPull(true);
    await turns();
    assert.equal(m.shortServerRead(), true);
    assert.match(m.loadSceneScriptStore().scripts[0]!.source, /new/);
  });
});

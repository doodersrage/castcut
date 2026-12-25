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
/** How often the server was asked for all its scripts. */
let asked = 0;
let held: Map<string, SavedScript>;
let removed: Map<string, number>;
/** What the server answers with: ok, a status, away, or a promise to wait for first. */
let server: { status?: number; away?: boolean; wait?: Promise<void> } = {};
/** What the server says about sign-in: off, on, or nothing clear. */
let signIn: unknown = { authEnabled: false };
/** How often it was asked. */
let signInAsked = 0;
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
  if (url.startsWith('/api/auth/session')) {
    signInAsked += 1;
    if (server.away) throw new TypeError('Failed to fetch');
    return json(signIn);
  }
  if (method === 'GET') {
    asked += 1;
    if (server.away) throw new TypeError('Failed to fetch');
    if (server.status) return json({ error: 'no' }, server.status);
    return json({ scripts: [...held.values()].filter(kept => !kept.archivedAt), removedAt: Object.fromEntries(removed) });
  }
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
/**
 * The page closed and opened again: the scripts stay in the browser, what was in memory goes, and
 * so do the closed page's timers and listeners (they sent its script a second time here).
 */
const openAgain = async () => {
  mock.timers.reset();
  mock.timers.enable({ apis: ['setTimeout'] });
  const { localStorage } = globalThis.window;
  globalThis.window = Object.assign(new EventTarget(), {
    localStorage,
  }) as unknown as Window & typeof globalThis;
  load += 1;
  client = (await import(`./scene-script-store-client?load=${load}`)) as Client;
  calls = [];
  asked = 0;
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
    asked = 0;
    held = new Map();
    removed = new Map();
    server = {};
    signIn = { authEnabled: false };
    signInAsked = 0;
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

  it('goes after the page was closed and opened again, with a save that changes nothing', async () => {
    server = { away: true };
    await save(script('a', 10, 'New words'));
    server = {};
    await openAgain();
    await saveNothingNew();
    assert.equal(held.get('a')?.name, 'New words');
    assert.deepEqual(names('a'), ['New words']);
    await saveNothingNew();
    await later(600_000);
    assert.equal(calls.length, 1);
    assert.equal(asked, 1);
  });

  it('goes then with a later save, if the server was still away for the first', async () => {
    server = { away: true };
    await save(script('a', 10, 'New words'));
    await openAgain();
    await saveNothingNew();
    server = {};
    await saveNothingNew();
    assert.equal(held.get('a')?.name, 'New words');
  });

  it('a deletion goes after opening again too', async () => {
    await save(script('a', 10, 'One'));
    server = { away: true };
    client.applySceneScriptsPatch({ scripts: [], removedScriptAt: { a: 30 } });
    await settle();
    server = {};
    await openAgain();
    await saveNothingNew();
    assert.deepEqual(calls, [{ method: 'DELETE', id: 'a', at: 30 }]);
    assert.equal(held.has('a'), false);
  });

  it('that first save sends nothing the server has the same or newer', async () => {
    await save(script('a', 10, 'Here'), script('b', 11, 'The same'));
    held.set('a', script('a', 20, 'From the other browser'));
    held.set('c', script('c', 5, 'Only there'));
    await openAgain();
    await saveNothingNew();
    assert.deepEqual(calls, []);
    assert.deepEqual(
      scripts().map(entry => entry.name),
      ['Here', 'The same']
    );
    assert.equal(held.get('a')?.name, 'From the other browser');
  });

  it('a changed script goes once with the first save, not again for the comparison', async () => {
    await save(script('a', 10, 'One'));
    await openAgain();
    await save(script('a', 20, 'One, changed'));
    await settle();
    assert.deepEqual(names('a'), ['One, changed']);
  });

  it('the sync at opening and a save meanwhile send a script once', async () => {
    server = { away: true };
    await save(script('a', 10, 'New words'));
    server = {};
    await openAgain();
    const opening = client.syncSceneScriptsWithServer();
    await saveNothingNew();
    await opening;
    assert.deepEqual(names('a'), ['New words']);
    assert.equal(asked, 1);
  });

  it('a restored script goes as a script, though it was deleted before', async () => {
    await save(script('a', 10, 'One'));
    client.applySceneScriptsPatch({ scripts: [], removedScriptAt: { a: 30 } });
    await settle();
    server = { away: true };
    await save(script('a', 40, 'One, back'));
    assert.equal(client.loadSceneScriptStore().removedAt.a, 30);
    server = {};
    calls = [];
    await later(5_000);
    assert.deepEqual(calls, [{ method: 'POST', id: 'a', name: 'One, back' }]);
    assert.equal(held.get('a')?.name, 'One, back');
  });

  it('is there for another browser, so its later change does not replace it', async () => {
    await save(script('a', 10, 'One'));
    server = { away: true };
    await save(script('a', 20, 'New words'));
    server = {};
    await openAgain();
    await saveNothingNew();
    // The other browser opens now, and changes something else in the script it finds.
    held.set('a', { ...held.get('a')!, updatedAt: 30, source: 'EXT. PIER - DAY\n' });
    await openAgain();
    await client.syncSceneScriptsWithServer();
    assert.deepEqual(
      scripts().map(entry => [entry.name, entry.source]),
      [['New words', 'EXT. PIER - DAY\n']]
    );
    assert.equal(held.get('a')?.name, 'New words');
  });

  it('one deleted or archived elsewhere since stays so after opening again', async () => {
    await save(script('a', 10, 'Deleted'), script('b', 10, 'Archived'));
    held.delete('a');
    removed.set('a', 20);
    held.set('b', { ...script('b', 20, 'Archived'), archivedAt: 20 });
    await openAgain();
    await saveNothingNew();
    assert.equal(held.has('a'), false);
    assert.equal(held.get('b')?.archivedAt, 20);
    assert.deepEqual(names('a'), []);
  });

  /** A change that did not reach the server, and the page opened again. */
  const notSentThenOpenAgain = async () => {
    server = { away: true };
    await save(script('a', 10, 'New words'));
    server = {};
    await openAgain();
    signInAsked = 0;
  };

  it('sign-in off: the first save after opening again sends it', async () => {
    await notSentThenOpenAgain();
    signIn = { authEnabled: false, user: null };
    await saveNothingNew();
    assert.deepEqual(names('a'), ['New words']);
  });

  it('sign-in on: a save sends only what it changes, as before', async () => {
    await notSentThenOpenAgain();
    signIn = { authEnabled: true, user: { id: 'u1' } };
    await saveNothingNew();
    await saveNothingNew();
    assert.equal(calls.length, 0);
    assert.equal(asked, 0);
    assert.equal(signInAsked, 1);
    await save(...scripts(), script('b', 20, 'Another'));
    assert.deepEqual(
      calls.map(call => call.id),
      ['b']
    );
    assert.equal(scripts().find(entry => entry.id === 'a')?.name, 'New words');
    // Script opens: at once, as before.
    await client.syncSceneScriptsWithServer();
    assert.deepEqual(names('a'), ['New words']);
  });

  it('sign-in on: one that fails in this page load is tried again after a pause', async () => {
    signIn = { authEnabled: true, user: { id: 'u1' } };
    server = { away: true };
    await save(script('a', 10, 'New words'));
    server = {};
    calls = [];
    await later(5_000);
    assert.deepEqual(names('a'), ['New words']);
  });

  for (const [when, pauses] of [
    ['before the next pause', []],
    ['after the last pause', [5_000, 15_000, 45_000, 120_000, 300_000]],
  ] as const)
    it(`Script opened in the same page load, ${when}: sent at once, and once`, async () => {
      server = { away: true };
      await save(script('a', 10, 'New words'));
      for (const pause of pauses) await later(pause);
      server = {};
      calls = [];
      await client.syncSceneScriptsWithServer();
      await settle();
      assert.deepEqual(names('a'), ['New words']);
      await later(600_000);
      assert.equal(calls.length, 1);
    });

  it('compared with the server, but the send failed: the retry sends it', async () => {
    await notSentThenOpenAgain();
    const { fetch } = globalThis;
    // The server answers what it is asked, but takes nothing yet.
    globalThis.fetch = ((url: string, init?: RequestInit) =>
      init?.method === 'POST' ? Promise.reject(new TypeError('Failed to fetch')) : fetch(url, init)) as typeof fetch;
    await saveNothingNew();
    assert.equal(asked, 1);
    assert.equal(held.has('a'), false);
    globalThis.fetch = fetch;
    await later(5_000);
    assert.deepEqual(names('a'), ['New words']);
  });

  for (const [what, unclear] of [
    ['without the field', {}],
    ['with another value', { authEnabled: 'no' }],
  ] as const)
    it(`an answer about sign-in ${what}: sent with the save after a clear one`, async () => {
      await notSentThenOpenAgain();
      signIn = unclear;
      await saveNothingNew();
      assert.deepEqual(calls, []);
      assert.equal(asked, 0);
      signIn = { authEnabled: false };
      await saveNothingNew();
      assert.deepEqual(names('a'), ['New words']);
    });

  const SOURCE =
    'INT. KITCHEN - DAY\n\nMara pours coffee.\n\nEXT. PIER - DAY\n\nMara waits.\n\nINT. ATTIC - NIGHT\n\nRain.\n';
  const MINE = SOURCE.replace('pours coffee', 'burns the toast');
  for (const [where, from, to] of [
    ['a third scene', 'Rain.', 'Snow.'],
    ['the same scene', 'Mara pours', 'Mara slowly pours'],
    ['the heading of a scene', 'EXT. PIER', 'EXT. HARBOUR'],
  ] as const) {
    it(`another browser opened after that save changes ${where}: both changes stay`, async () => {
      await save({ ...script('a', 10, 'One'), source: SOURCE });
      server = { away: true };
      await save({ ...script('a', 20, 'One'), source: MINE });
      server = {};
      await openAgain();
      await saveNothingNew();
      const found = held.get('a')!;
      const theirs = found.source.replace(from.replace('pours', 'burns'), to.replace('pours', 'burns'));
      assert.notEqual(theirs, found.source);
      held.set('a', { ...found, source: theirs, updatedAt: 30 });
      await openAgain();
      await client.syncSceneScriptsWithServer();
      assert.ok(scripts()[0]!.source.includes('the toast'));
      assert.equal(scripts()[0]!.source, theirs);
    });

    it(`a newer copy there with ${where} changed: that save leaves both where they are`, async () => {
      await save({ ...script('a', 10, 'One'), source: SOURCE });
      server = { away: true };
      await save({ ...script('a', 20, 'One'), source: MINE });
      server = {};
      const theirs = SOURCE.replace(from, to);
      held.set('a', { ...script('a', 30, 'One'), source: theirs });
      await openAgain();
      await saveNothingNew();
      await later(10_000);
      assert.equal(scripts()[0]!.source, MINE);
      assert.equal(held.get('a')?.source, theirs);
    });
  }
});

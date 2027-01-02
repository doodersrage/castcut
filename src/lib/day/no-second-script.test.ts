/**
 * When a Short has a link whose script isn't in this browser yet, saveDayAsShort (shared by
 * "Make the short", "Write its dialogue", and "Open as Shot") refuses to create a second script
 * and says so in plain words. A Short with no script yet still creates one (#962).
 */
import assert from 'node:assert/strict';
import { before, beforeEach, describe, it } from 'node:test';
import { createScene } from './scenes';

const kept = new Map<string, string>();
const storage = {
  getItem: (key: string) => kept.get(key) ?? null,
  setItem: (key: string, value: string) => void kept.set(key, value),
  removeItem: (key: string) => void kept.delete(key),
  clear: () => kept.clear(),
};

let DEFAULT_DAY_TOOL_CACHE: typeof import('../play/settings').DEFAULT_DAY_TOOL_CACHE;
let DEFAULT_SCENE_TOOL_CACHE: typeof import('../play/settings').DEFAULT_SCENE_TOOL_CACHE;
let loadToolSettings: typeof import('../settings/cache').loadToolSettings;
let saveToolSettings: typeof import('../settings/cache').saveToolSettings;
let resetBrowserStorageCache: typeof import('../storage/browser-storage').resetBrowserStorageCache;
let saveDayAsShort: typeof import('./scene-links').saveDayAsShort;
let ensureLinkedShortScript: typeof import('./scene-links').ensureLinkedShortScript;
let loadSceneScriptStore: typeof import('./scene-script-store-client').loadSceneScriptStore;

before(async () => {
  Object.assign(globalThis, { BroadcastChannel: undefined });
  globalThis.fetch = (async () => new Response('{}')) as typeof fetch;
  Object.defineProperty(globalThis, 'window', {
    configurable: true,
    value: Object.assign(new EventTarget(), {
      localStorage: storage,
      sessionStorage: storage,
      setTimeout: (run: () => void, ms?: number) => setTimeout(run, ms).unref(),
      clearTimeout,
    }),
  });
  ({ DEFAULT_DAY_TOOL_CACHE, DEFAULT_SCENE_TOOL_CACHE } = await import('../play/settings'));
  ({ loadToolSettings, saveToolSettings } = await import('../settings/cache'));
  ({ resetBrowserStorageCache } = await import('../storage/browser-storage'));
  ({ saveDayAsShort, ensureLinkedShortScript } = await import('./scene-links'));
  ({ loadSceneScriptStore } = await import('./scene-script-store-client'));
});

beforeEach(() => {
  kept.clear();
  resetBrowserStorageCache();
  saveToolSettings('scene', { ...DEFAULT_SCENE_TOOL_CACHE, scenes: [] } as never);
});

const day = () => ({
  ...DEFAULT_DAY_TOOL_CACHE,
  stillsCharacterId: 'cast-a',
  slots: [{ id: 'morning', label: 'Morning', location: 'kitchen', sceneHints: 'Alice makes tea.' }],
  stills: [],
});

const missingLink = {
  scriptId: 'missing-script-id',
  castId: 'cast-a',
  fingerprint: 'fp-old',
  syncedAt: 1000,
};

describe('saveDayAsShort never makes a second script when the Short’s own isn’t here (#962)', () => {
  it('Make the short: refuses when the linked script is missing here and makes no new script', () => {
    const out = saveDayAsShort({
      day: day() as never,
      castId: 'cast-a',
      leadName: 'Alice',
      link: missingLink,
      render: { makeCast: false, redo: 1, animate: 'none', cutWhenDone: true, onServer: true },
    });
    assert.ok('error' in out, 'must return an error');
    assert.match(out.error, /couldn't be loaded, try again/i);
    assert.doesNotMatch(out.error, /wait for it to load/i);
    assert.equal(loadSceneScriptStore().scripts.length, 0);
  });

  it('Write its dialogue: refuses when the linked script is missing here and makes no new script', () => {
    const out = saveDayAsShort({
      day: day() as never,
      castId: 'cast-a',
      leadName: 'Alice',
      link: missingLink,
    });
    assert.ok('error' in out, 'must return an error');
    assert.match(out.error, /couldn't be loaded, try again/i);
    assert.equal(loadSceneScriptStore().scripts.length, 0);
  });

  it('Open as Shot: refuses when the linked script is missing here and makes no new script', () => {
    const out = saveDayAsShort({
      day: day() as never,
      castId: 'cast-a',
      leadName: 'Alice',
      link: missingLink,
    });
    assert.ok('error' in out, 'must return an error');
    assert.match(out.error, /try again/i);
    assert.equal(loadSceneScriptStore().scripts.length, 0);
  });

  it('a Short with no script yet still creates one as today', () => {
    const out = saveDayAsShort({
      day: day() as never,
      castId: 'cast-a',
      leadName: 'Alice',
    });
    assert.ok('scriptId' in out);
    assert.equal(loadSceneScriptStore().scripts.length, 1);
  });

  it('linkGone: true allows making a new script once server confirmed the old one is gone', () => {
    const out = saveDayAsShort({
      day: day() as never,
      castId: 'cast-a',
      leadName: 'Alice',
      link: missingLink,
      linkGone: true,
    });
    assert.ok('scriptId' in out);
    assert.notEqual(out.scriptId, missingLink.scriptId);
  });

  it('ensureLinkedShortScript handles found (200), gone (404), and no answer (network error)', async () => {
    const origFetch = globalThis.fetch;
    try {
      // No answer (network error) -> ok: false
      globalThis.fetch = (async () => {
        throw new Error('offline');
      }) as typeof fetch;
      const offline = await ensureLinkedShortScript(missingLink, 'cast-a');
      assert.equal(offline.ok, false);
      if (!offline.ok) assert.match(offline.error, /couldn't be loaded, try again/i);

      // Gone (404) -> ok: true, linkGone: true
      globalThis.fetch = (async () =>
        new Response(JSON.stringify({ error: 'Not found' }), {
          status: 404,
          headers: { 'Content-Type': 'application/json' },
        })) as typeof fetch;
      const gone = await ensureLinkedShortScript(missingLink, 'cast-a');
      assert.deepEqual(gone, { ok: true, linkGone: true, asked: true });

      // Archived (200 with archivedAt) -> ok: true, linkGone: true
      globalThis.fetch = (async () =>
        new Response(
          JSON.stringify({
            script: {
              id: missingLink.scriptId,
              castId: 'cast-a',
              name: 'Archived script',
              source: 'INT. KITCHEN - MORNING\n\nAlice makes tea.\n',
              createdAt: 1000,
              updatedAt: 1000,
              archivedAt: 2000,
            },
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        )) as typeof fetch;
      const archived = await ensureLinkedShortScript(missingLink, 'cast-a');
      assert.deepEqual(archived, { ok: true, linkGone: true, asked: true });

      // Found (200 with valid script) -> ok: true, linkGone: false
      globalThis.fetch = (async () =>
        new Response(
          JSON.stringify({
            script: {
              id: missingLink.scriptId,
              castId: 'cast-a',
              name: 'Found script',
              source: 'INT. KITCHEN - MORNING\n\nAlice makes tea.\n',
              createdAt: 1000,
              updatedAt: 1000,
            },
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        )) as typeof fetch;
      const found = await ensureLinkedShortScript(missingLink, 'cast-a');
      assert.deepEqual(found, { ok: true, linkGone: false, asked: true });
    } finally {
      globalThis.fetch = origFetch;
    }
  });
});

describe('saving a Short when the saved Shots are damaged (#782)', () => {
  const shot = { ...createScene({ castId: 'cast-b', name: 'b', id: 'scene-b', now: 10 }) };
  const store = (scenes: unknown) => {
    saveToolSettings('scene', { ...DEFAULT_SCENE_TOOL_CACHE, scenes } as never);
    resetBrowserStorageCache();
  };
  const stored = () => loadToolSettings('scene', DEFAULT_SCENE_TOOL_CACHE).scenes as unknown;
  const save = () => saveDayAsShort({ day: day() as never, castId: 'cast-a', leadName: 'Alice' });

  it('no list at all: the save stops, and what is stored stays as it is', () => {
    for (const scenes of [JSON.stringify([shot]), { 0: shot }]) {
      store(scenes);
      assert.throws(save, /saved Shots can’t be read/);
      assert.deepEqual(stored(), scenes);
      assert.equal(loadSceneScriptStore().scripts.length, 0);
    }
  });

  it('one empty entry: the Short is saved and the other Cast keeps their Shot', () => {
    store([null, shot]);
    assert.ok(!('error' in save()));
    assert.ok((stored() as Array<{ id: string }>).some(entry => entry?.id === 'scene-b'));
  });
});

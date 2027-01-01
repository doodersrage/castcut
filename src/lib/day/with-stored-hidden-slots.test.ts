/**
 * withStoredHiddenSlots keeps a Short's hidden moments exactly as stored when the job belongs to
 * the open Cast and script, and leaves shown slots alone on a Scene or after a Cast/script change (#841).
 */
import assert from 'node:assert/strict';
import { before, beforeEach, describe, it } from 'node:test';

const kept = new Map<string, string>();
const storage = {
  getItem: (key: string) => kept.get(key) ?? null,
  setItem: (key: string, value: string) => void kept.set(key, value),
  removeItem: (key: string) => void kept.delete(key),
  clear: () => kept.clear(),
};

let DEFAULT_DAY_TOOL_CACHE: typeof import('../play/settings').DEFAULT_DAY_TOOL_CACHE;
let loadSettingsCache: typeof import('../settings/cache').loadSettingsCache;
let saveSharedSettings: typeof import('../settings/cache').saveSharedSettings;
let saveToolSettings: typeof import('../settings/cache').saveToolSettings;
let resetBrowserStorageCache: typeof import('../storage/browser-storage').resetBrowserStorageCache;
let withStoredHiddenSlots: typeof import('./day-board-client').withStoredHiddenSlots;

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
  ({ DEFAULT_DAY_TOOL_CACHE } = await import('../play/settings'));
  ({ loadSettingsCache, saveSharedSettings, saveToolSettings } = await import('../settings/cache'));
  ({ resetBrowserStorageCache } = await import('../storage/browser-storage'));
  ({ withStoredHiddenSlots } = await import('./day-board-client'));
});

beforeEach(() => {
  kept.clear();
  resetBrowserStorageCache();
  saveSharedSettings({ ...loadSettingsCache().shared, activeCharacterId: 'cast-a' });
  saveToolSettings('day', {
    ...DEFAULT_DAY_TOOL_CACHE,
    dayLength: 1,
    shortLink: { scriptId: 'script-a', castId: 'cast-a', fingerprint: 'fp', syncedAt: 1 },
    slots: [
      { id: 'morning', label: 'Morning', location: 'kitchen', sceneHints: 'Old morning.' },
      { id: 'morning-2', label: 'Midday', location: 'park', sceneHints: 'Hidden moment.' },
    ],
  } as never);
});

describe('withStoredHiddenSlots (#841)', () => {
  it('keeps hidden moments exactly as stored when Cast and script match', () => {
    const shown = [
      { id: 'morning', label: 'Morning', location: 'cafe', sceneHints: 'New morning.' },
    ] as never;
    const out = withStoredHiddenSlots(shown, {
      sceneMode: false,
      castId: 'cast-a',
      scriptId: 'script-a',
    });
    assert.equal(out.length, 2);
    assert.equal(out[0]?.sceneHints, 'New morning.');
    assert.equal(out[1]?.id, 'morning-2');
    assert.equal(out[1]?.sceneHints, 'Hidden moment.');
  });

  it('returns shown alone on a Scene, wrong Cast, or wrong script', () => {
    const shown = [
      { id: 'morning', label: 'Morning', location: 'cafe', sceneHints: 'New morning.' },
    ] as never;
    assert.equal(
      withStoredHiddenSlots(shown, { sceneMode: true, castId: 'cast-a', scriptId: 'script-a' })
        .length,
      1
    );
    assert.equal(
      withStoredHiddenSlots(shown, { sceneMode: false, castId: 'cast-b', scriptId: 'script-a' })
        .length,
      1
    );
    assert.equal(
      withStoredHiddenSlots(shown, { sceneMode: false, castId: 'cast-a', scriptId: 'script-b' })
        .length,
      1
    );
  });
});

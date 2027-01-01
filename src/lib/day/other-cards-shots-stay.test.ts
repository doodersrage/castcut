/**
 * Editing one card on Short keeps another card's shot framing, seconds, and purpose as set
 * through the script store (#946).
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
let DEFAULT_SCENE_TOOL_CACHE: typeof import('../play/settings').DEFAULT_SCENE_TOOL_CACHE;
let saveToolSettings: typeof import('../settings/cache').saveToolSettings;
let resetBrowserStorageCache: typeof import('../storage/browser-storage').resetBrowserStorageCache;
let saveDayAsShort: typeof import('./scene-links').saveDayAsShort;
let applySceneScriptsPatch: typeof import('./scene-script-store-client').applySceneScriptsPatch;
let loadSceneScriptStore: typeof import('./scene-script-store-client').loadSceneScriptStore;
let setScriptShotsPatch: typeof import('./scene-scripts').setScriptShotsPatch;

before(async () => {
  Object.assign(globalThis, { BroadcastChannel: undefined });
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
  ({ saveToolSettings } = await import('../settings/cache'));
  ({ resetBrowserStorageCache } = await import('../storage/browser-storage'));
  ({ saveDayAsShort } = await import('./scene-links'));
  ({ applySceneScriptsPatch, loadSceneScriptStore } = await import(
    './scene-script-store-client'
  ));
  ({ setScriptShotsPatch } = await import('./scene-scripts'));
});

beforeEach(() => {
  kept.clear();
  resetBrowserStorageCache();
  saveToolSettings('scene', { ...DEFAULT_SCENE_TOOL_CACHE, scenes: [] } as never);
});

describe('editing one card on Short keeps another card’s shot (#946)', () => {
  it('keeps card 1’s framing, seconds, and purpose when card 2’s words change', () => {
    const day1 = {
      ...DEFAULT_DAY_TOOL_CACHE,
      stillsCharacterId: 'cast-a',
      slots: [
        { id: 'morning', label: 'Morning', location: 'kitchen', sceneHints: 'Alice pours tea.' },
        { id: 'afternoon', label: 'Afternoon', location: 'park', sceneHints: 'Alice sits down.' },
      ],
      stills: [],
    };
    saveToolSettings('day', day1 as never);
    const first = saveDayAsShort({ day: day1 as never, castId: 'cast-a', leadName: 'Alice' });
    assert.ok('scriptId' in first);

    const store = loadSceneScriptStore();
    const script = store.scripts.find(s => s.id === first.scriptId)!;
    const [shot1, shot2] = script.shots!;
    assert.ok(shot1 && shot2);
    const patch = setScriptShotsPatch(store, script.id, [
      { ...shot1, framing: 'head', seconds: 7, purpose: 'reaction' },
      shot2,
    ]);
    assert.ok(patch);
    applySceneScriptsPatch(patch);

    const day2 = {
      ...day1,
      slots: [
        day1.slots[0]!,
        { ...day1.slots[1]!, sceneHints: 'Alice feeds the birds.' },
      ],
    };
    saveToolSettings('day', day2 as never);
    const second = saveDayAsShort({
      day: day2 as never,
      castId: 'cast-a',
      leadName: 'Alice',
      link: first.link,
      inStep: day1 as never,
    });
    assert.ok('scriptId' in second);

    const after = loadSceneScriptStore().scripts.find(s => s.id === second.scriptId)!;
    const after1 = after.shots!.find(s => s.id === shot1.id)!;
    const after2 = after.shots!.find(s => s.id === shot2.id)!;
    assert.equal(after1.framing, 'head');
    assert.equal(after1.seconds, 7);
    assert.equal(after1.purpose, 'reaction');
    assert.equal(after2.action, 'Alice feeds the birds.');
  });
});

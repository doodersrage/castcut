/**
 * Editing one card on Short keeps another card's shot framing, seconds, and purpose as set
 * through the script store, both with and without `inStep`; the edited card still updates its
 * own shot (Part of #946).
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

function seedTwoCards(slot2Over: Record<string, unknown> = {}) {
  const day1 = {
    ...DEFAULT_DAY_TOOL_CACHE,
    stillsCharacterId: 'cast-a',
    slots: [
      { id: 'morning', label: 'Morning', location: 'kitchen', sceneHints: 'Alice pours tea.' },
      {
        id: 'afternoon',
        label: 'Afternoon',
        location: 'park',
        sceneHints: 'Alice sits down.',
        ...slot2Over,
      },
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
  return { day1, first, script, shot1, shot2 };
}

for (const withInStep of [true, false]) {
  const mode = withInStep ? 'with inStep' : 'without inStep';

  describe(`editing one card on Short (${mode}, Part of #946)`, () => {
    it('keeps card 1’s framing, seconds, and purpose when card 2’s words change', () => {
      const { day1, first, script, shot1, shot2 } = seedTwoCards();
      const patch = setScriptShotsPatch(loadSceneScriptStore(), script.id, [
        { ...shot1, framing: 'head', seconds: 7, purpose: 'reaction' },
        shot2,
      ]);
      assert.ok(patch);
      applySceneScriptsPatch(patch);

      const day2 = {
        ...day1,
        slots: [day1.slots[0]!, { ...day1.slots[1]!, sceneHints: 'Alice feeds the birds.' }],
      };
      saveToolSettings('day', day2 as never);
      const second = saveDayAsShort({
        day: day2 as never,
        castId: 'cast-a',
        leadName: 'Alice',
        link: first.link,
        ...(withInStep ? { inStep: day1 as never } : {}),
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

    it('edited card: line added updates its own shot', () => {
      const { day1, first, shot2 } = seedTwoCards();
      const day2 = {
        ...day1,
        slots: [day1.slots[0]!, { ...day1.slots[1]!, line: 'Look at the swans.' }],
      };
      saveToolSettings('day', day2 as never);
      const second = saveDayAsShort({
        day: day2 as never,
        castId: 'cast-a',
        leadName: 'Alice',
        link: first.link,
        ...(withInStep ? { inStep: day1 as never } : {}),
      });
      assert.ok('scriptId' in second);
      const after2 = loadSceneScriptStore()
        .scripts.find(s => s.id === second.scriptId)!
        .shots!.find(s => s.id === shot2.id)!;
      assert.equal(after2.purpose, 'dialogue');
      assert.equal(after2.framing, 'waist');
      assert.equal(after2.seconds, 5);
    });

    it('edited card: line removed updates its own shot', () => {
      const { day1, first, shot2 } = seedTwoCards({ line: 'Hello there.' });
      const day2 = {
        ...day1,
        slots: [day1.slots[0]!, { ...day1.slots[1]!, line: '' }],
      };
      saveToolSettings('day', day2 as never);
      const second = saveDayAsShort({
        day: day2 as never,
        castId: 'cast-a',
        leadName: 'Alice',
        link: first.link,
        ...(withInStep ? { inStep: day1 as never } : {}),
      });
      assert.ok('scriptId' in second);
      const after2 = loadSceneScriptStore()
        .scripts.find(s => s.id === second.scriptId)!
        .shots!.find(s => s.id === shot2.id)!;
      assert.equal(after2.purpose, 'action');
      assert.equal(after2.framing, 'knees');
      assert.equal(after2.seconds, 3);
    });

    it('edited card: camera changed updates its own shot', () => {
      const { day1, first, shot2 } = seedTwoCards();
      const day2 = {
        ...day1,
        slots: [day1.slots[0]!, { ...day1.slots[1]!, poseCamera: { shot: 'head' } }],
      };
      saveToolSettings('day', day2 as never);
      const second = saveDayAsShort({
        day: day2 as never,
        castId: 'cast-a',
        leadName: 'Alice',
        link: first.link,
        ...(withInStep ? { inStep: day1 as never } : {}),
      });
      assert.ok('scriptId' in second);
      const after2 = loadSceneScriptStore()
        .scripts.find(s => s.id === second.scriptId)!
        .shots!.find(s => s.id === shot2.id)!;
      assert.equal(after2.framing, 'head');
    });

    it('edited card: a few words changed updates its own shot', () => {
      const { day1, first, shot2 } = seedTwoCards();
      const day2 = {
        ...day1,
        slots: [day1.slots[0]!, { ...day1.slots[1]!, sceneHints: 'Alice sits down quietly.' }],
      };
      saveToolSettings('day', day2 as never);
      const second = saveDayAsShort({
        day: day2 as never,
        castId: 'cast-a',
        leadName: 'Alice',
        link: first.link,
        ...(withInStep ? { inStep: day1 as never } : {}),
      });
      assert.ok('scriptId' in second);
      const after2 = loadSceneScriptStore()
        .scripts.find(s => s.id === second.scriptId)!
        .shots!.find(s => s.id === shot2.id)!;
      assert.equal(after2.action, 'Alice sits down quietly.');
    });
  });
}

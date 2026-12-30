import assert from 'node:assert/strict';
import { after, before, beforeEach, describe, it } from 'node:test';
import type { SavedScene } from './scenes';
import { installSyncTestBrowser } from '../storage/sync-test-browser';

const browser = installSyncTestBrowser();

// Loaded once the stand-in browser is there (they look for it as they load).
let storage: typeof import('../storage/browser-storage');
let settings: typeof import('../settings/cache');
let play: typeof import('../play/settings');
let scenes: typeof import('./scenes');

/** A Shot as a damaged or hand-edited backup has it: no `takes`, and a field no release knows. */
function damaged(change: Record<string, unknown> = {}): Record<string, unknown> {
  const { takes: _takes, ...rest } = scenes.createScene({
    castId: 'nora',
    name: 'Kitchen',
    id: 'scene-a',
    now: 10,
    slot: { id: 'morning', label: 'Morning', location: 'kitchen', sceneHints: 'pours coffee' },
  });
  // As stored: JSON.
  return JSON.parse(
    JSON.stringify({ ...rest, keptTakeId: 'gone', fromLater: { list: [1] }, ...change })
  );
}
const whole = () => scenes.createScene({ castId: 'mateo', name: 'Roof', id: 'scene-b', now: 20 });

const toolsWith = (shot: Record<string, unknown>) => {
  const working = scenes.sceneWorkingPatch({ ...shot, takes: [] } as unknown as SavedScene);
  return JSON.parse(
    JSON.stringify({ scene: { ...working, scenes: [shot, whole()], activeSceneId: 'scene-a' } })
  );
};
const settingsWith = (shot: Record<string, unknown>) =>
  ({
    shared: { ...settings.DEFAULT_SHARED_SETTINGS, activeCharacterId: 'nora' },
    tools: toolsWith(shot),
    installedPlugins: [],
  }) as import('../settings/cache').SettingsCache;

const readScene = () => settings.loadToolSettings('scene', play.DEFAULT_SCENE_TOOL_CACHE);
const storedShot = () =>
  (settings.loadSettingsCache().tools.scene!.scenes as unknown as Record<string, unknown>[])[0]!;

/** The ways the damaged Shot gets into this browser. */
const arrivals: Array<[string, (shot: Record<string, unknown>) => void]> = [
  [
    'at startup, already in storage',
    shot => {
      const saved = settingsWith(shot);
      storage.writeBrowserValue(settings.SETTINGS_CACHE_KEY, saved);
      storage.writeBrowserValue(settings.SETTINGS_TOOLS_SIDECAR_KEY, saved.tools);
      settings.invalidateSettingsCache();
    },
  ],
  // A restore and a server pull both save the settings they bring in.
  ['by a restore or a server pull', shot => settings.saveSettingsCache(settingsWith(shot))],
];

describe('a saved Shot with no list of takes (#752)', () => {
  before(async () => {
    storage = await import('../storage/browser-storage');
    await storage.whenBrowserStorageReady();
    settings = await import('../settings/cache');
    play = await import('../play/settings');
    scenes = await import('./scenes');
    // Changing the Cast swaps its Shots in, as in the app.
    const { scrubPlayToolCachesOnCastChange } = await import('../play/cast-change');
    settings.registerCastChangeScrubber(scrubPlayToolCachesOnCastChange);
  });
  beforeEach(() => settings.invalidateSettingsCache());
  after(() => browser.restore());

  for (const [how, arrive] of arrivals) {
    it(`reads as a Shot with no takes, the rest as saved (${how})`, () => {
      arrive(damaged());
      const [shot, other] = readScene().scenes!;
      assert.deepEqual(shot, { ...damaged(), takes: [] });
      assert.deepEqual(other, JSON.parse(JSON.stringify(whole())));
      // Reading it writes nothing: not in the settings held, nor in storage.
      assert.deepEqual(storedShot(), damaged());
      settings.invalidateSettingsCache();
      assert.deepEqual(storedShot(), damaged());
      // The same list each time: the page's memos and effects compare it.
      assert.equal(readScene().scenes, readScene().scenes);
    });

    it(`the Shot page opens it (${how})`, () => {
      arrive(damaged());
      // Coming to its Cast: where the page threw.
      const opened = scenes.swapSceneForCast({ ...readScene(), activeSceneId: 'scene-b' }, 'nora');
      assert.equal(opened.activeSceneId, 'scene-a');
      assert.deepEqual(opened.stills, []);
      assert.equal(scenes.openScenePatch(readScene(), 'scene-a', 60)?.activeSceneId, 'scene-a');
    });

    it(`a take landing on it is filed as the page leaves it (${how})`, () => {
      arrive(damaged());
      const card = {
        stills: [{ slotId: 'morning', promptId: 'p1', status: 'completed', imageUrl: '/p1.png' }],
      } as Pick<ReturnType<typeof readScene>, 'stills'>;
      const cache = { ...readScene(), ...card };
      const away = scenes.swapSceneForCast(cache, 'mateo', 50);
      assert.equal(away.activeSceneId, 'scene-b');
      const left = away.scenes!.find(scene => scene.id === 'scene-a') as unknown as {
        takes: { id: string }[];
        fromLater: unknown;
      };
      assert.deepEqual(left.takes.map(take => take.id), ['p1']);
      assert.deepEqual(left.fromLater, { list: [1] });
    });

    it(`changing the Cast on any page keeps it (${how})`, () => {
      arrive(damaged());
      settings.saveSharedSettings({ ...settings.loadSettingsCache().shared, activeCharacterId: 'mateo' });
      const scene = settings.loadSettingsCache().tools.scene!;
      assert.equal(scene.activeSceneId, 'scene-b');
      const kept = readScene().scenes!.find(entry => entry.id === 'scene-a');
      assert.deepEqual(kept?.takes, []);
      assert.deepEqual((kept as unknown as { fromLater: unknown }).fromLater, { list: [1] });
      // And back again: it opens.
      settings.saveSharedSettings({ ...settings.loadSettingsCache().shared, activeCharacterId: 'nora' });
      assert.equal(settings.loadSettingsCache().tools.scene!.activeSceneId, 'scene-a');
    });
  }

  it('a list that is not one reads as none too', () => {
    for (const takes of [null, {}, 'x']) {
      settings.saveSettingsCache(settingsWith(damaged({ takes })));
      assert.deepEqual(readScene().scenes![0]!.takes, []);
    }
  });

  it('Shots that all have their list are read as they are', () => {
    settings.saveSettingsCache(settingsWith({ ...damaged(), takes: [] }));
    assert.equal(readScene().scenes, settings.loadSettingsCache().tools.scene!.scenes);
  });
});

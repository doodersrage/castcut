import assert from 'node:assert/strict';
import { describe, it, mock } from 'node:test';
import type { RoleplayStoryBeat } from './roleplay';
import type { RoleplayToolCache } from '../play/settings';

// The stores the action writes, held in memory: the scripts store and Shot's settings.
let scripts: { scripts: unknown[]; removedAt: Record<string, number> } = {
  scripts: [],
  removedAt: {},
};
const tools: Record<string, unknown> = {};
let gallery: unknown[] = [];

// The server's scripts: a sync merges them into the browser's store.
let serverScripts: Array<{ id: string }> = [];
mock.module('../day/scene-script-store-client', {
  namedExports: {
    syncSceneScriptsWithServer: async () => {
      const known = new Set((scripts.scripts as Array<{ id: string }>).map(entry => entry.id));
      scripts = {
        ...scripts,
        scripts: [...scripts.scripts, ...serverScripts.filter(entry => !known.has(entry.id))],
      };
    },
    loadSceneScriptStore: () => scripts,
    applySceneScriptsPatch: (patch: { scripts?: unknown[] }) => {
      scripts = { ...scripts, scripts: patch.scripts ?? scripts.scripts };
    },
  },
});
mock.module('../settings/cache', {
  namedExports: {
    loadToolSettings: (key: string, defaults: unknown) => tools[key] ?? defaults,
    saveToolSettings: (key: string, value: unknown) => {
      tools[key] = value;
    },
  },
});
mock.module('../gallery/comfyui-gallery', {
  namedExports: { getGalleryCache: () => gallery },
});
mock.module('../storage/browser-storage', {
  namedExports: { whenBrowserStorageReady: async () => undefined },
});
mock.module('../gallery/db-store', {
  namedExports: { awaitFullGalleryHydration: async () => undefined },
});
mock.module('../character/os', {
  namedExports: {
    getCharacter: (id: string) =>
      id === 'cast-a' ? { id: 'cast-a', name: 'Lead', descriptor: 'a woman in a red coat' } : undefined,
  },
});

const load = () => import('./story-to-script');

function beat(n: number): RoleplayStoryBeat {
  return {
    id: `b${n}`,
    at: n,
    title: `Scene ${n}`,
    blurb: `She waits at a café table. Scene ${n}.`,
    castId: 'cast-a',
    promptId: `p${n}`,
    imageUrl: `/api/comfyui/view?filename=s${n}.png`,
    stillStatus: 'completed',
  } as RoleplayStoryBeat;
}

describe('saveStoryAsScript', () => {
  it('saves the script and its Scenes, returns the link, and never takes a story twice', async () => {
    const { saveStoryAsScript, linkedStoryScriptId, storyScenesNotInScript } = await load();
    gallery = [1, 2].map(n => ({
      promptId: `p${n}`,
      status: 'completed',
      imageUrl: `/api/comfyui/view?filename=s${n}.png`,
    }));
    const toolSettings: RoleplayToolCache = { story: [beat(1), beat(2)], content: 'pg13' };
    const first = await saveStoryAsScript({ toolSettings, castId: '', adultEnabled: false, now: 100 });
    assert.ok(first.ok);
    assert.equal(first.castId, 'cast-a');
    assert.deepEqual(first.link.beats, ['b1@1', 'b2@2']);
    const saved = scripts.scripts as Array<{ id: string; castId: string; bible?: unknown }>;
    assert.equal(saved.length, 1);
    assert.equal(saved[0]!.id, first.scriptId);
    assert.ok(saved[0]!.bible, 'the script has a bible');
    const scenes = (tools.scene as { scenes: Array<{ keptTakeId?: string; fromScript?: { scriptId: string } }> })
      .scenes;
    assert.deepEqual(
      scenes.map(scene => [scene.keptTakeId, scene.fromScript?.scriptId]),
      [
        ['p1', first.scriptId],
        ['p2', first.scriptId],
      ]
    );
    // The Story keeps the link: taking it again opens the same script.
    const linked = { ...toolSettings, scriptLink: first.link };
    assert.equal(linkedStoryScriptId(linked), first.scriptId);
    const again = await saveStoryAsScript({ toolSettings: linked, castId: '', adultEnabled: false });
    assert.ok(again.ok);
    assert.equal(again.already, true);
    assert.equal(again.scriptId, first.scriptId);
    assert.equal(scripts.scripts.length, 1);
    // Scenes played since are counted, not added (that's the offer, a later step).
    assert.equal(storyScenesNotInScript(linked), 0);
    assert.equal(storyScenesNotInScript({ ...linked, story: [beat(1), beat(2), beat(5)] }), 1);
    assert.equal(storyScenesNotInScript(toolSettings), 0);
  });

  it('never makes a second script when it was taken on another device', async () => {
    const { saveStoryAsScript } = await load();
    // Taken elsewhere: the server has the script, this browser's store doesn't yet.
    serverScripts = [...(scripts.scripts as Array<{ id: string }>)];
    const link = { castId: 'cast-a', scriptId: serverScripts[0]!.id, beats: ['b1@1'], takenAt: 1 };
    scripts = { scripts: [], removedAt: {} };
    tools.scene = undefined;
    const result = await saveStoryAsScript({
      toolSettings: { story: [beat(1), beat(2)], scriptLink: link },
      castId: 'cast-a',
      adultEnabled: false,
    });
    assert.ok(result.ok);
    assert.equal(result.already, true);
    assert.equal(result.scriptId, link.scriptId);
    assert.equal(scripts.scripts.length, 1);
    assert.equal(tools.scene, undefined, 'no Scenes made');
    serverScripts = [];
  });

  it('reads the adult check from the Gallery on the way in', async () => {
    const { saveStoryAsScript } = await load();
    scripts = { scripts: [], removedAt: {} };
    tools.scene = undefined;
    gallery = [
      { promptId: 'p1', status: 'completed', adultCheck: { state: 'pending', at: 1 } },
      { promptId: 'p2', status: 'completed', adultCheck: { state: 'withheld', at: 1 } },
    ];
    const result = await saveStoryAsScript({
      toolSettings: { story: [beat(1), beat(2)], content: 'pg13' },
      castId: 'cast-a',
      adultEnabled: false,
    });
    assert.ok(result.ok);
    assert.equal(result.held, 1);
    const scenes = (
      tools.scene as {
        scenes: Array<{ keptTakeId?: string; checkingTakeIds?: string[]; takes: unknown[] }>;
      }
    ).scenes;
    assert.deepEqual(scenes[0]!.checkingTakeIds, ['p1']);
    assert.equal(scenes[0]!.keptTakeId, undefined);
    assert.equal(scenes[1]!.keptTakeId, undefined);
    assert.deepEqual(scenes[1]!.takes, []);
    // As a whole value: generated ids are built from the time and may contain "p2".
    assert.ok(!JSON.stringify(scenes).includes('"p2"'), 'the withheld still is nowhere');
    assert.deepEqual(
      result.notCarried.map(item => [item.title, item.why]),
      [['Scene 2', 'withheld']]
    );
  });

  it('says why when it can’t: no Cast, still rendering', async () => {
    const { saveStoryAsScript } = await load();
    const noCast = await saveStoryAsScript({
      toolSettings: { story: [{ ...beat(1), castId: undefined }] },
      castId: 'nobody',
      adultEnabled: false,
    });
    assert.deepEqual(noCast.ok, false);
    assert.match(!noCast.ok ? noCast.message : '', /Save this story to Cast first/);
    const rendering = await saveStoryAsScript({
      toolSettings: { story: [{ ...beat(3), stillStatus: 'running' }] },
      castId: 'cast-a',
      adultEnabled: false,
    });
    assert.match(!rendering.ok ? rendering.message : '', /Still rendering: “Scene 3”/);
  });
});

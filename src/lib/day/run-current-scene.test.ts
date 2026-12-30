/**
 * 3b — a server run renders the current Scene (run-loop-server.ts `savedScenes`, scenes.ts
 * runSceneFromSaved, run-saved-scenes-server.ts): each Scene re-read as saved before it renders or
 * animates; a version waiting for a choice noted; a deleted Scene skipped; the take you keep
 * animated, never a second clip for one that has one.
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, before, describe, it, mock } from 'node:test';
import sharp from 'sharp';
import { serverOwnOrigin } from '../server/own-origin';

mock.module('server-only', { defaultExport: {}, namedExports: {} });
const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'castcut-run-current-'));
process.env.CASTCUT_INPUT_STORE_DIR = path.join(scratch, 'comfy-inputs');
process.env.PROMPT_DATA_DIR = scratch;
process.env.LLM_API_BASE_URL = 'http://127.0.0.1:9/v1';

type Scene = import('./scenes').SavedScene;
type Patch = { scene?: Scene; sceneBase?: unknown; run?: import('./scene-run').SceneRun };

const COMFY = 'http://127.0.0.1:8188';
// The picture check's model (87 MB, from Hugging Face) is answered here: a clean picture.
before(async () => {
  const { setNudityClassifierForTests } = await import('../adult/nudity-classifier-server');
  setNudityClassifierForTests({ scorer: async () => async () => 0 });
});
const CAST = 'e2e-scene';
const cast = [
  {
    id: CAST,
    name: 'Scene Cast',
    version: 1,
    updatedAt: 1,
    descriptor: 'a woman in her thirties with short dark hair',
    traits: { sex: 'woman' },
    ipAdapter: { imageFilename: 'e2e-scene.png', imageUrl: '/icon.svg' },
  },
];

const scene = (id: string, name: string, sceneHints: string): Scene => ({
  id,
  castId: CAST,
  name,
  slot: { id: 'evening', label: 'Evening', location: 'small kitchen', sceneHints } as Scene['slot'],
  dayMood: 'everyday',
  takes: [],
  createdAt: 1,
  updatedAt: 1,
});

function sceneTool() {
  const first = scene('s1', 'Kitchen', 'stirring a pot of risotto at the stove');
  return {
    isolateSubject: false,
    scenes: [first, scene('s2', 'Window', 'looking out of the window with a cup of tea')],
    activeSceneId: 's1',
    slots: [first.slot],
    stills: [],
    stillsCharacterId: CAST,
    dayMood: 'everyday',
    run: {
      id: 'run-1',
      castId: CAST,
      label: 'Two Scenes',
      items: [
        { sceneId: 's1', include: true },
        { sceneId: 's2', include: true },
      ],
      maxTakes: 10,
      maxMinutes: 600,
      skipKept: false,
      state: 'prepared',
      position: 0,
      log: [],
      createdAt: 1,
      updatedAt: 1,
      auto: { keep: true, redo: 0, animate: false } as Record<string, unknown>,
    },
  };
}

const jobDone = (promptId: string) => ({
  promptId,
  status: 'completed' as const,
  comfyUrl: COMFY,
  images: promptId.startsWith('clip-')
    ? [{ filename: `${promptId}.mp4`, subfolder: '', type: 'output' }]
    : [{ filename: `${promptId}.png`, subfolder: '', type: 'output' }],
});

async function harness(edit: (tool: ReturnType<typeof sceneTool>) => void = () => undefined) {
  const { DEFAULT_SHARED_SETTINGS, normalizeSharedSettingsInPlace } = await import(
    '../settings/cache'
  );
  const { loadComfyUiSettings } = await import('../comfyui/settings');
  const { loadQueueParamsSettings } = await import('../queue/params-settings');
  const shared = { ...DEFAULT_SHARED_SETTINGS, activeCharacterId: CAST };
  normalizeSharedSettingsInPlace(shared);
  const tool = sceneTool();
  edit(tool);
  const bundle = {
    version: 1 as const,
    runId: 'run-1',
    castId: CAST,
    capturedAt: 1,
    settings: {
      model: shared.model,
      intimateEnabled: false,
      allowCompanions: false,
      bestEnginePerPose: false,
      clothingGender: 'women' as const,
    },
    pagePlate: { hasPlate: true },
    cast: cast as never,
    scenes: [],
    metrics: { weakLayouts: [] },
    queue: {
      shared,
      comfyUi: loadComfyUiSettings(),
      workflowFiles: [],
      queueParams: loadQueueParamsSettings(),
      samplerMemory: {},
    },
    page: { sceneTool: tool, gallery: [], leanChrome: false, locations: [], poseLibrary: [] },
  };
  const png = await sharp({ create: { width: 1, height: 1, channels: 4, background: '#000' } })
    .png()
    .toBuffer();
  let uploaded = 0;
  const fetchImpl = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(String(input instanceof Request ? input.url : input), 'http://app');
    // The app's own paths are fetched from the server's own origin (own-origin.ts).
    if (url.pathname === '/view' || url.host === 'app' || url.origin === serverOwnOrigin()) {
      return new Response(new Uint8Array(png), { headers: { 'content-type': 'image/png' } });
    }
    if (url.pathname === '/upload/image' && init?.method === 'POST') {
      uploaded += 1;
      return Response.json({ name: `up-${uploaded}.png`, subfolder: '', type: 'input' });
    }
    return new Response(null, { status: 404 });
  }) as typeof fetch;
  const queued: string[] = [];
  const patches: Patch[] = [];
  const deps = {
    comfyUrl: COMFY,
    appOrigin: 'http://app',
    inventory: null,
    catalog: [],
    stillHeld: () => null,
    dressPlateStore: { all: () => [], find: () => null, save: () => undefined },
    fetchImpl,
    sleep: async () => undefined,
    status: async (promptId: string) => jobDone(promptId),
    queue: async (_body: unknown, prompt: string) => {
      queued.push(prompt);
      return { ok: true, promptId: `job-${queued.length}` } as never;
    },
    jobStatus: async (promptId: string) => jobDone(promptId),
    checkTake: async () => ({ outfitChecked: true, face: 0.8 }),
    saveState: () => undefined,
    appendPatch: (patch: Patch) => patches.push(JSON.parse(JSON.stringify(patch))),
  };
  /** The page's Scenes at Start (what the bundle has). */
  const started = JSON.parse(JSON.stringify(tool.scenes)) as Scene[];
  return { bundle, deps, queued, patches, started };
}

/** The page: its Scenes with the run's patches applied in order (useScenePage.applyServerPatch). */
async function pageWith(scenes: Scene[], patches: readonly Patch[]): Promise<Scene[]> {
  const { serverScenePatch } = await import('./scenes');
  let out = scenes;
  for (const patch of patches) {
    if (patch.scene) out = serverScenePatch({}, out, patch.scene, patch.sceneBase).scenes;
  }
  return out;
}

/** Stills queued (not the outfit try-ons). */
const stills = (queued: string[]) => queued.filter(prompt => !/outfit try-on/i.test(prompt));

async function withFetch<T>(fetchImpl: typeof fetch, body: () => Promise<T>): Promise<T> {
  const original = globalThis.fetch;
  globalThis.fetch = fetchImpl;
  try {
    return await body();
  } finally {
    globalThis.fetch = original;
  }
}

describe('3b: a server run renders the current Scene', () => {
  after(() => fs.rmSync(scratch, { recursive: true, force: true }));

  it('an edit saved after Start: the shot renders from it, no chooser, its base the copy re-read', async () => {
    const { bundle, deps, queued, patches, started } = await harness(tool => {
      tool.run.items = [{ sceneId: 's1', include: true }];
    });
    const { sceneRunBaseOf, sceneShotFingerprint, upsertScene } = await import('./scenes');
    const { staleGroups } = await import('./take-made-from');
    const kitchen = started.find(entry => entry.id === 's1')!;
    const edited: Scene = {
      ...kitchen,
      name: 'Kitchen, late',
      slot: { ...kitchen.slot, sceneHints: 'whisking eggs in a bowl by the window' },
    };
    const saved = upsertScene(started, edited);
    await withFetch(deps.fetchImpl, async () => {
      const { runSceneRunOnServer, serverRunState } = await import('./run-loop-server');
      const state = serverRunState(bundle as never)!;
      const run = await runSceneRunOnServer(bundle as never, state, {
        ...deps,
        savedScenes: () => ({ stamp: 10, scenes: saved, removedSceneAt: {} }),
      } as never);
      assert.equal(run?.state, 'done');
      assert.equal(run?.readsSaved, true, 'the run says it re-reads');
      const [still] = stills(queued);
      assert.match(still ?? '', /whisking eggs/, 'rendered from the edit');
      assert.doesNotMatch(still ?? '', /risotto/);
      const first = patches.find(patch => patch.scene?.id === 's1')!;
      const base = first.sceneBase as { shot: string; own?: Record<string, string> };
      assert.equal(base.shot, sceneShotFingerprint(edited), 'the base is the copy re-read');
      assert.equal(base.own?.name, sceneRunBaseOf(edited).own?.name);
      // The page (which has the edit), then a second edit while the take rendered: no chooser.
      const second = upsertScene(saved, {
        ...saved.find(entry => entry.id === 's1')!,
        slot: { ...edited.slot, sceneHints: 'whisking eggs, humming' },
      });
      const page = (await pageWith(second, patches)).find(entry => entry.id === 's1')!;
      assert.equal(page.pendingEdit, undefined, 'no chooser');
      assert.equal(page.slot.sceneHints, 'whisking eggs, humming', 'your newer edit stays');
      assert.equal(page.name, 'Kitchen, late');
      assert.ok(page.keptTakeId, 'the run’s take landed and is kept');
      const made = page.takes.find(take => take.id === page.keptTakeId)!;
      assert.deepEqual(staleGroups(made, page), ['beat'], 'made before your second edit: marked');
      // Without the second edit the take matches its shot.
      const same = (await pageWith(saved, patches)).find(entry => entry.id === 's1')!;
      assert.deepEqual(staleGroups(same.takes.at(-1), same), []);
    });
  });

  it('a version waiting for your choice: the saved one renders, noted on the take and in What it did', async () => {
    const { bundle, deps, queued, started } = await harness(tool => {
      tool.run.items = [{ sceneId: 's1', include: true }];
    });
    const { upsertScene } = await import('./scenes');
    const { runVersionWaitingEntries } = await import('./scene-run');
    const kitchen = started.find(entry => entry.id === 's1')!;
    const saved = upsertScene(started, {
      ...kitchen,
      pendingEdit: {
        slot: { ...kitchen.slot, sceneHints: 'dancing on the table' },
        baseRev: 0,
        at: 5,
        from: 'script',
      },
    });
    await withFetch(deps.fetchImpl, async () => {
      const { runSceneRunOnServer, serverRunState, VERSION_WAITING_TAKE_NOTE } = await import(
        './run-loop-server'
      );
      const state = serverRunState(bundle as never)!;
      const run = await runSceneRunOnServer(bundle as never, state, {
        ...deps,
        savedScenes: () => ({ stamp: 10, scenes: saved, removedSceneAt: {} }),
      } as never);
      assert.equal(run?.state, 'done');
      const [still] = stills(queued);
      assert.match(still ?? '', /risotto/, 'the saved version rendered');
      assert.doesNotMatch(still ?? '', /dancing/);
      const copy = state.sceneTool.scenes!.find(entry => entry.id === 's1')!;
      assert.equal(copy.pendingEdit, undefined, 'the run’s copy carries no choice');
      const take = copy.takes.at(-1)!;
      assert.equal(take.note, VERSION_WAITING_TAKE_NOTE, 'said on the take');
      assert.ok(run?.versionWaiting?.s1);
      assert.deepEqual(
        runVersionWaitingEntries(run, saved).map(entry => entry.line),
        ['Kitchen: a version is waiting for your choice; the run rendered the saved one']
      );
      // Chosen since: the line goes.
      assert.deepEqual(runVersionWaitingEntries(run, started), []);
    });
  });

  it('a Scene deleted since Start (its tombstone, or gone): not rendered, said, never sent back', async () => {
    for (const how of ['tombstone', 'gone'] as const) {
      const { bundle, deps, queued, patches, started } = await harness();
      const saved = started.filter(entry => entry.id !== 's2');
      await withFetch(deps.fetchImpl, async () => {
        const { runSceneRunOnServer, serverRunState } = await import('./run-loop-server');
        const state = serverRunState(bundle as never)!;
        const run = await runSceneRunOnServer(bundle as never, state, {
          ...deps,
          savedScenes: () => ({
            stamp: 10,
            scenes: saved,
            removedSceneAt: how === 'tombstone' ? { s2: 5 } : {},
          }),
        } as never);
        assert.equal(run?.state, 'done', how);
        assert.deepEqual(run?.outcomes, { s1: 'landed', s2: 'skipped' }, how);
        assert.ok(run?.log.some(entry => entry.detail === 'Window: deleted, not rendered'), how);
        assert.equal(stills(queued).length, 1, `${how}: only the Kitchen rendered`);
        assert.ok(!patches.some(patch => patch.scene?.id === 's2'), `${how}: never sent back`);
        assert.ok(!state.sceneTool.scenes!.some(entry => entry.id === 's2'));
      });
    }
  });

  // #790: marks stay for good, so a mark alone no longer means deleted.
  it('a Scene deleted, then saved again: rendered; one not saved since its deletion: skipped', async () => {
    for (const [savedAt, outcome] of [
      [6, 'landed'],
      [5, 'skipped'],
      [1, 'skipped'],
    ] as const) {
      const { bundle, deps, queued, started } = await harness();
      const saved = started.map(entry =>
        entry.id === 's2' ? { ...entry, updatedAt: savedAt } : entry
      );
      await withFetch(deps.fetchImpl, async () => {
        const { runSceneRunOnServer, serverRunState } = await import('./run-loop-server');
        const state = serverRunState(bundle as never)!;
        const run = await runSceneRunOnServer(bundle as never, state, {
          ...deps,
          savedScenes: () => ({ stamp: 10, scenes: saved, removedSceneAt: { s2: 5 } }),
        } as never);
        assert.deepEqual(run?.outcomes, { s1: 'landed', s2: outcome }, `saved at ${savedAt}`);
        assert.equal(stills(queued).length, outcome === 'landed' ? 2 : 1);
      });
    }
  });

  /**
   * Both Shots rendered; the Window deleted on the page while its take renders (`heard`: the
   * deletion reached the server before the take landed). `again`: saved again since, by hand.
   */
  async function deletedWhileRendering(options: { heard: boolean; again?: boolean }) {
    const { bundle, deps, queued, patches, started } = await harness();
    const { deleteScenePatch, serverScenePatch } = await import('./scenes');
    type Tool = import('./scenes').SceneToolCache;
    let page: Tool = { scenes: started, activeSceneId: 's1' };
    let applied = 0;
    const catchUp = (tool: Tool) => {
      for (const patch of patches.slice(applied)) {
        if (!patch.scene) continue;
        const next = serverScenePatch(tool, tool.scenes ?? [], patch.scene, patch.sceneBase);
        tool = { ...tool, scenes: next.scenes, ...(next.working ?? {}) };
      }
      return tool;
    };
    let atDeletion: Tool | null = null;
    let deletedAt = 0;
    const run = await withFetch(deps.fetchImpl, async () => {
      const { runSceneRunOnServer, serverRunState } = await import('./run-loop-server');
      const state = serverRunState(bundle as never)!;
      return runSceneRunOnServer(bundle as never, state, {
        ...deps,
        savedScenes: () =>
          options.heard && atDeletion
            ? { stamp: 11, scenes: page.scenes, removedSceneAt: page.removedSceneAt }
            : { stamp: 10, scenes: started, removedSceneAt: {} },
        jobStatus: async (promptId: string) => {
          // The Window's still is the second one queued.
          if (!atDeletion && stills(queued).length === 2) {
            page = catchUp(page);
            applied = patches.length;
            atDeletion = page;
            deletedAt = Date.now() - 1;
            const window = page.scenes!.find(entry => entry.id === 's2')!;
            page = { ...page, ...deleteScenePatch(page, 's2', deletedAt) };
            deletedAt = page.removedSceneAt!.s2!;
            if (options.again) {
              const back = { ...window, name: 'Back', updatedAt: deletedAt + 1 };
              page = { ...page, scenes: [...page.scenes!, back] };
            }
            // The take lands later than the deletion, by the clock.
            await new Promise(resolve => setTimeout(resolve, 5));
          }
          return jobDone(promptId);
        },
      } as never);
    });
    assert.ok(atDeletion, 'deleted while it rendered');
    const late = patches.slice(applied);
    return { run, late, page: catchUp(page), other: catchUp(atDeletion), deletedAt };
  }

  it('a Shot deleted while its take renders stays gone; the run’s other Shot has its take', async () => {
    const { withMergedSettingsRecords } = await import('../storage/tool-record-merge');
    const { runSceneFromSaved } = await import('./scenes');
    for (const heard of [false, true]) {
      const { run, late, page, other, deletedAt } = await deletedWhileRendering({ heard });
      const say = heard ? 'the server knew' : 'the server had not heard yet';
      assert.equal(run?.state, 'done', say);
      const sent = late.find(patch => patch.scene?.id === 's2')?.scene;
      // Not heard yet: the run's late copy is newer than the deletion, and the page refuses it.
      assert.equal(Boolean(sent && sent.updatedAt > deletedAt), !heard, say);
      assert.ok(
        late.some(patch => (patch as { takes?: unknown[] }).takes?.length),
        `${say}: its picture still goes to the Gallery`
      );
      assert.deepEqual(page.scenes?.map(entry => entry.id), ['s1'], say);
      assert.equal(page.scenes![0]!.takes.length, 1, `${say}: the Kitchen has its take`);
      const server = withMergedSettingsRecords(
        { tools: { scene: page } },
        { tools: { scene: { scenes: [scene('s1', 'Kitchen', ''), scene('s2', 'Window', '')] } } }
      ).tools.scene;
      assert.deepEqual(server.scenes?.map(entry => entry.id), ['s1'], say);
      const next = runSceneFromSaved(scene('s2', 'Window', ''), server, []);
      assert.equal(next.scene, null, `${say}: the next run skips it`);
      // Another browser that hasn't heard of the deletion doesn't bring it back either.
      if (heard) {
        const merged = withMergedSettingsRecords(
          { tools: { scene: other } },
          { tools: { scene: server } }
        ).tools.scene;
        assert.deepEqual(merged.scenes?.map(entry => entry.id), ['s1'], 'another browser');
      }
    }
  });

  it('a Shot deleted while its take renders, then saved again by hand, gets its take', async () => {
    for (const heard of [false, true]) {
      const { page } = await deletedWhileRendering({ heard, again: true });
      const back = page.scenes?.find(entry => entry.id === 's2');
      assert.equal(back?.name, 'Back', `heard: ${heard}`);
      assert.equal(back?.takes.length, 1, `heard: ${heard}`);
    }
  });

  it('no saved copy since Start (none, or older than the bundle): the run’s own copy, as before', async () => {
    const { bundle, deps, queued } = await harness(tool => {
      tool.run.items = [{ sceneId: 's1', include: true }];
    });
    await withFetch(deps.fetchImpl, async () => {
      const { runSceneRunOnServer, serverRunState } = await import('./run-loop-server');
      const state = serverRunState(bundle as never)!;
      const run = await runSceneRunOnServer(bundle as never, state, {
        ...deps,
        savedScenes: () => null,
      } as never);
      assert.equal(run?.state, 'done');
      assert.match(stills(queued)[0] ?? '', /risotto/);
      assert.equal(run?.versionWaiting, undefined);
    });
  });

  it('an edit saved while its first take rendered: the redo renders it; the first take is marked', async () => {
    const { bundle, deps, queued, patches, started } = await harness(tool => {
      tool.run.items = [{ sceneId: 's1', include: true }];
      tool.run.auto = { keep: true, redo: 1, animate: false };
    });
    const { upsertScene } = await import('./scenes');
    const { staleGroups } = await import('./take-made-from');
    let saved = started;
    let stamp = 10;
    let checked = 0;
    let edited = false;
    await withFetch(deps.fetchImpl, async () => {
      const { runSceneRunOnServer, serverRunState } = await import('./run-loop-server');
      const state = serverRunState(bundle as never)!;
      const run = await runSceneRunOnServer(bundle as never, state, {
        ...deps,
        savedScenes: () => ({ stamp, scenes: saved, removedSceneAt: {} }),
        // The page, behind the run (it hasn't taken in the take queued yet): the beat edited.
        jobStatus: async (promptId: string) => {
          if (!edited) {
            edited = true;
            const page = await pageWith(started, patches);
            const kitchen = page.find(entry => entry.id === 's1')!;
            saved = upsertScene(page, {
              ...kitchen,
              slot: { ...kitchen.slot, sceneHints: 'tasting the risotto, too much salt' },
            });
            stamp += 1;
          }
          return jobDone(promptId);
        },
        // The first take misses: rendered again.
        checkTake: async () => {
          checked += 1;
          return checked === 1
            ? { outfitChecked: true, outfitMiss: 'a red dress', face: 0.7 }
            : { outfitChecked: true, face: 0.8 };
        },
      } as never);
      assert.equal(run?.state, 'done');
      const [first, second] = stills(queued);
      assert.doesNotMatch(first ?? '', /too much salt/, 'the first take: the shot as it started');
      assert.match(second ?? '', /too much salt/, 'the redo: the shot as saved');
      const kitchen = state.sceneTool.scenes!.find(entry => entry.id === 's1')!;
      assert.equal(kitchen.slot.sceneHints, 'tasting the risotto, too much salt');
      const [take1, take2] = kitchen.takes;
      assert.deepEqual(staleGroups(take1, kitchen), ['beat'], 'made before the beat changed');
      assert.deepEqual(staleGroups(take2, kitchen), []);
      assert.equal(kitchen.keptTakeId, take2!.id);
      // The page agrees, with no chooser.
      const page = (await pageWith(saved, patches)).find(entry => entry.id === 's1')!;
      assert.equal(page.pendingEdit, undefined);
      assert.equal(page.slot.sceneHints, 'tasting the risotto, too much salt');
      assert.deepEqual(staleGroups(page.takes.find(take => take.id === take1!.id), page), ['beat']);
    });
  });

  for (const keeper of ['hand', 'unknown'] as const) {
    it(`a take you kept (${keeper === 'hand' ? 'by hand' : 'keeper not recorded'}) while it rendered, with a clip: no other clip made`, async () => {
      const { bundle, deps, patches, started } = await harness(tool => {
        tool.run.items = [{ sceneId: 's1', include: true }];
        tool.run.auto = { keep: true, redo: 0, animate: true };
        Object.assign(tool.scenes[0]!, {
          takes: [{ id: 'u1', promptId: 'u1', imageUrl: '/u1.png', at: 1, clipUrl: '/u1.mp4' }],
        });
      });
      const { keepSceneTake, upsertScene } = await import('./scenes');
      let saved = started;
      let stamp = 10;
      let kept = false;
      const animated: string[] = [];
      await withFetch(deps.fetchImpl, async () => {
        const { runSceneRunOnServer, serverRunState } = await import('./run-loop-server');
        const state = serverRunState(bundle as never)!;
        const run = await runSceneRunOnServer(bundle as never, state, {
          ...deps,
          savedScenes: () => ({ stamp, scenes: saved, removedSceneAt: {} }),
          jobStatus: async (promptId: string) => {
            if (!kept && !promptId.startsWith('clip-')) {
              kept = true;
              const page = await pageWith(started, patches);
              const kitchen = page.find(entry => entry.id === 's1')!;
              const yours =
                keeper === 'hand'
                  ? keepSceneTake(kitchen, 'u1', 5, 'hand')
                  : { ...kitchen, keptTakeId: 'u1' };
              saved = upsertScene(page, yours);
              stamp += 1;
            }
            return jobDone(promptId);
          },
          animate: async ({ sceneId }: { sceneId: string }) => {
            animated.push(sceneId);
            return { promptId: `clip-${animated.length}`, endPoseNote: '' };
          },
          hearClip: async () => ({ wrong: false }),
          clipDrift: async () => ({ drifted: false, reasons: [] }),
        } as never);
        assert.equal(run?.state, 'done');
        assert.deepEqual(animated, [], 'your kept take has a clip: none made');
        const kitchen = state.sceneTool.scenes!.find(entry => entry.id === 's1')!;
        assert.equal(kitchen.keptTakeId, 'u1', 'your take stays kept');
        assert.equal(
          kitchen.keptBy?.by,
          keeper === 'hand' ? 'hand' : undefined,
          'its keeper as you left it'
        );
        assert.ok(
          run?.log.some(entry => entry.detail === 'Kitchen: your kept take 1 has a clip — no other made')
        );
        // The page: your take kept, the run's take beside it.
        const page = (await pageWith(saved, patches)).find(entry => entry.id === 's1')!;
        assert.equal(page.keptTakeId, 'u1');
        assert.equal(page.takes.length, 2);
      });
    });
  }

  it('a take you kept after the run animated its own: that clip stays on its take, yours is animated, said', async () => {
    const { bundle, deps, patches, started } = await harness(tool => {
      tool.run.auto = { keep: true, redo: 0, animate: true };
      Object.assign(tool.scenes[0]!, {
        takes: [{ id: 'u2', promptId: 'u2', imageUrl: '/u2.png', at: 1 }],
      });
    });
    const { keepSceneTake, upsertScene } = await import('./scenes');
    let saved = started;
    let stamp = 10;
    let kept = false;
    const animated: string[] = [];
    await withFetch(deps.fetchImpl, async () => {
      const { runSceneRunOnServer, serverRunState } = await import('./run-loop-server');
      const state = serverRunState(bundle as never)!;
      const run = await runSceneRunOnServer(bundle as never, state, {
        ...deps,
        savedScenes: () => ({ stamp, scenes: saved, removedSceneAt: {} }),
        jobStatus: async (promptId: string) => {
          // While the Window renders, the page (caught up on the Kitchen, its clip landed) keeps
          // your earlier take there.
          if (!kept && promptId === 'job-2') {
            kept = true;
            const page = await pageWith(started, patches);
            const kitchen = page.find(entry => entry.id === 's1')!;
            assert.ok(kitchen.takes.some(take => take.clipUrl), 'the run’s clip is on the page');
            saved = upsertScene(page, keepSceneTake(kitchen, 'u2', 5, 'hand'));
            stamp += 1;
          }
          return jobDone(promptId);
        },
        animate: async ({ sceneId }: { sceneId: string }) => {
          animated.push(sceneId);
          return { promptId: `clip-${animated.length}`, endPoseNote: '' };
        },
        hearClip: async () => ({ wrong: false }),
        clipDrift: async () => ({ drifted: false, reasons: [] }),
      } as never);
      assert.equal(run?.state, 'done');
      assert.deepEqual(animated, ['s1', 's2', 's1'], 'the run’s Kitchen, the Window, then yours');
      const kitchen = state.sceneTool.scenes!.find(entry => entry.id === 's1')!;
      assert.equal(kitchen.keptTakeId, 'u2');
      const [yours, runs] = kitchen.takes;
      assert.match(yours!.clipUrl ?? '', /clip-3/, 'your kept take animated');
      assert.match(runs!.clipUrl ?? '', /clip-1/, 'the run’s take keeps its clip');
      assert.ok(
        run?.log.some(
          entry =>
            entry.event === 'animated' &&
            entry.detail === 'Kitchen: animated your kept take 1; the run’s take 2 keeps its clip'
        )
      );
      const page = (await pageWith(saved, patches)).find(entry => entry.id === 's1')!;
      assert.equal(page.keptTakeId, 'u2');
      assert.match(page.takes.find(take => take.id === 'u2')!.clipUrl ?? '', /clip-3/);
      assert.match(page.takes.find(take => take.id !== 'u2')!.clipUrl ?? '', /clip-1/);
    });
  });
});

describe('runSceneFromSaved (3b)', () => {
  const base = async () => {
    const { sceneRunBaseOf } = await import('./scenes');
    return sceneRunBaseOf;
  };

  it('a shot the run set the side of, then your line: the line yours, the side the run’s — caught up or not', async () => {
    const sceneRunBaseOf = await base();
    const { runSceneFromSaved, upsertScene } = await import('./scenes');
    const start: Scene = {
      ...scene('s1', 'Kitchen', 'two of them at the stove'),
      fromScript: { scriptId: 'sc', sceneId: 'k', shotId: 'a' },
    };
    // The run's copy: its first take landed with the side it set.
    const run: Scene = upsertScene([start], {
      ...start,
      slot: { ...start.slot, poseLead: 'left' } as Scene['slot'],
      takes: [{ id: 't1', promptId: 't1', imageUrl: '/t1.png', at: 2 }],
    })[0]!;
    const sent = [
      { base: sceneRunBaseOf(start) },
      { take: 't1', base: sceneRunBaseOf(run) },
    ];
    // Caught up: the page took in the take and the side, then you wrote a line.
    const caught: Scene = { ...run, slot: { ...run.slot, line: 'Pass the salt.' } };
    const read = runSceneFromSaved(run, { scenes: [caught] }, sent, 9);
    assert.equal(read.scene?.slot.line, 'Pass the salt.');
    assert.equal(read.scene?.slot.poseLead, 'left');
    // Behind: the page never saw the take or the side; your line all the same.
    const behind: Scene = { ...start, slot: { ...start.slot, line: 'Pass the salt.' } };
    const late = runSceneFromSaved(run, { scenes: [behind] }, sent, 9);
    assert.equal(late.scene?.slot.line, 'Pass the salt.');
    assert.equal(late.scene?.slot.poseLead, 'left', 'the run’s side stays');
    assert.deepEqual(late.scene?.takes.map(take => take.id), ['t1'], 'its take stays');
    // A side you swapped for its script scene stands.
    const swapped = runSceneFromSaved(
      run,
      { scenes: [caught], scriptSides: { 'sc|k': { lead: 'right', set: true } } },
      sent,
      9
    );
    assert.equal(swapped.scene?.slot.poseLead, 'right');
    // Nothing new: the run's copy, the same object.
    assert.equal(runSceneFromSaved(run, { scenes: [run] }, sent, 9).scene, run);
  });

  it('the page behind the run’s keep: the run’s keep stays; your keep since wins', async () => {
    const sceneRunBaseOf = await base();
    const { keepSceneTake, runSceneFromSaved } = await import('./scenes');
    const start: Scene = {
      ...scene('s1', 'Kitchen', 'at the stove'),
      takes: [{ id: 'u1', promptId: 'u1', imageUrl: '/u1.png', at: 1 }],
    };
    const landed: Scene = {
      ...start,
      takes: [...start.takes, { id: 't1', promptId: 't1', imageUrl: '/t1.png', at: 2 }],
    };
    const run = keepSceneTake(landed, 't1', 3, 'run');
    const sent = [
      { take: 'u1', base: sceneRunBaseOf(start) },
      { take: 't1', base: sceneRunBaseOf(run) },
    ];
    // The page hasn't taken in the take: as it was at Start — the run's keep stays.
    assert.equal(runSceneFromSaved(run, { scenes: [start] }, sent, 9).scene, run);
    // You kept your take meanwhile: yours.
    const yours = keepSceneTake(start, 'u1', 4, 'hand');
    const read = runSceneFromSaved(run, { scenes: [yours] }, sent, 9).scene!;
    assert.equal(read.keptTakeId, 'u1');
    assert.deepEqual(read.keptBy, { takeId: 'u1', by: 'hand' });
    assert.deepEqual(read.takes.map(take => take.id), ['u1', 't1']);
    // No copy sent that the page holds (it lost the take): the run's own.
    const lost = { ...yours, takes: [] };
    assert.equal(runSceneFromSaved(run, { scenes: [lost] }, [sent[1]!], 9).scene, run);
  });

  it('both changed the shot: the saved shot; a run state from before (no own): the saved Scene wins', async () => {
    const sceneRunBaseOf = await base();
    const { runSceneFromSaved, sceneWorkingBaseOf } = await import('./scenes');
    const start = scene('s1', 'Kitchen', 'at the stove');
    const run: Scene = { ...start, slot: { ...start.slot, sceneHints: 'the run’s beat' }, rev: 1 };
    const saved: Scene = { ...start, slot: { ...start.slot, sceneHints: 'your beat' }, rev: 1 };
    const read = runSceneFromSaved(run, { scenes: [saved] }, [{ base: sceneRunBaseOf(start) }], 9);
    assert.equal(read.scene?.slot.sceneHints, 'your beat');
    assert.equal(read.scene?.pendingEdit, undefined);
    const old = runSceneFromSaved(
      run,
      { scenes: [{ ...saved, name: 'Renamed' }] },
      [{ base: sceneWorkingBaseOf(run) }],
      9
    );
    assert.equal(old.scene?.slot.sceneHints, 'your beat');
    assert.equal(old.scene?.name, 'Renamed');
  });
});

describe('the saved Scenes reader (run-saved-scenes-server.ts)', () => {
  it('parsed once per write; none before the bundle; none with no settings', async () => {
    const { savedScenesReader } = await import('./run-saved-scenes-server');
    let stamp: number | null = 20;
    let reads = 0;
    const settings = {
      tools: {
        scene: {
          scenes: [scene('s1', 'Kitchen', 'at the stove')],
          removedSceneAt: { s2: 5, bad: 'x' },
          scriptSides: { 'sc|k': { lead: 'left', set: true } },
        },
      },
    };
    const reader = savedScenesReader('global', 'run-1', {
      stamp: () => stamp,
      since: () => 15,
      read: () => {
        reads += 1;
        return settings;
      },
    });
    const first = reader();
    assert.equal(first?.stamp, 20);
    assert.deepEqual(first?.scenes?.map(entry => entry.id), ['s1']);
    assert.deepEqual(first?.removedSceneAt, { s2: 5 });
    assert.equal(reader(), first, 'the same copy while the row is unchanged');
    assert.equal(reads, 1);
    stamp = 30;
    assert.notEqual(reader(), first);
    assert.equal(reads, 2);
    stamp = 10;
    assert.equal(reader(), null, 'written before the run’s bundle: not read');
    stamp = null;
    assert.equal(reader(), null, 'no settings');
    const empty = savedScenesReader('global', 'run-1', {
      stamp: () => 40,
      since: () => null,
      read: () => ({ tools: {} }),
    });
    assert.equal(empty(), null, 'no Scenes in it');
  });

  it('reads the scope’s settings cache and the bundle’s time from the server store', async () => {
    const { writeKv } = await import('../sqlite/kv');
    const { writeRunBundle } = await import('../sqlite/scene-run-bundles');
    const { savedScenesReader } = await import('./run-saved-scenes-server');
    writeRunBundle('user:a', 'run-9', { runId: 'run-9' }, Date.now() - 60_000);
    writeKv('user:a', 'settings-cache', {
      tools: { scene: { scenes: [scene('s1', 'Kitchen', 'at the stove')] } },
    });
    const read = savedScenesReader('user:a', 'run-9')();
    assert.deepEqual(read?.scenes?.map(entry => entry.id), ['s1']);
    assert.equal(savedScenesReader('user:b', 'run-9')(), null, 'another scope: nothing');
    writeRunBundle('user:a', 'run-9', { runId: 'run-9' }, Date.now() + 60_000);
    assert.equal(savedScenesReader('user:a', 'run-9')(), null, 'sent again (Resume): older now');
  });
});

describe('What it did while a run that re-reads goes on (3b)', () => {
  it('your kept take with no clip: "the run animates it next", no button; stopped: the button', async () => {
    const { runKeptByHandEntries } = await import('./scene-run');
    const animated: Scene = {
      ...scene('s1', 'Kitchen', 'at the stove'),
      takes: [
        { id: 'u5', promptId: 'u5', imageUrl: '/u5.png', at: 1 },
        { id: 't3', promptId: 't3', imageUrl: '/t3.png', at: 2, clipUrl: '/t3.mp4' },
      ],
      keptTakeId: 'u5',
    };
    const running = { keptByHand: { s1: 't3' }, readsSaved: true as const, state: 'running' as const };
    assert.deepEqual(runKeptByHandEntries(running, [animated]), [
      {
        sceneId: 's1',
        sceneName: 'Kitchen',
        line: 'Kitchen: animated take 2; the run animates your kept take 1 next.',
      },
    ]);
    const stopped = { ...running, state: 'done' as const };
    assert.equal(runKeptByHandEntries(stopped, [animated])[0]!.needsClip?.take, 1);
    const older = { keptByHand: { s1: 't3' }, state: 'running' as const };
    assert.equal(runKeptByHandEntries(older, [animated])[0]!.needsClip?.take, 1);
  });

  it('versionWaiting and readsSaved survive the run record’s normaliser; bad entries dropped', async () => {
    const { normalizeSceneRun } = await import('./scene-run');
    const run = normalizeSceneRun({
      id: 'r',
      castId: CAST,
      items: [],
      log: [],
      versionWaiting: { s1: 5, s2: 'x' },
      readsSaved: true,
    });
    assert.deepEqual(run?.versionWaiting, { s1: 5 });
    assert.equal(run?.readsSaved, true);
    const old = normalizeSceneRun({ id: 'r', castId: CAST, items: [], log: [] });
    assert.equal(old?.versionWaiting, undefined);
    assert.equal(old?.readsSaved, undefined);
  });

  it('a run state saved before 3b (no clips made recorded) reads back with none', async () => {
    const { serverRunState } = await import('./run-loop-server');
    const restored = serverRunState({ page: null } as never, {
      sceneTool: { run: { id: 'r' } },
      patches: [],
      animated: { s1: 't1', s2: 5 },
    });
    assert.deepEqual(restored?.animated, { s1: 't1' });
    const older = serverRunState({ page: null } as never, { sceneTool: { run: { id: 'r' } }, patches: [] });
    assert.equal(older?.animated, undefined);
  });
});

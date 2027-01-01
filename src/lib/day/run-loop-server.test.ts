/**
 * A Scene run rendered by the server (run-loop-server.ts): an episode run over two Scenes, a
 * take that fails its checks tried again and the best kept; and a run picked up again after the
 * server stopped mid-take waits for that take — never a second.
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, before, describe, it, mock } from 'node:test';
import sharp from 'sharp';
import { serverOwnOrigin } from '../server/own-origin';

mock.module('server-only', { defaultExport: {}, namedExports: {} });
const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'castcut-run-loop-'));
process.env.CASTCUT_INPUT_STORE_DIR = path.join(scratch, 'comfy-inputs');
process.env.PROMPT_DATA_DIR = scratch;
process.env.LLM_API_BASE_URL = 'http://127.0.0.1:9/v1';

const COMFY = 'http://127.0.0.1:8188';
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

const scene = (id: string, name: string, sceneHints: string) => ({
  id,
  castId: CAST,
  name,
  slot: { id: 'evening', label: 'Evening', location: 'small kitchen', sceneHints },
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
      auto: { keep: true, redo: 1, animate: false },
    },
  };
}

async function harness(edit: (tool: ReturnType<typeof sceneTool>) => void = () => undefined) {
  const { DEFAULT_SHARED_SETTINGS, normalizeSharedSettingsInPlace } = await import(
    '../settings/cache'
  );
  const { loadComfyUiSettings } = await import('../comfyui/settings');
  const { loadQueueParamsSettings } = await import('../queue/params-settings');
  const shared = { ...DEFAULT_SHARED_SETTINGS, activeCharacterId: CAST };
  normalizeSharedSettingsInPlace(shared);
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
    page: {
      sceneTool: (() => {
        const tool = sceneTool();
        edit(tool);
        return tool;
      })(),
      gallery: [],
      leanChrome: false,
      locations: [],
      poseLibrary: [],
    },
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
  const patches: unknown[] = [];
  let saved: unknown = null;
  const deps = {
    comfyUrl: COMFY,
    appOrigin: 'http://app',
    inventory: null,
    catalog: [],
    stillHeld: () => null,
    dressPlateStore: { all: () => [], find: () => null, save: () => undefined },
    fetchImpl,
    sleep: async () => undefined,
    status: async (promptId: string) => ({
      promptId,
      status: 'completed' as const,
      comfyUrl: COMFY,
      images: [{ filename: `${promptId}.png`, subfolder: '', type: 'output' }],
    }),
    queue: async (_body: unknown, prompt: string) => {
      queued.push(prompt);
      return { ok: true, promptId: `job-${queued.length}` } as never;
    },
    jobStatus: async (promptId: string) => ({
      promptId,
      status: 'completed' as const,
      comfyUrl: COMFY,
      images: [{ filename: `${promptId}.png`, subfolder: '', type: 'output' }],
    }),
    saveState: (state: unknown) => {
      saved = JSON.parse(JSON.stringify(state));
    },
    appendPatch: (patch: unknown) => patches.push(JSON.parse(JSON.stringify(patch))),
  };
  return { bundle, deps, queued, patches, saved: () => saved };
}

describe('a Scene run on the server (Phase 3, step 8)', () => {
  after(() => fs.rmSync(scratch, { recursive: true, force: true }));

  it('two Scenes: a take that fails its checks tried again, the best kept, the page patched', async () => {
    const original = globalThis.fetch;
    const { bundle, deps, queued, patches } = await harness();
    globalThis.fetch = deps.fetchImpl;
    try {
      const { runSceneRunOnServer, serverRunState } = await import('./run-loop-server');
      const state = serverRunState(bundle as never)!;
      let checked = 0;
      const run = await runSceneRunOnServer(bundle as never, state, {
        ...deps,
        // The first take of the first Scene misses its outfit; every other take passes.
        checkTake: async () => {
          checked += 1;
          return checked === 1
            ? { outfitChecked: true, outfitMiss: 'a red dress', face: 0.7 }
            : { outfitChecked: true, face: 0.8 };
        },
      } as never);
      assert.equal(run?.state, 'done');
      assert.deepEqual(run?.outcomes, { s1: 'landed', s2: 'landed' });
      assert.equal(run?.attempts?.s1, 2, 'the Kitchen tried again once');
      const stills = queued.filter(prompt => !/outfit try-on/i.test(prompt));
      assert.equal(stills.length, 3, 'three stills: Kitchen twice, Window once');
      const scenes = state.sceneTool.scenes!;
      const kitchen = scenes.find(entry => entry.id === 's1')!;
      assert.equal(kitchen.takes.length, 2);
      assert.ok(kitchen.keptTakeId, 'a take kept');
      assert.notEqual(
        kitchen.keptTakeId,
        kitchen.takes[0]!.id,
        'the passing take kept, not the one that missed'
      );
      assert.ok(scenes.find(entry => entry.id === 's2')?.keptTakeId);
      assert.equal(run?.flagged, undefined, 'both kept takes passed');
      // The page hears of every take, with its checks, and of the run as it went.
      const takes = patches.flatMap(patch => (patch as { takes?: unknown[] }).takes ?? []);
      assert.equal(takes.length, 3);
      assert.ok(takes.every(take => (take as { playChecks?: unknown }).playChecks));
      assert.equal((patches.at(-1) as { run: { state: string } }).run.state, 'done');
    } finally {
      globalThis.fetch = original;
    }
  });

  it('the review-set harness (#111): every filed take recorded once, as filed; a failing log never stops the run', async () => {
    const original = globalThis.fetch;
    const { bundle, deps, patches } = await harness();
    globalThis.fetch = deps.fetchImpl;
    try {
      const { runSceneRunOnServer, serverRunState } = await import('./run-loop-server');
      const state = serverRunState(bundle as never)!;
      const recorded: Array<{ take: { promptId: string; playChecks?: unknown }; sceneId: string; scene?: string; second: boolean }> = [];
      let checked = 0;
      const run = await runSceneRunOnServer(bundle as never, state, {
        ...deps,
        checkTake: async () => {
          checked += 1;
          return checked === 1
            ? { outfitChecked: true, outfitMiss: 'a red dress', face: 0.7 }
            : { outfitChecked: true, face: 0.8 };
        },
        recordReviewTake: (input: (typeof recorded)[number]) => recorded.push(input),
      } as never);
      assert.equal(run?.state, 'done');
      const filed = patches.flatMap(
        patch => (patch as { takes?: Array<{ promptId: string; playChecks?: unknown }> }).takes ?? []
      );
      assert.deepEqual(
        recorded.map(entry => entry.take.promptId),
        filed.map(take => take.promptId),
        'one line per take, in the order filed'
      );
      assert.deepEqual(
        recorded.map(entry => [entry.sceneId, entry.scene, entry.second]),
        // The Kitchen's redo comes after the Window's first take.
        [
          ['s1', 'Kitchen', false],
          ['s2', 'Window', false],
          ['s1', 'Kitchen', false],
        ]
      );
      assert.deepEqual(recorded[0]!.take.playChecks, filed[0]!.playChecks);
      // A harness that throws never stops the run.
      const again = await harness();
      const rerun = await runSceneRunOnServer(again.bundle as never, serverRunState(again.bundle as never)!, {
        ...again.deps,
        checkTake: async () => ({ outfitChecked: true, face: 0.8 }),
        recordReviewTake: () => {
          throw new Error('disk full');
        },
      } as never);
      assert.equal(rerun?.state, 'done');
    } finally {
      globalThis.fetch = original;
    }
  });

  it('the first shot of a scene with only an earlier Short’s to compare with: What it did says so, once', async () => {
    const { ROOM_NOT_COMPARED, roomReferenceOf } = await import('./room-reference');
    const original = globalThis.fetch;
    const link = (shotId: string) => ({ scriptId: 'sc', sceneId: 'int-scene', shotId });
    const { bundle, deps } = await harness(tool => {
      const scenes = tool.scenes as unknown as Array<Record<string, unknown>>;
      for (const scene of scenes) scene.fromScript = link(`shot-${String(scene.id)}`);
      scenes.unshift({
        ...structuredClone(scenes[0]!),
        id: 'earlier',
        name: 'Earlier',
        fromScript: link('int-scene-card'),
        takes: [{ id: 'e1', promptId: 'e1', imageUrl: '/earlier.png', at: 1 }],
        keptTakeId: 'e1',
      });
      tool.run.auto = { keep: true, redo: 1, animate: false };
    });
    globalThis.fetch = deps.fetchImpl;
    try {
      const { runSceneRunOnServer, serverRunState } = await import('./run-loop-server');
      const state = serverRunState(bundle as never)!;
      const compared: Array<[string, unknown]> = [];
      let checked = 0;
      const run = await runSceneRunOnServer(bundle as never, state, {
        ...deps,
        roomToCompare: (now: typeof state, sceneId: string) => {
          const found = roomReferenceOf(now.sceneTool, sceneId);
          compared.push([sceneId, found]);
          return found;
        },
        // Each shot's first take misses and is made again.
        checkTake: async () =>
          (checked += 1) <= 2
            ? { outfitChecked: true, outfitMiss: 'a red dress', face: 0.7 }
            : { outfitChecked: true, face: 0.8 },
      } as never);
      assert.equal(run?.state, 'done');
      const said = run!.log.filter(line => line.detail?.endsWith(ROOM_NOT_COMPARED));
      // Each once, though looked at twice; the second's redo is held against the first, kept by then.
      const kept = state.sceneTool.scenes!.find(scene => scene.id === 's1')!;
      const url = kept.takes.find(take => take.id === kept.keptTakeId)!.imageUrl;
      assert.deepEqual(compared, [
        ['s1', 'none'],
        ['s2', 'none'],
        ['s1', 'none'],
        ['s2', { url }],
      ]);
      assert.deepEqual(
        said.map(line => line.sceneId),
        ['s1', 's2']
      );
      assert.ok(!JSON.stringify(compared).includes('earlier.png'));
    } finally {
      globalThis.fetch = original;
    }
  });

  it('OpenRouter picked (B7): What it did says the checks used the server’s LLM, once; no key kept', async () => {
    const KEY = 'sk-or-never-kept-1234';
    const original = globalThis.fetch;
    const { bundle, deps, patches, saved } = await harness();
    // As a hand-made bundle might: the page never sends a key (sharedWithoutSecrets).
    Object.assign(bundle.queue.shared, { sessionLlmProvider: 'openrouter', sessionLlmApiKey: KEY });
    globalThis.fetch = deps.fetchImpl;
    try {
      const { runSceneRunOnServer, serverRunState } = await import('./run-loop-server');
      const state = serverRunState(bundle as never)!;
      const run = await runSceneRunOnServer(bundle as never, state, {
        ...deps,
        checkTake: async () => ({ outfitChecked: true, face: 0.8 }),
      } as never);
      assert.equal(run?.state, 'done');
      const note = "Checks used the server's LLM, not OpenRouter.";
      assert.deepEqual(
        (run?.planNotes ?? []).filter(line => line === note),
        [note],
        'said once'
      );
      const written = JSON.stringify([saved(), patches]);
      assert.ok(written.includes(note));
      assert.ok(!written.includes(KEY), 'no key in the run record or its patches');
      assert.ok(!/llmApiKey|sessionLlmApiKey/.test(JSON.stringify(run)), 'no key field on the run');
    } finally {
      globalThis.fetch = original;
    }
  });

  it('what the queue changed: on the run’s "queued" line and on the take the page files (#317)', async () => {
    const note =
      'Image 4 still guided the picture, but the prompt can’t refer to it: the edit model here reads 3 pictures.';
    const original = globalThis.fetch;
    const { bundle, deps, queued, patches } = await harness();
    globalThis.fetch = deps.fetchImpl;
    try {
      const { runSceneRunOnServer, serverRunState } = await import('./run-loop-server');
      const state = serverRunState(bundle as never)!;
      const run = await runSceneRunOnServer(bundle as never, state, {
        ...deps,
        queue: async (_body: unknown, prompt: string) => {
          queued.push(prompt);
          return { ok: true, promptId: `job-${queued.length}`, queueNotes: [note] } as never;
        },
        checkTake: async () => ({ outfitChecked: true, face: 0.8 }),
      } as never);
      const queuedLines = (run?.log ?? []).filter(entry => entry.event === 'queued');
      assert.ok(queuedLines.length > 0);
      assert.ok(queuedLines.every(entry => String(entry.detail).endsWith(` — ${note}`)));
      const takes = patches.flatMap(patch => (patch as { takes?: unknown[] }).takes ?? []);
      assert.ok(takes.length > 0);
      assert.ok(
        takes.every(take => JSON.stringify((take as { queueNotes?: unknown }).queueNotes) === JSON.stringify([note]))
      );
    } finally {
      globalThis.fetch = original;
    }
  });

  it('B5: a mapped workflow that isn’t there: the takes still render, say so, and What it did counts them', async () => {
    const original = globalThis.fetch;
    const GONE = '5f0c9e2a-7b1d-4c3e-9a8f-2d6b1e4c7a90';
    const { bundle, deps, queued, patches } = await harness();
    // Frozen at Start from the page's Recently deleted (run-bundle-client.ts).
    Object.assign(bundle.queue, { deletedWorkflowNames: { [GONE]: 'Old portrait' } });
    Object.assign(bundle.queue.shared, {
      useSystemWorkflows: false,
      // The run's stills go out on the edit model (the Cast's plate), its own model besides.
      modelWorkflowMap: {
        [bundle.queue.shared.model as string]: GONE,
        'qwen-image-edit-2511': GONE,
      },
    });
    globalThis.fetch = deps.fetchImpl;
    try {
      const { runSceneRunOnServer, serverRunState } = await import('./run-loop-server');
      const { workflowNotFoundNote } = await import('../comfyui/workflow-not-found');
      const missing: Array<string | undefined> = [];
      const state = serverRunState(bundle as never)!;
      const run = await runSceneRunOnServer(bundle as never, state, {
        ...deps,
        // As the server's queue answers (client.ts): the runtime's missing workflow, as a note.
        queue: async (
          body: { comfy?: { workflowNotFound?: string; workflowNotFoundName?: string } },
          prompt: string
        ) => {
          queued.push(prompt);
          missing.push(body.comfy?.workflowNotFound);
          return {
            ok: true,
            promptId: `job-${queued.length}`,
            ...(body.comfy?.workflowNotFound
              ? { queueNotes: [workflowNotFoundNote(body.comfy.workflowNotFoundName)] }
              : {}),
          } as never;
        },
        checkTake: async () => ({ outfitChecked: true, face: 0.8 }),
      } as never);
      assert.ok(missing.length > 0);
      assert.ok(missing.every(name => name === GONE), JSON.stringify(missing));
      const takes = patches.flatMap(patch => (patch as { takes?: unknown[] }).takes ?? []);
      assert.ok(
        takes.some(take =>
          ((take as { queueNotes?: string[] }).queueNotes ?? []).includes(
            'Your workflow “Old portrait” was deleted, so the system workflow was used. You can restore it from Recently deleted.'
          )
        )
      );
      const counted = (run?.planNotes ?? []).filter(line => line.startsWith('Your workflow'));
      assert.deepEqual(counted, [
        `Your workflow “Old portrait” was deleted, so the system workflow was used for ${queued.length} takes.`,
      ]);
      assert.equal(run?.state, 'done', 'not a failure');
      // The id (a UUID) is shown nowhere: not on a take, in What it did or in the log.
      const shown = JSON.stringify({ takes, notes: run?.planNotes, log: run?.log });
      assert.ok(!shown.includes(GONE));
    } finally {
      globalThis.fetch = original;
    }
  });

  it('Scene revisions, step 4: each Scene sent with the shot the page had of it; a line edited meanwhile is kept', async () => {
    const original = globalThis.fetch;
    const { bundle, deps, patches } = await harness();
    globalThis.fetch = deps.fetchImpl;
    try {
      const { runSceneRunOnServer, serverRunState } = await import('./run-loop-server');
      const { sceneShotFingerprint, sceneRunBaseOf, serverScenePatch } = await import('./scenes');
      type Scene = import('./scenes').SavedScene;
      const started = bundle.page.sceneTool.scenes as unknown as Scene[];
      const state = serverRunState(bundle as never)!;
      const run = await runSceneRunOnServer(bundle as never, state, {
        ...deps,
        checkTake: async () => ({ outfitChecked: true, face: 0.8 }),
      } as never);
      assert.equal(run?.state, 'done');
      const sent = patches.filter(patch => (patch as { scene?: unknown }).scene) as Array<{
        scene: Scene;
        sceneBase?: { sceneId: string; rev: number; shot: string; own?: Record<string, string> };
      }>;
      assert.ok(sent.length >= 2);
      // Each Scene's first: the shot the run was put in with; after that, the shot sent before.
      const last = new Map<string, Scene>();
      for (const patch of sent) {
        const before = last.get(patch.scene.id) ?? started.find(s => s.id === patch.scene.id)!;
        assert.deepEqual(patch.sceneBase, sceneRunBaseOf(before), patch.scene.id);
        last.set(patch.scene.id, patch.scene);
      }
      // A take landing is no edit: the run's Scenes hold their takes, their shots as they were.
      for (const scene of state.sceneTool.scenes ?? []) {
        const before = started.find(s => s.id === scene.id)!;
        assert.ok(scene.takes.length > 0);
        assert.equal(sceneShotFingerprint(scene), sceneShotFingerprint(before), scene.id);
      }
      // The page: the Window's line written on Script while the run rendered, and renamed (the
      // user's rule, 2026-12-07: a name changed during a run is theirs too), the Kitchen open.
      const window = started.find(s => s.id === 's2')!;
      const edited: Scene = {
        ...window,
        name: 'Window seat',
        slot: { ...window.slot, line: 'Tea, at last.' },
        rev: 1,
        updatedAt: 5,
      };
      let scenes: Scene[] = started.map(s => (s.id === 's2' ? edited : s));
      const cache = { ...(bundle.page.sceneTool as object) } as never;
      for (const patch of sent) {
        scenes = serverScenePatch(cache, scenes, patch.scene, patch.sceneBase).scenes;
      }
      const after = scenes.find(s => s.id === 's2')!;
      assert.equal(after.slot.line, 'Tea, at last.', 'the line edited meanwhile is kept');
      assert.equal(after.name, 'Window seat', 'and the name');
      assert.ok(after.keptTakeId, 'the run’s take landed on it');
      assert.equal(after.pendingEdit, undefined, 'no clash: the run never changed its shot');
      // Before step 4 (no base on the patch): the run's copy wrote over it.
      let old: Scene[] = started.map(s => (s.id === 's2' ? edited : s));
      for (const patch of sent) old = serverScenePatch(cache, old, patch.scene, undefined).scenes;
      assert.equal(old.find(s => s.id === 's2')!.slot.line, undefined);
      assert.equal(old.find(s => s.id === 's2')!.name, window.name);
    } finally {
      globalThis.fetch = original;
    }
  });

  it('a Preview run: each Scene once on the quick engine, unchecked, marked preview, nothing kept', async () => {
    const original = globalThis.fetch;
    const { bundle, deps, queued, patches } = await harness(tool => {
      Object.assign(tool.run, { tier: 'preview', auto: { keep: false, redo: 0, animate: false } });
    });
    const bodies: string[] = [];
    globalThis.fetch = deps.fetchImpl;
    try {
      const { runSceneRunOnServer, serverRunState } = await import('./run-loop-server');
      const { PREVIEW_ENGINE } = await import('./run-tier');
      const state = serverRunState(bundle as never)!;
      let checked = 0;
      const run = await runSceneRunOnServer(bundle as never, state, {
        ...deps,
        queue: async (body: unknown, prompt: string) => {
          bodies.push(JSON.stringify(body));
          return deps.queue(body, prompt);
        },
        checkTake: async () => {
          checked += 1;
          return { outfitChecked: true, face: 0.8 };
        },
      } as never);
      assert.equal(run?.state, 'done');
      assert.deepEqual(run?.outcomes, { s1: 'landed', s2: 'landed' });
      assert.equal(checked, 0, 'a preview is not checked');
      const stills = queued.filter(prompt => !/outfit try-on/i.test(prompt));
      assert.equal(stills.length, 2, 'one take a Scene');
      for (const entry of state.sceneTool.scenes!) {
        assert.equal(entry.keptTakeId, undefined, `${entry.name}: nothing kept`);
        assert.deepEqual(
          entry.takes.map(take => take.tier),
          ['preview']
        );
      }
      const takes = patches.flatMap(
        patch => (patch as { takes?: { model?: string }[] }).takes ?? []
      );
      assert.deepEqual(
        takes.map(take => take.model),
        [PREVIEW_ENGINE, PREVIEW_ENGINE]
      );
      // The page's Scenes carry the mark too (the patch sends the Scene whole).
      const lastScenes = patches
        .map(patch => (patch as { scene?: { id: string; takes: { tier?: string }[] } }).scene)
        .filter(Boolean);
      assert.ok(lastScenes.some(scene => scene!.takes.some(take => take.tier === 'preview')));
      // Rendered on 2.1 Turbo: it queues on Rapid AIO's graph, which the runtime turns into 2.1's
      // eight-step Turbo pass (runtime-for-model.ts).
      assert.equal(bodies.length, 2);
      for (const body of bodies) {
        assert.match(body, /"qwenRenderer":"qwen-image-2\.1"/);
        assert.match(body, /"qwenImage21EightStep":"turbo"/);
      }
    } finally {
      globalThis.fetch = original;
    }
  });

  it('the adult check on a Suggestive take: withheld, off its Scene, redone once with the coverage line', async () => {
    const original = globalThis.fetch;
    const { bundle, deps, queued, patches } = await harness(tool => {
      for (const entry of tool.scenes) (entry as { dayMood: string }).dayMood = 'suggestive';
      tool.dayMood = 'suggestive';
      Object.assign(tool.run, { items: [{ sceneId: 's1', include: true }] });
    });
    // What the queue changed in each still's graph (#317): filed with the withheld take too.
    const capNote = 'Image 4 was left out: the edit model here reads 3 pictures.';
    globalThis.fetch = deps.fetchImpl;
    try {
      const { runSceneRunOnServer, serverRunState } = await import('./run-loop-server');
      const state = serverRunState(bundle as never)!;
      const asked: Array<{ clothed: boolean; coveredTake: boolean }> = [];
      const run = await runSceneRunOnServer(bundle as never, state, {
        ...deps,
        queue: async (_body: unknown, prompt: string) => {
          queued.push(prompt);
          return { ok: true, promptId: `job-${queued.length}`, queueNotes: [capNote] } as never;
        },
        checkTake: async () => ({ face: 0.8 }),
        // The first take shows bare skin; the covered one passes.
        adultGate: async (input: { clothed: boolean; coveredTake: boolean }) => {
          asked.push({ clothed: input.clothed, coveredTake: input.coveredTake });
          return asked.length === 1
            ? { verdict: 'requeue', reason: 'bare chest', cause: 'bare' }
            : { verdict: 'pass', reason: 'clearly adult (95%)' };
        },
      } as never);
      assert.equal(run?.state, 'done');
      assert.deepEqual(asked, [
        { clothed: true, coveredTake: false },
        { clothed: true, coveredTake: true },
      ]);
      const stills = queued.filter(prompt => !/outfit try-on/i.test(prompt));
      assert.equal(stills.length, 2, 'rendered again once');
      assert.match(stills[1]!, /cover/i, 'the redo says the coverage line');
      const kitchen = state.sceneTool.scenes!.find(entry => entry.id === 's1')!;
      assert.equal(kitchen.takes.length, 1, 'the withheld take is off the Scene');
      assert.equal(kitchen.keptTakeId, kitchen.takes[0]!.id);
      const takes = patches.flatMap(
        patch => (patch as { takes?: { adultCheck?: { state: string; covered?: boolean } }[] }).takes ?? []
      );
      assert.deepEqual(
        takes.map(take => [take.adultCheck?.state, take.adultCheck?.covered ?? false]),
        [
          ['withheld', false],
          ['passed', true],
        ]
      );
      // #326: the withheld take is filed (hidden) with its prompt and model, as the kept one is.
      const [withheldTake, keptTake] = takes as Array<{ prompt?: string; model?: string }>;
      assert.ok(withheldTake!.prompt && stills[0]!.includes(withheldTake!.prompt), 'its prompt as queued');
      assert.ok(keptTake!.prompt && keptTake!.model, 'the kept take carries both');
      assert.equal(withheldTake!.model, keptTake!.model, 'the model the kept take is filed with');
      assert.deepEqual((withheldTake as { queueNotes?: string[] }).queueNotes, [capNote]);
      assert.equal(state.gateRedo?.s1, undefined);
    } finally {
      globalThis.fetch = original;
    }
  });

  it('a take with no scene (the plate on white): withheld, redone once on a new seed, no extra line', async () => {
    const original = globalThis.fetch;
    const { bundle, deps, queued, patches } = await harness(tool => {
      for (const entry of tool.scenes) (entry as { dayMood: string }).dayMood = 'suggestive';
      tool.dayMood = 'suggestive';
      Object.assign(tool.run, { items: [{ sceneId: 's1', include: true }] });
    });
    globalThis.fetch = deps.fetchImpl;
    try {
      const { runSceneRunOnServer, serverRunState } = await import('./run-loop-server');
      const state = serverRunState(bundle as never)!;
      const asked: Array<{ backdropTake?: boolean; strongTake: boolean }> = [];
      const run = await runSceneRunOnServer(bundle as never, state, {
        ...deps,
        checkTake: async () => ({ face: 0.8 }),
        adultGate: async (input: { backdropTake?: boolean; strongTake: boolean }) => {
          asked.push({ backdropTake: input.backdropTake, strongTake: input.strongTake });
          return asked.length === 1
            ? {
                verdict: 'requeue',
                reason: 'came back as the plate on white — no scene',
                cause: 'backdrop',
              }
            : { verdict: 'pass', reason: 'clearly adult (95%)' };
        },
      } as never);
      assert.equal(run?.state, 'done');
      assert.deepEqual(asked, [
        { backdropTake: false, strongTake: false },
        { backdropTake: true, strongTake: false },
      ]);
      const stills = queued.filter(prompt => !/outfit try-on/i.test(prompt));
      assert.equal(stills.length, 2, 'rendered again once');
      assert.equal(stills[1], stills[0], 'the same words: only the seed changes');
      const takes = patches.flatMap(
        patch => (patch as { takes?: { adultCheck?: { state: string; cause?: string } }[] }).takes ?? []
      );
      assert.deepEqual(
        takes.map(take => [take.adultCheck?.state, take.adultCheck?.cause]),
        [
          ['withheld', 'backdrop'],
          ['passed', undefined],
        ]
      );
      assert.equal(state.gateRedo?.s1, undefined);
    } finally {
      globalThis.fetch = original;
    }
  });

  it('the adult check withholds the redo too: the Scene fails, nothing kept; Everyday is never asked', async () => {
    const original = globalThis.fetch;
    const { bundle, deps } = await harness(tool => {
      // The second Scene (not the open one: the page's working copy is the open Scene's mood).
      (tool.scenes[1] as { dayMood: string }).dayMood = 'suggestive';
    });
    globalThis.fetch = deps.fetchImpl;
    try {
      const { runSceneRunOnServer, serverRunState } = await import('./run-loop-server');
      const state = serverRunState(bundle as never)!;
      let asked = 0;
      const run = await runSceneRunOnServer(bundle as never, state, {
        ...deps,
        checkTake: async () => ({ outfitChecked: true, face: 0.8 }),
        adultGate: async (input: { strongTake: boolean }) => {
          asked += 1;
          return {
            verdict: input.strongTake ? 'withhold' : 'requeue',
            reason: 'read as not clearly adult (40%)',
            cause: 'age',
          };
        },
      } as never);
      assert.equal(asked, 2, 'the Suggestive Scene twice; the Everyday one never');
      assert.equal(run?.outcomes?.s1, 'landed');
      assert.equal(run?.outcomes?.s2, 'failed');
      // Two jobs, two tries: never read as a duplicate.
      assert.equal(run?.attempts?.s2, 2);
      const window = state.sceneTool.scenes!.find(entry => entry.id === 's2')!;
      assert.deepEqual([window.takes.length, window.keptTakeId], [0, undefined]);
    } finally {
      globalThis.fetch = original;
    }
  });

  for (const [name, adultGate] of [
    // No check wired into this server: never kept unchecked (2026-12-06).
    ['no adult check on the server', undefined],
    // The check said it could not run (no vision model, the LLM off).
    [
      'the check could not run',
      async () => ({
        verdict: 'withhold',
        reason: 'the adult check could not run (no vision model found)',
        cause: 'unchecked',
      }),
    ],
    // The check itself threw (the route, the LLM).
    [
      'the check threw',
      async () => {
        throw new Error('LLM request failed (400): Failed to load model');
      },
    ],
  ] as const) {
    it(`an adult take the check couldn't look at waits, is never kept, and isn't made again: ${name}`, async () => {
      const original = globalThis.fetch;
      const { bundle, deps, patches } = await harness(tool => {
        (tool.scenes[1] as { dayMood: string }).dayMood = 'suggestive';
      });
      globalThis.fetch = deps.fetchImpl;
      try {
        const { runSceneRunOnServer, serverRunState } = await import('./run-loop-server');
        const state = serverRunState(bundle as never)!;
        const run = await runSceneRunOnServer(bundle as never, state, {
          ...deps,
          checkTake: async () => ({ outfitChecked: true, face: 0.8 }),
          ...(adultGate ? { adultGate } : {}),
        } as never);
        assert.equal(run?.outcomes?.s1, 'landed', 'Everyday is never asked');
        assert.equal(run?.outcomes?.s2, 'failed');
        const window = state.sceneTool.scenes!.find(entry => entry.id === 's2')!;
        assert.deepEqual([window.takes.length, window.keptTakeId], [0, undefined]);
        const marks = patches.flatMap(
          patch =>
            (patch as { takes?: { adultCheck?: { state: string; sweep?: boolean; reason?: string } }[] })
              .takes ?? []
        ).flatMap(take => (take.adultCheck ? [take.adultCheck] : []));
        assert.deepEqual(
          marks.map(mark => [mark.state, mark.sweep, /^the adult check could not run/.test(mark.reason ?? '')]),
          [['pending', true, true]]
        );
        assert.equal(run?.attempts?.s2, 1, 'a redo could not be checked either');
        assert.equal(window.checkingTakeIds?.length, 1, 'its Scene lists it at the check');
        assert.ok(
          run?.log.some(entry => /Not shown yet: the adult check could not run/.test(entry.detail ?? '')),
          'says why'
        );
      } finally {
        globalThis.fetch = original;
      }
    });
  }

  it('the picture decides, not the mood setting: an adult beat played as Everyday is checked (2026-12-06)', async () => {
    const original = globalThis.fetch;
    const { bundle, deps, queued } = await harness(tool => {
      // An Everyday Scene whose beat is adult: the mood setting says Everyday, the words don't.
      const window = tool.scenes[1] as { slot: { sceneHints: string } };
      window.slot.sceneHints = 'posing in black lingerie by the window, sultry and seductive';
    });
    globalThis.fetch = deps.fetchImpl;
    try {
      const { runSceneRunOnServer, serverRunState } = await import('./run-loop-server');
      const state = serverRunState(bundle as never)!;
      const asked: string[] = [];
      const run = await runSceneRunOnServer(bundle as never, state, {
        ...deps,
        checkTake: async () => ({ outfitChecked: true, face: 0.8 }),
        adultGate: async ({ imageUrl }: { imageUrl: string }) => {
          asked.push(imageUrl);
          return { verdict: 'pass', reason: 'clearly adult (95%)' };
        },
      } as never);
      const stills = queued.filter(prompt => !/outfit try-on/i.test(prompt));
      assert.ok(stills.some(prompt => /lingerie|sultry|seductive/i.test(prompt)), 'the adult beat was sent');
      assert.equal(asked.length, 1, 'only the adult take was checked; the Everyday kitchen was not');
      assert.equal(run?.outcomes?.s2, 'landed');
    } finally {
      globalThis.fetch = original;
    }
  });

  for (const [name, pictureCheck, gated] of [
    ['flags an Everyday take', async () => ({ flag: 'adult' as const, score: 0.6 }), true],
    ['could not run', async () => ({ flag: 'unknown' as const, why: 'fetch failed' }), true],
    [
      'threw',
      async () => {
        throw new Error('decode failed');
      },
      true,
    ],
    ['read it clean', async () => ({ flag: 'clean' as const, score: 0.01 }), false],
  ] as const) {
    it(`the picture check (2026-12-07): when it ${name}, ${gated ? 'the take gets the full gate whatever its prompt said' : 'nothing changes'}`, async () => {
      const original = globalThis.fetch;
      const { bundle, deps, patches } = await harness(tool => {
        Object.assign(tool.run, { items: [{ sceneId: 's1', include: true }] });
      });
      globalThis.fetch = deps.fetchImpl;
      try {
        const { runSceneRunOnServer, serverRunState } = await import('./run-loop-server');
        const state = serverRunState(bundle as never)!;
        const read: string[] = [];
        const gatedUrls: string[] = [];
        const run = await runSceneRunOnServer(bundle as never, state, {
          ...deps,
          checkTake: async () => ({ outfitChecked: true, face: 0.8 }),
          pictureCheck: async ({ imageUrl }: { imageUrl: string }) => {
            read.push(imageUrl);
            return pictureCheck();
          },
          adultGate: async ({ imageUrl }: { imageUrl: string }) => {
            gatedUrls.push(imageUrl);
            return { verdict: 'pass', reason: 'clearly adult (95%)' };
          },
        } as never);
        assert.equal(run?.outcomes?.s1, 'landed');
        assert.equal(read.length, 1, 'the Everyday take was read');
        assert.equal(gatedUrls.length, gated ? 1 : 0);
        const marks = patches.flatMap(
          patch =>
            (patch as { takes?: { adultCheck?: { state: string; picture?: { flag: string } } }[] })
              .takes ?? []
        );
        if (gated) {
          const mark = marks.find(take => take.adultCheck)?.adultCheck;
          assert.equal(mark?.state, 'passed');
          assert.ok(mark?.picture, 'why the gate was asked stays on the mark');
        } else {
          assert.ok(marks.every(take => !take.adultCheck), 'no mark for a clean read');
        }
      } finally {
        globalThis.fetch = original;
      }
    });
  }

  it('the picture check is not run on a take its words already send to the gate', async () => {
    const original = globalThis.fetch;
    const { bundle, deps } = await harness(tool => {
      for (const entry of tool.scenes) (entry as { dayMood: string }).dayMood = 'suggestive';
      tool.dayMood = 'suggestive';
      Object.assign(tool.run, { items: [{ sceneId: 's1', include: true }] });
    });
    globalThis.fetch = deps.fetchImpl;
    try {
      const { runSceneRunOnServer, serverRunState } = await import('./run-loop-server');
      const state = serverRunState(bundle as never)!;
      let read = 0;
      await runSceneRunOnServer(bundle as never, state, {
        ...deps,
        checkTake: async () => ({ face: 0.8 }),
        pictureCheck: async () => {
          read += 1;
          return { flag: 'clean' };
        },
        adultGate: async () => ({ verdict: 'pass', reason: 'clearly adult (95%)' }),
      } as never);
      assert.equal(read, 0);
    } finally {
      globalThis.fetch = original;
    }
  });

  it('serverTakeNeedsAdultCheck: mood as played, the words sent, a place-only shot only by its words', async () => {
    const { serverTakeNeedsAdultCheck } = await import('./run-loop-server');
    assert.equal(serverTakeNeedsAdultCheck({ mood: 'everyday', prompt: 'stirring risotto' }), false);
    assert.equal(serverTakeNeedsAdultCheck({ mood: 'everyday', prompt: 'she is naked on the bed' }), true);
    assert.equal(serverTakeNeedsAdultCheck({ mood: 'suggestive', prompt: 'dancing in the kitchen' }), true);
    assert.equal(serverTakeNeedsAdultCheck({ mood: 'intimate', prompt: 'a bedroom', placeOnly: true }), false);
    assert.equal(
      serverTakeNeedsAdultCheck({ mood: 'everyday', prompt: 'a nude figure on the sheets', placeOnly: true }),
      true
    );
  });

  it('a Preview queues the next draft while one renders; each lands on its own Scene; a restart waits for both', async () => {
    const original = globalThis.fetch;
    const { bundle, deps, queued, saved } = await harness(tool => {
      Object.assign(tool.run, { tier: 'preview', auto: { keep: false, redo: 0, animate: false } });
    });
    globalThis.fetch = deps.fetchImpl;
    try {
      const { runSceneRunOnServer, serverRunState } = await import('./run-loop-server');
      // The server stops while the first draft renders: by then the second is queued ahead.
      let stopping = false;
      const first = serverRunState(bundle as never)!;
      await runSceneRunOnServer(bundle as never, first, {
        ...deps,
        checkTake: async () => undefined,
        jobStatus: async (promptId: string) => {
          stopping = true;
          return { promptId, status: 'running' as const, comfyUrl: COMFY };
        },
        shouldStop: () => (stopping ? 'the server stopped' : null),
      } as never);
      const stopped = (saved() as { sceneTool: { run: { current?: { sceneId: string; promptId?: string }; ahead?: { sceneId: string; promptId?: string } } } })
        .sceneTool.run;
      assert.deepEqual(
        [stopped.current?.sceneId, stopped.ahead?.sceneId],
        ['s1', 's2'],
        'the next draft queued while the first rendered'
      );
      assert.ok(stopped.current?.promptId && stopped.ahead?.promptId);
      const stills = () => queued.filter(prompt => !/outfit try-on/i.test(prompt)).length;
      assert.equal(stills(), 2);

      // Picked up again: both jobs waited for, nothing queued again; each on its own Scene.
      const again = serverRunState(bundle as never, saved())!;
      const asked = new Set<string>();
      const run = await runSceneRunOnServer(bundle as never, again, {
        ...deps,
        checkTake: async () => undefined,
        jobStatus: async (promptId: string) => {
          asked.add(promptId);
          return {
            promptId,
            status: 'completed' as const,
            comfyUrl: COMFY,
            images: [{ filename: `${promptId}.png`, subfolder: '', type: 'output' }],
          };
        },
      } as never);
      assert.equal(run?.state, 'done');
      assert.deepEqual(run?.outcomes, { s1: 'landed', s2: 'landed' });
      assert.equal(stills(), 2, 'no draft queued twice');
      assert.deepEqual([...asked].sort(), [stopped.current!.promptId!, stopped.ahead!.promptId!].sort());
      for (const [id, job] of [
        ['s1', stopped.current!.promptId!],
        ['s2', stopped.ahead!.promptId!],
      ] as const) {
        const entry = again.sceneTool.scenes!.find(scene => scene.id === id)!;
        assert.deepEqual(
          entry.takes.map(take => [take.promptId, take.tier]),
          [[job, 'preview']],
          `${id}: its own draft, marked preview`
        );
      }
      assert.equal(run?.ahead, undefined);
    } finally {
      globalThis.fetch = original;
    }
  });

  it('a Preview with a draft withheld by the adult check: redone after the one queued ahead, one job a try', async () => {
    const original = globalThis.fetch;
    const { bundle, deps, queued } = await harness(tool => {
      for (const entry of tool.scenes) (entry as { dayMood: string }).dayMood = 'suggestive';
      tool.dayMood = 'suggestive';
      Object.assign(tool.run, { tier: 'preview', auto: { keep: false, redo: 0, animate: false } });
    });
    globalThis.fetch = deps.fetchImpl;
    try {
      const { runSceneRunOnServer, serverRunState } = await import('./run-loop-server');
      const state = serverRunState(bundle as never)!;
      let asked = 0;
      const run = await runSceneRunOnServer(bundle as never, state, {
        ...deps,
        checkTake: async () => undefined,
        adultGate: async () => {
          asked += 1;
          return asked === 1
            ? { verdict: 'requeue', reason: 'bare chest', cause: 'bare' }
            : { verdict: 'pass', reason: 'clearly adult (95%)' };
        },
      } as never);
      assert.equal(run?.state, 'done');
      assert.deepEqual(run?.outcomes, { s1: 'landed', s2: 'landed' });
      const stills = queued.filter(prompt => !/outfit try-on/i.test(prompt));
      assert.equal(stills.length, 3, 'Kitchen, Window ahead, Kitchen again');
      assert.match(stills[2]!, /cover/i);
      assert.equal(run?.attempts?.s1, 2);
      const kitchen = state.sceneTool.scenes!.find(entry => entry.id === 's1')!;
      assert.equal(kitchen.takes.length, 1, 'only the draft that passed');
      assert.equal(kitchen.takes[0]!.tier, 'preview');
      const window = state.sceneTool.scenes!.find(entry => entry.id === 's2')!;
      assert.equal(window.takes.length, 1);
    } finally {
      globalThis.fetch = original;
    }
  });

  it('picked up after the server stopped mid-take: it waits for that take, never queues another', async () => {
    const original = globalThis.fetch;
    const { bundle, deps, queued, saved } = await harness();
    globalThis.fetch = deps.fetchImpl;
    try {
      const { runSceneRunOnServer, serverRunState } = await import('./run-loop-server');
      // The first run stops once its first take is queued (the server going down mid-render).
      let stopping = false;
      const first = serverRunState(bundle as never)!;
      await runSceneRunOnServer(bundle as never, first, {
        ...deps,
        checkTake: async () => ({ outfitChecked: true, face: 0.8 }),
        jobStatus: async (promptId: string) => {
          stopping = true;
          return { promptId, status: 'running' as const, comfyUrl: COMFY };
        },
        shouldStop: () => (stopping ? 'the server stopped' : null),
      } as never);
      const queuedBefore = queued.length;
      const inFlight = (saved() as { sceneTool: { run: { current?: { promptId?: string } } } })
        .sceneTool.run.current?.promptId;
      assert.ok(inFlight, 'the take in flight is in the saved record');

      // Picked up again from what was saved: the same job lands, nothing new queued for it.
      const again = serverRunState(bundle as never, saved())!;
      const asked: string[] = [];
      const run = await runSceneRunOnServer(bundle as never, again, {
        ...deps,
        checkTake: async () => ({ outfitChecked: true, face: 0.8 }),
        jobStatus: async (promptId: string) => {
          asked.push(promptId);
          return {
            promptId,
            status: 'completed' as const,
            comfyUrl: COMFY,
            images: [{ filename: `${promptId}.png`, subfolder: '', type: 'output' }],
          };
        },
      } as never);
      assert.equal(asked[0], inFlight, 'it waited for the take already in flight');
      assert.equal(run?.state, 'done');
      // Before the stop: the Kitchen's take and the Window's queued ahead (Final queues ahead too,
      // 2026-11-19); after it, both waited for and nothing queued again.
      const stillsBefore = queued
        .slice(0, queuedBefore)
        .filter(prompt => !/outfit try-on/i.test(prompt)).length;
      assert.equal(stillsBefore, 2);
      const after = queued.slice(queuedBefore).filter(prompt => !/outfit try-on/i.test(prompt));
      assert.equal(after.length, 0, 'nothing queued twice after the restart');
      assert.equal(new Set(asked).size, 2, 'both takes in flight were waited for');
    } finally {
      globalThis.fetch = original;
    }
  });

  it('an establishing shot (the empty place) renders on the server too, kept with no checks owed', async () => {
    const original = globalThis.fetch;
    const { bundle, deps, queued } = await harness(tool => {
      (tool.scenes[0]!.slot as Record<string, unknown>).placeOnly = true;
      (tool.slots[0] as Record<string, unknown>).placeOnly = true;
      // A Suggestive short: the empty place still has nobody for the adult check to judge.
      for (const entry of tool.scenes) (entry as { dayMood: string }).dayMood = 'suggestive';
      tool.dayMood = 'suggestive';
    });
    const gated: string[] = [];
    globalThis.fetch = deps.fetchImpl;
    try {
      const { runSceneRunOnServer, serverRunState } = await import('./run-loop-server');
      const state = serverRunState(bundle as never)!;
      const run = await runSceneRunOnServer(bundle as never, state, {
        ...deps,
        checkTake: async () => ({ outfitChecked: true, face: 0.8 }),
        adultGate: async (input: { imageUrl: string }) => {
          gated.push(input.imageUrl);
          return { verdict: 'pass', reason: 'clearly adult (95%)' };
        },
      } as never);
      assert.equal(run?.state, 'done');
      assert.deepEqual(run?.outcomes, { s1: 'landed', s2: 'landed' });
      assert.equal(gated.length, 1, 'only the Window shot, which has someone in it');
      assert.match(queued[0]!, /kitchen/i, 'the empty kitchen first');
      assert.equal(run?.flagged?.s1, undefined, 'nobody to check in an empty place');
    } finally {
      globalThis.fetch = original;
    }
  });

  it('a Final take queued ahead is checked from what it was rendered from, like the first', async () => {
    const original = globalThis.fetch;
    const { bundle, deps, queued } = await harness();
    globalThis.fetch = deps.fetchImpl;
    try {
      const { runSceneRunOnServer, serverRunState } = await import('./run-loop-server');
      const state = serverRunState(bundle as never)!;
      const checked: Array<{ promptId: string; report: boolean }> = [];
      const run = await runSceneRunOnServer(bundle as never, state, {
        ...deps,
        // The server's checks need the take's report (s26: none on takes queued ahead — 42 of 43
        // went unchecked).
        checkTake: async ({ promptId, report }: { promptId: string; report?: unknown }) => {
          checked.push({ promptId, report: Boolean(report) });
          return report ? { outfitChecked: true, face: 0.8 } : undefined;
        },
      } as never);
      assert.equal(run?.state, 'done');
      const stills = queued.filter(prompt => !/outfit try-on/i.test(prompt));
      assert.equal(stills.length, 2, 'one take a Scene, the second queued ahead');
      assert.equal(checked.length, 2);
      assert.ok(
        checked.every(entry => entry.report),
        `every take checked with its report: ${JSON.stringify(checked)}`
      );
      assert.equal(run?.flagged, undefined, 'nothing flagged as not checked');
    } finally {
      globalThis.fetch = original;
    }
  });

  it('ComfyUI restarted under a take: the lost job queued again once, waited for, no second take', async () => {
    const original = globalThis.fetch;
    const { bundle, deps, queued } = await harness();
    globalThis.fetch = deps.fetchImpl;
    try {
      const { COMFY_PROMPT_LOST_MESSAGE } = await import('../comfyui/status');
      const { runSceneRunOnServer, serverRunState } = await import('./run-loop-server');
      const state = serverRunState(bundle as never)!;
      const lost = new Set<string>();
      const requeued: string[] = [];
      const run = await runSceneRunOnServer(bundle as never, state, {
        ...deps,
        checkTake: async () => ({ outfitChecked: true, face: 0.8 }),
        // The first still is lost once (ComfyUI restarted); asked again, it has landed.
        jobStatus: async (promptId: string) => {
          if (promptId === 'job-1' && !lost.has(promptId)) {
            lost.add(promptId);
            return { promptId, status: 'error' as const, statusMessage: COMFY_PROMPT_LOST_MESSAGE, comfyUrl: COMFY };
          }
          return {
            promptId,
            status: 'completed' as const,
            comfyUrl: COMFY,
            images: [{ filename: `${promptId}.png`, subfolder: '', type: 'output' }],
          };
        },
        requeueLost: async (promptId: string) => {
          requeued.push(promptId);
          return `${promptId}-again`;
        },
      } as never);
      assert.equal(run?.state, 'done');
      assert.deepEqual(requeued, ['job-1']);
      assert.deepEqual(run?.outcomes, { s1: 'landed', s2: 'landed' });
      assert.equal(queued.length, 2, 'two takes, one a Scene — the lost one sent again by the watcher');
      assert.ok(run?.log.some(entry => entry.event === 'resumed' && /lost job-1/.test(entry.detail ?? '')));
    } finally {
      globalThis.fetch = original;
    }
  });

  it('a cut from the wide stopped in ComfyUI: the run pauses there, the shot not rendered on its own at once (2026-12-15)', async () => {
    const original = globalThis.fetch;
    const { bundle, deps, queued } = await harness(tool => {
      // Window is cut from Kitchen's kept take.
      (tool.run as Record<string, unknown>).masterCuts = {
        s2: { master: 's1', who: 'lead', shot: 'head' },
      };
    });
    globalThis.fetch = deps.fetchImpl;
    try {
      const { runSceneRunOnServer, serverRunState } = await import('./run-loop-server');
      const state = serverRunState(bundle as never)!;
      const cuts: string[] = [];
      const run = await runSceneRunOnServer(bundle as never, state, {
        ...deps,
        checkTake: async () => ({ outfitChecked: true, face: 0.8 }),
        cutFromMaster: async ({ masterUrl }: { masterUrl: string }) => {
          cuts.push(masterUrl);
          return { reason: 'scene-master-detail was stopped in ComfyUI.', interrupted: true };
        },
      } as never);
      assert.equal(cuts.length, 1, 'the cut was asked for');
      assert.equal(run?.state, 'paused');
      assert.equal(run?.outcomes?.s2, 'failed');
      assert.match(run?.stopReason ?? '', /^Window’s take failed \(its cut from the wide was stopped in ComfyUI\) — the run stopped there\.$/);
      // Kitchen's take only: Window was not rendered on its own (on main it was, at once).
      const stills = queued.filter(prompt => !/outfit try-on/i.test(prompt));
      assert.equal(stills.length, 1);
      // Its cut is still planned, for Resume.
      assert.ok(run?.masterCuts?.s2, 'the cut kept for Resume');
    } finally {
      globalThis.fetch = original;
    }
  });

  it('a take stopped from the Queue page (Interrupt queue): the run pauses on it, the shot not queued again', async () => {
    // ComfyUI's history for an interrupted prompt: status_str "error", no outputs (statusMessage
    // "error"); its jobs API says "cancelled". Either way the take failed — the run records it and
    // pauses (the owner's rule, 2026-12-15: never the same shot again straight away).
    for (const statusMessage of ['error', 'cancelled']) {
      const original = globalThis.fetch;
      const { bundle, deps, queued } = await harness();
      globalThis.fetch = deps.fetchImpl;
      try {
        const { runSceneRunOnServer, serverRunState } = await import('./run-loop-server');
        const state = serverRunState(bundle as never)!;
        const run = await runSceneRunOnServer(bundle as never, state, {
          ...deps,
          checkTake: async () => ({ outfitChecked: true, face: 0.8 }),
          jobStatus: async (promptId: string) =>
            promptId === 'job-1'
              ? { promptId, status: 'error' as const, statusMessage, comfyUrl: COMFY }
              : {
                  promptId,
                  status: 'completed' as const,
                  comfyUrl: COMFY,
                  images: [{ filename: `${promptId}.png`, subfolder: '', type: 'output' }],
                },
        } as never);
        assert.equal(run?.state, 'paused', statusMessage);
        assert.equal(run?.outcomes?.s1, 'failed');
        assert.match(run?.stopReason ?? '', /^Kitchen’s take failed \(.+\) — the run stopped there\.$/);
        // Kitchen's one take, and Window's queued ahead before it failed — Kitchen never again.
        const stills = queued.filter(prompt => !/outfit try-on/i.test(prompt));
        assert.equal(stills.length, 2, statusMessage);
        assert.equal(run?.attempts?.s1 ?? 1, 1);
      } finally {
        globalThis.fetch = original;
      }
    }
  });

  it('ComfyUI hung under a take: the run pauses in minutes and says so, the take still in flight', async () => {
    const original = globalThis.fetch;
    const { bundle, deps, queued } = await harness();
    globalThis.fetch = deps.fetchImpl;
    try {
      const { runSceneRunOnServer, serverRunState } = await import('./run-loop-server');
      const state = serverRunState(bundle as never)!;
      let clock = 0;
      const run = await runSceneRunOnServer(bundle as never, state, {
        ...deps,
        now: () => clock,
        sleep: async (ms: number) => {
          clock += ms;
        },
        checkTake: async () => ({ outfitChecked: true, face: 0.8 }),
        // 2026-11-19: frozen mid-job — every status call times out.
        jobStatus: async (promptId: string) => ({
          promptId,
          status: 'unknown' as const,
          statusMessage: 'The operation was aborted due to timeout',
          comfyUrl: COMFY,
        }),
      } as never);
      assert.equal(run?.state, 'paused');
      assert.match(run?.stopReason ?? '', /ComfyUI stopped answering \(3 min\)/);
      // Within the 3 minutes, not the 20-minute render timeout; the take is not called failed.
      assert.ok(clock >= 3 * 60_000 && clock < 4 * 60_000, `paused at ${clock} ms`);
      assert.equal(run?.current?.promptId, 'job-1');
      assert.equal(run?.outcomes?.s1, undefined);
      // The next Scene's take was queued ahead before ComfyUI hung; none after it.
      assert.equal(queued.length, 2);
    } finally {
      globalThis.fetch = original;
    }
  });

  it('a slow ComfyUI that answers again in time is waited for (loading models)', async () => {
    const original = globalThis.fetch;
    const { bundle, deps } = await harness();
    globalThis.fetch = deps.fetchImpl;
    try {
      const { runSceneRunOnServer, serverRunState } = await import('./run-loop-server');
      const state = serverRunState(bundle as never)!;
      let clock = 0;
      const run = await runSceneRunOnServer(bundle as never, state, {
        ...deps,
        now: () => clock,
        sleep: async (ms: number) => {
          clock += ms;
        },
        checkTake: async () => ({ outfitChecked: true, face: 0.8 }),
        // Silent for 2 min, then pending, silent 2 min more, then landed: never 3 min in a row.
        jobStatus: async (promptId: string) => {
          const at = clock % 300_000;
          if (clock < 600_000 && at < 120_000) {
            return { promptId, status: 'unknown' as const, comfyUrl: COMFY };
          }
          if (clock < 600_000) return { promptId, status: 'running' as const, comfyUrl: COMFY };
          return {
            promptId,
            status: 'completed' as const,
            comfyUrl: COMFY,
            images: [{ filename: `${promptId}.png`, subfolder: '', type: 'output' }],
          };
        },
      } as never);
      assert.equal(run?.state, 'done');
    } finally {
      globalThis.fetch = original;
    }
  });

  it('a take that could not be queued (ComfyUI restarting) is tried again, not left paused', async () => {
    const original = globalThis.fetch;
    const { bundle, deps, queued } = await harness();
    globalThis.fetch = deps.fetchImpl;
    try {
      const { runSceneRunOnServer, serverRunState } = await import('./run-loop-server');
      const state = serverRunState(bundle as never)!;
      let refused = 0;
      const run = await runSceneRunOnServer(bundle as never, state, {
        ...deps,
        notQueuedRetryMs: 0,
        checkTake: async () => ({ outfitChecked: true, face: 0.8 }),
        queue: async (body: unknown, prompt: string) => {
          if (refused === 0) {
            refused += 1;
            return { ok: false, error: 'connect ECONNREFUSED' } as never;
          }
          return deps.queue(body, prompt);
        },
      } as never);
      assert.equal(run?.state, 'done');
      assert.deepEqual(run?.outcomes, { s1: 'landed', s2: 'landed' });
      assert.equal(queued.length, 2);
    } finally {
      globalThis.fetch = original;
    }
  });
});

describe('Auto-review on a server run', () => {
  const review = (action: 'keep' | 'reroll', extra: Record<string, unknown> = {}) => ({
    review: {
      decision: { action, reasons: action === 'reroll' ? ['face drifted'] : [], warnings: [] },
    },
    checks: action === 'reroll' ? { face: 0.2, faceMiss: true } : { face: 0.9, faceMiss: false },
    redo: action === 'reroll' ? { nudge: 'Keep her face exactly as in Image 1.', newLayout: true, groundSit: false } : null,
    ...extra,
  });

  it('an episode run: the review’s miss redoes the Scene, its nudge in the next prompt, its checks on the take', async () => {
    const original = globalThis.fetch;
    const { bundle, deps, queued, patches } = await harness(tool => {
      (tool as { autoReviewStills?: boolean }).autoReviewStills = true;
    });
    globalThis.fetch = deps.fetchImpl;
    try {
      const { runSceneRunOnServer, serverRunState } = await import('./run-loop-server');
      const state = serverRunState(bundle as never)!;
      let reviewed = 0;
      const run = await runSceneRunOnServer(bundle as never, state, {
        ...deps,
        checkTake: async () => ({ outfitChecked: true }),
        reviewTake: async () => {
          reviewed += 1;
          return review(reviewed === 1 ? 'reroll' : 'keep') as never;
        },
      } as never);
      assert.equal(run?.state, 'done');
      assert.equal(run?.attempts?.s1, 2, 'the Kitchen redone after the review’s miss');
      const stills = queued.filter(prompt => !/outfit try-on/i.test(prompt));
      assert.equal(stills.length, 3);
      // The Window is queued ahead while the Kitchen renders: the redo is the third still.
      const told = stills.filter(prompt => prompt.includes('Keep her face exactly'));
      assert.equal(told.length, 1, 'the redo is told what to fix, once');
      assert.equal(stills.indexOf(told[0]!), 2);
      assert.match(told[0]!, /QUALITY FIX: Keep her face exactly/);
      const takes = patches.flatMap(
        patch => (patch as { takes?: Array<{ playChecks?: Record<string, unknown> }> }).takes ?? []
      );
      assert.equal(takes[0]!.playChecks?.faceMiss, true, 'the review’s finding on the take');
      assert.equal(state.review?.ledger.s1?.rerolls, 1);
      assert.equal(state.review?.hints.s1?.poseVariant, 1, 'a new layout for the redo');
    } finally {
      globalThis.fetch = original;
    }
  });

  it('a run that keeps nothing: the review’s redo still renders it again; off, nothing is reviewed', async () => {
    const original = globalThis.fetch;
    const { bundle, deps, queued } = await harness(tool => {
      (tool as { autoReviewStills?: boolean }).autoReviewStills = true;
      tool.run.auto = { keep: false, redo: 0, animate: false };
    });
    globalThis.fetch = deps.fetchImpl;
    try {
      const { runSceneRunOnServer, serverRunState } = await import('./run-loop-server');
      const state = serverRunState(bundle as never)!;
      let reviewed = 0;
      const run = await runSceneRunOnServer(bundle as never, state, {
        ...deps,
        checkTake: async () => undefined,
        reviewTake: async () => {
          reviewed += 1;
          return review(reviewed === 1 ? 'reroll' : 'keep') as never;
        },
      } as never);
      assert.equal(run?.state, 'done');
      assert.equal(queued.filter(prompt => !/outfit try-on/i.test(prompt)).length, 3);
      assert.equal(reviewed, 3);

      const off = await harness();
      globalThis.fetch = off.deps.fetchImpl;
      let asked = 0;
      await runSceneRunOnServer(off.bundle as never, serverRunState(off.bundle as never)!, {
        ...off.deps,
        checkTake: async () => undefined,
        reviewTake: async () => {
          asked += 1;
          return null;
        },
      } as never);
      assert.equal(asked, 0, 'Auto-review off: not reviewed');
    } finally {
      globalThis.fetch = original;
    }
  });
});

describe('marks repair and Face finish on a server run', () => {
  it('the repaired, then finished picture is the take: filed, checked and reviewed as that', async () => {
    const original = globalThis.fetch;
    const { bundle, deps, patches } = await harness(tool => {
      tool.run.items = [{ sceneId: 's1', include: true }];
    });
    globalThis.fetch = deps.fetchImpl;
    try {
      const { runSceneRunOnServer, serverRunState } = await import('./run-loop-server');
      const state = serverRunState(bundle as never)!;
      const order: string[] = [];
      let checkedUrl = '';
      let marksDone: boolean | undefined;
      const run = await runSceneRunOnServer(bundle as never, state, {
        ...deps,
        repairMarks: async ({ imageUrl }: { imageUrl: string }) => {
          order.push(`marks:${imageUrl.includes('job-1') ? 'landed' : imageUrl}`);
          return { imageUrl: '/marks-fixed.png', marksMissing: '', note: 'marks repaired' };
        },
        finishLead: async ({ imageUrl }: { imageUrl: string }) => {
          order.push(`face:${imageUrl}`);
          return { imageUrl: '/face-finished.png', note: 'Face finish applied' };
        },
        checkTake: async (input: { imageUrl: string; marksDone?: boolean }) => {
          checkedUrl = input.imageUrl;
          marksDone = input.marksDone;
          return { face: 0.9 };
        },
      } as never);
      assert.equal(run?.state, 'done');
      assert.deepEqual(order, ['marks:landed', 'face:/marks-fixed.png']);
      assert.equal(checkedUrl, '/face-finished.png');
      assert.equal(marksDone, true, 'not checked again');
      const kitchen = state.sceneTool.scenes!.find(entry => entry.id === 's1')!;
      assert.equal(kitchen.takes[0]!.imageUrl, '/face-finished.png');
      const still = state.sceneTool.stills!.find(entry => entry.promptId === 'job-1') as
        | { finishedUrl?: string; finishedFor?: string }
        | undefined;
      assert.equal(still?.finishedUrl, '/face-finished.png', 'the page won’t finish it again');
      assert.equal(still?.finishedFor, 'job-1');
      const take = patches
        .flatMap(patch => (patch as { takes?: Array<{ imageUrl?: string }> }).takes ?? [])
        .at(0);
      assert.equal(take?.imageUrl, '/face-finished.png');
      assert.ok(run?.log.some(entry => /marks repaired/.test(entry.detail ?? '')));
      assert.ok(run?.log.some(entry => /Face finish applied/.test(entry.detail ?? '')));
    } finally {
      globalThis.fetch = original;
    }
  });

  it('a mark the repair could not fix is a miss on the take: an episode run renders it again', async () => {
    const original = globalThis.fetch;
    const { bundle, deps } = await harness(tool => {
      tool.run.items = [{ sceneId: 's1', include: true }];
    });
    globalThis.fetch = deps.fetchImpl;
    try {
      const { runSceneRunOnServer, serverRunState } = await import('./run-loop-server');
      const state = serverRunState(bundle as never)!;
      let tries = 0;
      const run = await runSceneRunOnServer(bundle as never, state, {
        ...deps,
        repairMarks: async () => {
          tries += 1;
          return tries === 1
            ? { marksMissing: 'round glasses not seen', note: 'the repair didn’t take' }
            : { marksMissing: '', note: 'her marks look right' };
        },
        checkTake: async () => ({ face: 0.9 }),
      } as never);
      assert.equal(run?.attempts?.s1, 2);
      assert.equal(state.checks['job-1']?.marksMissing, 'round glasses not seen');
    } finally {
      globalThis.fetch = original;
    }
  });

  it('Auto-review lost (the LLM busy): the take is unchecked for it, kept, flagged to check, counted — never redone', async () => {
    const original = globalThis.fetch;
    const { bundle, deps, queued } = await harness(tool => {
      (tool as { autoReviewStills?: boolean }).autoReviewStills = true;
      tool.run.items = [{ sceneId: 's1', include: true }];
    });
    globalThis.fetch = deps.fetchImpl;
    try {
      const { runSceneRunOnServer, serverRunState } = await import('./run-loop-server');
      const state = serverRunState(bundle as never)!;
      const run = await runSceneRunOnServer(bundle as never, state, {
        ...deps,
        checkTake: async () => ({ outfitChecked: true, face: 0.9 }),
        reviewTake: async () => {
          const busy = new Error('The LLM is busy handling other requests.');
          busy.name = 'LlmBusyError';
          throw busy;
        },
      } as never);
      assert.equal(run?.state, 'done');
      const stills = queued.filter(prompt => !/outfit try-on/i.test(prompt));
      assert.equal(stills.length, 1, 'unchecked is not a miss: no redo');
      const kitchen = state.sceneTool.scenes!.find(entry => entry.id === 's1')!;
      assert.equal(kitchen.keptTakeId, kitchen.takes[0]!.id, 'kept');
      assert.deepEqual(
        state.checks['job-1']?.unchecked?.map(entry => [entry.check, entry.reason]),
        [['review', 'busy']]
      );
      assert.equal(state.checks['job-1']?.face, 0.9, 'what did run is kept beside it');
      // Kept for the re-check after the run (run-recheck.ts): what Auto-review reads, as text.
      const recheck = state.recheck?.['job-1'];
      assert.equal(recheck?.sceneId, 's1');
      assert.deepEqual(recheck?.kinds, ['review']);
      assert.equal(recheck?.report?.toolSettings.autoReviewStills, true);
      assert.equal(typeof recheck?.report?.wardrobeLabel, 'string');
      assert.ok(recheck?.report?.slot, 'its slot');
      assert.doesNotThrow(() => JSON.stringify(state.recheck), 'storable');
      assert.match(
        run?.flagged?.s1 ?? '',
        /Auto-review not checked \(the LLM was busy with other requests\)/
      );
      assert.equal(run?.checkTally?.of, 1);
      assert.equal(run?.checkTally?.fellBack, 1);
      assert.deepEqual(run?.checkTally?.reasons, { busy: 1 });
    } finally {
      globalThis.fetch = original;
    }
  });

  it('the LLM off by choice: the take is kept, not flagged to check; the run counts it once', async () => {
    const original = globalThis.fetch;
    const { bundle, deps } = await harness(tool => {
      tool.run.items = [{ sceneId: 's1', include: true }];
    });
    globalThis.fetch = deps.fetchImpl;
    try {
      const { runSceneRunOnServer, serverRunState } = await import('./run-loop-server');
      const state = serverRunState(bundle as never)!;
      const run = await runSceneRunOnServer(bundle as never, state, {
        ...deps,
        checkTake: async () => ({
          outfitChecked: true,
          face: 0.9,
          unchecked: [{ check: 'room', reason: 'off', at: 1 }],
        }),
      } as never);
      assert.equal(run?.state, 'done');
      assert.equal(run?.flagged?.s1, undefined, 'not sent to "To check"');
      assert.equal(run?.checksOff, 1);
      assert.equal(run?.checkTally?.fellBack, 0);
      assert.deepEqual(
        state.checks['job-1']?.unchecked?.map(entry => [entry.check, entry.reason]),
        [['room', 'off']],
        'still said on the take'
      );
    } finally {
      globalThis.fetch = original;
    }
  });

  it('the server’s merges keep a take’s unchecked list; a check of that kind that ran clears it', async () => {
    const original = globalThis.fetch;
    const { bundle, deps } = await harness(tool => {
      (tool as { autoReviewStills?: boolean }).autoReviewStills = true;
      tool.run.items = [{ sceneId: 's1', include: true }];
    });
    globalThis.fetch = deps.fetchImpl;
    try {
      const { runSceneRunOnServer, serverRunState } = await import('./run-loop-server');
      const state = serverRunState(bundle as never)!;
      const run = await runSceneRunOnServer(bundle as never, state, {
        ...deps,
        // The room couldn't be asked; the marks repair couldn't read her.
        repairMarks: async () => ({ unchecked: 'novision', note: 'her marks couldn’t be checked' }),
        checkTake: async () => ({
          outfitChecked: true,
          face: 0.9,
          unchecked: [{ check: 'room', reason: 'off', at: 1 }],
        }),
        // Auto-review ran: its realism couldn't, its findings join the take's checks.
        reviewTake: async () =>
          ({
            review: { decision: { action: 'keep', reasons: [], warnings: [] } },
            redo: null,
            checks: {
              outfitMiss: '',
              unchecked: [{ check: 'realism', reason: 'timeout', at: 2 }],
            },
          }) as never,
      } as never);
      assert.equal(run?.state, 'done');
      assert.deepEqual(
        state.checks['job-1']?.unchecked?.map(entry => entry.check).sort(),
        ['marks', 'realism', 'room']
      );
      const flagged = run?.flagged?.s1 ?? '';
      // The room's LLM off by choice: on the take, said once for the run, not listed to check.
      assert.doesNotMatch(flagged, /the room not checked/);
      assert.match(flagged, /her marks not checked \(no vision model is set up\)/);
      assert.match(flagged, /how real it looks not checked \(the LLM timed out\)/);
      assert.deepEqual(run?.checkTally?.reasons, { novision: 1, timeout: 1 });
      assert.equal(run?.checkTally?.fellBack, 1, 'one take, kept unchecked');
      assert.equal(run?.checksOff, 1);
    } finally {
      globalThis.fetch = original;
    }
  });
});

describe('Animate on a server run', () => {
  it('line delivery is asked once, before the first take; lines left without one are said in What it did', async () => {
    const { bundle, deps, queued, saved } = await harness(tool => {
      tool.run.items = [{ sceneId: 's1', include: true }];
    });
    const { runSceneRunOnServer, serverRunState } = await import('./run-loop-server');
    const state = serverRunState(bundle as never)!;
    const calls: number[] = [];
    const run = await runSceneRunOnServer(bundle as never, state, {
      ...deps,
      checkTake: async () => ({ face: 0.9 }),
      prepareDeliveries: async () => {
        calls.push(queued.length);
        return { byLine: { 'dinner is ready.': 'warm' }, asked: 3, missed: 2, reason: 'gpu' };
      },
    } as never);
    assert.equal(run?.state, 'done');
    assert.deepEqual(calls, [0], 'once, before anything was queued');
    assert.ok(
      run?.planNotes?.some(note => /^Line delivery: 2 of 3 lines got none before the run/.test(note))
    );
    assert.deepEqual((saved() as { deliveries?: { byLine: object } }).deliveries?.byLine, {
      'dinner is ready.': 'warm',
    });
    // Picked up again (a restart): not asked twice.
    const again = serverRunState(bundle as never, saved())!;
    assert.equal(again.deliveries?.asked, 3);
  });

  it('a delivery written before the run for an LTX-2.5 talking clip: What it did says it went unused (#281)', async () => {
    const original = globalThis.fetch;
    const { bundle, deps } = await harness(tool => {
      tool.run.items = [{ sceneId: 's1', include: true }];
      tool.run.auto = { keep: true, redo: 0, animate: true };
      (tool.scenes[0]!.slot as { line?: string }).line = 'Dinner is ready.';
    });
    globalThis.fetch = deps.fetchImpl;
    try {
      const { runSceneRunOnServer, serverRunState } = await import('./run-loop-server');
      const state = serverRunState(bundle as never)!;
      const run = await runSceneRunOnServer(bundle as never, state, {
        ...deps,
        checkTake: async () => ({ face: 0.9 }),
        prepareDeliveries: async () => ({ byLine: { 'dinner is ready.': 'warm' }, asked: 1, missed: 0 }),
        jobStatus: async (promptId: string) => ({
          promptId,
          status: 'completed' as const,
          comfyUrl: COMFY,
          images: promptId.startsWith('clip-')
            ? [{ filename: `${promptId}.mp4`, subfolder: '', type: 'output' }]
            : [{ filename: `${promptId}.png`, subfolder: '', type: 'output' }],
        }),
        animate: async () => ({ promptId: 'clip-1', endPoseNote: '', deliveryUnfit: 'ltx' }),
        hearClip: async () => ({ wrong: false }),
        clipDrift: async () => ({ drifted: false, reasons: [] }),
      } as never);
      assert.equal(run?.state, 'done');
      assert.ok(
        run?.log.some(
          entry =>
            entry.event === 'animated' &&
            /the written delivery \(“warm”\) went unused — an LTX-2\.5 talking clip can’t take one/.test(
              entry.detail ?? ''
            )
        ),
        JSON.stringify(run?.log)
      );
    } finally {
      globalThis.fetch = original;
    }
  });

  it('an episode run animates its kept take: the clip filed on it, heard, redone once when it says the wrong thing', async () => {
    const original = globalThis.fetch;
    const { bundle, deps, patches } = await harness(tool => {
      tool.run.items = [{ sceneId: 's1', include: true }];
      tool.run.auto = { keep: true, redo: 0, animate: true };
      (tool.scenes[0]!.slot as { line?: string }).line = 'Dinner is ready.';
    });
    globalThis.fetch = deps.fetchImpl;
    try {
      const { runSceneRunOnServer, serverRunState } = await import('./run-loop-server');
      const state = serverRunState(bundle as never)!;
      const asked: Array<Record<string, unknown> | undefined> = [];
      let clips = 0;
      let heard = 0;
      const heardAs: Array<[string, boolean]> = [];
      const run = await runSceneRunOnServer(bundle as never, state, {
        ...deps,
        checkTake: async () => ({ face: 0.9 }),
        jobStatus: async (promptId: string) => ({
          promptId,
          status: 'completed' as const,
          comfyUrl: COMFY,
          images: promptId.startsWith('clip-')
            ? [
                { filename: `${promptId}-preview.png`, subfolder: '', type: 'output' },
                { filename: `${promptId}.mp4`, subfolder: '', type: 'output' },
              ]
            : [{ filename: `${promptId}.png`, subfolder: '', type: 'output' }],
        }),
        animate: async ({ options }: { options?: Record<string, unknown> }) => {
          asked.push(options);
          clips += 1;
          return { promptId: `clip-${clips}`, endPoseNote: '' };
        },
        hearClip: async (_kept: unknown, said: string, partner: boolean) => {
          heard += 1;
          heardAs.push([said, partner]);
          return heard === 1 ? { wrong: true, transcript: 'Dinner is reddy' } : { wrong: false };
        },
        clipDrift: async () => ({ drifted: false, reasons: [] }),
      } as never);
      assert.equal(run?.state, 'done');
      assert.equal(clips, 2, 'animated, then again after it was heard wrong');
      // Her own line: heard strictly (no partner lead-in allowed).
      assert.deepEqual(heardAs, [
        ['Dinner is ready.', false],
        ['Dinner is ready.', false],
      ]);
      const kitchen = state.sceneTool.scenes!.find(entry => entry.id === 's1')!;
      const kept = kitchen.takes.find(take => take.id === kitchen.keptTakeId)!;
      assert.match(kept.clipUrl ?? '', /clip-2\.mp4/, 'the clip, not its preview picture');
      assert.equal(kept.clipPromptId, 'clip-2');
      assert.ok(run?.log.some(entry => /said “Dinner is reddy” — animated again/.test(entry.detail ?? '')));
      assert.ok(run?.log.some(entry => entry.event === 'animated'));
      assert.equal(run?.flagged?.s1, undefined);
      const sent = patches.some(patch =>
        (patch as { scene?: { takes: Array<{ clipUrl?: string }> } }).scene?.takes.some(take =>
          /clip-2\.mp4/.test(take.clipUrl ?? '')
        )
      );
      assert.ok(sent, 'the page hears of it');
    } finally {
      globalThis.fetch = original;
    }
  });

  it('a two-shot where only the partner speaks: its clip is heard against his line, as the partner’s', async () => {
    const original = globalThis.fetch;
    const { bundle, deps } = await harness(tool => {
      tool.run.items = [{ sceneId: 's1', include: true }];
      tool.run.auto = { keep: true, redo: 0, animate: true };
      (tool.scenes[0]!.slot as { partnerLine?: string }).partnerLine = 'The bus leaves at noon.';
    });
    globalThis.fetch = deps.fetchImpl;
    try {
      const { runSceneRunOnServer, serverRunState } = await import('./run-loop-server');
      const state = serverRunState(bundle as never)!;
      const heardAs: Array<[string, boolean]> = [];
      const run = await runSceneRunOnServer(bundle as never, state, {
        ...deps,
        checkTake: async () => ({ face: 0.9 }),
        jobStatus: async (promptId: string) => ({
          promptId,
          status: 'completed' as const,
          comfyUrl: COMFY,
          images: promptId.startsWith('clip-')
            ? [{ filename: `${promptId}.mp4`, subfolder: '', type: 'output' }]
            : [{ filename: `${promptId}.png`, subfolder: '', type: 'output' }],
        }),
        animate: async () => ({ promptId: 'clip-1', endPoseNote: '' }),
        hearClip: async (_kept: unknown, said: string, partner: boolean) => {
          heardAs.push([said, partner]);
          return { wrong: false };
        },
        clipDrift: async () => ({ drifted: false, reasons: [] }),
      } as never);
      assert.equal(run?.state, 'done');
      assert.deepEqual(heardAs, [['The bus leaves at noon.', true]]);
    } finally {
      globalThis.fetch = original;
    }
  });

  it('Castcut pack calls that fail: one line in What it did, counted, the last take’s too (#606)', async () => {
    const original = globalThis.fetch;
    const { bundle, deps, patches } = await harness();
    globalThis.fetch = deps.fetchImpl;
    try {
      const { runSceneRunOnServer, serverRunState } = await import('./run-loop-server');
      const { collectCastcutFallbacks, recordCastcutFallback } = await import(
        '../castcut/routes-server'
      );
      const state = serverRunState(bundle as never)!;
      const failed = new Map<string, number>();
      let checked = 0;
      const run = await collectCastcutFallbacks(failed, () =>
        runSceneRunOnServer(bundle as never, state, {
          ...deps,
          checkTake: async () => {
            checked += 1;
            recordCastcutFallback('face-distance');
            recordCastcutFallback('face-distance');
            if (checked === 2) recordCastcutFallback('pose');
            return { outfitChecked: true, face: 0.8 };
          },
          packFallbacks: () => failed,
        } as never)
      );
      assert.equal(run?.state, 'done');
      assert.equal(checked, 2, 'two takes, both checked');
      const said = (notes?: string[]) =>
        (notes ?? []).filter(note => note.startsWith('Castcut nodes failed'));
      assert.equal(said(run?.planNotes).length, 1, 'one line, not one per take');
      assert.match(said(run?.planNotes)[0]!, /run: face match ×4, pose ×1\./);
      // The page hears of it as it happens, and has the whole line at the end.
      const sent = patches.map(
        patch => said((patch as { run: { planNotes?: string[] } }).run.planNotes)[0]
      );
      assert.ok(sent.some(note => /run: face match ×2\./.test(note ?? '')));
      assert.match(sent.at(-1) ?? '', /run: face match ×4, pose ×1\./);
    } finally {
      globalThis.fetch = original;
    }
  });

  it('a run picked up again adds to the failed calls its line has, where the line stands (#606)', async () => {
    const original = globalThis.fetch;
    const { withRunPackFallbacks } = await import('./run-pack-fallbacks');
    const held = 'Held: 1 take the run let through stayed held.';
    const saved = withRunPackFallbacks([], new Map(), new Map([['face-distance', 3]]))!;
    const { bundle, deps } = await harness(tool => {
      Object.assign(tool.run, { planNotes: [held, ...saved] });
    });
    globalThis.fetch = deps.fetchImpl;
    try {
      const { runSceneRunOnServer, serverRunState } = await import('./run-loop-server');
      const failed = new Map<string, number>();
      const run = await runSceneRunOnServer(bundle as never, serverRunState(bundle as never)!, {
        ...deps,
        checkTake: async () => {
          failed.set('face-distance', (failed.get('face-distance') ?? 0) + 1);
          return { outfitChecked: true, face: 0.8 };
        },
        packFallbacks: () => failed,
      } as never);
      assert.equal(run?.state, 'done');
      assert.equal(failed.get('face-distance'), 2, 'one a take');
      assert.equal(run?.planNotes?.[0], held);
      assert.match(run?.planNotes?.[1] ?? '', /run: face match ×5\./);
    } finally {
      globalThis.fetch = original;
    }
  });

  it('Free VRAM after Max: a finished Max clip frees ComfyUI once, counted on the run’s record (audit B9)', async () => {
    const original = globalThis.fetch;
    const { bundle, deps, patches } = await harness(tool => {
      tool.run.items = [{ sceneId: 's1', include: true }];
      tool.run.auto = { keep: true, redo: 0, animate: true };
    });
    globalThis.fetch = deps.fetchImpl;
    try {
      const { runSceneRunOnServer, serverRunState } = await import('./run-loop-server');
      const { freeVramAfterMaxSteps } = await import('./run-free-vram-server');
      const state = serverRunState(bundle as never)!;
      const freed: string[] = [];
      // The run's steps as renderOnServer makes them (sign-in off; ComfyUI idle).
      const steps = freeVramAfterMaxSteps({
        enabled: true,
        comfyUrl: COMFY,
        scope: 'global',
        queue: (async () => ({ ok: true, promptId: 'clip-1' })) as never,
        readQueue: async () => ({ running: 0, pending: 0 }),
        free: async url => (freed.push(url), true),
      });
      const jobStatus = async (promptId: string) => {
        const status = {
          promptId,
          status: 'completed' as const,
          comfyUrl: COMFY,
          images: promptId.startsWith('clip-')
            ? [{ filename: `${promptId}.mp4`, subfolder: '', type: 'output' }]
            : [{ filename: `${promptId}.png`, subfolder: '', type: 'output' }],
        };
        await steps.seen(status, promptId);
        return status;
      };
      const run = await runSceneRunOnServer(bundle as never, state, {
        ...deps,
        checkTake: async () => ({ outfitChecked: true, face: 0.9 }),
        jobStatus,
        // The clip goes out at Max through the run's queue (the stills here are not Max).
        animate: async () =>
          steps.queue({ comfy: { queueQualityProfile: 'max' } } as never, 'a clip') as never,
        hearClip: async () => ({ wrong: false }),
        clipDrift: async () => ({ drifted: false, reasons: [] }),
        freeVramCounts: steps.counts,
      } as never);
      assert.equal(run?.state, 'done');
      assert.deepEqual(freed, [COMFY], 'freed once, after the clip');
      assert.deepEqual(run?.freeVram, { freed: 1 }, 'on the run’s record');
      const last = patches.at(-1) as { run?: { freeVram?: unknown } };
      assert.deepEqual(last.run?.freeVram, { freed: 1 }, 'and on the page’s copy');
    } finally {
      globalThis.fetch = original;
    }
  });

  it('its clip’s drift couldn’t be checked: unchecked on the clip, flagged, the take counted unchecked once', async () => {
    const original = globalThis.fetch;
    const { bundle, deps } = await harness(tool => {
      tool.run.items = [{ sceneId: 's1', include: true }];
      tool.run.auto = { keep: true, redo: 0, animate: true };
    });
    globalThis.fetch = deps.fetchImpl;
    try {
      const { runSceneRunOnServer, serverRunState } = await import('./run-loop-server');
      const state = serverRunState(bundle as never)!;
      const run = await runSceneRunOnServer(bundle as never, state, {
        ...deps,
        checkTake: async () => ({ outfitChecked: true, face: 0.9 }),
        jobStatus: async (promptId: string) => ({
          promptId,
          status: 'completed' as const,
          comfyUrl: COMFY,
          images: promptId.startsWith('clip-')
            ? [{ filename: `${promptId}.mp4`, subfolder: '', type: 'output' }]
            : [{ filename: `${promptId}.png`, subfolder: '', type: 'output' }],
        }),
        animate: async () => ({ promptId: 'clip-1', endPoseNote: '' }),
        hearClip: async () => ({ wrong: false }),
        clipDrift: async () => ({ unchecked: 'busy' }),
      } as never);
      assert.equal(run?.state, 'done');
      assert.deepEqual(
        state.checks['clip-1']?.unchecked?.map(entry => [entry.check, entry.reason]),
        [['drift', 'busy']]
      );
      assert.match(run?.flagged?.s1 ?? '', /its clip’s drift not checked \(the LLM was busy/);
      assert.deepEqual(
        [run?.checkTally?.of, run?.checkTally?.fellBack, run?.checkTally?.reasons],
        [1, 1, { busy: 1 }],
        'the kept take counted once, turned unchecked'
      );
    } finally {
      globalThis.fetch = original;
    }
  });

  it('a clip chosen without the still’s words: said once for the Shot, the clip still made (A6b)', async () => {
    const original = globalThis.fetch;
    const { bundle, deps } = await harness(tool => {
      tool.run.items = [{ sceneId: 's1', include: true }];
      tool.run.auto = { keep: true, redo: 0, animate: true };
      (tool.scenes[0]!.slot as { line?: string }).line = 'The bus leaves at noon.';
    });
    globalThis.fetch = deps.fetchImpl;
    try {
      const { runSceneRunOnServer, serverRunState } = await import('./run-loop-server');
      const state = serverRunState(bundle as never)!;
      let clips = 0;
      let heard = 0;
      const note =
        'its clip engine and words were chosen without the still’s words (its Gallery entry isn’t on the server yet)';
      const run = await runSceneRunOnServer(bundle as never, state, {
        ...deps,
        checkTake: async () => ({ face: 0.9 }),
        jobStatus: async (promptId: string) => ({
          promptId,
          status: 'completed' as const,
          comfyUrl: COMFY,
          images: promptId.startsWith('clip-')
            ? [{ filename: `${promptId}.mp4`, subfolder: '', type: 'output' }]
            : [{ filename: `${promptId}.png`, subfolder: '', type: 'output' }],
        }),
        animate: async () => {
          clips += 1;
          return { promptId: `clip-${clips}`, endPoseNote: '', stillWordsNote: note };
        },
        // The first try's words heard wrong: tried once more, the note not said again.
        hearClip: async () => ({ wrong: ++heard === 1 }),
        clipDrift: async () => ({ drifted: false, reasons: [] }),
      } as never);
      assert.equal(run?.state, 'done');
      assert.equal(clips, 2, 'tried twice');
      const said = (run?.log ?? []).filter(entry => entry.detail === `Kitchen: ${note}`);
      assert.equal(said.length, 1, `${clips} clip(s)\n${(run?.log ?? []).map(entry => entry.detail).join('\n')}`);
    } finally {
      globalThis.fetch = original;
    }
  });

  it('records stillCheckNote once for a Shot when a talking clip check fails (#993)', async () => {
    const original = globalThis.fetch;
    const { bundle, deps } = await harness(tool => {
      tool.run.items = [{ sceneId: 's1', include: true }];
      tool.run.auto = { keep: true, redo: 0, animate: true };
      (tool.scenes[0]!.slot as { line?: string }).line = 'The bus leaves at noon.';
    });
    globalThis.fetch = deps.fetchImpl;
    try {
      const { runSceneRunOnServer, serverRunState } = await import('./run-loop-server');
      const state = serverRunState(bundle as never)!;
      const note = 'Framing could not be checked (detector offline).';
      let clips = 0;
      let heard = 0;
      const run = await runSceneRunOnServer(bundle as never, state, {
        ...deps,
        checkTake: async () => ({ face: 0.9 }),
        jobStatus: async (promptId: string) => ({
          promptId,
          status: 'completed' as const,
          comfyUrl: COMFY,
          images: promptId.startsWith('clip-')
            ? [{ filename: `${promptId}.mp4`, subfolder: '', type: 'output' }]
            : [{ filename: `${promptId}.png`, subfolder: '', type: 'output' }],
        }),
        animate: async () => {
          clips += 1;
          return { promptId: `clip-${clips}`, endPoseNote: '', stillCheckNote: note };
        },
        hearClip: async () => ({ wrong: ++heard === 1 }),
        clipDrift: async () => ({ drifted: false, reasons: [] }),
      } as never);
      assert.equal(run?.state, 'done');
      assert.equal(clips, 2, 'tried twice');
      const said = (run?.log ?? []).filter(entry => entry.detail === `Kitchen: ${note}`);
      assert.equal(
        said.length,
        1,
        `${clips} clip(s)\n${(run?.log ?? []).map(entry => entry.detail).join('\n')}`
      );
    } finally {
      globalThis.fetch = original;
    }
  });

  it('a run that doesn’t animate, or no server Animate: no clip', async () => {
    const original = globalThis.fetch;
    const { bundle, deps } = await harness(tool => {
      tool.run.items = [{ sceneId: 's1', include: true }];
    });
    globalThis.fetch = deps.fetchImpl;
    try {
      const { runSceneRunOnServer, serverRunState } = await import('./run-loop-server');
      let asked = 0;
      await runSceneRunOnServer(bundle as never, serverRunState(bundle as never)!, {
        ...deps,
        checkTake: async () => ({ face: 0.9 }),
        animate: async () => {
          asked += 1;
          return { promptId: 'clip-1', endPoseNote: '' };
        },
      } as never);
      assert.equal(asked, 0, 'auto.animate is off');
    } finally {
      globalThis.fetch = original;
    }
  });
});

describe('animating kept takes on a server run (Short’s Animate the ticked moments)', () => {
  it('a kept Scene with no clip is animated, no new still; one already clipped is left alone', async () => {
    const original = globalThis.fetch;
    const kept = (id: string, clipUrl?: string) => ({
      takes: [{ id: `${id}-t`, promptId: `${id}-t`, imageUrl: `/${id}.png`, at: 1, ...(clipUrl ? { clipUrl } : {}) }],
      keptTakeId: `${id}-t`,
    });
    const { bundle, deps, queued } = await harness(tool => {
      Object.assign(tool.scenes[0]!, kept('s1'));
      Object.assign(tool.scenes[1]!, kept('s2', '/old.mp4'));
      tool.run.skipKept = true;
      tool.run.auto = { keep: true, redo: 0, animate: true };
      (tool.run as { onServer?: boolean }).onServer = true;
    });
    globalThis.fetch = deps.fetchImpl;
    try {
      const { runSceneRunOnServer, serverRunState } = await import('./run-loop-server');
      const state = serverRunState(bundle as never)!;
      const animated: string[] = [];
      const run = await runSceneRunOnServer(bundle as never, state, {
        ...deps,
        checkTake: async () => undefined,
        jobStatus: async (promptId: string) => ({
          promptId,
          status: 'completed' as const,
          comfyUrl: COMFY,
          images: [{ filename: `${promptId}.mp4`, subfolder: '', type: 'output' }],
        }),
        animate: async ({ sceneId }: { sceneId: string }) => {
          animated.push(sceneId);
          return { promptId: `clip-${sceneId}`, endPoseNote: '' };
        },
      } as never);
      assert.equal(run?.state, 'done');
      assert.deepEqual(animated, ['s1']);
      assert.equal(queued.length, 0, 'no still rendered');
      const s1 = state.sceneTool.scenes!.find(entry => entry.id === 's1')!;
      assert.match(s1.takes[0]!.clipUrl ?? '', /clip-s1\.mp4/);
    } finally {
      globalThis.fetch = original;
    }
  });

  it('a clip that fails is never silent: why in What it did and on its kept take; a clip that lands clears both', async () => {
    const original = globalThis.fetch;
    const kept = (id: string) => ({
      takes: [{ id: `${id}-t`, promptId: `${id}-t`, imageUrl: `/${id}.png`, at: 1 }],
      keptTakeId: `${id}-t`,
    });
    const { bundle, deps } = await harness(tool => {
      Object.assign(tool.scenes[0]!, kept('s1'));
      Object.assign(tool.scenes[1]!, kept('s2'));
      tool.run.skipKept = true;
      tool.run.auto = { keep: true, redo: 0, animate: true };
      (tool.run as { onServer?: boolean }).onServer = true;
    });
    globalThis.fetch = deps.fetchImpl;
    try {
      const { runSceneRunOnServer, serverRunState } = await import('./run-loop-server');
      const state = serverRunState(bundle as never)!;
      const run = await runSceneRunOnServer(bundle as never, state, {
        ...deps,
        checkTake: async () => undefined,
        jobStatus: async (promptId: string) =>
          promptId === 'clip-s2'
            ? { promptId, status: 'error' as const, comfyUrl: COMFY, statusMessage: 'VHS_VideoCombine #9: bad frames' }
            : {
                promptId,
                status: 'completed' as const,
                comfyUrl: COMFY,
                images: [{ filename: `${promptId}.mp4`, subfolder: '', type: 'output' }],
              },
        // s1: the queue throws as a 'use client' stub did on the server (4–6 Dec 2026).
        animate: async ({ sceneId }: { sceneId: string }) => {
          if (sceneId === 's1') throw new Error('Attempted to call comfyInputFileOfViewUrl() from the server');
          return { promptId: `clip-${sceneId}`, endPoseNote: '' };
        },
      } as never);
      assert.equal(run?.state, 'done');
      const take = (id: string) => {
        const scene = state.sceneTool.scenes!.find(entry => entry.id === id)!;
        return scene.takes.find(entry => entry.id === scene.keptTakeId)!;
      };
      assert.equal(take('s1').clipUrl, undefined);
      assert.match(take('s1').clipFailed ?? '', /^it didn’t queue — Attempted to call/);
      assert.equal(take('s2').clipFailed, 'ComfyUI failed it — VHS_VideoCombine #9: bad frames');
      assert.equal(run?.outcomes?.s1, 'failed');
      assert.equal(run?.outcomes?.s2, 'failed');
      assert.equal(run?.clipFailed?.s1?.takeId, 's1-t');
      const { runClipFailedEntries } = await import('./scene-run');
      const lines = runClipFailedEntries(run, state.sceneTool.scenes!).map(entry => entry.line);
      assert.equal(lines.length, 2);
      assert.ok(lines.every(line => line.endsWith('; showing the still')), lines.join('\n'));
      assert.ok(run!.log.some(entry => /clip failed: ComfyUI failed it/.test(entry.detail ?? '')));
      assert.match(run?.flagged?.s2 ?? '', /clip failed/);

      // Animated again and it lands: the mark and the What it did line go.
      const { withTakeClipFailed } = await import('./scenes');
      const s2 = state.sceneTool.scenes!.find(entry => entry.id === 's2')!;
      const landed = { ...s2, takes: s2.takes.map(entry => ({ ...entry, clipUrl: '/new.mp4' })) };
      // Never marked on a take with a clip; an old mark goes.
      assert.equal(withTakeClipFailed(landed, 's2-t', 'x').takes[0]!.clipFailed, undefined);
      assert.equal(
        runClipFailedEntries(run, [landed]).length,
        0,
        'a clip on the take: no line'
      );
    } finally {
      globalThis.fetch = original;
    }
  });

  it('voice clips (B11): one Prepared line per Cast; talking clips not made counted by scene, with why', async () => {
    const original = globalThis.fetch;
    const kept = (id: string) => ({
      takes: [{ id: `${id}-t`, promptId: `${id}-t`, imageUrl: `/${id}.png`, at: 1 }],
      keptTakeId: `${id}-t`,
    });
    const { bundle, deps } = await harness(tool => {
      Object.assign(tool.scenes[0]!, kept('s1'));
      Object.assign(tool.scenes[1]!, kept('s2'));
      tool.run.skipKept = true;
      tool.run.auto = { keep: true, redo: 0, animate: true };
      (tool.run as { onServer?: boolean }).onServer = true;
    });
    globalThis.fetch = deps.fetchImpl;
    try {
      const { runSceneRunOnServer, serverRunState } = await import('./run-loop-server');
      const { voiceClipNotMadeText, VOICE_WORDS_UNREADABLE } = await import('@/lib/cast/voice-words');
      const state = serverRunState(bundle as never)!;
      const run = await runSceneRunOnServer(bundle as never, state, {
        ...deps,
        checkTake: async () => undefined,
        animate: async () => ({
          endPoseNote: '',
          error: voiceClipNotMadeText('Juno', VOICE_WORDS_UNREADABLE),
          voiceClipsPrepared: [{ castId: 'mira', who: 'Mira' }],
          voiceClipNotMade: { castId: 'juno', who: 'Juno', reason: VOICE_WORDS_UNREADABLE },
        }),
      } as never);
      const notes = run?.planNotes ?? [];
      assert.deepEqual(
        notes.filter(line => line.startsWith('Prepared ')),
        ['Prepared Mira’s voice clip for this run. Open Cast → Voice once to keep it.']
      );
      assert.deepEqual(
        notes.filter(line => line.startsWith('Juno’s talking clips')),
        [
          'Juno’s talking clips weren’t made (2): the voice clip couldn’t be prepared (the clip’s words couldn’t be read). Open Cast → Voice, then make the clips again.',
        ]
      );
      assert.equal(run?.outcomes?.s1, 'failed');
      assert.equal(run?.outcomes?.s2, 'failed');
    } finally {
      globalThis.fetch = original;
    }
  });

  it('a shot with no line that talks on every try: its clip set aside on the kept take, the still shown, on To check — and the page is sent both', async () => {
    const original = globalThis.fetch;
    const { bundle, deps, patches } = await harness(tool => {
      Object.assign(tool.scenes[0]!, {
        takes: [{ id: 's1-t', promptId: 's1-t', imageUrl: '/s1.png', at: 1 }],
        keptTakeId: 's1-t',
      });
      tool.run.items = [{ sceneId: 's1', include: true }];
      tool.run.skipKept = true;
      tool.run.auto = { keep: true, redo: 0, animate: true };
      (tool.run as { onServer?: boolean }).onServer = true;
    });
    globalThis.fetch = deps.fetchImpl;
    try {
      const { runSceneRunOnServer, serverRunState } = await import('./run-loop-server');
      const state = serverRunState(bundle as never)!;
      let clips = 0;
      let heard = 0;
      const run = await runSceneRunOnServer(bundle as never, state, {
        ...deps,
        checkTake: async () => undefined,
        jobStatus: async (promptId: string) => ({
          promptId,
          status: 'completed' as const,
          comfyUrl: COMFY,
          images: [{ filename: `${promptId}.mp4`, subfolder: '', type: 'output' }],
        }),
        animate: async () => {
          clips += 1;
          return { promptId: `clip-${clips}`, endPoseNote: '' };
        },
        hearClip: async () => {
          heard += 1;
          return { wrong: true, transcript: 'Some words', talksAtSec: 1.5 };
        },
      } as never);
      assert.equal(run?.state, 'done');
      assert.equal(clips, 3, 'animated, then twice more');
      assert.equal(heard, 3);
      const scene = state.sceneTool.scenes!.find(entry => entry.id === 's1')!;
      const take = scene.takes.find(entry => entry.id === 's1-t')!;
      assert.equal(take.clipUrl, undefined, 'the still is shown');
      assert.equal(take.rejectedClip?.reason, 'talked');
      assert.equal(take.rejectedClip?.clipPromptId, 'clip-3');
      assert.equal(take.rejectedClip?.talksAtSec, 1.5);
      assert.match(take.rejectedClip?.clipUrl ?? '', /clip-3\.mp4/);
      assert.equal(run?.outcomes?.s1, 'landed');
      assert.equal(run?.flagged?.s1, 'talked on every try');
      assert.ok(
        run!.log.some(
          entry =>
            entry.detail ===
            'Kitchen: talked on every try — showing the still; the clip is kept to check'
        ),
        run!.log.map(entry => entry.detail).join('\n')
      );
      // Its record: the clip's hearing (as a page run's Gallery entry has it).
      assert.equal(state.checks['clip-3']?.clipTalks, true);
      assert.equal(state.checks['clip-3']?.clipTalksAt, 1.5);
      // The page is sent the Scene with its clip set aside, and the run with it on To check.
      const last = patches.at(-1) as { run: { flagged?: Record<string, string> } };
      assert.equal(last.run.flagged?.s1, 'talked on every try');
      const sent = (patches as Array<{ scene?: { id: string; takes: Array<Record<string, unknown>> } }>)
        .filter(patch => patch.scene?.id === 's1')
        .at(-1)!.scene!;
      const sentTake = sent.takes.find(entry => entry.id === 's1-t')!;
      assert.equal(sentTake.clipUrl, undefined);
      assert.equal((sentTake.rejectedClip as { reason?: string })?.reason, 'talked');
    } finally {
      globalThis.fetch = original;
    }
  });

  it('stale takes: a run-kept take made before the beat changed is rendered again and the new take kept; a run-kept clip made before the line changed is animated again', async () => {
    const original = globalThis.fetch;
    const { clipLineHash, sceneShotGroups, staleGroups } = await import('./take-made-from');
    const { bundle, deps, queued } = await harness(tool => {
      const [kitchen, window] = tool.scenes as unknown as Array<import('./scenes').SavedScene>;
      // The Kitchen's kept take was made from an older beat.
      const olderBeat = { ...kitchen!, slot: { ...kitchen!.slot, sceneHints: 'chopping onions' } };
      Object.assign(kitchen!, {
        takes: [{ id: 'k-old', promptId: 'k-old', imageUrl: '/k-old.png', at: 1, madeFrom: sceneShotGroups(olderBeat) }],
        keptTakeId: 'k-old',
        keptBy: { takeId: 'k-old', by: 'run' },
      });
      // The Window's kept take matches; its clip says the line it had before.
      (window!.slot as { line?: string }).line = 'Rain again.';
      Object.assign(window!, {
        takes: [
          {
            id: 'w-1',
            promptId: 'w-1',
            imageUrl: '/w-1.png',
            at: 1,
            madeFrom: sceneShotGroups(window!),
            clipUrl: '/w-old.mp4',
            clipLine: clipLineHash({ line: 'Sun at last.' }),
          },
        ],
        keptTakeId: 'w-1',
        keptBy: { takeId: 'w-1', by: 'run' },
      });
      tool.run.skipKept = true;
      tool.run.auto = { keep: true, redo: 0, animate: true };
    });
    globalThis.fetch = deps.fetchImpl;
    try {
      const { runSceneRunOnServer, serverRunState } = await import('./run-loop-server');
      const state = serverRunState(bundle as never)!;
      const animated: string[] = [];
      const run = await runSceneRunOnServer(bundle as never, state, {
        ...deps,
        checkTake: async () => ({ outfitChecked: true, face: 0.8 }),
        jobStatus: async (promptId: string) => ({
          promptId,
          status: 'completed' as const,
          comfyUrl: COMFY,
          images: promptId.startsWith('clip-')
            ? [{ filename: `${promptId}.mp4`, subfolder: '', type: 'output' }]
            : [{ filename: `${promptId}.png`, subfolder: '', type: 'output' }],
        }),
        animate: async ({ sceneId }: { sceneId: string }) => {
          animated.push(sceneId);
          return { promptId: `clip-${sceneId}-${animated.length}`, endPoseNote: '', clipLine: 'abc123' };
        },
        hearClip: async () => ({ wrong: false }),
        clipDrift: async () => ({ drifted: false, reasons: [] }),
      } as never);
      assert.equal(run?.state, 'done');
      const stills = queued.filter(prompt => !/outfit try-on/i.test(prompt));
      assert.equal(stills.length, 1, 'one new still: the Kitchen; the Window keeps its take');
      const kitchen = state.sceneTool.scenes!.find(entry => entry.id === 's1')!;
      const made = kitchen.takes.find(take => take.id !== 'k-old')!;
      assert.equal(kitchen.keptTakeId, made.id, 'the new take, made from the shot as it is, kept');
      assert.deepEqual(staleGroups(made, kitchen), [], 'recorded on the server as it was queued');
      assert.deepEqual(staleGroups(kitchen.takes.find(take => take.id === 'k-old'), kitchen), ['beat']);
      assert.equal(run?.flagged?.s1, undefined);
      // The Window: its clip animated again, no new still, the new clip's words filed with it.
      assert.ok(animated.includes('s2'));
      const window = state.sceneTool.scenes!.find(entry => entry.id === 's2')!;
      assert.equal(window.keptTakeId, 'w-1');
      const clipped = window.takes.find(take => take.id === 'w-1')!;
      assert.match(clipped.clipUrl ?? '', /clip-s2/);
      assert.equal(clipped.clipLine, 'abc123');
    } finally {
      globalThis.fetch = original;
    }
  });

  it('mood plan 3b: a run-kept take made before its Shot followed the Short’s mood stays kept; the run adds a take beside it and says so', async () => {
    const original = globalThis.fetch;
    const { sceneShotGroups, staleParts } = await import('./take-made-from');
    const { bundle, deps, queued } = await harness(tool => {
      const [kitchen, window] = tool.scenes as unknown as Array<import('./scenes').SavedScene>;
      // The Kitchen's kept take, kept by a run, was made while the Short (and so the Shot) was
      // Suggestive; the Shot has since followed the Short to Everyday.
      const olderMood = { ...kitchen!, dayMood: 'suggestive' as const };
      Object.assign(kitchen!, {
        takes: [{ id: 'k-old', promptId: 'k-old', imageUrl: '/k-old.png', at: 1, madeFrom: sceneShotGroups(olderMood) }],
        keptTakeId: 'k-old',
        keptBy: { takeId: 'k-old', by: 'run' },
      });
      Object.assign(window!, {
        takes: [{ id: 'w-1', promptId: 'w-1', imageUrl: '/w-1.png', at: 1, madeFrom: sceneShotGroups(window!) }],
        keptTakeId: 'w-1',
        keptBy: { takeId: 'w-1', by: 'run' },
      });
      tool.run.skipKept = true;
      tool.run.auto = { keep: true, redo: 0, animate: false };
    });
    globalThis.fetch = deps.fetchImpl;
    try {
      const { runSceneRunOnServer, serverRunState } = await import('./run-loop-server');
      const state = serverRunState(bundle as never)!;
      const run = await runSceneRunOnServer(bundle as never, state, {
        ...deps,
        checkTake: async () => ({ outfitChecked: true, face: 0.8 }),
      } as never);
      assert.equal(run?.state, 'done');
      const stills = queued.filter(prompt => !/outfit try-on/i.test(prompt));
      assert.equal(stills.length, 1, 'one new still: the Kitchen');
      const kitchen = state.sceneTool.scenes!.find(entry => entry.id === 's1')!;
      assert.equal(kitchen.keptTakeId, 'k-old', 'the run-kept take stays kept');
      assert.equal(kitchen.takes.length, 2, 'the new take is beside it');
      assert.deepEqual(staleParts(kitchen.takes[0], kitchen), ['mood'], 'and it is marked');
      assert.ok(run?.staleKept?.s1, 'What it did says so');
      assert.ok(
        (run?.log ?? []).some(entry => /Kitchen: its kept take stays kept/.test(entry.detail ?? '')),
        JSON.stringify(run?.log?.map(entry => entry.detail))
      );
    } finally {
      globalThis.fetch = original;
    }
  });

  it('stale takes kept by hand: the run renders a new take beside yours, keeps yours, animates neither, and says so', async () => {
    const original = globalThis.fetch;
    const { clipLineHash, sceneShotGroups, staleGroups } = await import('./take-made-from');
    const { bundle, deps, queued } = await harness(tool => {
      const [kitchen, window] = tool.scenes as unknown as Array<import('./scenes').SavedScene>;
      // The Kitchen's kept take was made from an older beat.
      const olderBeat = { ...kitchen!, slot: { ...kitchen!.slot, sceneHints: 'chopping onions' } };
      Object.assign(kitchen!, {
        takes: [{ id: 'k-old', promptId: 'k-old', imageUrl: '/k-old.png', at: 1, madeFrom: sceneShotGroups(olderBeat) }],
        keptTakeId: 'k-old',
        keptBy: { takeId: 'k-old', by: 'hand' },
      });
      // The Window's kept take matches; its clip says the line it had before.
      (window!.slot as { line?: string }).line = 'Rain again.';
      Object.assign(window!, {
        takes: [
          {
            id: 'w-1',
            promptId: 'w-1',
            imageUrl: '/w-1.png',
            at: 1,
            madeFrom: sceneShotGroups(window!),
            clipUrl: '/w-old.mp4',
            clipLine: clipLineHash({ line: 'Sun at last.' }),
          },
        ],
        keptTakeId: 'w-1',
      });
      tool.run.skipKept = true;
      tool.run.auto = { keep: true, redo: 0, animate: true };
    });
    globalThis.fetch = deps.fetchImpl;
    try {
      const { runSceneRunOnServer, serverRunState } = await import('./run-loop-server');
      const state = serverRunState(bundle as never)!;
      const animated: string[] = [];
      const run = await runSceneRunOnServer(bundle as never, state, {
        ...deps,
        checkTake: async () => ({ outfitChecked: true, face: 0.8 }),
        jobStatus: async (promptId: string) => ({
          promptId,
          status: 'completed' as const,
          comfyUrl: COMFY,
          images: promptId.startsWith('clip-')
            ? [{ filename: `${promptId}.mp4`, subfolder: '', type: 'output' }]
            : [{ filename: `${promptId}.png`, subfolder: '', type: 'output' }],
        }),
        animate: async ({ sceneId }: { sceneId: string }) => {
          animated.push(sceneId);
          return { promptId: `clip-${sceneId}-${animated.length}`, endPoseNote: '', clipLine: 'abc123' };
        },
        hearClip: async () => ({ wrong: false }),
        clipDrift: async () => ({ drifted: false, reasons: [] }),
      } as never);
      assert.equal(run?.state, 'done');
      const stills = queued.filter(prompt => !/outfit try-on/i.test(prompt));
      assert.equal(stills.length, 1, 'one new still: the Kitchen');
      const kitchen = state.sceneTool.scenes!.find(entry => entry.id === 's1')!;
      const made = kitchen.takes.find(take => take.id !== 'k-old')!;
      assert.ok(made, 'the new take is there, beside yours');
      assert.equal(kitchen.keptTakeId, 'k-old', 'your kept take stays kept');
      assert.deepEqual(kitchen.keptBy, { takeId: 'k-old', by: 'hand' });
      assert.equal(made.note, undefined, 'no "Kept by the run" note on the new take');
      assert.deepEqual(staleGroups(made, kitchen), []);
      // Neither the new take nor yours animated; the Window (kept before the keeper was recorded:
      // read as yours) keeps its old clip.
      assert.deepEqual(animated, []);
      const window = state.sceneTool.scenes!.find(entry => entry.id === 's2')!;
      assert.equal(window.keptTakeId, 'w-1');
      assert.equal(window.takes.find(take => take.id === 'w-1')!.clipUrl, '/w-old.mp4');
      // What it did.
      const { runStaleKeptEntries } = await import('./scene-run');
      const lines = runStaleKeptEntries(run, state.sceneTool.scenes!).map(entry => entry.line);
      const at = kitchen.takes.findIndex(take => take.id === made.id) + 1;
      assert.deepEqual(lines, [
        `${kitchen.name}: your kept take was made before the beat changed; take ${at} is new`,
        `${window.name}: your kept take’s clip was made before the line changed; not animated over your choice`,
      ]);
      assert.equal(run?.outcomes?.s1, 'landed');
      assert.equal(run?.outcomes?.s2, 'skipped');
    } finally {
      globalThis.fetch = original;
    }
  });

  it('Animate the previews on the server: each preview animated at Draft, filed on it, never kept', async () => {
    const original = globalThis.fetch;
    const previewOf = (id: string) => ({
      takes: [{ id: `${id}-p`, promptId: `${id}-p`, imageUrl: `/${id}.png`, at: 1, tier: 'preview' }],
    });
    const { bundle, deps, queued } = await harness(tool => {
      Object.assign(tool.scenes[0]!, previewOf('s1'));
      Object.assign(tool.scenes[1]!, previewOf('s2'));
      tool.run.auto = { keep: false, redo: 0, animate: false };
      Object.assign(tool.run, { animatePreviews: true, onServer: true });
    });
    globalThis.fetch = deps.fetchImpl;
    try {
      const { runSceneRunOnServer, serverRunState } = await import('./run-loop-server');
      const state = serverRunState(bundle as never)!;
      const asked: Array<{ sceneId: string; draft: unknown; card: unknown }> = [];
      const run = await runSceneRunOnServer(bundle as never, state, {
        ...deps,
        checkTake: async () => undefined,
        jobStatus: async (promptId: string) => ({
          promptId,
          status: 'completed' as const,
          comfyUrl: COMFY,
          images: [{ filename: `${promptId}.mp4`, subfolder: '', type: 'output' }],
        }),
        animate: async ({ sceneId, options, state: now }: { sceneId: string; options?: Record<string, unknown>; state: { sceneTool: { stills?: Array<{ promptId?: string }> } } }) => {
          asked.push({ sceneId, draft: options?.draft, card: now.sceneTool.stills?.[0]?.promptId });
          return { promptId: `clip-${sceneId}`, endPoseNote: '' };
        },
      } as never);
      assert.equal(run?.state, 'done');
      assert.deepEqual(asked, [
        { sceneId: 's1', draft: true, card: 's1-p' },
        { sceneId: 's2', draft: true, card: 's2-p' },
      ]);
      assert.equal(queued.length, 0, 'no still rendered');
      for (const id of ['s1', 's2']) {
        const scene = state.sceneTool.scenes!.find(entry => entry.id === id)!;
        assert.match(scene.takes[0]!.clipUrl ?? '', new RegExp(`clip-${id}\\.mp4`));
        assert.equal(scene.keptTakeId, undefined, 'a preview is never kept');
        assert.equal(run?.outcomes?.[id], 'landed');
      }
    } finally {
      globalThis.fetch = original;
    }
  });
});

describe('a covered moment cut from its wide on a server run (Cover this moment)', () => {
  const masterKept = {
    takes: [{ id: 'wide-t', promptId: 'wide-t', imageUrl: '/wide.png', at: 1 }],
    keptTakeId: 'wide-t',
  };
  const plan = (tool: ReturnType<typeof sceneTool>) => {
    Object.assign(tool.scenes[0]!, masterKept);
    tool.run.skipKept = true;
    tool.run.auto = { keep: true, redo: 0, animate: false };
    (tool.run as { masterCuts?: unknown }).masterCuts = { s2: { master: 's1', who: 'lead', shot: 'head' } };
  };

  it('its close is cut from the kept wide and kept, nothing rendered', async () => {
    const original = globalThis.fetch;
    const { bundle, deps, queued } = await harness(plan);
    globalThis.fetch = deps.fetchImpl;
    try {
      const { runSceneRunOnServer, serverRunState } = await import('./run-loop-server');
      const state = serverRunState(bundle as never)!;
      const asked: unknown[] = [];
      const run = await runSceneRunOnServer(bundle as never, state, {
        ...deps,
        checkTake: async () => undefined,
        cutFromMaster: async (input: unknown) => {
          asked.push(input);
          return { imageUrl: '/api/comfyui/view?filename=cut.png&subfolder=&type=output' };
        },
      } as never);
      assert.equal(run?.state, 'done');
      assert.deepEqual(asked, [{ masterUrl: '/wide.png', masterEntryId: 'wide-t', cut: { who: 'lead', shot: 'head' }, shot: 'Window' }]);
      assert.equal(queued.length, 0, 'no still rendered');
      const s2 = state.sceneTool.scenes!.find(entry => entry.id === 's2')!;
      const kept = s2.takes.find(take => take.id === s2.keptTakeId);
      assert.match(kept?.id ?? '', /^master-lead-head-/);
      // Its id is its job id: the card's still carries it, so its clip knows who it shows.
      assert.equal(kept?.promptId, kept?.id);
      assert.match(kept?.imageUrl ?? '', /cut\.png/);
      assert.deepEqual(Object.keys(run?.masterCuts ?? {}), []);
      assert.ok(run?.log.some(entry => /cut from its wide/.test(entry.detail ?? '')));
      // What it was cut from (stale takes): the shot as it was, and the wide's kept take.
      const { masterCutMadeFrom, keptTakeStaleness } = await import('./take-made-from');
      const s1 = state.sceneTool.scenes!.find(entry => entry.id === 's1')!;
      assert.deepEqual(
        { madeFrom: kept?.madeFrom, cutFrom: kept?.cutFrom },
        masterCutMadeFrom(s2, s1)
      );
      assert.equal(kept?.cutFrom?.take, 'wide-t');
      assert.deepEqual(keptTakeStaleness(s2, state.sceneTool.scenes).still, []);
      // The wide rendered again: the cut is marked.
      const redone = { ...s1, takes: [...s1.takes, { id: 'wide-2', imageUrl: '/wide2.png', at: 9 }], keptTakeId: 'wide-2' };
      assert.deepEqual(keptTakeStaleness(s2, [redone, s2]).still, ['master']);
    } finally {
      globalThis.fetch = original;
    }
  });

  it('a cut you kept by hand whose wide changed: cut again beside it, yours stays kept', async () => {
    const original = globalThis.fetch;
    const { masterTakePrint } = await import('./take-made-from');
    const { bundle, deps, queued } = await harness(tool => {
      plan(tool);
      const mine = {
        id: 'master-lead-head-old',
        promptId: 'master-lead-head-old',
        imageUrl: '/old-cut.png',
        at: 1,
        cutFrom: {
          scene: 's1',
          take: 'wide-old',
          print: masterTakePrint({ id: 'wide-old', imageUrl: '/wide-old.png' }),
        },
      };
      Object.assign(tool.scenes[1]!, {
        takes: [mine],
        keptTakeId: mine.id,
        keptBy: { takeId: mine.id, by: 'hand' },
      });
    });
    globalThis.fetch = deps.fetchImpl;
    try {
      const { runSceneRunOnServer, serverRunState } = await import('./run-loop-server');
      const state = serverRunState(bundle as never)!;
      const run = await runSceneRunOnServer(bundle as never, state, {
        ...deps,
        checkTake: async () => undefined,
        cutFromMaster: async () => ({
          imageUrl: '/api/comfyui/view?filename=cut.png&subfolder=&type=output',
        }),
      } as never);
      assert.equal(run?.state, 'done');
      assert.equal(queued.length, 0, 'no still rendered');
      const s2 = state.sceneTool.scenes!.find(entry => entry.id === 's2')!;
      assert.equal(s2.keptTakeId, 'master-lead-head-old', 'your take stays kept');
      assert.equal(s2.takes.length, 2, 'the new cut beside it');
      const fresh = s2.takes.find(take => take.id !== 'master-lead-head-old')!;
      assert.equal(fresh.cutFrom?.take, 'wide-t');
      assert.deepEqual(run?.staleKept?.s2, {
        takeId: 'master-lead-head-old',
        still: ['master'],
        newTakeId: fresh.id,
      });
    } finally {
      globalThis.fetch = original;
    }
  });

  it('a wide with no detail-pass settings: named, never cut soft — the shot is rendered on its own', async () => {
    const original = globalThis.fetch;
    const { bundle, deps, queued } = await harness(plan);
    globalThis.fetch = deps.fetchImpl;
    try {
      const { runSceneRunOnServer, serverRunState } = await import('./run-loop-server');
      const state = serverRunState(bundle as never)!;
      const run = await runSceneRunOnServer(bundle as never, state, {
        ...deps,
        checkTake: async () => undefined,
        cutFromMaster: async () => ({ noDetail: true, reason: 'no settings' }),
      } as never);
      assert.equal(run?.state, 'done');
      assert.equal(queued.length, 1, 'rendered on its own');
      assert.ok(
        run?.log.some(entry => /not cut from its wide — its wide has no Qwen-Image 2\.1 settings/.test(entry.detail ?? ''))
      );
      const s2 = state.sceneTool.scenes!.find(entry => entry.id === 's2')!;
      assert.ok(s2.keptTakeId && !s2.keptTakeId.startsWith('master-'));
    } finally {
      globalThis.fetch = original;
    }
  });
});

describe("a scene's screen direction on a server run (screen-sides.ts)", () => {
  it('read from its first kept two-person take; her single after it looks the other way', async () => {
    const original = globalThis.fetch;
    const from = { scriptId: 'sc', sceneId: 'int-kitchen-evening' };
    const { bundle, deps } = await harness(tool => {
      Object.assign(tool.scenes[0]!, {
        allowCompanions: true,
        slot: { ...tool.scenes[0]!.slot, poseLead: 'left', poseLook: 'partner' },
        fromScript: { ...from, shotId: 'a' },
      });
      Object.assign(tool.scenes[1]!, {
        slot: { ...tool.scenes[1]!.slot, poseLook: 'partner' },
        fromScript: { ...from, shotId: 'b' },
      });
      tool.slots = [tool.scenes[0]!.slot as never];
      tool.run.auto = { keep: true, redo: 0, animate: false };
    });
    globalThis.fetch = deps.fetchImpl;
    try {
      const { runSceneRunOnServer, serverRunState } = await import('./run-loop-server');
      const state = serverRunState(bundle as never)!;
      const run = await runSceneRunOnServer(bundle as never, state, {
        ...deps,
        // Her face found on the right in the two-shot (drafted left): the scene's side is right.
        checkTake: async ({ sceneId }: { sceneId: string }) =>
          sceneId === 's1' ? { at: 1, face: 0.5, faceMiss: false, faceSide: 'right' } : { at: 1, face: 0.6, faceMiss: false },
      } as never);
      assert.equal(run?.state, 'done');
      assert.deepEqual((state.sceneTool as { scriptSides?: unknown }).scriptSides, { 'sc|int-kitchen-evening': { lead: 'right' } });
      // Her alone after it: turned to the left, where he stands in the two-shots.
      const s2 = state.sceneTool.scenes!.find(entry => entry.id === 's2')!;
      assert.equal(s2.slot.poseLookSide, 'left');
      assert.ok(run?.log.some(entry => /the scene's sides — her on the right/.test(entry.detail ?? '')));
    } finally {
      globalThis.fetch = original;
    }
  });
});

describe('a take ComfyUI ran out of memory on (the LLM unloaded, tried once more)', () => {
  const OOM =
    'KSamplerAdvanced #12: Allocation on device 0 would exceed allowed memory. (out of memory)';
  const landedOr = (fail: (promptId: string) => string | null) => async (promptId: string) => {
    const message = fail(promptId);
    return message
      ? { promptId, status: 'error' as const, statusMessage: message, comfyUrl: COMFY }
      : {
          promptId,
          status: 'completed' as const,
          comfyUrl: COMFY,
          images: promptId.startsWith('clip-')
            ? [{ filename: `${promptId}.mp4`, subfolder: '', type: 'output' }]
            : [{ filename: `${promptId}.png`, subfolder: '', type: 'output' }],
        };
  };

  it('a still: the LLM unloaded, a new take of the Scene queued, it lands — counted recovered', async () => {
    const original = globalThis.fetch;
    const { bundle, deps, queued, patches } = await harness(tool => {
      tool.run.items = [{ sceneId: 's1', include: true }];
    });
    globalThis.fetch = deps.fetchImpl;
    try {
      const { runSceneRunOnServer, serverRunState } = await import('./run-loop-server');
      const { outOfMemoryLine } = await import('./run-oom');
      const state = serverRunState(bundle as never)!;
      let freed = 0;
      const run = await runSceneRunOnServer(bundle as never, state, {
        ...deps,
        checkTake: async () => ({ outfitChecked: true, face: 0.8 }),
        jobStatus: landedOr(promptId => (promptId === 'job-1' ? OOM : null)),
        freeLlmForOom: async () => {
          freed += 1;
          return { freed: ['run-vision-model'], alsoLoaded: [] };
        },
      } as never);
      assert.equal(run?.state, 'done');
      assert.equal(freed, 1, 'the LLM unloaded once');
      assert.equal(queued.length, 2, 'the take, and its one retry');
      assert.deepEqual(run?.outcomes, { s1: 'landed' });
      assert.deepEqual(run?.outOfMemory, { takes: 1, recovered: 1 });
      assert.equal(
        outOfMemoryLine(run?.outOfMemory),
        'Out of memory: 1 take — the LLM was unloaded and it was retried once (1 recovered).'
      );
      assert.ok(
        run?.log.some(
          entry => entry.event === 'redo' && /ran out of memory — the LLM was unloaded/.test(entry.detail ?? '')
        )
      );
      const takes = patches.flatMap(
        patch => (patch as { takes?: Array<{ promptId: string; status: string }> }).takes ?? []
      );
      assert.ok(takes.some(take => take.promptId === 'job-1' && take.status === 'error'));
    } finally {
      globalThis.fetch = original;
    }
  });

  it('only once per take: its retry out of memory too stops the run as a failed take', async () => {
    const original = globalThis.fetch;
    const { bundle, deps, queued } = await harness(tool => {
      tool.run.items = [{ sceneId: 's1', include: true }];
    });
    globalThis.fetch = deps.fetchImpl;
    try {
      const { runSceneRunOnServer, serverRunState } = await import('./run-loop-server');
      const state = serverRunState(bundle as never)!;
      let freed = 0;
      const run = await runSceneRunOnServer(bundle as never, state, {
        ...deps,
        checkTake: async () => ({ outfitChecked: true, face: 0.8 }),
        jobStatus: landedOr(() => OOM),
        freeLlmForOom: async () => {
          freed += 1;
        },
      } as never);
      assert.equal(run?.state, 'paused');
      assert.equal(freed, 1);
      assert.equal(queued.length, 2, 'retried once, not again');
      assert.deepEqual(run?.outOfMemory, { takes: 1, recovered: 0 });
      assert.match(run?.stopReason ?? '', /take failed/);
    } finally {
      globalThis.fetch = original;
    }
  });

  it('its retry out of memory again with a model loaded by hand: named on the take and in What it did', async () => {
    const original = globalThis.fetch;
    const { bundle, deps } = await harness(tool => {
      tool.run.items = [{ sceneId: 's1', include: true }];
    });
    globalThis.fetch = deps.fetchImpl;
    try {
      const { runSceneRunOnServer, serverRunState } = await import('./run-loop-server');
      const { outOfMemoryLine } = await import('./run-oom');
      const state = serverRunState(bundle as never)!;
      const run = await runSceneRunOnServer(bundle as never, state, {
        ...deps,
        checkTake: async () => ({ outfitChecked: true, face: 0.8 }),
        jobStatus: landedOr(() => OOM),
        // The run's model unloaded; one loaded by hand left alone and still taking room.
        freeLlmForOom: async () => ({ freed: ['run-model'], alsoLoaded: ['my-chat-model'] }),
      } as never);
      assert.equal(run?.state, 'paused');
      assert.deepEqual(run?.outOfMemory, { takes: 1, recovered: 0, alsoLoaded: ['my-chat-model'] });
      assert.match(
        run?.stopReason ?? '',
        /out of memory; my-chat-model is also loaded and is taking room/
      );
      assert.match(
        outOfMemoryLine(run?.outOfMemory),
        /Still out of memory; my-chat-model is also loaded and is taking room\.$/
      );
    } finally {
      globalThis.fetch = original;
    }
  });

  it('another error, or no way to unload the LLM: not retried, not counted (as before)', async () => {
    const original = globalThis.fetch;
    globalThis.fetch = (await harness()).deps.fetchImpl;
    try {
      const { runSceneRunOnServer, serverRunState } = await import('./run-loop-server');
      for (const [message, withFree] of [
        ['VAEDecode #8: CUDA error: an illegal memory access was encountered', true],
        [OOM, false],
      ] as const) {
        const { bundle, deps, queued } = await harness(tool => {
          tool.run.items = [{ sceneId: 's1', include: true }];
        });
        let freed = 0;
        const run = await runSceneRunOnServer(bundle as never, serverRunState(bundle as never)!, {
          ...deps,
          checkTake: async () => ({ outfitChecked: true, face: 0.8 }),
          jobStatus: landedOr(() => message),
          ...(withFree ? { freeLlmForOom: async () => void (freed += 1) } : {}),
        } as never);
        assert.equal(run?.state, 'paused', message);
        assert.equal(freed, 0);
        assert.equal(queued.length, 1);
        assert.equal(run?.outOfMemory, undefined);
      }
    } finally {
      globalThis.fetch = original;
    }
  });

  it('a failed still is filed with the prompt and model it was queued with, as a landed one (#318)', async () => {
    const original = globalThis.fetch;
    const { bundle, deps, queued, patches } = await harness(tool => {
      tool.run.items = [{ sceneId: 's1', include: true }];
    });
    globalThis.fetch = deps.fetchImpl;
    try {
      const { runSceneRunOnServer, serverRunState } = await import('./run-loop-server');
      // job-1 out of memory (the retry path), job-2 another error (the "stopped there" path).
      const run = await runSceneRunOnServer(bundle as never, serverRunState(bundle as never)!, {
        ...deps,
        checkTake: async () => ({ outfitChecked: true, face: 0.8 }),
        jobStatus: landedOr(promptId =>
          promptId === 'job-1' ? OOM : 'VAEDecode #8: CUDA error: an illegal memory access was encountered'
        ),
        freeLlmForOom: async () => undefined,
      } as never);
      assert.equal(run?.state, 'paused');
      assert.equal(queued.length, 2);
      const takes = patches.flatMap(
        patch =>
          (patch as { takes?: Array<{ promptId: string; status: string; prompt?: string; model?: string }> })
            .takes ?? []
      );
      const failed = takes.filter(take => take.status === 'error');
      assert.deepEqual(
        failed.map(take => take.promptId),
        ['job-1', 'job-2']
      );
      // The same Scene landing: what its take is filed with (the report's prompt, the engine).
      const ok = await harness(tool => {
        tool.run.items = [{ sceneId: 's1', include: true }];
      });
      await runSceneRunOnServer(ok.bundle as never, serverRunState(ok.bundle as never)!, {
        ...ok.deps,
        checkTake: async () => ({ outfitChecked: true, face: 0.8 }),
      } as never);
      const landed = ok.patches
        .flatMap(
          patch =>
            (patch as { takes?: Array<{ promptId: string; status: string; prompt?: string; model?: string }> })
              .takes ?? []
        )
        .find(take => take.promptId === 'job-1' && take.status === 'completed');
      assert.ok(landed?.prompt && landed.model, 'a landed take carries both');
      for (const [index, take] of failed.entries()) {
        assert.ok(take.prompt && queued[index]!.includes(take.prompt), `${take.promptId}: its prompt as queued`);
        assert.equal(take.prompt, landed.prompt, `${take.promptId}: the prompt a landed take is filed with`);
        assert.equal(take.model, landed.model, `${take.promptId}: the model a landed take is filed with`);
      }
    } finally {
      globalThis.fetch = original;
    }
  });

  it('a clip: queued again once after the LLM is unloaded, filed on the kept take', async () => {
    const original = globalThis.fetch;
    const { bundle, deps } = await harness(tool => {
      tool.run.items = [{ sceneId: 's1', include: true }];
      tool.run.auto = { keep: true, redo: 0, animate: true };
    });
    globalThis.fetch = deps.fetchImpl;
    try {
      const { runSceneRunOnServer, serverRunState } = await import('./run-loop-server');
      const state = serverRunState(bundle as never)!;
      let clips = 0;
      let freed = 0;
      const run = await runSceneRunOnServer(bundle as never, state, {
        ...deps,
        checkTake: async () => ({ outfitChecked: true, face: 0.9 }),
        jobStatus: landedOr(promptId =>
          promptId === 'clip-1' ? 'LTXVSampler #40: CUDA out of memory. Tried to allocate 2.00 GiB' : null
        ),
        animate: async () => {
          clips += 1;
          return { promptId: `clip-${clips}`, endPoseNote: '' };
        },
        hearClip: async () => ({ wrong: false }),
        clipDrift: async () => ({ drifted: false, reasons: [] }),
        freeLlmForOom: async () => {
          freed += 1;
        },
      } as never);
      assert.equal(run?.state, 'done');
      assert.equal(clips, 2);
      assert.equal(freed, 1);
      assert.deepEqual(run?.outOfMemory, { takes: 1, recovered: 1 });
      const kitchen = state.sceneTool.scenes!.find(entry => entry.id === 's1')!;
      const kept = kitchen.takes.find(take => take.id === kitchen.keptTakeId)!;
      assert.equal(kept.clipPromptId, 'clip-2');
    } finally {
      globalThis.fetch = original;
    }
  });

  it('Auto-retry on out of memory off in Settings (audit B8): a still fails as any take, no LLM unloaded, no retry', async () => {
    const original = globalThis.fetch;
    const { bundle, deps, queued } = await harness(tool => {
      tool.run.items = [{ sceneId: 's1', include: true }];
    });
    bundle.queue.shared.autoRetryOnOom = false;
    globalThis.fetch = deps.fetchImpl;
    try {
      const { runSceneRunOnServer, serverRunState } = await import('./run-loop-server');
      const state = serverRunState(bundle as never)!;
      let freed = 0;
      const run = await runSceneRunOnServer(bundle as never, state, {
        ...deps,
        checkTake: async () => ({ outfitChecked: true, face: 0.8 }),
        jobStatus: landedOr(promptId => (promptId === 'job-1' ? OOM : null)),
        freeLlmForOom: async () => {
          freed += 1;
        },
      } as never);
      assert.equal(freed, 0, 'the LLM left loaded');
      assert.equal(queued.length, 1, 'not tried again');
      assert.equal(run?.state, 'paused');
      assert.match(run?.stopReason ?? '', /take failed/);
      assert.equal(run?.outOfMemory, undefined, 'not counted as a retry');
    } finally {
      globalThis.fetch = original;
    }
  });

  /** A still out of memory once, its retry landing: the profile each job went out at, and the run. */
  const stillRetry = async (
    shared: Record<string, unknown>,
    opts: { freed?: string[]; retryOom?: boolean; freeVramAfterMax?: boolean } = {}
  ) => {
    const original = globalThis.fetch;
    const { bundle, deps, patches } = await harness(tool => {
      tool.run.items = [{ sceneId: 's1', include: true }];
    });
    Object.assign(bundle.queue.shared, shared);
    globalThis.fetch = deps.fetchImpl;
    const profiles: string[] = [];
    try {
      const { runSceneRunOnServer, serverRunState } = await import('./run-loop-server');
      const state = serverRunState(bundle as never)!;
      let freed = 0;
      let jobs = 0;
      // What happened, in order: each job queued (at its profile), each one landing or failing,
      // the LLM unloaded, and ComfyUI freed (Free VRAM after Max, audit B9).
      const events: string[] = [];
      const queue = async (body: { comfy?: { queueQualityProfile?: string } }) => {
        jobs += 1;
        const profile = body?.comfy?.queueQualityProfile ?? '?';
        profiles.push(profile);
        events.push(`queue job-${jobs} ${profile}`);
        return { ok: true, promptId: `job-${jobs}` } as never;
      };
      const landed = landedOr(promptId =>
        promptId === 'job-1' || (opts.retryOom && promptId === 'job-2') ? OOM : null
      );
      // The run's steps as renderOnServer makes them (sign-in off; ComfyUI idle).
      const { freeVramAfterMaxSteps } = await import('./run-free-vram-server');
      const steps = freeVramAfterMaxSteps({
        enabled: opts.freeVramAfterMax,
        comfyUrl: COMFY,
        scope: 'global',
        queue: queue as never,
        readQueue: async () => ({ running: 0, pending: 0 }),
        free: async () => (events.push('free ComfyUI'), true),
      });
      const run = await runSceneRunOnServer(bundle as never, state, {
        ...deps,
        queue: steps.queue,
        checkTake: async () => ({ outfitChecked: true, face: 0.8 }),
        jobStatus: async (promptId: string) => {
          const status = await landed(promptId);
          if (!events.includes(`${promptId} ${status.status}`)) {
            events.push(`${promptId} ${status.status}`);
          }
          await steps.seen(status as never, promptId);
          return status;
        },
        freeLlmForOom: async () => {
          freed += 1;
          events.push('unload LLM');
          return { freed: opts.freed ?? [], alsoLoaded: [] };
        },
        freeVramCounts: steps.counts,
      } as never);
      const takes = patches.flatMap(
        patch => (patch as { takes?: Array<{ promptId: string; queueNotes?: string[] }> }).takes ?? []
      );
      const redo = run?.log.find(entry => entry.event === 'redo')?.detail ?? '';
      return {
        run,
        freed,
        profiles,
        events,
        redo,
        notes: takes.find(take => take.promptId === 'job-2')?.queueNotes ?? [],
      };
    } finally {
      globalThis.fetch = original;
    }
  };

  it('B8: the unload freed the run’s own model: tried once more at the same quality, no note', async () => {
    const { profiles, notes, freed, redo } = await stillRetry(
      { queueQualityProfile: 'max', toolQueueQualityProfiles: {}, oomRetryDowngrade: true },
      { freed: ['run-vision-model'] }
    );
    assert.deepEqual(profiles, ['max', 'max']);
    assert.equal(freed, 1);
    assert.ok(!notes.some(note => note.includes('(out of memory)')));
    assert.match(redo, /— the LLM was unloaded and the take tried once more$/);
  });

  it('B8: nothing freed, Retry at lower quality on: tried once more at Good, the take says Best → Good', async () => {
    const { run, freed, profiles, notes, redo } = await stillRetry({
      queueQualityProfile: 'max',
      toolQueueQualityProfiles: {},
      oomRetryDowngrade: true,
    });
    assert.deepEqual(profiles, ['max', 'final']);
    assert.equal(freed, 1, 'unloaded first, as always');
    assert.equal(run?.state, 'done');
    assert.deepEqual(run?.outOfMemory, { takes: 1, recovered: 1 }, 'counted as before');
    assert.ok(notes.includes('Best → Good (out of memory)'), JSON.stringify(notes));
    assert.equal(
      redo,
      "Kitchen: ComfyUI ran out of memory; no model of the run's was loaded to unload, so the take was tried once more at Good"
    );
  });

  it('B8: nothing freed, Retry at lower quality off: tried once more at the same quality', async () => {
    const { profiles, notes, freed, redo } = await stillRetry({
      queueQualityProfile: 'max',
      toolQueueQualityProfiles: {},
      oomRetryDowngrade: false,
    });
    assert.deepEqual(profiles, ['max', 'max']);
    assert.equal(freed, 1);
    assert.ok(!notes.some(note => note.includes('(out of memory)')));
    assert.equal(
      redo,
      "Kitchen: ComfyUI ran out of memory; no model of the run's was loaded to unload, so the take was tried once more"
    );
  });

  it('B8: at most one retry, whichever way it went', async () => {
    for (const [downgrade, freedList] of [
      [true, []],
      [true, ['run-model']],
      [false, []],
    ] as const) {
      const { profiles, run, freed } = await stillRetry(
        { queueQualityProfile: 'max', toolQueueQualityProfiles: {}, oomRetryDowngrade: downgrade },
        { freed: [...freedList], retryOom: true }
      );
      assert.equal(profiles.length, 2, `${downgrade} ${freedList.join()}: one retry`);
      assert.equal(freed, 1);
      assert.equal(run?.state, 'paused');
    }
  });

  it('B8 + B9: Free VRAM after Max frees ComfyUI only after a Max job lands, never between an out-of-memory take and its retry', async () => {
    const shared = { queueQualityProfile: 'max', toolQueueQualityProfiles: {}, freeVramAfterMax: true };
    // The unload freed the run's model: tried once more at Max; that retry landing frees ComfyUI.
    const atMax = await stillRetry(
      { ...shared, oomRetryDowngrade: true },
      { freed: ['run-vision-model'], freeVramAfterMax: true }
    );
    assert.deepEqual(atMax.events, [
      'queue job-1 max',
      'job-1 error',
      'unload LLM',
      'queue job-2 max',
      'job-2 completed',
      'free ComfyUI',
    ]);
    assert.deepEqual(atMax.run?.freeVram, { freed: 1 });
    // Nothing freed, Retry at lower quality on: the retry goes at Good, and a Good job does not
    // free ComfyUI (the page's rule, freesVramAfterMax).
    const lowered = await stillRetry(
      { ...shared, oomRetryDowngrade: true },
      { freeVramAfterMax: true }
    );
    assert.deepEqual(lowered.events, [
      'queue job-1 max',
      'job-1 error',
      'unload LLM',
      'queue job-2 final',
      'job-2 completed',
    ]);
    assert.equal(lowered.run?.freeVram, undefined);
    // Nothing freed, lower quality off: tried again at Max; freed once, after it lands.
    const same = await stillRetry(
      { ...shared, oomRetryDowngrade: false },
      { freeVramAfterMax: true }
    );
    assert.deepEqual(same.events.slice(-3), ['queue job-2 max', 'job-2 completed', 'free ComfyUI']);
    assert.equal(same.events.filter(event => event === 'free ComfyUI').length, 1);
    // Its retry out of memory too: no Max job landed, so nothing is freed.
    const twice = await stillRetry(
      { ...shared, oomRetryDowngrade: false },
      { freeVramAfterMax: true, retryOom: true }
    );
    assert.ok(!twice.events.includes('free ComfyUI'), twice.events.join(' | '));
    // Auto-retry off: the Max take fails, no retry and no free.
    const off = await stillRetry(
      { ...shared, autoRetryOnOom: false, oomRetryDowngrade: true },
      { freeVramAfterMax: true }
    );
    assert.deepEqual(off.events, ['queue job-1 max', 'job-1 error']);
  });

  it('B8: the take’s note is built from the quality labels', async () => {
    const { oomLoweredNote } = await import('./run-loop-server');
    const { formatQueueQualityProfileLabel } = await import('../queue/quality-profile');
    assert.equal(oomLoweredNote('max', 'final'), 'Best → Good (out of memory)');
    assert.equal(
      oomLoweredNote('final', 'draft'),
      `${formatQueueQualityProfileLabel('final')} → ${formatQueueQualityProfileLabel('draft')} (out of memory)`
    );
  });

  it('B8 parity: nothing freed, the same settings give the same retry on the page and on a run (decideOomRetry)', async () => {
    const { decideOomRetry } = await import('../queue/oom-retry');
    const seen = new Set<string>();
    for (const asked of ['max', 'final', 'draft'] as const) {
      for (const downgrade of [true, false]) {
        const { profiles } = await stillRetry({
          queueQualityProfile: asked,
          toolQueueQualityProfiles: {},
          oomRetryDowngrade: downgrade,
        });
        // The page's decision (attemptOomAutoRetry) for a job queued at the profile it went at.
        const first = profiles[0] as 'max' | 'final' | 'draft';
        seen.add(first);
        const page = decideOomRetry({
          statusMessage: OOM,
          queueQualityProfile: first,
          alreadyRetried: false,
          autoRetryOnOom: true,
          downgradeEnabled: downgrade,
        });
        const expected = page.action === 'downgrade' ? page.nextProfile : first;
        assert.deepEqual(profiles, [first, expected], `${first}, lower quality ${downgrade}`);
      }
    }
    assert.ok(seen.has('max') && seen.has('final'), [...seen].join());
    const loop = fs.readFileSync(new URL('./run-loop-server.ts', import.meta.url), 'utf8');
    assert.match(loop, /decideOomRetry\(\{/, 'the run calls the page’s decision, not a copy');
  });

  it('Auto-retry on out of memory off: a clip is not queued again either', async () => {
    const original = globalThis.fetch;
    const { bundle, deps } = await harness(tool => {
      tool.run.items = [{ sceneId: 's1', include: true }];
      tool.run.auto = { keep: true, redo: 0, animate: true };
    });
    bundle.queue.shared.autoRetryOnOom = false;
    globalThis.fetch = deps.fetchImpl;
    try {
      const { runSceneRunOnServer, serverRunState } = await import('./run-loop-server');
      const state = serverRunState(bundle as never)!;
      let clips = 0;
      let freed = 0;
      const run = await runSceneRunOnServer(bundle as never, state, {
        ...deps,
        checkTake: async () => ({ outfitChecked: true, face: 0.9 }),
        jobStatus: landedOr(promptId =>
          promptId === 'clip-1' ? 'LTXVSampler #40: CUDA out of memory. Tried to allocate 2.00 GiB' : null
        ),
        animate: async () => {
          clips += 1;
          return { promptId: `clip-${clips}`, endPoseNote: '' };
        },
        hearClip: async () => ({ wrong: false }),
        clipDrift: async () => ({ drifted: false, reasons: [] }),
        freeLlmForOom: async () => {
          freed += 1;
        },
      } as never);
      assert.equal(clips, 1, 'one clip, not queued again');
      assert.equal(freed, 0);
      assert.equal(run?.outOfMemory, undefined);
      // On (the default, unset): as before — tried once more (the test above).
    } finally {
      globalThis.fetch = original;
    }
  });
});

describe('the adult check on a server run’s clips (2026-12-08)', () => {
  /** Two kept takes to animate; `held` answers for s1's still, asked the nth time. */
  const waitingRun = async (
    held: (asked: number, state: { sceneTool: unknown }) => string | { state: string; unreadable?: true } | null,
    more: Record<string, unknown> = {},
    setUp?: (tool: { scenes: Array<Record<string, unknown>>; run: Record<string, unknown> }) => void
  ) => {
    const original = globalThis.fetch;
    const kept = (id: string) => ({
      takes: [{ id: `${id}-t`, promptId: `${id}-t`, imageUrl: `/${id}.png`, at: 1 }],
      keptTakeId: `${id}-t`,
    });
    const { bundle, deps } = await harness(tool => {
      Object.assign(tool.scenes[0]!, kept('s1'));
      Object.assign(tool.scenes[1]!, kept('s2'));
      tool.run.skipKept = true;
      tool.run.auto = { keep: true, redo: 0, animate: true };
      (tool.run as { onServer?: boolean }).onServer = true;
      setUp?.(tool as never);
    });
    globalThis.fetch = deps.fetchImpl;
    try {
      const { runSceneRunOnServer, serverRunState } = await import('./run-loop-server');
      const state = serverRunState(bundle as never)!;
      const animated: string[] = [];
      let asked = 0;
      let slept = 0;
      const run = await runSceneRunOnServer(bundle as never, state, {
        ...deps,
        sleep: async () => void (slept += 1),
        checkTake: async () => undefined,
        jobStatus: async (promptId: string) => ({
          promptId,
          status: 'completed' as const,
          comfyUrl: COMFY,
          images: [{ filename: `${promptId}.mp4`, subfolder: '', type: 'output' }],
        }),
        animate: async ({ sceneId }: { sceneId: string }) => {
          animated.push(sceneId);
          return { promptId: `clip-${sceneId}-${animated.length}`, endPoseNote: '' };
        },
        stillHeld: (still: { promptId?: string }) =>
          still.promptId === 's1-t' ? held((asked += 1), state) : null,
        clipLanded: async () => ({ state: 'clear' as const, reason: 'the picture read as clean' }),
        ...more,
      } as never);
      const scene = state.sceneTool.scenes!.find(entry => entry.id === 's1')!;
      return { run: run!, animated, slept, take: scene.takes[0]! };
    } finally {
      globalThis.fetch = original;
    }
  };

  it('a still only waiting for its check: the other shots go on, and its clip is made once the check lets it go', async () => {
    const { run, animated, take } = await waitingRun(asked => (asked <= 3 ? 'pending' : null));
    assert.equal(run.state, 'done');
    assert.deepEqual(animated, ['s2', 's1']);
    assert.match(take.clipUrl ?? '', /clip-s1-2\.mp4/);
    assert.equal(take.clipFailed, undefined);
    assert.equal(run.outcomes?.s1, 'landed');
    assert.equal(run.flagged?.s1, undefined, 'nothing left to check');
    assert.equal(run.clipFailed?.s1, undefined);
    assert.ok(run.log.some(entry => /its still’s check is done — its clip is made now$/.test(entry.detail ?? '')));
  });

  it('a check that never answers: looked at again for a while, then the run ends with the clip not made', async () => {
    const { run, animated, slept, take } = await waitingRun(() => 'pending');
    assert.equal(run.state, 'done');
    assert.deepEqual(animated, ['s2'], 'never animated while held');
    assert.equal(slept >= 10 && slept <= 60, true, `waited ${slept} times`);
    assert.equal(take.clipUrl, undefined);
    assert.equal(take.clipFailed, 'its still is held for the adult check');
    assert.equal(run.outcomes?.s1, 'failed');
  });

  it('a still the check refused, or a record that can’t be read: not waited for, never animated', async () => {
    for (const answer of ['withheld', { state: 'withheld' }, { state: 'pending', unreadable: true as const }]) {
      const { run, animated, slept } = await waitingRun(() => answer);
      assert.equal(run.state, 'done');
      assert.deepEqual(animated, ['s2']);
      assert.equal(slept, 0);
    }
    // Waiting first, refused later: the wait ends there.
    const later = await waitingRun(asked => (asked <= 3 ? 'pending' : 'withheld'));
    assert.deepEqual(later.animated, ['s2']);
    assert.equal(later.run.outcomes?.s1, 'failed');
  });

  it('a clip that talked and couldn’t be made again while its still was checked: made again afterwards', async () => {
    let heard = 0;
    const { run, animated, take } = await waitingRun(asked => (asked >= 2 && asked <= 4 ? 'pending' : null), {
      hearClip: async (kept: { clipPromptId?: string } | null) =>
        kept?.clipPromptId?.startsWith('clip-s1') && (heard += 1) === 1
          ? { wrong: true, transcript: 'Words nobody wrote.' }
          : { wrong: false },
    });
    assert.deepEqual(animated, ['s1', 's2', 's1']);
    assert.match(take.clipUrl ?? '', /clip-s1-3\.mp4/);
    assert.equal(take.rejectedClip, undefined);
    assert.equal(run.flagged?.s1, undefined);
  });

  const wrongOnce = () => {
    let heard = 0;
    return async (kept: { clipPromptId?: string } | null) =>
      kept?.clipPromptId?.startsWith('clip-s1') && (heard += 1) === 1
        ? { wrong: true, transcript: 'Words nobody wrote.' }
        : { wrong: false };
  };
  const withLine = (tool: { scenes: Array<Record<string, unknown>> }) => {
    const scene = tool.scenes[0]!;
    scene.slot = { ...(scene.slot as object), line: 'The kettle is on.' };
  };

  it('a clip that didn’t say its line, its still checked just then: made again afterwards, the check asked for', async () => {
    const asked: unknown[] = [];
    const { run, animated, take } = await waitingRun(
      n => (n >= 3 && n <= 5 ? 'pending' : null),
      { hearClip: wrongOnce(), askStillCheck: (still: unknown) => asked.push(still) },
      withLine as never
    );
    assert.deepEqual(animated, ['s1', 's2', 's1']);
    assert.match(take.clipUrl ?? '', /clip-s1-3\.mp4/);
    assert.equal(take.clipFailed, undefined);
    assert.equal(run.flagged?.s1, undefined);
    assert.equal(run.outcomes?.s1, 'landed');
    assert.deepEqual(asked[0], { promptId: 's1-t', url: '/s1.png' });
    assert.ok(run.log.some(entry => /its clip is made again now$/.test(entry.detail ?? '')));
  });

  it('the same, refused or never answered: its earlier clip stays, never made again', async () => {
    for (const answer of ['withheld', 'pending']) {
      const asked: unknown[] = [];
      const { run, animated, take } = await waitingRun(
        n => (n >= 3 ? answer : null),
        { hearClip: wrongOnce(), askStillCheck: (still: unknown) => asked.push(still) },
        withLine as never
      );
      assert.equal(run.state, 'done');
      assert.deepEqual(animated, ['s1', 's2']);
      assert.match(take.clipUrl ?? '', /clip-s1-1\.mp4/);
      assert.ok(run.flagged?.s1, 'on To check');
      assert.equal(asked.length > 0, answer === 'pending');
    }
  });

  it('approved by you while its still is checked: its clip stays, and What it did says so', async () => {
    for (const when of ['before', 'meanwhile']) {
      let saves = 1;
      let tool: { scenes: Array<{ takes: Array<Record<string, unknown>> }> } = { scenes: [] };
      const { run, animated, take } = await waitingRun(
        (n, state) => {
          tool = state.sceneTool as never;
          return n >= 3 && n <= 5 ? 'pending' : null;
        },
        {
          hearClip: wrongOnce(),
          savedScenes: () => {
            if (!tool.scenes.length) return null;
            const saved = structuredClone(tool);
            const first = saved.scenes[0]!.takes[0]!;
            if (when === 'meanwhile' && first.clipUrl) first.review = 'approved';
            return { ...saved, stamp: (saves += 1) };
          },
        },
        tool => {
          withLine(tool as never);
          if (when === 'before') {
            (tool.scenes[0]!.takes as Array<Record<string, unknown>>)[0]!.review = 'approved';
          }
        }
      );
      const stays = when === 'meanwhile';
      assert.equal(run.state, 'done');
      assert.equal(take.review, 'approved');
      assert.deepEqual(animated, stays ? ['s1', 's2'] : ['s1', 's2', 's1']);
      assert.match(take.clipUrl ?? '', stays ? /clip-s1-1\.mp4/ : /clip-s1-3\.mp4/);
      const said = run.log.filter(entry =>
        /you approved it meanwhile — its clip stays, not made again$/.test(entry.detail ?? '')
      );
      assert.equal(said.length, stays ? 1 : 0);
    }
  });

  it('a clip set aside stays aside when the page saves meanwhile, and is made again after the check', async () => {
    for (const let_go of [true, false]) {
      let saves = 1;
      let tool: { scenes: unknown[] } = { scenes: [] };
      const { run, animated, take } = await waitingRun(
        (n, state) => {
          tool = state.sceneTool as typeof tool;
          return n >= 3 && (n <= 5 || !let_go) ? 'pending' : null;
        },
        {
          hearClip: wrongOnce(),
          // The page saves again and again, and has the clip but not yet that it was set aside.
          savedScenes: () =>
            tool.scenes.length ? { ...structuredClone(tool), stamp: (saves += 1) } : null,
        }
      );
      assert.equal(run.state, 'done');
      assert.deepEqual(animated, let_go ? ['s1', 's2', 's1'] : ['s1', 's2']);
      assert.equal(take.rejectedClip?.reason, let_go ? undefined : 'talked');
      assert.equal(Boolean(take.clipUrl), let_go);
    }
  });

  for (const owner of [null, 'alice']) {
    for (const stored of ['clear', 'withheld', 'none'] as const) {
      it(`by the lists themselves, sign-in ${owner ? 'on' : 'off'}: the page files the still’s pass as its clip renders, the server’s own answer ${stored}`, async () => {
        const { askServerStillCheck, serverStillHold } = await import('./run-clip-adult-server');
        const { upsertGalleryEntries } = await import('../sqlite/gallery');
        const { adultReleasesIdle } = await import('../adult/adult-release-server');
        const { gateFileKey, writeGateVerdict } = await import('../adult/server-verdict-server');
        const { sha256Hex } = await import('../gallery/adult-seal-server');
        const id = `redo-${owner ?? 'all'}-${stored}`;
        const file = { filename: `${id}.png`, subfolder: '', type: 'output' };
        const url = `/api/comfyui/view?${new URLSearchParams(file)}`;
        const bytes = new TextEncoder().encode(`the picture ${id}`);
        const seen: (string | undefined)[] = [];
        const inner = globalThis.fetch;
        const { animated, take } = await waitingRun(
          () => null,
          {
            sleep: () => adultReleasesIdle(),
            hearClip: wrongOnce(),
            animate: async ({ sceneId }: { sceneId: string }) => {
              seen.push(serverStillHold(owner, { promptId: id, url })?.state);
              if (seen.length === 1) {
                const through = globalThis.fetch;
                globalThis.fetch = (async (...args: Parameters<typeof fetch>) =>
                  String(args[0] instanceof Request ? args[0].url : args[0]).includes(`${id}.png`)
                    ? new Response(bytes, { headers: { 'content-type': 'image/png' } })
                    : through(...args)) as typeof fetch;
                if (stored !== 'none') {
                  writeGateVerdict(gateFileKey(file)!, sha256Hex(bytes), stored, ['age', 'bare'], 'answered');
                }
                upsertGalleryEntries(owner ?? '', [
                  {
                    id: `row-${id}`,
                    promptId: id,
                    prompt: 'p',
                    status: 'completed',
                    queuedAt: 1,
                    images: [file],
                    adultCheck: { state: 'passed', at: 1, sha256: sha256Hex(bytes) },
                  },
                ]);
              }
              return { promptId: `clip-${sceneId}-${seen.length}`, endPoseNote: '' };
            },
            stillHeld: (still: { promptId?: string; url?: string }) => serverStillHold(owner, still),
            askStillCheck: (still: { promptId?: string; url?: string }) =>
              askServerStillCheck(owner, still),
          },
          tool => {
            withLine(tool as never);
            tool.scenes.splice(1);
            Object.assign(tool.scenes[0]!, {
              takes: [{ id, promptId: id, imageUrl: url, at: 1 }],
              keptTakeId: id,
            });
          }
        );
        assert.equal(globalThis.fetch, inner);
        assert.deepEqual(animated, []);
        // Made again only on the server's own yes; never while it is held.
        assert.deepEqual(seen, stored === 'clear' ? [undefined, undefined] : [undefined]);
        assert.match(take.clipUrl ?? '', stored === 'clear' ? /clip-s1-2/ : /clip-s1-1/);
      });
    }
  }

  it('made afterwards and talking on every try: set aside and recorded as any such clip is', async () => {
    const { run, take } = await waitingRun(asked => (asked <= 3 ? 'pending' : null), {
      hearClip: async (kept: { clipPromptId?: string } | null) =>
        kept?.clipPromptId?.startsWith('clip-s1')
          ? { wrong: true, transcript: 'Words nobody wrote.' }
          : { wrong: false },
    });
    assert.equal(take.clipUrl, undefined);
    assert.equal(take.rejectedClip?.reason, 'talked');
    assert.equal(run.outcomes?.s1, 'landed');
    assert.ok(run.log.some(entry => /talked on every try — showing the still$/.test(entry.detail ?? '')));
  });

  it('a shot that wants no clip any more when its check is done: left, with what was said of it', async () => {
    const { run, animated, take } = await waitingRun((asked, state) => {
      if (asked < 4) return 'pending';
      const tool = state.sceneTool as { scenes: Array<{ id: string; slot: { placeOnly?: boolean } }> };
      for (const scene of tool.scenes) if (scene.id === 's1') scene.slot.placeOnly = true;
      return null;
    });
    assert.deepEqual(animated, ['s2']);
    assert.equal(take.clipFailed, 'its still is held for the adult check');
    assert.equal(run.outcomes?.s1, 'failed');
    assert.ok(run.clipFailed?.s1, 'its reason stays');
  });

  it('the run’s own time limit isn’t stretched by the wait', async () => {
    let clock = 1_000_000;
    const { slept } = await waitingRun(
      asked => {
        if (asked >= 2) clock += 3_600_000;
        return 'pending';
      },
      { now: () => clock },
      tool => {
        Object.assign(tool.run, { maxMinutes: 30, startedAt: clock });
      }
    );
    assert.equal(slept <= 1, true, `waited ${slept} times`);
  });

  it('stopped before its clip was queued: said as stopped, not as a clip that didn’t queue', async () => {
    let stop: string | null = null;
    const { run, take } = await waitingRun(() => null, {
      shouldStop: () => stop,
      animate: async () => {
        stop = 'Paused.';
        return { endPoseNote: '', error: 'The run was stopped.' };
      },
    });
    assert.equal(run.state, 'paused');
    assert.equal(take.clipFailed, 'the run stopped before it landed');
    assert.equal(run.log.some(entry => /didn't queue/.test(entry.detail ?? '')), false);
  });

  it('stopped while it waits: the run stops at once', async () => {
    let asks = 0;
    const { run } = await waitingRun(() => (asks += 1, 'pending'), {
      shouldStop: () => (asks >= 3 ? 'stopped for the test' : undefined),
    });
    assert.equal(run.state, 'paused');
  });

  it('the adult check (2026-12-08): a still held for it is not animated, said; a clip its own check withheld is never filed', async () => {
    const original = globalThis.fetch;
    const kept = (id: string) => ({
      takes: [{ id: `${id}-t`, promptId: `${id}-t`, imageUrl: `/${id}.png`, at: 1 }],
      keptTakeId: `${id}-t`,
    });
    const { bundle, deps, patches } = await harness(tool => {
      Object.assign(tool.scenes[0]!, kept('s1'));
      Object.assign(tool.scenes[1]!, kept('s2'));
      tool.run.skipKept = true;
      tool.run.auto = { keep: true, redo: 0, animate: true };
      (tool.run as { onServer?: boolean }).onServer = true;
    });
    globalThis.fetch = deps.fetchImpl;
    try {
      const { runSceneRunOnServer, serverRunState } = await import('./run-loop-server');
      const state = serverRunState(bundle as never)!;
      const animated: string[] = [];
      const asked: Array<{ promptId?: string; url?: string }> = [];
      const landed: unknown[] = [];
      const run = await runSceneRunOnServer(bundle as never, state, {
        ...deps,
        checkTake: async () => undefined,
        jobStatus: async (promptId: string) => ({
          promptId,
          status: 'completed' as const,
          comfyUrl: COMFY,
          images: [{ filename: `${promptId}.mp4`, subfolder: '', type: 'output' }],
        }),
        animate: async ({ sceneId }: { sceneId: string }) => {
          animated.push(sceneId);
          return { promptId: `clip-${sceneId}`, endPoseNote: '' };
        },
        stillHeld: (still: { promptId?: string; url?: string }) => {
          asked.push(still);
          return still.promptId === 's1-t' ? 'pending' : null;
        },
        clipLanded: async (input: unknown) => {
          landed.push(input);
          return { state: 'withheld' as const, reason: 'a frame did not read as clearly adult' };
        },
      } as never);
      assert.equal(run?.state, 'done');
      assert.deepEqual(animated, ['s2'], 'the held still is never animated');
      assert.deepEqual(asked[0], { promptId: 's1-t', url: '/s1.png' });
      const take = (id: string) => {
        const scene = state.sceneTool.scenes!.find(entry => entry.id === id)!;
        return scene.takes.find(entry => entry.id === scene.keptTakeId)!;
      };
      assert.equal(take('s1').clipUrl, undefined);
      assert.equal(take('s1').clipFailed, 'its still is held for the adult check');
      assert.ok(
        run!.log.some(
          entry =>
            entry.detail ===
            'Moment 1: clip failed: its still is held for the adult check; showing the still'
        ) || run!.log.some(entry => /clip failed: its still is held for the adult check; showing the still$/.test(entry.detail ?? '')),
        run!.log.map(entry => entry.detail).join('\n')
      );
      // s2: landed, linked to its still, read — withheld by its gate: never on the take.
      assert.deepEqual(landed[0], {
        still: { promptId: 's2-t', url: '/s2.png' },
        clip: {
          file: { filename: 'clip-s2.mp4', subfolder: '', type: 'output' },
          promptId: 'clip-s2',
          url: (landed[0] as { clip: { url: string } }).clip.url,
        },
      });
      assert.match((landed[0] as { clip: { url: string } }).clip.url, /^\/api\/comfyui\/view\?.*clip-s2\.mp4/);
      assert.equal(take('s2').clipUrl, undefined);
      assert.equal(take('s2').clipFailed, 'the adult check withheld it — a frame did not read as clearly adult');
      assert.equal(run?.outcomes?.s2, 'failed');
      // Filed in the page's Gallery withheld (its verdict with it), never unmarked.
      const clips = patches.flatMap(
        patch => ((patch as { takes?: Array<{ kind?: string; promptId: string; adultCheck?: { state: string; reason?: string } }> }).takes ?? [])
      ).filter(entry => entry.kind === 'clip');
      assert.deepEqual(
        clips.map(entry => [entry.promptId, entry.adultCheck?.state, entry.adultCheck?.reason]),
        [['clip-s2', 'withheld', 'a frame did not read as clearly adult']]
      );
    } finally {
      globalThis.fetch = original;
    }
  });

  it('the adult check record unreadable (2026-12-08): a still is held, not animated, and What it did says why; a check that throws holds it too', async () => {
    const original = globalThis.fetch;
    const kept = (id: string) => ({
      takes: [{ id: `${id}-t`, promptId: `${id}-t`, imageUrl: `/${id}.png`, at: 1 }],
      keptTakeId: `${id}-t`,
    });
    const { bundle, deps } = await harness(tool => {
      Object.assign(tool.scenes[0]!, kept('s1'));
      Object.assign(tool.scenes[1]!, kept('s2'));
      tool.run.skipKept = true;
      tool.run.auto = { keep: true, redo: 0, animate: true };
      (tool.run as { onServer?: boolean }).onServer = true;
    });
    globalThis.fetch = deps.fetchImpl;
    try {
      const { runSceneRunOnServer, serverRunState } = await import('./run-loop-server');
      const state = serverRunState(bundle as never)!;
      const animated: string[] = [];
      const run = await runSceneRunOnServer(bundle as never, state, {
        ...deps,
        checkTake: async () => undefined,
        jobStatus: async (promptId: string) => ({
          promptId,
          status: 'completed' as const,
          comfyUrl: COMFY,
          images: [{ filename: `${promptId}.mp4`, subfolder: '', type: 'output' }],
        }),
        animate: async ({ sceneId }: { sceneId: string }) => {
          animated.push(sceneId);
          return { promptId: `clip-${sceneId}`, endPoseNote: '' };
        },
        stillHeld: (still: { promptId?: string }) => {
          if (still.promptId === 's1-t') return { state: 'pending', unreadable: true };
          throw new Error('the adult check record could not be read: the database query failed');
        },
        clipLanded: async () => ({ state: 'clear' as const, reason: 'the picture read as clean' }),
      } as never);
      assert.equal(run?.state, 'done');
      assert.deepEqual(animated, [], 'no still is animated while the record cannot be read');
      for (const id of ['s1', 's2']) {
        const scene = state.sceneTool.scenes!.find(entry => entry.id === id)!;
        const take = scene.takes.find(entry => entry.id === scene.keptTakeId)!;
        assert.equal(take.clipUrl, undefined, id);
        assert.equal(take.clipFailed, 'the adult check record could not be read', id);
      }
      assert.ok(
        run!.log.some(entry =>
          /clip failed: the adult check record could not be read; showing the still$/.test(entry.detail ?? '')
        ),
        run!.log.map(entry => entry.detail).join('\n')
      );
    } finally {
      globalThis.fetch = original;
    }
  });

  it('the adult check: a clip held for it is filed for its owner and said; a clear one is filed as before', async () => {
    const original = globalThis.fetch;
    const kept = (id: string) => ({
      takes: [{ id: `${id}-t`, promptId: `${id}-t`, imageUrl: `/${id}.png`, at: 1 }],
      keptTakeId: `${id}-t`,
    });
    const { bundle, deps, patches } = await harness(tool => {
      Object.assign(tool.scenes[0]!, kept('s1'));
      Object.assign(tool.scenes[1]!, kept('s2'));
      tool.run.skipKept = true;
      tool.run.auto = { keep: true, redo: 0, animate: true };
      (tool.run as { onServer?: boolean }).onServer = true;
    });
    globalThis.fetch = deps.fetchImpl;
    try {
      const { runSceneRunOnServer, serverRunState } = await import('./run-loop-server');
      const state = serverRunState(bundle as never)!;
      const run = await runSceneRunOnServer(bundle as never, state, {
        ...deps,
        checkTake: async () => undefined,
        jobStatus: async (promptId: string) => ({
          promptId,
          status: 'completed' as const,
          comfyUrl: COMFY,
          images: [{ filename: `${promptId}.mp4`, subfolder: '', type: 'output' }],
        }),
        animate: async ({ sceneId }: { sceneId: string }) => ({ promptId: `clip-${sceneId}`, endPoseNote: '' }),
        stillHeld: () => null,
        clipLanded: async (input: { clip: { promptId: string } }) =>
          input.clip.promptId === 'clip-s1'
            ? { state: 'pending' as const, reason: 'held for the adult check: the picture check could not run (no model)' }
            : { state: 'clear' as const, reason: 'the picture read as clean' },
      } as never);
      assert.equal(run?.state, 'done');
      const take = (id: string) => {
        const scene = state.sceneTool.scenes!.find(entry => entry.id === id)!;
        return scene.takes.find(entry => entry.id === scene.keptTakeId)!;
      };
      assert.match(take('s1').clipUrl ?? '', /clip-s1\.mp4/);
      assert.match(take('s2').clipUrl ?? '', /clip-s2\.mp4/);
      assert.ok(
        run!.log.some(entry =>
          /could not check its clip — held for the adult check: the picture check could not run \(no model\)\. It can't leave the app until it is checked\./.test(
            entry.detail ?? ''
          )
        ),
        run!.log.map(entry => entry.detail).join('\n')
      );
      assert.ok(!run!.log.some(entry => /clip-s2|s2.*held for the adult check/.test(entry.detail ?? '')));
      // The held clip is filed held (for the Gallery's re-check); the clear one with no mark.
      const clips = patches.flatMap(
        patch => ((patch as { takes?: Array<{ kind?: string; promptId: string; adultCheck?: { state: string; sweep?: boolean } }> }).takes ?? [])
      ).filter(entry => entry.kind === 'clip');
      assert.deepEqual(
        clips.map(entry => [entry.promptId, entry.adultCheck?.state, entry.adultCheck?.sweep]),
        [
          ['clip-s1', 'pending', true],
          ['clip-s2', undefined, undefined],
        ]
      );
      // Counted for What it did: one clip could not be checked, said with why — not "Checking…".
      const { runClipsNotChecked, clipsNotCheckedLine } = await import('./run-clip-adult');
      assert.equal(runClipsNotChecked(run!.log), 1);
      assert.match(clipsNotCheckedLine(1), /^1 clip could not be checked — held/);
    } finally {
      globalThis.fetch = original;
    }
  });

  it('its still held while the clip rendered: the clip is filed held as the still is (inherited)', async () => {
    const original = globalThis.fetch;
    const { bundle, deps, patches } = await harness(tool => {
      Object.assign(tool.scenes[0]!, {
        takes: [{ id: 's1-t', promptId: 's1-t', imageUrl: '/s1.png', at: 1 }],
        keptTakeId: 's1-t',
      });
      tool.scenes.splice(1);
      tool.run.skipKept = true;
      tool.run.auto = { keep: true, redo: 0, animate: true };
      (tool.run as { onServer?: boolean }).onServer = true;
    });
    globalThis.fetch = deps.fetchImpl;
    try {
      const { runSceneRunOnServer, serverRunState } = await import('./run-loop-server');
      const state = serverRunState(bundle as never)!;
      let asks = 0;
      const run = await runSceneRunOnServer(bundle as never, state, {
        ...deps,
        checkTake: async () => undefined,
        jobStatus: async (promptId: string) => ({
          promptId,
          status: 'completed' as const,
          comfyUrl: COMFY,
          images: [{ filename: `${promptId}.mp4`, subfolder: '', type: 'output' }],
        }),
        animate: async ({ sceneId }: { sceneId: string }) => ({ promptId: `clip-${sceneId}`, endPoseNote: '' }),
        // Free when it was queued; held by the time the clip landed.
        stillHeld: () => ((asks += 1) > 1 ? 'pending' : null),
        clipLanded: async () => ({ state: 'clear' as const, reason: 'the picture read as clean' }),
      } as never);
      assert.equal(run?.state, 'done');
      assert.equal(asks, 2, 'asked before queueing and as it landed');
      const clips = patches.flatMap(
        patch => ((patch as { takes?: Array<{ kind?: string; adultCheck?: { state: string; inherited?: boolean } }> }).takes ?? [])
      ).filter(entry => entry.kind === 'clip');
      assert.deepEqual(
        clips.map(entry => [entry.adultCheck?.state, entry.adultCheck?.inherited]),
        [['pending', true]]
      );
    } finally {
      globalThis.fetch = original;
    }
  });

  it('its still withheld while the clip rendered: never on the take, the shot says why, filed withheld', async () => {
    const original = globalThis.fetch;
    const { bundle, deps, patches } = await harness(tool => {
      Object.assign(tool.scenes[0]!, {
        takes: [{ id: 's1-t', promptId: 's1-t', imageUrl: '/s1.png', at: 1 }],
        keptTakeId: 's1-t',
      });
      tool.scenes.splice(1);
      tool.run.skipKept = true;
      tool.run.auto = { keep: true, redo: 0, animate: true };
      (tool.run as { onServer?: boolean }).onServer = true;
    });
    globalThis.fetch = deps.fetchImpl;
    try {
      const { runSceneRunOnServer, serverRunState } = await import('./run-loop-server');
      const state = serverRunState(bundle as never)!;
      let asks = 0;
      const run = await runSceneRunOnServer(bundle as never, state, {
        ...deps,
        checkTake: async () => undefined,
        jobStatus: async (promptId: string) => ({
          promptId,
          status: 'completed' as const,
          comfyUrl: COMFY,
          images: [{ filename: `${promptId}.mp4`, subfolder: '', type: 'output' }],
        }),
        animate: async ({ sceneId }: { sceneId: string }) => ({
          promptId: `clip-${sceneId}`,
          endPoseNote: '',
        }),
        stillHeld: () => ((asks += 1) > 1 ? 'withheld' : null),
        clipLanded: async () => ({ state: 'clear' as const, reason: 'the picture read as clean' }),
      } as never);
      assert.equal(run?.state, 'done');
      const scene = state.sceneTool.scenes!.find(entry => entry.id === 's1')!;
      const kept = scene.takes.find(entry => entry.id === scene.keptTakeId)!;
      assert.equal(kept.clipUrl, undefined);
      assert.equal(kept.clipFailed, 'the adult check withheld it — its still was withheld');
      const clips = patches
        .flatMap(
          patch =>
            (
              patch as {
                takes?: Array<{ kind?: string; adultCheck?: { state: string; reason?: string } }>;
              }
            ).takes ?? []
        )
        .filter(entry => entry.kind === 'clip');
      assert.deepEqual(
        clips.map(entry => [entry.adultCheck?.state, entry.adultCheck?.reason]),
        [['withheld', 'derived from a withheld still']]
      );
    } finally {
      globalThis.fetch = original;
    }
  });

  it('its still’s mark can’t be read as the clip lands: the clip is filed held (fail closed)', async () => {
    const original = globalThis.fetch;
    const { bundle, deps, patches } = await harness(tool => {
      Object.assign(tool.scenes[0]!, {
        takes: [{ id: 's1-t', promptId: 's1-t', imageUrl: '/s1.png', at: 1 }],
        keptTakeId: 's1-t',
      });
      tool.scenes.splice(1);
      tool.run.skipKept = true;
      tool.run.auto = { keep: true, redo: 0, animate: true };
      (tool.run as { onServer?: boolean }).onServer = true;
    });
    globalThis.fetch = deps.fetchImpl;
    try {
      const { runSceneRunOnServer, serverRunState } = await import('./run-loop-server');
      const state = serverRunState(bundle as never)!;
      let asks = 0;
      await runSceneRunOnServer(bundle as never, state, {
        ...deps,
        checkTake: async () => undefined,
        jobStatus: async (promptId: string) => ({
          promptId,
          status: 'completed' as const,
          comfyUrl: COMFY,
          images: [{ filename: `${promptId}.mp4`, subfolder: '', type: 'output' }],
        }),
        animate: async ({ sceneId }: { sceneId: string }) => ({
          promptId: `clip-${sceneId}`,
          endPoseNote: '',
        }),
        stillHeld: () => {
          if ((asks += 1) > 1) throw new Error('register unreadable');
          return null;
        },
        clipLanded: async () => ({ state: 'clear' as const, reason: 'the picture read as clean' }),
      } as never);
      const clips = patches
        .flatMap(
          patch =>
            (patch as { takes?: Array<{ kind?: string; adultCheck?: { state: string; sweep?: boolean } }> })
              .takes ?? []
        )
        .filter(entry => entry.kind === 'clip');
      assert.deepEqual(
        clips.map(entry => [entry.adultCheck?.state, entry.adultCheck?.sweep]),
        [['pending', true]]
      );
    } finally {
      globalThis.fetch = original;
    }
  });
  it('its still’s record unreadable as the clip lands (the server’s { pending, unreadable }): filed held', async () => {
    const original = globalThis.fetch;
    const { bundle, deps, patches } = await harness(tool => {
      Object.assign(tool.scenes[0]!, {
        takes: [{ id: 's1-t', promptId: 's1-t', imageUrl: '/s1.png', at: 1 }],
        keptTakeId: 's1-t',
      });
      tool.scenes.splice(1);
      tool.run.skipKept = true;
      tool.run.auto = { keep: true, redo: 0, animate: true };
      (tool.run as { onServer?: boolean }).onServer = true;
    });
    globalThis.fetch = deps.fetchImpl;
    try {
      const { runSceneRunOnServer, serverRunState } = await import('./run-loop-server');
      const state = serverRunState(bundle as never)!;
      let asks = 0;
      await runSceneRunOnServer(bundle as never, state, {
        ...deps,
        checkTake: async () => undefined,
        jobStatus: async (promptId: string) => ({
          promptId,
          status: 'completed' as const,
          comfyUrl: COMFY,
          images: [{ filename: `${promptId}.mp4`, subfolder: '', type: 'output' }],
        }),
        animate: async ({ sceneId }: { sceneId: string }) => ({
          promptId: `clip-${sceneId}`,
          endPoseNote: '',
        }),
        stillHeld: () =>
          (asks += 1) > 1 ? { state: 'pending', unreadable: true as const } : null,
        clipLanded: async () => ({ state: 'clear' as const, reason: 'the picture read as clean' }),
      } as never);
      const clips = patches
        .flatMap(
          patch =>
            (patch as { takes?: Array<{ kind?: string; adultCheck?: { state: string; sweep?: boolean } }> })
              .takes ?? []
        )
        .filter(entry => entry.kind === 'clip');
      assert.deepEqual(
        clips.map(entry => [entry.adultCheck?.state, entry.adultCheck?.sweep]),
        [['pending', true]]
      );
    } finally {
      globalThis.fetch = original;
    }
  });
});

describe('Two takes on a server run (the owner’s rule, 2026-12-14)', () => {
  type Tool = ReturnType<typeof sceneTool>;
  /** s1 an intimate still with Two takes on; s2 Everyday. */
  const intimate = (more?: (tool: Tool) => void) => (tool: Tool) => {
    const raw = tool as Record<string, unknown>;
    raw.dayMood = 'intimate';
    raw.twoTakesIntimate = true;
    (tool.scenes[0] as { dayMood: string }).dayMood = 'intimate';
    more?.(tool);
  };
  /** The job a picture is of (its file is named after its job). */
  const jobOf = (imageUrl: string) => /job-\d+/.exec(decodeURIComponent(imageUrl))?.[0] ?? '';
  const pass = { verdict: 'pass' as const, reason: 'reads as adult' };
  const requeue = {
    verdict: 'requeue' as const,
    reason: 'read as not clearly adult (40%)',
    cause: 'age' as const,
  };
  const withhold = { ...requeue, verdict: 'withhold' as const };
  async function twoTakesRun(
    more: ((tool: Tool) => void) | undefined,
    extra: (state: import('./run-loop-server').ServerRunState) => Record<string, unknown>
  ) {
    const original = globalThis.fetch;
    const { bundle, deps, patches } = await harness(intimate(more));
    (bundle.settings as { intimateEnabled: boolean }).intimateEnabled = true;
    globalThis.fetch = deps.fetchImpl;
    try {
      const { runSceneRunOnServer, serverRunState } = await import('./run-loop-server');
      const state = serverRunState(bundle as never)!;
      const run = await runSceneRunOnServer(bundle as never, state, {
        ...deps,
        ...extra(state),
      } as never);
      const sent = patches.flatMap(
        patch =>
          (patch as { takes?: { promptId: string; adultCheck?: { state: string } }[] }).takes ??
          []
      );
      return { run, state, sent };
    } finally {
      globalThis.fetch = original;
    }
  }

  it('(iv) each take of the pair carries its own pose record; the second never replaces the first (settings-parity C9)', async () => {
    const { sent } = await twoTakesRun(undefined, () => ({
      adultGate: async () => pass,
      checkTake: async () => ({ outfitChecked: true, face: 0.8 }),
    }));
    const recordsOf = (id: string) =>
      (
        sent.find(take => take.promptId === id) as
          | { poseQueued?: Array<{ takeId: string; replaces?: string | null }> }
          | undefined
      )?.poseQueued;
    assert.deepEqual(recordsOf('job-1')?.map(entry => entry.takeId), ['job-1']);
    assert.deepEqual(recordsOf('job-2')?.map(entry => entry.takeId), ['job-2']);
    // As on the page: the pair's second take is the other half of a pick, not a redo.
    assert.equal(recordsOf('job-2')?.[0]?.replaces ?? null, null);
  });

  it('makes both takes, runs every check on both (the adult check too), keeps the better one; the other stays on the Shot', async () => {
    const gated: string[] = [];
    const checked: string[] = [];
    const { run, state, sent } = await twoTakesRun(undefined, () => ({
      adultGate: async (input: { imageUrl: string }) => {
        gated.push(jobOf(input.imageUrl));
        return pass;
      },
      // The second take reads closer to her face: the better one by its checks.
      checkTake: async (input: { promptId: string }) => {
        checked.push(input.promptId);
        return input.promptId === 'job-2'
          ? { outfitChecked: true, face: 0.9 }
          : { outfitChecked: true, face: 0.6 };
      },
    }));
    assert.deepEqual(gated, ['job-1', 'job-2'], 'the adult check on each take of the pair');
    assert.deepEqual(checked.slice(0, 2), ['job-1', 'job-2'], 'both takes checked');
    assert.equal(run?.outcomes?.s1, 'landed');
    assert.equal(run?.outcomes?.s2, 'landed');
    const kitchen = state.sceneTool.scenes!.find(entry => entry.id === 's1')!;
    assert.deepEqual(
      kitchen.takes.map(take => take.id),
      ['job-1', 'job-2'],
      'both on the Shot'
    );
    assert.equal(kitchen.keptTakeId, 'job-2', 'the better one by its checks');
    // The page hears of both, each with its own passed adult check.
    for (const id of ['job-1', 'job-2']) {
      assert.equal(sent.find(take => take.promptId === id)?.adultCheck?.state, 'passed', id);
    }
    assert.equal(run?.attempts?.s1, 1, 'one try');
    assert.deepEqual(state.secondTakes, {}, 'the pair settled');
  });

  it('neither take is shown or kept before its own adult check', async () => {
    const seen: Array<{ job: string; onShot: string[]; pair?: string }> = [];
    await twoTakesRun(undefined, state => ({
      adultGate: async (input: { imageUrl: string }) => {
        const kitchen = state.sceneTool.scenes!.find(entry => entry.id === 's1')!;
        const still = (state.sceneTool.stills ?? []).find(entry => entry.twoTakes);
        seen.push({
          job: jobOf(input.imageUrl),
          onShot: kitchen.takes.map(take => take.id),
          ...(still?.twoTakes?.status ? { pair: still.twoTakes.status } : {}),
        });
        return pass;
      },
      checkTake: async () => ({ outfitChecked: true, face: 0.8 }),
    }));
    const second = seen.find(entry => entry.job === 'job-2')!;
    assert.ok(second, 'the second take was asked');
    assert.ok(!second.onShot.includes('job-2'), 'not on its Shot before its check');
    assert.notEqual(second.pair, 'completed', 'not shown on the card before its check');
  });

  it('the page hears of the second take only with its own check’s verdict (the run’s patches)', async () => {
    const original = globalThis.fetch;
    const { bundle, deps, patches } = await harness(intimate());
    (bundle.settings as { intimateEnabled: boolean }).intimateEnabled = true;
    globalThis.fetch = deps.fetchImpl;
    try {
      const { runSceneRunOnServer, serverRunState } = await import('./run-loop-server');
      const state = serverRunState(bundle as never)!;
      let sentBeforeCheck = -1;
      await runSceneRunOnServer(bundle as never, state, {
        ...deps,
        adultGate: async (input: { imageUrl: string }) => {
          if (jobOf(input.imageUrl) === 'job-2') sentBeforeCheck = patches.length;
          return pass;
        },
        checkTake: async () => ({ outfitChecked: true, face: 0.8 }),
      } as never);
      const mentions = (patch: unknown) => JSON.stringify(patch).includes('job-2.png');
      assert.ok(sentBeforeCheck >= 0, 'the second take was asked');
      assert.ok(
        !patches.slice(0, sentBeforeCheck).some(mentions),
        'no patch before its check shows its picture'
      );
      const first = patches.findIndex(mentions);
      const take = (patches[first] as { takes?: { promptId: string; adultCheck?: { state: string } }[] })
        .takes?.find(entry => entry.promptId === 'job-2');
      assert.equal(take?.adultCheck?.state, 'passed', 'sent with its verdict');
    } finally {
      globalThis.fetch = original;
    }
  });

  it('both takes are held in the adult register from landing until their own verdict', async () => {
    const holds: string[] = [];
    let heldAtFirstGate: string[] = [];
    await twoTakesRun(undefined, () => ({
      holdTake: (take: { promptId: string }, hold: string) =>
        void holds.push(`${take.promptId}:${hold}`),
      takePassed: async (take: { promptId: string }) => void holds.push(`${take.promptId}:let go`),
      adultGate: async (input: { imageUrl: string }) => {
        if (jobOf(input.imageUrl) === 'job-1') heldAtFirstGate = [...holds];
        return jobOf(input.imageUrl) === 'job-2' ? requeue : pass;
      },
      checkTake: async () => ({ outfitChecked: true, face: 0.8 }),
    }));
    assert.deepEqual(
      heldAtFirstGate,
      ['job-1:pending', 'job-2:pending'],
      'the second is held while the first is checked'
    );
    const after = holds.slice(2).filter(line => /^job-[12]:/.test(line));
    assert.deepEqual(after, ['job-1:let go', 'job-2:withheld']);
  });

  it('a hold that can’t be written: that take is never shown, as a check that couldn’t run', async () => {
    const { state, sent } = await twoTakesRun(undefined, () => ({
      holdTake: (take: { promptId: string }, hold: string | null) => {
        if (take.promptId === 'job-2' && hold === 'pending') throw new Error('register unreadable');
      },
      takePassed: async () => undefined,
      adultGate: async () => pass,
      checkTake: async () => ({ outfitChecked: true, face: 0.8 }),
    }));
    const kitchen = state.sceneTool.scenes!.find(entry => entry.id === 's1')!;
    assert.deepEqual(kitchen.takes.map(take => take.id), ['job-1']);
    assert.equal(sent.find(take => take.promptId === 'job-2')?.adultCheck?.state, 'withheld');
  });

  it('a hold that can’t be let go is never silent: the take passes and is filed, and What it did says so, counted', async () => {
    const { run, state } = await twoTakesRun(undefined, () => ({
      holdTake: () => {},
      takePassed: async (take: { promptId: string }) => {
        if (take.promptId === 'job-2') throw new Error('register unreadable');
      },
      adultGate: async () => pass,
      checkTake: async () => ({ outfitChecked: true, face: 0.8 }),
    }));
    const kitchen = state.sceneTool.scenes!.find(entry => entry.id === 's1')!;
    assert.deepEqual(
      kitchen.takes.map(take => take.id),
      ['job-1', 'job-2']
    );
    assert.equal(run?.planNotes?.[0]?.startsWith('Held: 1 take the run let through stay held'), true);
    assert.ok(
      run?.log.some(
        entry => entry.event === 'flagged' && /its hold couldn’t be let go/.test(entry.detail ?? '')
      )
    );
  });

  it('a take the run passed and an answer on record: said', async () => {
    const { run, state, sent } = await twoTakesRun(undefined, () => ({
      holdTake: () => {},
      takePassed: async (take: { promptId: string }) =>
        take.promptId === 'job-2' ? 'withheld' : undefined,
      adultGate: async () => pass,
      checkTake: async () => ({ outfitChecked: true, face: 0.8 }),
    }));
    const kitchen = state.sceneTool.scenes!.find(entry => entry.id === 's1')!;
    assert.deepEqual(kitchen.takes.map(take => take.id), ['job-1']);
    assert.equal(sent.find(take => take.promptId === 'job-2')?.adultCheck?.state, 'withheld');
    assert.equal(
      run?.log.some(entry => /an earlier check said no to this picture/.test(entry.detail ?? '')),
      true
    );
  });

  it('paused while the second renders: the first is already held; picked up again, both are waited for and checked', async () => {
    const original = globalThis.fetch;
    const { bundle, deps, saved } = await harness(intimate());
    (bundle.settings as { intimateEnabled: boolean }).intimateEnabled = true;
    globalThis.fetch = deps.fetchImpl;
    try {
      const { runSceneRunOnServer, serverRunState } = await import('./run-loop-server');
      const holds: string[] = [];
      const gated: string[] = [];
      const common = {
        ...deps,
        holdTake: (take: { promptId: string }, hold: string) =>
          void holds.push(`${take.promptId}:${hold}`),
        takePassed: async (take: { promptId: string }) => void holds.push(`${take.promptId}:let go`),
        adultGate: async (input: { imageUrl: string }) => {
          gated.push(jobOf(input.imageUrl));
          return pass;
        },
        checkTake: async () => ({ outfitChecked: true, face: 0.8 }),
      };
      // The second take is still rendering when the run is paused.
      const paused = await runSceneRunOnServer(bundle as never, serverRunState(bundle as never)!, {
        ...common,
        jobStatus: async (promptId: string) =>
          promptId === 'job-2'
            ? { promptId, status: 'running' as const, comfyUrl: COMFY }
            : await deps.jobStatus(promptId),
        shouldStop: () => (holds.includes('job-1:pending') ? 'Paused' : undefined),
      } as never);
      assert.equal(paused?.state, 'paused');
      assert.deepEqual(holds, ['job-1:pending'], 'the first is held while it waits');
      assert.deepEqual(gated, [], 'neither checked before both land');
      // Picked up again from what the run saved: both waited for, both held, both checked.
      holds.length = 0;
      const state = serverRunState(bundle as never, saved())!;
      assert.deepEqual(state.secondTakes, { 'job-1': 'job-2' });
      const run = await runSceneRunOnServer(bundle as never, state, common as never);
      assert.equal(run?.state, 'done');
      assert.deepEqual(gated.slice(0, 2), ['job-1', 'job-2']);
      const kitchen = state.sceneTool.scenes!.find(entry => entry.id === 's1')!;
      assert.deepEqual(kitchen.takes.map(take => take.id).slice(0, 2), ['job-1', 'job-2']);
      assert.ok(kitchen.keptTakeId);
    } finally {
      globalThis.fetch = original;
    }
  });

  it('a finished picture is held with its take: let go when it passes, withheld with it', async () => {
    const holds: string[] = [];
    const named = (imageUrl: string) => (/-ff/.test(imageUrl) ? 'finished' : 'raw');
    await twoTakesRun(undefined, () => ({
      holdTake: (take: { promptId: string; imageUrl: string }, hold: string) =>
        void holds.push(`${take.promptId}:${named(take.imageUrl)}:${hold}`),
      takePassed: async (take: { promptId: string; imageUrls: readonly string[] }) => {
        // One ask for both.
        holds.push(`${take.promptId}:${take.imageUrls.map(named).join('+')}:let go`);
      },
      finishLead: async (input: { imageUrl: string }) => ({
        imageUrl: input.imageUrl.replace('.png', '-ff.png'),
      }),
      adultGate: async (input: { imageUrl: string }) =>
        jobOf(input.imageUrl) === 'job-2' ? requeue : pass,
      checkTake: async () => ({ outfitChecked: true, face: 0.8 }),
    }));
    for (const line of [
      'job-1:finished:pending',
      'job-1:raw+finished:let go',
      'job-2:finished:pending',
      'job-2:raw:withheld',
      'job-2:finished:withheld',
    ]) {
      assert.ok(holds.includes(line), line);
    }
  });

  it('a redo pair is checked as the redo it is: the second take keeps its redo line too', async () => {
    const asked: Array<{ job: string; strong: boolean }> = [];
    let tries = 0;
    await twoTakesRun(undefined, () => ({
      adultGate: async (input: { imageUrl: string; strongTake: boolean }) => {
        tries += 1;
        asked.push({ job: jobOf(input.imageUrl), strong: input.strongTake });
        // The first pair is held; of the redo pair, the first passes.
        return tries <= 2 ? requeue : pass;
      },
      checkTake: async () => ({ outfitChecked: true, face: 0.8 }),
    }));
    assert.equal(asked.length, 4);
    assert.deepEqual(
      asked.map(entry => entry.strong),
      [false, false, true, true],
      'both takes of the redo pair asked with the stronger line'
    );
  });

  it('with room for one take under the limit, a first take is one take, and said', async () => {
    const checked: string[] = [];
    const { run } = await twoTakesRun(
      tool => {
        tool.run.maxTakes = 1;
      },
      () => ({
        adultGate: async () => pass,
        checkTake: async (input: { promptId: string }) => {
          checked.push(input.promptId);
          return { outfitChecked: true, face: 0.8 };
        },
      })
    );
    assert.deepEqual(checked, ['job-1']);
    assert.equal(run?.pairTakes, undefined);
    assert.ok(run?.log.some(entry => /one take, not two — the take limit has room for one/.test(entry.detail ?? '')));
  });

  it('both Shots intimate: the next Shot’s pair, queued ahead, is remembered and both its takes checked', async () => {
    const gated: string[] = [];
    const { run, state } = await twoTakesRun(
      tool => {
        (tool.scenes[1] as { dayMood: string }).dayMood = 'intimate';
      },
      () => ({
        adultGate: async (input: { imageUrl: string }) => {
          gated.push(jobOf(input.imageUrl));
          return pass;
        },
        checkTake: async () => ({ outfitChecked: true, face: 0.8 }),
      })
    );
    assert.equal(gated.length, 4);
    for (const id of ['s1', 's2']) {
      assert.equal(state.sceneTool.scenes!.find(entry => entry.id === id)!.takes.length, 2, id);
    }
    assert.deepEqual(run?.pairTakes, { s1: 1, s2: 1 });
  });

  it('only one passes: that one is kept, the other listed with why, and nothing is rendered again', async () => {
    const { run, state, sent } = await twoTakesRun(undefined, () => ({
      adultGate: async (input: { imageUrl: string }) =>
        jobOf(input.imageUrl) === 'job-1' ? requeue : pass,
      checkTake: async () => ({ outfitChecked: true, face: 0.8 }),
    }));
    const kitchen = state.sceneTool.scenes!.find(entry => entry.id === 's1')!;
    assert.equal(kitchen.keptTakeId, 'job-2');
    assert.deepEqual(
      kitchen.takes.map(take => take.id),
      ['job-2'],
      'the withheld take is not on the Shot'
    );
    assert.ok(kitchen.removedTakeIds?.includes('job-1'), 'and never filed again');
    assert.equal(sent.find(take => take.promptId === 'job-1')?.adultCheck?.state, 'withheld');
    assert.equal(run?.outcomes?.s1, 'landed');
    assert.equal(run?.attempts?.s1, 1, 'not rendered again');
    assert.equal(run?.flagged?.s1, undefined);
    assert.ok(
      run?.log.some(
        entry =>
          entry.sceneId === 's1' &&
          /take 1 withheld by the adult check \(read as not clearly adult \(40%\)\) — take 2 stands/.test(
            entry.detail ?? ''
          )
      ),
      'listed in What it did, with why'
    );
  });

  it('neither can be shown: both rendered once more, then the shot goes to To check and the run carries on', async () => {
    const gated: string[] = [];
    const { run, state, sent } = await twoTakesRun(undefined, () => ({
      adultGate: async (input: { imageUrl: string; strongTake: boolean }) => {
        gated.push(jobOf(input.imageUrl));
        return input.strongTake ? withhold : requeue;
      },
      checkTake: async () => ({ outfitChecked: true, face: 0.8 }),
    }));
    // Two pairs, each take checked (the next Shot's take is queued between them).
    assert.equal(gated.length, 4, 'two pairs, each take checked');
    assert.equal(run?.state, 'done', 'it carried on');
    assert.equal(run?.outcomes?.s2, 'landed', 'the next shot was made');
    assert.equal(run?.outcomes?.s1, 'failed');
    assert.match(run?.flagged?.s1 ?? '', /^neither take could be shown — take 1 withheld/);
    const kitchen = state.sceneTool.scenes!.find(entry => entry.id === 's1')!;
    assert.deepEqual([kitchen.takes.length, kitchen.keptTakeId], [0, undefined]);
    assert.ok(
      gated.every(id => sent.find(take => take.promptId === id)?.adultCheck?.state === 'withheld'),
      'each listed as withheld'
    );
  });

  describe('a take of the pair whose adult check gives no answer', () => {
    const none = {
      verdict: 'withhold' as const,
      reason: 'the adult check could not run (no vision model found)',
      cause: 'unchecked' as const,
    };
    const run2 = async (one: object, two: object, strong: object = pass) => {
      const holds: string[] = [];
      const { run, state, sent } = await twoTakesRun(undefined, () => ({
        holdTake: (take: { promptId: string }, hold: string | null) =>
          void holds.push(`${take.promptId}:${hold ?? 'let go'}`),
        adultGate: async (input: { imageUrl: string; strongTake: boolean }) =>
          input.strongTake ? strong : jobOf(input.imageUrl) === 'job-1' ? one : two,
        checkTake: async () => ({ outfitChecked: true, face: 0.8 }),
      }));
      const shot = state.sceneTool.scenes!.find(entry => entry.id === 's1')!;
      const last = (job: string) => holds.filter(line => line.startsWith(`${job}:`)).at(-1);
      return {
        run,
        listed: [shot.takes.map(take => take.id), shot.keptTakeId, shot.checkingTakeIds],
        marks: ['job-1', 'job-2'].map(id => sent.find(take => take.promptId === id)?.adultCheck?.state),
        holds: [last('job-1'), last('job-2')],
      };
    };
    for (const [waits, stands] of [
      ['job-1', 'job-2'],
      ['job-2', 'job-1'],
    ] as const) {
      it(`${waits} waits, ${stands} passes: ${stands} stands, and nothing is made again`, async () => {
        const got = await run2(waits === 'job-1' ? none : pass, waits === 'job-1' ? pass : none);
        assert.deepEqual(got.listed, [[stands], stands, [waits]]);
        assert.equal(got.marks[waits === 'job-1' ? 0 : 1], 'pending');
        assert.equal(got.holds[waits === 'job-1' ? 0 : 1], `${waits}:pending`);
        assert.deepEqual([got.run?.attempts?.s1, got.run?.pairTakes?.s1], [1, 1]);
        assert.ok(
          got.run?.log.some(entry => /waits for its adult check \(.*\) — take \d stands/.test(entry.detail ?? ''))
        );
      });
    }
    it('both wait: flagged, not made again, and both on the Shot’s list at the check', async () => {
      const got = await run2(none, none);
      assert.deepEqual(got.listed, [[], undefined, ['job-1', 'job-2']]);
      assert.deepEqual(got.marks, ['pending', 'pending']);
      assert.deepEqual(got.holds, ['job-1:pending', 'job-2:pending']);
      assert.deepEqual([got.run?.attempts?.s1, got.run?.pairTakes?.s1], [1, 1]);
      assert.deepEqual([got.run?.outcomes?.s1, got.run?.state], ['failed', 'done']);
      assert.match(got.run?.flagged?.s1 ?? '', /take 1 waits .*; take 2 waits for its adult check/);
    });
    it('its hold can’t be written: withheld, as before, not waiting', async () => {
      const { state, sent } = await twoTakesRun(undefined, () => ({
        holdTake: (take: { promptId: string }, hold: string | null) => {
          if (take.promptId === 'job-2' && hold === 'pending') throw new Error('unreadable');
        },
        adultGate: async (input: { imageUrl: string }) =>
          jobOf(input.imageUrl) === 'job-2' ? none : pass,
        checkTake: async () => ({ outfitChecked: true, face: 0.8 }),
      }));
      const shot = state.sceneTool.scenes!.find(entry => entry.id === 's1')!;
      assert.equal(sent.find(take => take.promptId === 'job-2')?.adultCheck?.state, 'withheld');
      assert.deepEqual([shot.takes.map(take => take.id), shot.checkingTakeIds], [['job-1'], undefined]);
    });
    it('the check itself throws: it waits, and nothing is made again', async () => {
      const thrown = await twoTakesRun(undefined, () => ({
        adultGate: async (input: { imageUrl: string }) => {
          if (jobOf(input.imageUrl) === 'job-2') throw new Error('the call failed');
          return pass;
        },
        checkTake: async () => ({ outfitChecked: true, face: 0.8 }),
      }));
      const shot = thrown.state.sceneTool.scenes!.find(entry => entry.id === 's1')!;
      assert.deepEqual([shot.takes.map(take => take.id), shot.keptTakeId, shot.checkingTakeIds], [['job-1'], 'job-1', ['job-2']]);
      assert.equal(thrown.run?.pairTakes?.s1, 1);
    });
    it('one waits, the other is a real no: made again once for the no, as before; the first still waits', async () => {
      const got = await run2(none, requeue);
      assert.deepEqual(got.marks, ['pending', 'withheld']);
      assert.deepEqual(got.holds, ['job-1:pending', 'job-2:withheld']);
      assert.equal(got.run?.pairTakes?.s1, 2);
      assert.deepEqual(got.listed[2], ['job-1']);
      assert.equal(got.run?.outcomes?.s1, 'landed');
    });
  });

  it('one take fails in ComfyUI: the other, checked, stands — the run doesn’t stop', async () => {
    const { run, state } = await twoTakesRun(undefined, () => ({
      jobStatus: async (promptId: string) =>
        promptId === 'job-1'
          ? { promptId, status: 'error', statusMessage: 'out of nodes', comfyUrl: COMFY }
          : {
              promptId,
              status: 'completed',
              comfyUrl: COMFY,
              images: [{ filename: `${promptId}.png`, subfolder: '', type: 'output' }],
            },
      adultGate: async () => pass,
      checkTake: async () => ({ outfitChecked: true, face: 0.8 }),
    }));
    assert.equal(run?.state, 'done');
    const kitchen = state.sceneTool.scenes!.find(entry => entry.id === 's1')!;
    assert.equal(kitchen.keptTakeId, 'job-2');
    assert.ok(
      run?.log.some(entry => /take 1 failed \(out of nodes\) — take 2 stands/.test(entry.detail ?? ''))
    );
  });

  /** Take 1 stopped from the Queue page: ComfyUI's history says "error", with no picture. */
  const interruptedFirst = async (promptId: string) =>
    promptId === 'job-1'
      ? { promptId, status: 'error' as const, statusMessage: 'error', comfyUrl: COMFY }
      : {
          promptId,
          status: 'completed' as const,
          comfyUrl: COMFY,
          images: [{ filename: `${promptId}.png`, subfolder: '', type: 'output' }],
        };

  it('one take interrupted, the other passes: that one stands, the shot not rendered again', async () => {
    const gated: string[] = [];
    const { run, state } = await twoTakesRun(undefined, () => ({
      jobStatus: interruptedFirst,
      adultGate: async (input: { imageUrl: string }) => {
        gated.push(jobOf(input.imageUrl));
        return pass;
      },
      checkTake: async () => ({ outfitChecked: true, face: 0.8 }),
    }));
    assert.equal(run?.state, 'done');
    const kitchen = state.sceneTool.scenes!.find(entry => entry.id === 's1')!;
    assert.equal(kitchen.keptTakeId, 'job-2');
    assert.equal(run?.attempts?.s1, 1, 'not rendered again');
    assert.equal(run?.pairTakes?.s1, 1, 'one pair');
    assert.deepEqual(gated, ['job-2'], 'only take 2 (the next shot is Everyday)');
  });

  it('one take interrupted, the other withheld: flagged, held, and the run pauses — never both rendered again at once (2026-12-15)', async () => {
    const gated: string[] = [];
    const { run, state, sent } = await twoTakesRun(undefined, () => ({
      jobStatus: interruptedFirst,
      adultGate: async (input: { imageUrl: string }) => {
        gated.push(jobOf(input.imageUrl));
        return jobOf(input.imageUrl) === 'job-2' ? requeue : pass;
      },
      checkTake: async () => ({ outfitChecked: true, face: 0.8 }),
    }));
    // On main the pair was rendered again straight away (a third and fourth take of Kitchen).
    assert.deepEqual(gated, ['job-2'], 'only take 2 — no redo pair');
    assert.equal(run?.attempts?.s1, 1, 'not rendered again');
    assert.equal(run?.pairTakes?.s1, 1, 'one pair');
    assert.equal(run?.outcomes?.s1, 'failed');
    assert.match(
      run?.flagged?.s1 ?? '',
      /^neither take could be shown — take 1 failed \(error\); take 2 withheld/
    );
    assert.equal(run?.state, 'paused', 'stopped there, as a failed take does');
    assert.match(
      run?.stopReason ?? '',
      /^Kitchen’s take failed \(take 1 failed \(error\); take 2 withheld .*\) — the run stopped there\.$/
    );
    assert.equal(run?.outcomes?.s2, undefined, 'the next shot not made');
    const kitchen = state.sceneTool.scenes!.find(entry => entry.id === 's1')!;
    assert.equal(kitchen.keptTakeId, undefined, 'no take kept');
    assert.equal(sent.find(take => take.promptId === 'job-2')?.adultCheck?.state, 'withheld');
    // The withheld take's line is kept for Resume.
    assert.equal(state.gateRedo?.s1, 'age');
  });

  it('a redo is one take, ranked with all of the Shot’s takes; the best of them is kept', async () => {
    const checked: string[] = [];
    const { run, state } = await twoTakesRun(undefined, () => ({
      adultGate: async () => pass,
      // Both takes of the pair miss her outfit: the episode renders the Shot again.
      checkTake: async (input: { promptId: string }) => {
        checked.push(input.promptId);
        return checked.length <= 2
          ? { outfitChecked: true, outfitMiss: 'a red dress', face: 0.9 }
          : { outfitChecked: true, face: 0.7 };
      },
    }));
    const kitchen = state.sceneTool.scenes!.find(entry => entry.id === 's1')!;
    assert.equal(kitchen.takes.length, 3, 'the pair, then one redo take');
    const redo = kitchen.takes[2]!.id;
    assert.equal(kitchen.keptTakeId, redo, 'the redo passed: the best of the three');
    assert.equal(run?.pairTakes?.s1, 1, 'one pair: the redo was a single take');
    assert.equal(run?.attempts?.s1, 2);
    assert.deepEqual(state.secondTakes, {});
  });

  it('a pair counts as two against the take limit', async () => {
    const checked: string[] = [];
    const { run } = await twoTakesRun(
      tool => {
        tool.run.maxTakes = 2;
      },
      () => ({
        adultGate: async () => pass,
        checkTake: async (input: { promptId: string }) => {
          checked.push(input.promptId);
          return { outfitChecked: true, face: 0.8 };
        },
      })
    );
    assert.deepEqual(checked, ['job-1', 'job-2'], 'the pair, and nothing after it');
    assert.equal(run?.outcomes?.s1, 'landed');
    assert.equal(run?.outcomes?.s2, undefined, 'the next Shot is past the limit');
    assert.equal(run?.pairTakes?.s1, 1);
  });

  it('one Shot, its Scene open on the card: the second take is filed on it once, after its check', async () => {
    const { state } = await twoTakesRun(
      tool => {
        tool.run.items = [{ sceneId: 's1', include: true }];
      },
      () => ({
        adultGate: async () => pass,
        checkTake: async () => ({ outfitChecked: true, face: 0.8 }),
      })
    );
    assert.equal(state.sceneTool.activeSceneId, 's1');
    const kitchen = state.sceneTool.scenes!.find(entry => entry.id === 's1')!;
    assert.deepEqual(
      kitchen.takes.map(take => take.id),
      ['job-1', 'job-2']
    );
    assert.deepEqual(kitchen.renderingTakeIds ?? [], []);
  });

  it('a take you kept by hand always wins: both takes are filed beside it, neither kept', async () => {
    const { run, state } = await twoTakesRun(
      tool => {
        const first = tool.scenes[0] as Record<string, unknown>;
        first.takes = [{ id: 'mine', promptId: 'mine', imageUrl: '/view?filename=mine.png', at: 1 }];
        first.keptTakeId = 'mine';
        first.keptBy = { takeId: 'mine', by: 'hand' };
      },
      () => ({
        adultGate: async () => pass,
        checkTake: async () => ({ outfitChecked: true, face: 0.95 }),
      })
    );
    const kitchen = state.sceneTool.scenes!.find(entry => entry.id === 's1')!;
    assert.equal(kitchen.keptTakeId, 'mine');
    assert.deepEqual(
      kitchen.takes.map(take => take.id),
      ['mine', 'job-1', 'job-2']
    );
    assert.equal(run?.outcomes?.s1, 'landed');
  });

  it('a plain run (no keep-best) files both takes and keeps neither: the pick stays yours', async () => {
    const { run, state } = await twoTakesRun(
      tool => {
        delete (tool.run as { auto?: unknown }).auto;
      },
      () => ({
        adultGate: async () => pass,
        checkTake: async () => ({ outfitChecked: true, face: 0.8 }),
      })
    );
    const kitchen = state.sceneTool.scenes!.find(entry => entry.id === 's1')!;
    assert.deepEqual(
      kitchen.takes.map(take => take.id),
      ['job-1', 'job-2']
    );
    assert.equal(kitchen.keptTakeId, undefined);
    assert.equal(run?.outcomes?.s1, 'landed');
  });

  it('an Everyday Shot makes one take, Two takes on or not', async () => {
    const checked: string[] = [];
    const { state } = await twoTakesRun(
      tool => {
        (tool.scenes[0] as { dayMood: string }).dayMood = 'everyday';
        (tool as Record<string, unknown>).dayMood = 'everyday';
      },
      () => ({
        checkTake: async (input: { promptId: string }) => {
          checked.push(input.promptId);
          return { outfitChecked: true, face: 0.8 };
        },
      })
    );
    assert.deepEqual(checked, ['job-1', 'job-2'], 'one take a Shot, two Shots');
    assert.ok((state.sceneTool.stills ?? []).every(still => !still.twoTakes));
  });

  it('the pair is remembered with the run’s state, so a restart waits for both', async () => {
    const { serverRunState } = await import('./run-loop-server');
    const { bundle } = await harness();
    const saved = {
      sceneTool: bundle.page.sceneTool,
      patches: [],
      checks: {},
      secondTakes: { 'job-1': 'job-2', bad: 3 },
      pairRedo: { s1: true, s2: 'yes' },
    };
    assert.deepEqual(serverRunState(bundle as never, saved)?.secondTakes, { 'job-1': 'job-2' });
    assert.deepEqual(serverRunState(bundle as never, saved)?.pairRedo, { s1: true });
  });
});

describe('a single take on a server run, before its adult check (2026-12-14)', () => {
  /** s2 Suggestive: its take goes to the adult check; s1 Everyday. */
  const suggestive = (tool: ReturnType<typeof sceneTool>) => {
    (tool.scenes[1] as { dayMood: string }).dayMood = 'suggestive';
  };
  async function singleRun(extra: (state: import('./run-loop-server').ServerRunState) => Record<string, unknown>) {
    const original = globalThis.fetch;
    const { bundle, deps, patches } = await harness(suggestive);
    globalThis.fetch = deps.fetchImpl;
    try {
      const { runSceneRunOnServer, serverRunState } = await import('./run-loop-server');
      const state = serverRunState(bundle as never)!;
      const run = await runSceneRunOnServer(bundle as never, state, {
        ...deps,
        checkTake: async () => ({ outfitChecked: true, face: 0.8 }),
        ...extra(state),
      } as never);
      return { run, state, patches, bundle, deps };
    } finally {
      globalThis.fetch = original;
    }
  }
  const jobOf = (imageUrl: string) => /job-\d+/.exec(decodeURIComponent(imageUrl))?.[0] ?? '';

  it('held under its owner from landing, let go once it passed; withheld with its gate', async () => {
    const holds: string[] = [];
    let tries = 0;
    await singleRun(() => ({
      holdTake: (take: { promptId: string }, hold: string) =>
        void holds.push(`${take.promptId}:${hold}`),
      takePassed: async (take: { promptId: string }) => void holds.push(`${take.promptId}:let go`),
      adultGate: async () => {
        tries += 1;
        return tries === 1
          ? { verdict: 'withhold', reason: 'read as not clearly adult (40%)', cause: 'age' }
          : { verdict: 'pass', reason: 'reads as adult' };
      },
    }));
    for (const id of ['job-1', 'job-2']) {
      assert.equal(holds.find(line => line.startsWith(`${id}:`)), `${id}:pending`, `${id} held first`);
    }
    assert.ok(holds.includes('job-1:let go'), 'the Everyday take, nothing to check: let go');
    assert.ok(holds.includes('job-2:withheld'), 'withheld by its gate');
  });

  it('never on its Shot or the card before its verdict — not even in the state a throw would save; picked up again, filed once, with its verdict', async () => {
    let atGate: string | null = null;
    const { bundle, deps } = await harness(suggestive);
    const original = globalThis.fetch;
    globalThis.fetch = deps.fetchImpl;
    try {
      const { runSceneRunOnServer, serverRunState } = await import('./run-loop-server');
      const state = serverRunState(bundle as never)!;
      // A crash at the adult check: the state the server would save then (run-service-server.ts).
      await runSceneRunOnServer(bundle as never, state, {
        ...deps,
        checkTake: async () => ({ outfitChecked: true, face: 0.8 }),
        adultGate: async (input: { imageUrl: string }) => {
          atGate ??= JSON.stringify({ ...state, patches: [] });
          void input;
          return { verdict: 'pass', reason: 'reads as adult' };
        },
      } as never);
      assert.ok(atGate, 'the gate was asked');
      const saved = JSON.parse(atGate!) as import('./run-loop-server').ServerRunState;
      const window = saved.sceneTool.scenes!.find(entry => entry.id === 's2')!;
      const gated = (saved.sceneTool.run as { current?: { promptId?: string } }).current?.promptId;
      assert.ok(gated, 'its take was in flight');
      assert.ok(!window.takes.some(take => take.id === gated), 'not on its Shot');
      assert.ok(
        !(saved.sceneTool.stills ?? []).some(
          still => still.promptId === gated && still.status === 'completed'
        ),
        'not on the card'
      );
      // Picked up again from that state: checked again, filed once, with its verdict.
      const asked: string[] = [];
      const resumed = serverRunState(bundle as never, saved)!;
      const run = await runSceneRunOnServer(bundle as never, resumed, {
        ...deps,
        checkTake: async () => ({ outfitChecked: true, face: 0.8 }),
        adultGate: async (input: { imageUrl: string }) => {
          asked.push(jobOf(input.imageUrl));
          return { verdict: 'pass', reason: 'reads as adult' };
        },
      } as never);
      assert.equal(run?.state, 'done');
      assert.ok(asked.includes(gated!), 'asked again before it was filed');
      const filed = resumed.sceneTool.scenes!.find(entry => entry.id === 's2')!;
      assert.equal(filed.takes.filter(take => take.id === gated).length, 1);
    } finally {
      globalThis.fetch = original;
    }
  });

  it('a take whose owner can’t be recorded is said in What it did, counted — never only logged', async () => {
    const { run } = await singleRun(() => ({
      jobOwnerRecorded: (promptId: string) => promptId !== 'job-1',
      adultGate: async () => ({ verdict: 'pass', reason: 'reads as adult' }),
    }));
    assert.equal(run?.planNotes?.[0]?.startsWith('Owner: 1 take couldn’t be recorded as yours'), true);
    assert.ok(
      run?.log.some(
        entry => entry.event === 'flagged' && /whose take job-1 is couldn’t be recorded/.test(entry.detail ?? '')
      )
    );
  });

  it('a take the run gave up waiting for is not settled (ComfyUI may still write it); one ComfyUI failed is', async () => {
    for (const [name, status, settled] of [
      ['timed out', { status: 'running' }, false],
      ['failed in ComfyUI', { status: 'error', statusMessage: 'out of nodes' }, true],
    ] as const) {
      const events: string[] = [];
      await singleRun(() => ({
        renderTimeoutMs: 0,
        jobStatus: async (promptId: string) => ({ promptId, comfyUrl: COMFY, ...status }),
        onJob: (event: string, promptId: string) => void events.push(`${event}:${promptId}`),
      }));
      assert.ok(events.includes('queued:job-1'), name);
      assert.equal(events.includes('landed:job-1'), settled, name);
    }
  });

  it('withheld: never filed, and its card still is failed rather than shown', async () => {
    const { state } = await singleRun(() => ({
      adultGate: async (input: { strongTake: boolean }) =>
        input.strongTake
          ? { verdict: 'withhold', reason: 'read as not clearly adult (40%)', cause: 'age' }
          : { verdict: 'requeue', reason: 'read as not clearly adult (40%)', cause: 'age' },
    }));
    const window = state.sceneTool.scenes!.find(entry => entry.id === 's2')!;
    assert.equal(window.takes.length, 0);
    assert.deepEqual(window.renderingTakeIds ?? [], []);
    const last = window.removedTakeIds?.at(-1);
    assert.ok(last, 'the withheld take is out for good');
    const card = (state.sceneTool.stills ?? []).find(still => still.promptId === last);
    assert.deepEqual([card?.status, card?.adultHold, card?.imageUrl], ['error', 'withheld', undefined]);
  });
});

describe('Check poses with Auto-review off on a server run (settings-parity B3)', () => {
  type Posed = import('./run-pose-check-server').ServerPoseCheck;
  const run1 = (tool: ReturnType<typeof sceneTool>, settings: Record<string, unknown>) => {
    tool.run.items = [{ sceneId: 's1', include: true }];
    tool.run.auto = { keep: false, redo: 0, animate: false };
    Object.assign(tool, settings);
  };

  for (const autoReviewStills of [false, true]) {
    for (const redoPoseMisses of [false, true]) {
      for (const preview of [false, true]) {
        const checked = redoPoseMisses && !autoReviewStills && !preview;
        it(`Auto-review ${autoReviewStills ? 'on' : 'off'}, Check poses ${redoPoseMisses ? 'on' : 'off'}${preview ? ', a Preview' : ''}: ${checked ? 'checked' : 'not checked'}`, async () => {
          const original = globalThis.fetch;
          const { bundle, deps } = await harness(tool => {
            run1(tool, { autoReviewStills, redoPoseMisses });
            if (preview) Object.assign(tool.run, { tier: 'preview' });
          });
          globalThis.fetch = deps.fetchImpl;
          try {
            const { runSceneRunOnServer, serverRunState } = await import('./run-loop-server');
            let asked = 0;
            const run = await runSceneRunOnServer(bundle as never, serverRunState(bundle as never)!, {
              ...deps,
              checkTake: async () => undefined,
              reviewTake: async () => null,
              checkPose: async (): Promise<Posed> => {
                asked += 1;
                return { checks: { pose: 0.9, poseMiss: false }, redo: null, ledger: {}, line: null };
              },
            } as never);
            assert.equal(run?.state, 'done');
            assert.equal(asked, checked ? 1 : 0);
            // Set either way: nothing said about a missing switch.
            assert.ok(!(run?.planNotes ?? []).some(note => note.includes('wasn’t in this run’s settings')));
          } finally {
            globalThis.fetch = original;
          }
        });
      }
    }
  }

  it('a redo it asks for is rendered once, told what to fix, and counted; its take recorded', async () => {
    const original = globalThis.fetch;
    const { bundle, deps, queued, patches } = await harness(tool =>
      run1(tool, { autoReviewStills: false, redoPoseMisses: true })
    );
    globalThis.fetch = deps.fetchImpl;
    try {
      const { runSceneRunOnServer, serverRunState } = await import('./run-loop-server');
      const { notePoseRedoTake } = await import('./pose-redo');
      const state = serverRunState(bundle as never)!;
      const seen: string[] = [];
      const run = await runSceneRunOnServer(bundle as never, state, {
        ...deps,
        checkTake: async () => undefined,
        checkPose: async ({
          promptId,
          state: now,
        }: {
          promptId: string;
          state: { poseRedo?: import('./pose-redo').PoseRedoLedger };
        }): Promise<Posed> => {
          seen.push(promptId);
          // As checkPoseOnServer: the run's ledger with this take noted.
          const ledger = notePoseRedoTake(now.poseRedo ?? {}, 's1', promptId);
          return seen.length === 1
            ? {
                checks: { pose: 0.2, poseMiss: true },
                redo: { reason: 'pose', nudge: 'POSE FIX: kneel on one knee.' },
                ledger,
                line: 'it missed the pose (20% match) — rendering it again',
              }
            : { checks: { pose: 0.8, poseMiss: false }, redo: null, ledger, line: null };
        },
      } as never);
      assert.equal(run?.state, 'done');
      const stills = queued.filter(prompt => !/outfit try-on/i.test(prompt));
      assert.equal(stills.length, 2, 'rendered again once');
      assert.ok(!stills[0]!.includes('kneel on one knee'));
      assert.ok(stills[1]!.includes('kneel on one knee'), 'the redo is told what was off');
      assert.equal(run?.attempts?.s1, 2, 'the redo counted: two tries');
      assert.ok(
        run?.log.some(
          entry =>
            entry.event === 'redo' &&
            entry.detail === 'Kitchen: it missed the pose (20% match) — rendering it again'
        )
      );
      assert.deepEqual(state.poseRedo?.s1, { missedTake: seen[0], reason: 'pose', redoTake: seen[1] });
      const takes = patches.flatMap(
        patch => (patch as { takes?: Array<{ promptId: string; playChecks?: Record<string, unknown> }> }).takes ?? []
      );
      assert.equal(takes.find(take => take.promptId === seen[0])?.playChecks?.poseMiss, true);
    } finally {
      globalThis.fetch = original;
    }
  });

  it('a check that couldn’t run: unchecked with why, queued for the re-check — never a pass', async () => {
    const original = globalThis.fetch;
    const { bundle, deps } = await harness(tool =>
      run1(tool, { autoReviewStills: false, redoPoseMisses: true })
    );
    globalThis.fetch = deps.fetchImpl;
    try {
      const { runSceneRunOnServer, serverRunState } = await import('./run-loop-server');
      const state = serverRunState(bundle as never)!;
      await runSceneRunOnServer(bundle as never, state, {
        ...deps,
        checkTake: async () => undefined,
        checkPose: async (): Promise<Posed> => {
          throw new Error('LLM busy: all slots taken');
        },
      } as never);
      const [promptId, checks] = Object.entries(state.checks)[0]!;
      assert.equal(checks.unchecked?.[0]?.check, 'pose');
      assert.equal(checks.pose, undefined);
      assert.deepEqual(state.recheck?.[promptId]?.kinds, ['pose']);
    } finally {
      globalThis.fetch = original;
    }
  });

  it('the switch missing from the run’s settings: nothing checked, said once', async () => {
    const original = globalThis.fetch;
    const { bundle, deps } = await harness(tool => run1(tool, { autoReviewStills: false }));
    globalThis.fetch = deps.fetchImpl;
    try {
      const { runSceneRunOnServer, serverRunState } = await import('./run-loop-server');
      let asked = 0;
      const run = await runSceneRunOnServer(bundle as never, serverRunState(bundle as never)!, {
        ...deps,
        checkTake: async () => undefined,
        checkPose: async (): Promise<Posed> => {
          asked += 1;
          return { checks: {}, redo: null, ledger: {}, line: null };
        },
      } as never);
      assert.equal(asked, 0);
      const line = 'Check poses wasn’t in this run’s settings, so its poses weren’t checked. Start the run again from the page to use it.';
      assert.equal((run?.planNotes ?? []).filter(entry => entry === line).length, 1);
      assert.ok(!(run?.planNotes ?? []).some(note => note.includes('doesn’t run on runs yet')));
    } finally {
      globalThis.fetch = original;
    }
  });

  it('the switch labels come from UI_LABELS', async () => {
    const fs = await import('node:fs');
    const drawer = fs.readFileSync(
      new URL('../../components/day-planner/DayAdvancedDrawer.tsx', import.meta.url),
      'utf8'
    );
    assert.match(drawer, /\{UI_LABELS\.autoReviewStills\}/);
    assert.match(drawer, /\{UI_LABELS\.checkPoses\}/);
  });
});

describe('the take a run keeps, and what the adult check’s list says of it', () => {
  // The release step may ask for a picture by itself: a ComfyUI that doesn't answer.
  const real = globalThis.fetch;
  const releases = async () => (await import('../adult/adult-release-server')).adultReleasesIdle();
  before(() => {
    globalThis.fetch = (async () => new Response(null, { status: 503 })) as typeof fetch;
  });
  after(async () => {
    await releases();
    globalThis.fetch = real;
    fs.rmSync(scratch, { recursive: true, force: true });
  });
  type State = import('./run-loop-server').ServerRunState;
  const WITHHELD = 'withheld by the adult check';
  const NOT_FINISHED = 'the server’s adult check isn’t finished';
  const LIST_UNREAD =
    'whether the adult check holds its takes couldn’t be checked — nothing new is kept';
  const good = { outfitChecked: true, face: 0.99, at: 1 };
  const missed = { ...good, placeMiss: 'a garden' };
  const old = (id: string, at = 1) => ({
    id,
    promptId: id,
    at,
    imageUrl: `${COMFY}/view?filename=${id}.png&subfolder=&type=output`,
  });
  type Held = Record<string, 'withheld' | 'pending' | 'unread' | undefined>;
  /** One Shot with these takes (`noAddress`: one saved without its address); the run makes `job-1` (then `job-2`), and the list says `held`. */
  async function keeps(input: {
    takes?: string[];
    noAddress?: string;
    kept?: { id: string; by: 'hand' | 'run' };
    checks?: Record<string, object>;
    held: Held | ((asks: number) => Held);
    passed?: string[];
    redo?: number;
    deps?: (state: State) => Record<string, unknown>;
  }) {
    const original = globalThis.fetch;
    const { bundle, deps, queued } = await harness(tool => {
      const [first] = tool.scenes as Record<string, unknown>[];
      first!.takes = (input.takes ?? []).map((id, at) => ({
        ...old(id, at + 1),
        ...(id === input.noAddress ? { imageUrl: '' } : {}),
      }));
      if (input.kept) {
        first!.keptTakeId = input.kept.id;
        first!.keptBy = { takeId: input.kept.id, by: input.kept.by };
      }
      tool.scenes = [tool.scenes[0]!];
      tool.run.items = [tool.run.items[0]!];
      tool.run.auto.redo = input.redo ?? 1;
    });
    globalThis.fetch = deps.fetchImpl;
    try {
      const { runSceneRunOnServer, serverRunState } = await import('./run-loop-server');
      const state = serverRunState(bundle as never)!;
      for (const [id, checks] of Object.entries(input.checks ?? {})) {
        state.checks[id] = checks as never;
      }
      let asks = 0;
      const asked: string[] = [];
      const run = await runSceneRunOnServer(bundle as never, state, {
        ...deps,
        checkTake: async ({ promptId }: { promptId: string }) => ({
          outfitChecked: true,
          face: 0.5,
          ...input.checks?.[promptId],
        }),
        stillHeld: ({ promptId, url }: { promptId?: string; url?: string }) => {
          asked.push(`${promptId}${url ? ' by its address' : ''}`);
          const held = typeof input.held === 'function' ? input.held((asks += 1)) : input.held;
          const now = held[promptId ?? ''] ?? held.all ?? null;
          return now === 'unread' ? { state: 'pending', unreadable: true } : now;
        },
        passedInGallery: (id: string) => input.passed?.includes(id) === true,
        ...input.deps?.(state),
      } as never);
      const shot = state.sceneTool.scenes!.find(entry => entry.id === 's1')!;
      return {
        kept: shot.keptTakeId,
        by: shot.keptBy?.by,
        takes: shot.takes.map(take => take.id),
        made: queued.length,
        outcome: run?.outcomes?.s1,
        toCheck: run?.flagged?.s1,
        asked,
        log: (run?.log ?? []).map(entry => entry.detail ?? '').filter(Boolean),
      };
    } finally {
      globalThis.fetch = original;
    }
  }
  const has = (log: string[], line: string) => assert.ok(log.includes(line), `${line}\n${log.join('\n')}`);

  it('the best is withheld: the next is kept, and the log says why', async () => {
    const got = await keeps({ takes: ['old'], checks: { old: good }, held: { old: 'withheld' } });
    assert.deepEqual([got.kept, got.made, got.outcome, got.toCheck], ['job-1', 1, 'landed', undefined]);
    has(got.log, `Kitchen: take 1 left out: ${WITHHELD}`);
    has(got.log, 'Kitchen: passed its checks');
  });

  it('all withheld: made again within the run’s redos, then none is kept', async () => {
    const got = await keeps({ takes: ['old'], checks: { old: good }, held: { all: 'withheld' } });
    assert.deepEqual([got.kept, got.made, got.outcome], [undefined, 2, 'failed']);
    has(got.log, 'Kitchen: no take to keep');
    const none = await keeps({ held: { all: 'withheld' }, redo: 0 });
    assert.deepEqual([none.kept, none.made], [undefined, 1]);
  });

  it('one that passed and waits for the server: under a clear one alike, over one with a miss', async () => {
    const alike = { old: good, 'job-1': good };
    const clear = await keeps({ takes: ['old'], checks: alike, held: { 'job-1': 'pending' }, passed: ['job-1'] });
    assert.equal(clear.kept, 'old');
    const waits = await keeps({
      takes: ['old'],
      checks: { old: missed, 'job-1': good },
      held: asks => (asks < 4 ? { 'job-1': 'pending' } : {}),
      passed: ['job-1'],
    });
    assert.deepEqual([waits.kept, waits.made, waits.toCheck], ['job-1', 1, undefined]);
    has(waits.log, `Kitchen: kept; ${NOT_FINISHED}`);
    assert.equal(waits.log.includes('Kitchen: passed its checks'), false);
  });

  it('still waiting as the run ends: on its list to check', async () => {
    const got = await keeps({ held: { 'job-1': 'pending' }, passed: ['job-1'] });
    assert.deepEqual([got.kept, got.toCheck], ['job-1', NOT_FINISHED]);
  });

  it('waiting with no yes from anything: not kept, not made again, and said', async () => {
    const got = await keeps({ held: { 'job-1': 'pending' } });
    assert.deepEqual([got.kept, got.takes, got.made, got.outcome], [undefined, ['job-1'], 1, 'failed']);
    has(got.log, 'Kitchen: take 1 waits for its adult check — not kept');
  });

  it('the list can’t be read: nothing new is kept, nothing made again, and what was kept stays', async () => {
    const got = await keeps({ held: { all: 'unread' } });
    assert.deepEqual([got.kept, got.made], [undefined, 1]);
    has(got.log, `Kitchen: ${LIST_UNREAD}`);
    const before = await keeps({ takes: ['old'], kept: { id: 'old', by: 'run' }, held: { all: 'unread' } });
    assert.deepEqual([before.kept, before.by, before.made], ['old', 'run', 1]);
    has(before.log, `Kitchen: ${LIST_UNREAD}`);
  });

  it('one take can’t be told: only that one is left out', async () => {
    const got = await keeps({ takes: ['old'], checks: { old: good }, held: { old: 'unread' } });
    assert.deepEqual([got.kept, got.made], ['job-1', 1]);
    has(got.log, 'Kitchen: take 1: whether the adult check holds it couldn’t be checked — not kept');
  });

  it('a take with no address is asked about by its job alone', async () => {
    const got = await keeps({
      takes: ['old'],
      noAddress: 'old',
      checks: { old: good },
      held: { old: 'withheld' },
    });
    assert.equal(got.kept, 'job-1');
    assert.equal(got.asked.includes('old'), true);
    assert.equal(got.asked.includes('job-1 by its address'), true);
    has(got.log, `Kitchen: take 1 left out: ${WITHHELD}`);
  });

  it('no list to ask at all: it can’t be told, so nothing is kept', async () => {
    const got = await keeps({ held: {}, deps: () => ({ stillHeld: undefined }) });
    assert.deepEqual([got.kept, got.made], [undefined, 1]);
    has(got.log, `Kitchen: ${LIST_UNREAD}`);
  });

  it('kept by hand and withheld now: it stays kept, and that is said', async () => {
    const got = await keeps({
      takes: ['old'],
      kept: { id: 'old', by: 'hand' },
      held: { old: 'withheld' },
    });
    assert.deepEqual([got.kept, got.by, got.takes], ['old', 'hand', ['old', 'job-1']]);
    has(got.log, `Kitchen: your kept take is ${WITHHELD}`);
    has(got.log, 'Kitchen: your kept take stays kept');
  });

  it('kept by an earlier run and withheld now: a clear take may take its place, else it stays', async () => {
    const kept = { id: 'old', by: 'run' as const };
    const got = await keeps({ takes: ['old'], kept, checks: { old: good }, held: { old: 'withheld' } });
    assert.equal(got.kept, 'job-1');
    has(got.log, `Kitchen: its kept take is ${WITHHELD}`);
    const none = await keeps({ takes: ['old'], kept, held: { all: 'withheld' } });
    assert.deepEqual([none.kept, none.by], ['old', 'run']);
    has(none.log, `Kitchen: its kept take is ${WITHHELD}`);
  });

  it('one whose source is withheld by the time it is kept: said as the run ends', async () => {
    const original = globalThis.fetch;
    const { bundle, deps } = await harness(tool => {
      (tool.run as Record<string, unknown>).masterCuts = {
        s2: { master: 's1', who: 'lead', shot: 'head' },
      };
    });
    globalThis.fetch = deps.fetchImpl;
    try {
      const { runSceneRunOnServer, serverRunState } = await import('./run-loop-server');
      const state = serverRunState(bundle as never)!;
      let cut = false;
      const run = await runSceneRunOnServer(bundle as never, state, {
        ...deps,
        checkTake: async () => ({ outfitChecked: true, face: 0.8 }),
        cutFromMaster: async () => {
          cut = true;
          return { imageUrl: old('the-cut').imageUrl };
        },
        stillHeld: () => (cut ? 'withheld' : null),
      } as never);
      assert.deepEqual(run?.flagged, { s1: WITHHELD, s2: WITHHELD });
      assert.ok(
        run?.log.some(
          entry => entry.detail === `Window: its kept take, as the run ended: ${WITHHELD}`
        )
      );
    } finally {
      globalThis.fetch = original;
    }
  });

  for (const owner of [null, 'alice']) {
    it(`by the list itself, sign-in ${owner ? 'on' : 'off'}: held through the picture it was made from; asking changes nothing`, async () => {
      const { serverStillHold, serverTakeHold } = await import('./run-clip-adult-server');
      const { readAdultHeldRegister, recordAdultHeldDerived } = await import('../sqlite/adult-held');
      const { upsertGalleryEntries, galleryTakePassed } = await import('../sqlite/gallery');
      const { getStudioDb } = await import('../sqlite/studio-db');
      const file = (name: string) => ({ filename: `${name}.png`, subfolder: '', type: 'output' });
      const source = old('source');
      serverTakeHold(owner, { promptId: 'source', imageUrl: source.imageUrl }, 'withheld');
      recordAdultHeldDerived(owner, { promptId: 'source', url: source.imageUrl }, [file('old')]);
      serverTakeHold(owner, { promptId: 'job-1', imageUrl: old('job-1').imageUrl }, 'pending');
      upsertGalleryEntries(owner ?? '', [
        {
          id: 'row-1',
          promptId: 'job-1',
          prompt: 'p',
          status: 'completed',
          queuedAt: 1,
          images: [file('job-1')],
          adultCheck: { state: 'passed', at: 1 },
        },
      ]);
      const checks = () => getStudioDb().prepare('SELECT * FROM comfy_file_checks').all();
      const register = () => [readAdultHeldRegister(''), readAdultHeldRegister(owner ?? '')];
      // Asking alone (the run reads its new take's file for other reasons).
      const before = JSON.stringify([checks(), register()]);
      const says = [source, old('old'), old('job-1'), old('nobody-asked')].map(
        take => serverStillHold(owner, { promptId: take.promptId, url: take.imageUrl })?.state
      );
      assert.deepEqual(says, ['withheld', 'withheld', 'pending', undefined]);
      await new Promise(resolve => setTimeout(resolve, 50));
      assert.equal(JSON.stringify([checks(), register()]), before);
      const got = await keeps({
        takes: ['old'],
        checks: { old: good },
        held: {},
        deps: () => ({
          stillHeld: (still: { promptId?: string; url?: string }) => serverStillHold(owner, still),
          passedInGallery: (id: string) => galleryTakePassed(owner ?? '', id),
        }),
      });
      assert.deepEqual([got.kept, got.toCheck], ['job-1', NOT_FINISHED]);
      has(got.log, `Kitchen: take 1 left out: ${WITHHELD}`);
      assert.equal(galleryTakePassed(owner ?? '', 'nobody'), false);
      // A pass taken over from the picture it was made from isn't its own.
      const own = { prompt: 'p', status: 'completed' as const, queuedAt: 1 };
      for (const [mark, passed] of [
        [{ state: 'passed' as const, at: 1, inherited: true }, false],
        [{ state: 'passed' as const, at: 2 }, true],
      ] as const) {
        upsertGalleryEntries(owner ?? '', [{ ...own, id: `row-${mark.at}-made`, promptId: `made-${mark.at}`, adultCheck: mark }]);
        assert.equal(galleryTakePassed(owner ?? '', `made-${mark.at}`), passed);
      }
    });
  }

  /** What the stores hold of a kept take as its run ends, and whether it is on the list to check. */
  describe('a kept take whose check said yes, its confirmation still to come', () => {
    const file = (name: string) => ({ filename: `${name}.png`, subfolder: '', type: 'output' });
    const stores = async () => ({
      gallery: await import('../sqlite/gallery'),
      verdicts: await import('../adult/server-verdict-server'),
      release: await import('../adult/adult-release-server'),
      checks: await import('../sqlite/comfy-file-owners'),
      kv: await import('../sqlite/kv'),
      hash: (await import('../gallery/adult-seal-server')).sha256Hex,
      hold: (await import('./run-clip-adult-server')).serverStillHold,
      exits: await import('../gallery/adult-held-server'),
    });
    type Stores = Awaited<ReturnType<typeof stores>>;
    type Case = {
      id: string;
      owner: string | null;
      m: Stores;
      row: (more?: object) => void;
      yes: (name?: string, asked?: ('age' | 'bare')[], bytes?: string) => void;
      sha: (bytes: string) => string;
      gone: Set<string>;
    };
    const bytes = (name: string) => new TextEncoder().encode(`the picture ${name}`);
    let cases = 0;
    /** A run that keeps its new take; `store` says what is there by then, `late` as the run ends. */
    async function ends(owner: string | null, store: (c: Case) => void, late?: (c: Case) => void) {
      const m = await stores();
      const id = `ends-${(cases += 1)}`;
      const gone = new Set<string>();
      const sha = (name: string) => m.hash(bytes(name));
      const c: Case = {
        id,
        owner,
        m,
        gone,
        sha,
        row: more =>
          void m.gallery.upsertGalleryEntries(owner ?? '', [
            {
              id: `row-${id}`,
              promptId: id,
              prompt: 'p',
              status: 'completed',
              queuedAt: 1,
              images: [file(id)],
              adultCheck: { state: 'passed', at: 1, sha256: sha(id) },
              ...more,
            },
          ]),
        yes: (name = id, asked = ['age', 'bare'], of = name) =>
          m.verdicts.writeGateVerdict(
            m.verdicts.gateFileKey(file(name))!,
            sha(of),
            'clear',
            asked,
            'clearly adult (95%)'
          ),
      };
      store(c);
      await releases();
      let landed = false;
      const got = await keeps({
        held: {},
        passed: [id],
        deps: () => {
          const inner = globalThis.fetch;
          globalThis.fetch = (async (...args: Parameters<typeof fetch>) => {
            const url = new URL(String(args[0] instanceof Request ? args[0].url : args[0]), 'http://app');
            const name = url.searchParams.get('filename')?.replace(/\.png$/, '');
            if (url.pathname !== '/view' || !name?.startsWith('ends-')) return inner(...args);
            return gone.has(name)
              ? new Response(null, { status: 404 })
              : new Response(bytes(name), { headers: { 'content-type': 'image/png' } });
          }) as typeof fetch;
          return {
            queue: async () => ({ ok: true, promptId: id }),
            checkTake: async () => {
              landed = true;
              return { outfitChecked: true, face: 0.8 };
            },
            stillHeld: (still: { promptId?: string; url?: string }) => m.hold(owner, still),
            onlyConfirmationLeft: async (take: { promptId: string; urls: string[] }) => {
              assert.ok(landed);
              late?.(c);
              return m.release.onlyConfirmationLeft(owner, take);
            },
          };
        },
      });
      assert.equal(got.kept, id);
      const url = old(id).imageUrl;
      const held = () => m.exits.adultHeldIndexFor(owner).held({ promptId: id, url });
      return { ...got, held };
    }

    for (const owner of [null, 'alice']) {
      const who = `sign-in ${owner ? 'on' : 'off'}`;
      it(`${who}: not on the list, and still held at every way out; nothing is asked or written`, async () => {
        const { getStudioDb } = await import('../sqlite/studio-db');
        const all = () =>
          JSON.stringify(getStudioDb().prepare('SELECT * FROM comfy_file_checks').all());
        let before = '';
        const got = await ends(
          owner,
          c => {
            c.row();
            c.yes();
          },
          () => (before = all())
        );
        assert.equal(got.toCheck, undefined);
        assert.equal(all(), before);
        assert.equal(got.held(), true);
        assert.equal(got.log.some(line => line.includes('as the run ended')), false);
      });

      it(`${who}: the page open or closed, the same list`, async () => {
        const open = await ends(owner, c => (c.row(), c.yes()));
        const closed = await ends(owner, c => c.yes());
        assert.deepEqual([open.toCheck, closed.toCheck], [undefined, undefined]);
      });
    }

    const listed: Record<string, (c: Case) => void> = {
      '“passed” on its row, with no answer stored': c => c.row(),
      'a no under its name, for other bytes': c => {
        c.row();
        c.yes();
        c.m.verdicts.writeGateVerdict(
          c.m.verdicts.gateFileKey(file(c.id))!,
          c.sha('other bytes'),
          'withheld',
          ['age'],
          'no'
        );
      },
      'a no of the picture check under its name, for other bytes': c => {
        c.row();
        c.yes();
        c.m.checks.writeComfyFileCheck(
          c.m.verdicts.gateFileKey(file(c.id))!.replace('gate:', ''),
          c.sha('other bytes'),
          'withheld',
          'no'
        );
      },
      'a no for the same picture under another name': c => {
        c.row();
        c.yes();
        c.m.verdicts.writeGateVerdict(
          c.m.verdicts.gateFileKey(file('elsewhere'))!,
          c.sha(c.id),
          'withheld',
          ['age'],
          'no'
        );
      },
      'the same picture waits for a person under another name': c => {
        c.row();
        c.yes();
        c.m.verdicts.writeGateVerdict(
          c.m.verdicts.gateFileKey(file('elsewhere'))!,
          c.sha(c.id),
          'pending',
          ['age', 'bare'],
          c.m.verdicts.NOT_ORDINARY_WHY
        );
      },
      'the same picture waits under another name, and a second picture has no answer': c => {
        c.row({ images: [file(c.id), file(`${c.id}-b`)] });
        c.yes();
        c.m.verdicts.writeGateVerdict(
          c.m.verdicts.gateFileKey(file('elsewhere'))!,
          c.sha(c.id),
          'pending',
          ['age', 'bare'],
          c.m.verdicts.NOT_ORDINARY_WHY
        );
      },
      'a yes for other bytes under its name': c => {
        c.row({ adultCheck: { state: 'passed', at: 1, sha256: c.sha('older bytes') } });
        c.yes(c.id, ['age', 'bare'], 'older bytes');
      },
      'its hold is about other bytes': c => {
        c.row({ adultCheck: { state: 'passed', at: 1, sha256: c.sha('older bytes') } });
        c.yes();
      },
      'a yes that wasn’t asked about bare skin': c => {
        c.row();
        c.yes(c.id, ['age']);
      },
      'a second picture with no answer': c => {
        c.row({ images: [file(c.id), file(`${c.id}-b`)] });
        c.yes();
      },
      'its hold names a file its row doesn’t': c => {
        c.row({ adultMediaKeys: ['f:0123456789abcdef'] });
        c.yes();
      },
      'made from a take that waits itself': c => {
        c.m.gallery.upsertGalleryEntries(c.owner ?? '', [
          {
            id: `source-${c.id}`,
            promptId: `source-${c.id}`,
            prompt: 'p',
            status: 'completed',
            queuedAt: 1,
            images: [file(`source-${c.id}`)],
            adultCheck: { state: 'pending', at: 1 },
          },
        ]);
        c.row({ parentGalleryEntryId: `source-${c.id}` });
        c.yes();
      },
      'made from a take whose pass isn’t confirmed': c => {
        c.m.gallery.upsertGalleryEntries(c.owner ?? '', [
          {
            id: `source-${c.id}`,
            promptId: `source-${c.id}`,
            prompt: 'p',
            status: 'completed',
            queuedAt: 1,
            images: [file(`source-${c.id}`)],
            adultCheck: { state: 'passed', at: 1 },
          },
        ]);
        c.row({ parentGalleryEntryId: `source-${c.id}` });
        c.yes();
      },
      'its picture can’t be read': c => {
        c.row();
        c.yes();
        c.gone.add(c.id);
      },
    };
    for (const [why, store] of Object.entries(listed)) {
      it(`on the list: ${why}`, async () => {
        assert.equal((await ends(null, store)).toCheck, NOT_FINISHED);
      });
    }

    it('on the list: a no that came after it was picked', async () => {
      const got = await ends(
        null,
        c => (c.row(), c.yes()),
        c =>
          c.m.verdicts.writeGateVerdict(
            c.m.verdicts.gateFileKey(file('found-later'))!,
            c.sha(c.id),
            'withheld',
            ['age'],
            'no'
          )
      );
      assert.equal(got.toCheck, NOT_FINISHED);
    });

    it('on the list: what was answered can’t be read', async () => {
      const { getStudioDb } = await import('../sqlite/studio-db');
      const rename = (from: string, to: string) =>
        getStudioDb().exec(`ALTER TABLE ${from} RENAME TO ${to}`);
      try {
        const got = await ends(
          null,
          c => (c.row(), c.yes()),
          () => rename('comfy_file_checks', 'checks_away')
        );
        assert.ok(got.toCheck, 'listed');
      } finally {
        rename('checks_away', 'comfy_file_checks');
      }
    });

    it('a ComfyUI that doesn’t answer: two reads for all takes, then the rest are listed unread', async () => {
      const m = await stores();
      const ids = ['silent-1', 'silent-2', 'silent-3', 'silent-4'];
      m.gallery.upsertGalleryEntries(
        '',
        ids.map(id => ({
          id: `row-${id}`,
          promptId: id,
          prompt: 'p',
          status: 'completed' as const,
          queuedAt: 1,
          images: [file(id)],
          adultCheck: { state: 'passed' as const, at: 1 },
        }))
      );
      const inner = globalThis.fetch;
      let reads = 0;
      globalThis.fetch = (async () => {
        reads += 1;
        throw new Error('no answer');
      }) as typeof fetch;
      try {
        const silent = { count: 0 };
        const left: boolean[] = [];
        for (const id of ids) {
          const take = { promptId: id, urls: [old(id).imageUrl] };
          left.push(await m.release.onlyConfirmationLeft(null, take, undefined, silent));
        }
        assert.deepEqual(left, [false, false, false, false]);
        assert.equal(reads, 2);
      } finally {
        globalThis.fetch = inner;
      }
    });

    it('nothing to ask it with: on the list, as before', async () => {
      const got = await keeps({
        held: { 'job-1': 'pending' },
        passed: ['job-1'],
        deps: () => ({ onlyConfirmationLeft: () => Promise.reject(new Error('no')) }),
      });
      assert.equal(got.toCheck, NOT_FINISHED);
    });
  });

  it('a finished run with no Shots saved ends', async () => {
    const original = globalThis.fetch;
    const { bundle, deps } = await harness(tool => {
      tool.run.items = [];
    });
    globalThis.fetch = deps.fetchImpl;
    try {
      const { runSceneRunOnServer, serverRunState } = await import('./run-loop-server');
      const state = serverRunState(bundle as never)!;
      delete state.sceneTool.scenes;
      let rounds = 0;
      const run = await runSceneRunOnServer(bundle as never, state, {
        ...deps,
        // A run that never ended is stopped here.
        shouldStop: () => ((rounds += 1) > 20 ? 'it goes round' : null),
      } as never);
      assert.deepEqual([run?.state, rounds], ['done', 1]);
    } finally {
      globalThis.fetch = original;
    }
  });

  it('a run in the page, which can’t be told: nothing is kept, and that is said', async () => {
    const { bestSceneTake } = await import('./episode-run');
    const { withRunHeldTakes } = await import('./keep-held');
    const run = sceneTool().run as never;
    const shot = { ...scene('s1', 'Kitchen', ''), takes: [old('a')] } as never;
    const pick = bestSceneTake(shot, () => good as never, () => 'unread');
    const said = withRunHeldTakes(run, shot, () => 'unread', pick, 1);
    assert.deepEqual([pick, said.noRedo], [null, true]);
    assert.equal(said.run.log.at(-1)?.detail, `Kitchen: ${LIST_UNREAD}`);
    const page = fs.readFileSync('src/hooks/day-planner/useSceneRun.ts', 'utf8');
    assert.match(page, /NOT_ASKED: TakesHeld = \(\) => 'unread'/);
    assert.match(page, /bestSceneTake\(\s*active,[^;]*?NOT_ASKED/);
  });
});

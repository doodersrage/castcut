/**
 * A run's take made on the server sends what the page sent: the golden take requests
 * (e2e/golden/take-requests, recorded from the page) against runServerTake given the same Cast,
 * Scene and settings as the golden e2e test (e2e/scene.spec.ts) — the page's own fresh settings.
 * Each upload's kind of name in those files (upload-day-pose-guide-cook-4.png) was filled in from
 * the server's output (2026-12-09: recording from the page stopped after the dress plate, on
 * main too): they hold the server to its names; that the page sends the same kinds rests on
 * dress-plate-server.test.ts and input-image.ts uploading under the given name.
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, describe, it, mock } from 'node:test';
import sharp from 'sharp';
import { createDeterministicRandom } from '../prompt/wildcard-expand';
import { serverOwnOrigin } from '../server/own-origin';
import { uploadKind } from '../comfyui/upload-kind-test-helper';
import { runBundleSceneOf } from './run-bundle';
import { POSE_PICKER_GROUPS } from '../pose/layout-labels';
import { poseLayoutCueLine } from '../pose/coaching';
import { sceneWorkingBaseOf, settleWorking, withMoodByHand } from './scenes';
import { shortFollowPlan, shortFollowScenes } from './short-mood-follow';

mock.module('server-only', { defaultExport: {}, namedExports: {} });
const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'castcut-run-take-'));
process.env.CASTCUT_INPUT_STORE_DIR = path.join(scratch, 'comfy-inputs');
process.env.PROMPT_DATA_DIR = scratch;
process.env.LLM_API_BASE_URL = 'http://127.0.0.1:9/v1';

const COMFY = 'http://127.0.0.1:8188';
const CAST = 'e2e-scene';
const PARTNER = 'e2e-partner';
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
  {
    id: PARTNER,
    name: 'Theo',
    version: 1,
    updatedAt: 1,
    descriptor: 'a man in his thirties with a short beard',
    traits: { sex: 'man' },
    ipAdapter: { imageFilename: 'e2e-partner.png', imageUrl: '/icon.svg?partner' },
  },
];

function sceneWithTakes() {
  const slot = {
    id: 'evening',
    label: 'Evening',
    location: 'small kitchen',
    sceneHints: 'stirring a pot of risotto at the stove',
  };
  const takes = [
    { id: 'take-1', promptId: 'take-1', imageUrl: '/icon.svg?take=1', at: 1 },
    { id: 'take-2', promptId: 'take-2', imageUrl: '/icon.svg?take=2', at: 2 },
  ];
  return {
    isolateSubject: false,
    scenes: [
      {
        id: 'scene-e2e',
        castId: CAST,
        name: 'Kitchen',
        slot,
        dayMood: 'everyday',
        takes,
        createdAt: 1,
        updatedAt: 2,
      },
    ],
    activeSceneId: 'scene-e2e',
    slots: [slot],
    stills: [
      { slotId: 'evening', promptId: 'take-2', imageUrl: '/icon.svg?take=2', status: 'completed' },
    ],
    stillsCharacterId: CAST,
    dayMood: 'everyday',
  };
}

/** An Intimate Shot, its beat short, invented and not explicit (golden e2e: intimateShot). */
function intimateShot(base: ReturnType<typeof sceneWithTakes>, mood = 'intimate') {
  const slot = {
    id: 'evening',
    label: 'Evening',
    location: 'bedroom',
    sceneHints: 'stretching slowly on the bed in the evening light',
  };
  return {
    ...base,
    dayMood: mood,
    intimateMix: 'solo',
    slots: [slot],
    scenes: base.scenes.map(entry => ({ ...entry, slot, dayMood: mood })),
  };
}

/** The golden take test's draw seed (e2e/scene.spec.ts sets the same on the page). */
const TAKE_DRAW_SEED = 0x2f6b1e35;

/** Every pose layout the pose picker offers (the pose cue test cues them all). */
const ALL_POSE_LAYOUTS = POSE_PICKER_GROUPS.flatMap(group => [...group.ids]);

/** As the golden test normalizes them: seeds, client ids and upload names made stable. */
function normalized(raw: readonly string[]): unknown[] {
  const uploads = new Map<string, string>();
  return raw.map(text => {
    // An upload keeps its kind, so the page and the server must send each picture as the same kind.
    const named = text.replace(/e2e-upload-([a-z0-9-]+)-\d+\.png/g, (name, kind: string) => {
      if (!uploads.has(name)) uploads.set(name, `upload-${kind}-${uploads.size + 1}.png`);
      return uploads.get(name)!;
    });
    const walk = (value: unknown): unknown => {
      if (Array.isArray(value)) return value.map(walk);
      if (value && typeof value === 'object')
        return Object.fromEntries(
          Object.entries(value).map(([key, entry]) => [
            key,
            /^(noise_)?seed$/i.test(key) ? 'SEED' : key === 'clientId' ? 'CLIENT' : walk(entry),
          ])
        );
      return value;
    };
    return walk(JSON.parse(named));
  });
}

/** The wardrobe catalog for a woman, as the server reads it (run-bundle-server.ts). */
async function serverCatalog() {
  const { getClothingSelectOptions } = await import('../wardrobe/clothing-catalog');
  const { getClothingCatalogFieldCategories } = await import('../wardrobe/clothing-catalog-fields');
  const { loadWardrobeGarmentThumbManifest } = await import('../wardrobe/garment-thumbs');
  await loadWardrobeGarmentThumbManifest().catch(() => null);
  return getClothingSelectOptions(getClothingCatalogFieldCategories('wardrobeCatalog'), {
    gender: 'women',
  }) as never;
}

describe('a run’s take on the server (Phase 3)', () => {
  after(() => fs.rmSync(scratch, { recursive: true, force: true }));

  /** Requests a variant kept for a later one to compare with (in memory, never written). */
  const builds: { everyday?: unknown[] } = {};
  /** The parity test's run (mood plan step 3a): its Shot as stored, and the bundle as sent. */
  const setOnShot: { stored?: Record<string, unknown>; scenes?: unknown[] } = {};
  const variants: Array<{
    name: string;
    /** The golden file it must equal (default: its name). */
    golden?: string;
    scene: (base: ReturnType<typeof sceneWithTakes>) => unknown;
    /** The bundle as the server reads it (JSON, normalizeRunBundle), not as the test built it. */
    asStored?: boolean;
    /** Checked after the take, on the run's copy of the page. */
    then?: (sceneTool: Record<string, unknown>) => void;
    /** The bundle's settings over the base (as the page captured them). */
    settings?: Record<string, unknown>;
    /** The take is refused, saying this (nothing queued): its golden file is empty. */
    refused?: RegExp;
    /** Instead of equal to a golden file (none kept: an Adult-on take): checked so. */
    checkBuild?: (got: unknown[], report: unknown) => void;
    /** The bundle's play metrics (default: none learned). */
    metrics?: Record<string, unknown>;
    /** How the requests must relate to the golden file (default: equal). */
    compare?: (got: unknown, golden: unknown) => void;
  }> = [
    { name: 'lead-alone', scene: base => base },
    // People: Mixed with companions allowed: the invented friend, drawn from the take's own seed,
    // is the one the page invented (golden e2e: mixed-companions).
    {
      name: 'mixed-companions',
      settings: { allowCompanions: true },
      scene: base => {
        const slot = {
          id: 'evening',
          label: 'Evening',
          location: 'small kitchen',
          sceneHints: 'laughing with a friend over coffee at the counter',
        };
        return {
          ...base,
          allowCompanions: true,
          intimateMix: 'mixed',
          slots: [slot],
          scenes: base.scenes.map(entry => ({ ...entry, slot })),
        };
      },
    },
    // An Intimate Shot with Adult off: refused, nothing queued (golden e2e: intimate-adult-off).
    {
      name: 'intimate-adult-off',
      scene: base => intimateShot(base),
      refused: /turn Adult on to render it/,
    },
    // The same beat as an Everyday Shot: kept for the Adult-on comparison below (no file).
    {
      name: 'intimate-beat-as-everyday',
      scene: base => intimateShot(base, 'everyday'),
      checkBuild: got => {
        builds.everyday = got;
      },
    },
    // Adult on (golden e2e, in memory): the server builds the Intimate take as Intimate — never
    // the Everyday take of the same beat. Read by the mood and the request's size only, never its
    // words (the app's Adult-on wording is not kept or printed).
    {
      name: 'intimate-adult-on',
      settings: { intimateEnabled: true },
      scene: base => intimateShot(base),
      checkBuild: (got, report) => {
        assert.equal(
          (report as { toolSettings?: { dayMood?: string } }).toolSettings?.dayMood,
          'intimate'
        );
        assert.ok(builds.everyday?.length, 'the Everyday build ran first');
        const size = (requests: unknown[]) => JSON.stringify(requests).length;
        const sameRequests = size(got) === size(builds.everyday!) &&
          JSON.stringify(got) === JSON.stringify(builds.everyday);
        assert.equal(sameRequests, false, 'the Intimate take is not the Everyday take');
      },
    },
    {
      // The pose cue's layouts are only tested against the drawn layout (settings-parity C1):
      // strings that are no layout add nothing — the requests stay the page's own.
      name: 'unknown-cue-layouts',
      golden: 'lead-alone',
      scene: base => base,
      metrics: { weakLayouts: [], cueLayouts: ['not-a-layout', 'POSE DETAIL: anything', ''] },
    },
    {
      // The pose cue on (settings-parity C1): every layout cued, so the drawn one is. The take
      // sends the page's requests with the page's own cue line for it added, nothing else.
      name: 'pose-cue-on',
      golden: 'lead-alone',
      scene: base => base,
      metrics: { weakLayouts: [], cueLayouts: ALL_POSE_LAYOUTS },
      compare: (got, golden) => {
        // The page's cue line for each layout; the image it names is numbered as the take's
        // pictures are (the pose guide is Image 2 here).
        const lines = ALL_POSE_LAYOUTS.map(layout => poseLayoutCueLine(layout, 1))
          .filter(Boolean)
          .map(
            line =>
              new RegExp(
                `\\n?${line.replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace('Image 3', 'Image \\d')}`,
                'g'
              )
          );
        const cued = new Set<string>();
        // Each text the take sends, its cue line taken out.
        const strip = (value: unknown): unknown => {
          if (typeof value === 'string') {
            let text = value;
            for (const line of lines) {
              if (!line.test(text)) continue;
              cued.add(line.source);
              // The cue line ends the sentence before it ("…in frame\nPOSE DETAIL …: cue."):
              // taken out, that sentence gets its own full stop back.
              text = text.replace(line, found => (found.startsWith('\n') ? '.' : ''));
            }
            return text;
          }
          if (Array.isArray(value)) return value.map(strip);
          if (value && typeof value === 'object') {
            return Object.fromEntries(Object.entries(value).map(([key, entry]) => [key, strip(entry)]));
          }
          return value;
        };
        const without = strip(got);
        assert.equal(cued.size, 1, 'one cue line, the drawn layout’s');
        assert.deepEqual(without, golden);
      },
    },
    {
      name: 'suggestive',
      scene: base => ({
        ...base,
        dayMood: 'suggestive',
        scenes: base.scenes.map(entry => ({ ...entry, dayMood: 'suggestive' })),
      }),
    },
    {
      name: 'with-partner',
      scene: base => {
        const slot = {
          id: 'evening',
          label: 'Evening',
          location: 'small kitchen',
          sceneHints: 'Scene Cast and Theo, the two of them together, cooking risotto at the stove',
        };
        return {
          ...base,
          partnerCharacterId: PARTNER,
          allowCompanions: true,
          slots: [slot],
          scenes: base.scenes.map(entry => ({ ...entry, slot, partnerCharacterId: PARTNER })),
        };
      },
    },
    {
      // A Shot that isn't the open one: the run renders its own Shot as stored, never the open
      // Shot's working copy (another place, beat and mood) — the same requests as when it is open.
      name: 'another-shot-open',
      golden: 'lead-alone',
      scene: base => {
        const openSlot = {
          id: 'evening',
          label: 'Evening',
          location: 'rooftop bar',
          sceneHints: 'laughing with friends around a small table',
        };
        const open = {
          id: 'scene-open',
          castId: CAST,
          name: 'Rooftop',
          slot: openSlot,
          dayMood: 'suggestive',
          takes: [],
          createdAt: 1,
          updatedAt: 3,
        };
        return {
          ...base,
          scenes: [open, ...base.scenes],
          activeSceneId: 'scene-open',
          slots: [openSlot],
          stills: [],
          dayMood: 'suggestive',
        };
      },
    },
    {
      name: 'place-no-beat',
      scene: base => {
        const slot = { id: 'evening', label: 'Evening', location: 'rooftop bar' };
        return { ...base, slots: [slot], scenes: base.scenes.map(entry => ({ ...entry, slot })) };
      },
    },
    {
      // The parity test (owner's rule 4 B; mood plan step 3a): Mood changed to Suggestive on the
      // open Shot by the Shot page's setter, saved as the page saves it, sent in the run bundle,
      // and queued by runServerTake — the same requests as a Shot stored Suggestive.
      name: 'suggestive-set-on-the-shot',
      golden: 'suggestive',
      asStored: true,
      scene: base => {
        const open = { ...base, workingBase: sceneWorkingBaseOf(base.scenes[0] as never) };
        // The mood bar's Mood picker on the Shot page (useDayPlannerToolOrchestrationCore's
        // setDayMood → updateMoodByHand → withMoodByHand).
        const page = { ...open, ...withMoodByHand(open as never, { dayMood: 'suggestive' }) };
        assert.deepEqual(page.moodByHand, ['dayMood', 'intimatePlayful']);
        const settled = settleWorking(page as never, 5);
        const tool = { ...page, ...(settled.working ?? {}), scenes: settled.scenes! };
        const stored = tool.scenes.find(entry => entry.id === 'scene-e2e')!;
        assert.equal(stored.dayMood, 'suggestive');
        assert.deepEqual(stored.moodByHand, ['dayMood', 'intimatePlayful']);
        setOnShot.stored = stored as never;
        // The run bundle's Shot, as captureRunBundle takes it at Start.
        setOnShot.scenes = [runBundleSceneOf(stored)];
        return tool;
      },
      then: sceneTool => {
        // The run's copy of the Shot keeps its record through the take.
        const shot = (sceneTool.scenes as Array<Record<string, unknown>>).find(
          entry => entry.id === 'scene-e2e'
        );
        assert.equal(shot?.dayMood, 'suggestive');
        assert.deepEqual(shot?.moodByHand, ['dayMood', 'intimatePlayful']);
      },
    },
    {
      // The parity test for mood plan step 3b: the Short's Mood changed to Suggestive on the
      // Short page, followed by its Shot (a copy of the Short's old mood) as followShortMood
      // writes it — the stored Shot and the open Shot's working copy — and queued by
      // runServerTake: the same requests as a Shot stored Suggestive.
      name: 'suggestive-followed-from-the-short',
      golden: 'suggestive',
      scene: base => {
        const link = { castId: CAST, scriptId: 'script-short' };
        const before = { dayMood: 'everyday' };
        const after = { dayMood: 'suggestive' };
        const scenes = base.scenes as never as import('./scenes').SavedScene[];
        const plan = shortFollowPlan({
          scenes: scenes.map(entry => ({
            ...entry,
            fromScript: { scriptId: link.scriptId, sceneId: 'scene-1', shotId: 'shot-1' },
          })),
          link,
          before,
          after,
        });
        assert.deepEqual(plan.follow, { 'scene-e2e': ['dayMood'] });
        const [followed] = shortFollowScenes({ scenes, plan, after, now: 5 });
        assert.equal(followed?.dayMood, 'suggestive');
        assert.equal(followed?.moodByHand, undefined, 'a follow is not a hand edit');
        return { ...base, dayMood: followed!.dayMood, scenes: [followed] };
      },
      then: sceneTool => {
        const shot = (sceneTool.scenes as Array<Record<string, unknown>>).find(
          entry => entry.id === 'scene-e2e'
        );
        assert.equal(shot?.dayMood, 'suggestive');
      },
    },
  ];
  for (const variant of variants) it(`${variant.name}: the requests the page sent (golden)`, async () => {
    let state = 0x2f6b1e35;
    const random = Math.random;
    Math.random = () => {
      state = (state + 0x6d2b79f5) | 0;
      let t = Math.imul(state ^ (state >>> 15), 1 | state);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
    const png = await sharp({ create: { width: 1, height: 1, channels: 4, background: '#000' } })
      .png()
      .toBuffer();
    const original = globalThis.fetch;
    let uploaded = 0;
    const fetchImpl = (async (input: string | URL | Request, init?: RequestInit) => {
      const url = new URL(String(input instanceof Request ? input.url : input), 'http://app');
      // The app's own paths are fetched from the server's own origin (own-origin.ts).
      if (url.pathname === '/view' || url.host === 'app' || url.origin === serverOwnOrigin()) {
        if (init?.method === 'HEAD' && url.pathname === '/view') {
          return new Response(null, { status: 404 });
        }
        return new Response(new Uint8Array(png), { headers: { 'content-type': 'image/png' } });
      }
      if (url.pathname === '/upload/image' && init?.method === 'POST') {
        // Named as the page's e2e stub names an upload: its kind kept (normalized below).
        uploaded += 1;
        const sent = ((init.body as FormData).get('image') as File | null)?.name;
        return Response.json({
          name: `e2e-upload-${uploadKind(sent)}-${uploaded}.png`,
          subfolder: '',
          type: 'input',
        });
      }
      return new Response(null, { status: 404 });
    }) as typeof fetch;
    globalThis.fetch = fetchImpl;
    try {
      const { DEFAULT_SHARED_SETTINGS, normalizeSharedSettingsInPlace } = await import(
        '../settings/cache'
      );
      const { loadComfyUiSettings } = await import('../comfyui/settings');
      const { loadQueueParamsSettings } = await import('../queue/params-settings');
      const { runServerTake, runTakeState } = await import('./run-take-server');
      // The page's fresh settings, as its loadSettingsCache reads them.
      const shared = { ...DEFAULT_SHARED_SETTINGS, activeCharacterId: CAST };
      normalizeSharedSettingsInPlace(shared);
      const sceneTool = variant.scene(sceneWithTakes());
      const built = {
        version: 1 as const,
        runId: 'run-golden',
        castId: CAST,
        capturedAt: 1,
        settings: {
          model: shared.model,
          intimateEnabled: false,
          allowCompanions: false,
          bestEnginePerPose: false,
          clothingGender: 'women' as const,
          ...(variant.settings ?? {}),
        },
        pagePlate: { hasPlate: true },
        cast: cast as never,
        scenes: variant.asStored ? (setOnShot.scenes ?? []) : [],
        metrics: variant.metrics ?? { weakLayouts: [] },
        queue: {
          shared,
          comfyUi: loadComfyUiSettings(),
          workflowFiles: [],
          queueParams: loadQueueParamsSettings(),
          samplerMemory: {},
        },
        page: {
          sceneTool,
          gallery: [],
          leanChrome: false,
          locations: [],
          poseLibrary: [],
        },
      };
      const { normalizeRunBundle } = await import('./run-bundle');
      const stored = variant.asStored ? normalizeRunBundle(JSON.parse(JSON.stringify(built))) : null;
      if (variant.asStored) {
        // The bundle carries the record: in its Shot, and in the page's stored Shot.
        assert.deepEqual(stored?.scenes[0]?.moodByHand, ['dayMood', 'intimatePlayful']);
        const pageShot = (stored?.page?.sceneTool.scenes as Array<Record<string, unknown>>).find(
          entry => entry.id === 'scene-e2e'
        );
        assert.deepEqual(pageShot?.moodByHand, ['dayMood', 'intimatePlayful']);
      }
      const bundle = stored ?? built;
      const bodies: string[] = [];
      const dressPlates = new Set<string>();
      const runState = runTakeState(bundle.page as never);
      const result = await runServerTake(bundle as never, runState, 'scene-e2e', {
        comfyUrl: COMFY,
        appOrigin: 'http://app',
        inventory: null,
        catalog: await serverCatalog(),
        dressPlateStore: { all: () => [], find: () => null, save: () => undefined },
        fetchImpl,
        sleep: async () => undefined,
        status: async promptId => ({
          promptId,
          status: 'completed',
          comfyUrl: COMFY,
          images: [{ filename: 'e2e-dress-plate.png', subfolder: '', type: 'output' }],
        }),
        queue: async (body, prompt) => {
          bodies.push(JSON.stringify({ ...body, prompt, clientId: 'server' }));
          const promptId = `e2e-scene-${bodies.length}`;
          if (/outfit try-on/i.test(prompt)) dressPlates.add(promptId);
          return { ok: true, promptId } as never;
        },
      }, {
        // The page's take draws from the same seed (window.__castcutTakeDrawSeed in the golden
        // e2e), fresh per take: a drawn beat is the same here, alone or in this file (#180).
        drawRandom: createDeterministicRandom(TAKE_DRAW_SEED),
      });
      if (variant.refused) {
        assert.match(result.error ?? '', variant.refused);
        assert.equal(bodies.filter(body => !/outfit try-on/i.test(body)).length, 0, 'no still sent');
      } else {
      assert.equal(result.error, null);
      // The take on its still, in the run's working copy and in the patches the page applies.
      const last = `e2e-scene-${bodies.length}`;
      const still = runState.sceneTool.stills?.find(entry => entry.slotId === 'evening');
      assert.equal(still?.promptId, last);
      assert.ok(
        runState.patches.some(patch => patch.stills?.some(entry => entry.promptId === last)),
        'the take reaches the page through the patch queue'
      );
      variant.then?.(runState.sceneTool as Record<string, unknown>);
      }
      // The server names its ComfyUI where the page leaves it to the route's default: the same one.
      const got = normalized(bodies).map(body => {
        const { apiUrl: _apiUrl, ...comfy } = (body as { comfy: Record<string, unknown> }).comfy;
        return { ...(body as object), comfy };
      });
      if (variant.checkBuild) {
        variant.checkBuild(got, result.report);
        return;
      }
      const golden = JSON.parse(
        fs.readFileSync(
          path.join(
            process.cwd(),
            'e2e',
            'golden',
            'take-requests',
            `${variant.golden ?? variant.name}.json`
          ),
          'utf8'
        )
      );
      fs.writeFileSync(
        path.join(os.tmpdir(), `run-take-got-${variant.name}.json`),
        JSON.stringify(got, null, 1)
      );
      if (variant.compare) variant.compare(got, golden);
      else assert.deepEqual(got, golden);
    } finally {
      globalThis.fetch = original;
      Math.random = random;
    }
  });
});

/**
 * A server take for the run's first Shot (its outfit given), on a run whose page settings (and
 * open Shot) hold `pagePlate` with Isolate on and `referenceIsolated` true.
 */
async function takeOnFirstShot(
  firstOutfit: Record<string, string>,
  pagePlate: (key: string) => Record<string, string>,
  /** What the queue answers each job with as `queueNotes` (ComfyQueueResult). */
  queueNotes?: string[],
  extra?: {
    /** The Engine picked (shared.model). */
    model?: string;
    /** The run's stored Scene tool settings, over the base. */
    sceneTool?: Record<string, unknown>;
    /** The take's Scene tool settings as the page holds them: these, not the base + `sceneTool`. */
    toolSettings?: (base: Record<string, unknown>) => Record<string, unknown>;
    /** Each request the take sends (the queue's body). */
    bodies?: unknown[];
    /** Each send as runDayTake hands it over (its options). */
    onSend?: (prompt: string, options: unknown) => void;
    /** The take's own options (its draws). */
    options?: Record<string, unknown>;
    /** Steps over the server's own (tests: the page's record steps). */
    steps?: Record<string, unknown>;
    /** The take's reference picture check, and the pictures it is asked of (C3). */
    referenceCheck?: import('../checks/reference-note').StillReferenceCheck;
    referenceInput?: (
      input: import('../checks/reference-note').StillReferencesInput
    ) => import('../checks/reference-note').StillReferencesInput;
  }
) {
  const png = await sharp({ create: { width: 1, height: 1, channels: 4, background: '#000' } })
    .png()
    .toBuffer();
  const original = globalThis.fetch;
  const fetchImpl = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(String(input instanceof Request ? input.url : input), 'http://app');
    if (url.pathname === '/view' || url.host === 'app' || url.origin === serverOwnOrigin()) {
      if (init?.method === 'HEAD' && url.pathname === '/view') {
        return new Response(null, { status: 404 });
      }
      return new Response(new Uint8Array(png), { headers: { 'content-type': 'image/png' } });
    }
    if (url.pathname === '/upload/image' && init?.method === 'POST') {
      return Response.json({ name: 'e2e-upload.png', subfolder: '', type: 'input' });
    }
    return new Response(null, { status: 404 });
  }) as typeof fetch;
  globalThis.fetch = fetchImpl;
  try {
    const { DEFAULT_SHARED_SETTINGS, normalizeSharedSettingsInPlace } = await import(
      '../settings/cache'
    );
    const { loadComfyUiSettings } = await import('../comfyui/settings');
    const { loadQueueParamsSettings } = await import('../queue/params-settings');
    const { runServerTake, runTakeState } = await import('./run-take-server');
    const { dayPlateSourceKey, resolveDayPlate } = await import('./plate');
    const shared = {
      ...DEFAULT_SHARED_SETTINGS,
      activeCharacterId: CAST,
      ...(extra?.model ? { model: extra.model } : {}),
    };
    normalizeSharedSettingsInPlace(shared);

    const sourceKey = dayPlateSourceKey(resolveDayPlate({ character: cast[0] as never }));
    const plate = pagePlate(sourceKey);
    const base = sceneWithTakes();
    const [scene] = base.scenes;
    const first = { ...scene!, id: 'scene-first', outfit: firstOutfit };
    const open = { ...scene!, id: 'scene-open', outfit: { ...plate } };
    const stored = {
      ...base,
      ...plate,
      isolateSubject: true,
      referenceIsolated: true,
      scenes: [first, open],
      activeSceneId: open.id,
      ...(extra?.sceneTool ?? {}),
    };
    const sceneTool = extra?.toolSettings ? extra.toolSettings(stored) : stored;
    const bundle = {
      version: 1 as const,
      runId: 'run-cutout',
      castId: CAST,
      capturedAt: 1,
      settings: {
        model: shared.model,
        intimateEnabled: false,
        allowCompanions: false,
        bestEnginePerPose: false,
        clothingGender: 'women' as const,
      },
      pagePlate: { hasPlate: true, plateSource: 'cast' },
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
      page: { sceneTool, gallery: [], leanChrome: false, locations: [], poseLibrary: [] },
    };
    let queued = 0;
    const runState = runTakeState(bundle.page as never);
    const result = await runServerTake(bundle as never, runState, first.id, {
      comfyUrl: COMFY,
      appOrigin: 'http://app',
      inventory: null,
      catalog: await serverCatalog(),
      dressPlateStore: { all: () => [], find: () => null, save: () => undefined },
      fetchImpl,
      sleep: async () => undefined,
      status: async promptId => ({
        promptId,
        status: 'completed',
        comfyUrl: COMFY,
        images: [{ filename: 'e2e-dress-plate.png', subfolder: '', type: 'output' }],
      }),
      ...(extra?.onSend ? { onSend: extra.onSend } : {}),
      ...(extra?.steps ? { steps: extra.steps as never } : {}),
      ...(extra?.referenceCheck ? { referenceCheck: extra.referenceCheck } : {}),
      ...(extra?.referenceInput ? { referenceInput: extra.referenceInput } : {}),
      queue: async body => {
        extra?.bodies?.push(JSON.parse(JSON.stringify(body)));
        queued += 1;
        return {
          ok: true,
          promptId: `e2e-cutout-${queued}`,
          ...(queueNotes ? { queueNotes } : {}),
        } as never;
      },
    }, extra?.options as never);
    return { result, runState, queued, sourceKey, firstId: first.id };
  } finally {
    globalThis.fetch = original;
  }
}

/** The page's finished cut-out of the Cast's plate. */
const finishedCutout = (key: string) => ({
  plateImageUrl: '/view?filename=e2e-scene-cutout.png&type=input',
  plateImageFilename: 'e2e-scene-cutout.png',
  plateOriginalUrl: '/icon.svg',
  plateOriginalFilename: 'e2e-scene.png',
  plateCharacterId: CAST,
  plateIsolateSourceKey: key,
});

/** The Cast's original picture saved as the plate, uncut. */
const uncutPlate = { plateImageUrl: '/icon.svg', plateImageFilename: 'e2e-scene.png', plateCharacterId: CAST };

describe('a server take keeps what the page records: outfit worn and pose takes (settings-parity C9)', () => {
  const SEED = 0x2f6b1e35;
  /** The page's own record steps for the same take: spies, with the page's pose-guide reducer. */
  async function pageRecords(sceneTool?: (base: Record<string, unknown>) => Record<string, unknown>) {
    const { createDeterministicRandom } = await import('../prompt/wildcard-expand');
    const { recordPoseGuideOutcome } = await import('../pose/guide-status');
    const outfitWorn: unknown[] = [];
    const poseQueued: unknown[] = [];
    const noop = () => undefined;
    await takeOnFirstShot({}, finishedCutout, undefined, {
      options: { drawRandom: createDeterministicRandom(SEED) },
      ...(sceneTool ? { toolSettings: sceneTool } : {}),
      steps: {
        record: {
          poseGuideOutcome: recordPoseGuideOutcome,
          poseTakeQueued: (input: unknown) => void poseQueued.push(input),
          castOutfitWorn: (castId: string, input: Record<string, unknown>) =>
            void outfitWorn.push({ castId, ...input }),
          syncIdentity: noop,
          takeShadow: noop,
          draftFields: noop,
          playerSlotRender: noop,
          partnerFaceSent: noop,
        },
      },
    });
    return { outfitWorn, poseQueued };
  }
  async function serverRecords(sceneTool?: (base: Record<string, unknown>) => Record<string, unknown>) {
    const { createDeterministicRandom } = await import('../prompt/wildcard-expand');
    const { result } = await takeOnFirstShot({}, finishedCutout, undefined, {
      options: { drawRandom: createDeterministicRandom(SEED) },
      ...(sceneTool ? { toolSettings: sceneTool } : {}),
    });
    assert.equal(result.error, null);
    return result.report?.records;
  }
  /** Seeds are drawn per take (a page's gallery seed): left out of the comparison. */
  const withoutSeed = (entries: unknown[] | undefined) =>
    (entries ?? []).map(entry => {
      const { seed: _seed, ...rest } = entry as Record<string, unknown>;
      return rest;
    });

  it('(i) a clothed take: the outfit and pose take the page’s steps record, as plain data', async () => {
    const page = await pageRecords();
    const records = await serverRecords();
    assert.equal(page.outfitWorn.length, 1, 'the page records the outfit worn');
    const { castName, ...worn } = (records?.outfitWorn?.[0] ?? {}) as Record<string, unknown>;
    assert.equal(castName, 'Scene Cast');
    assert.deepEqual(worn, page.outfitWorn[0]);
    assert.ok(page.poseQueued.length > 0, 'the page notes the pose take');
    assert.deepEqual(withoutSeed(records?.poseQueued), withoutSeed(page.poseQueued));
  });

  it('(iii) the mood’s own clothes (Sport): no outfit recorded, as on the page', async () => {
    const sport = (base: Record<string, unknown>) => ({
      ...base,
      dayMood: 'sport',
      scenes: (base.scenes as Array<Record<string, unknown>>).map(entry => ({
        ...entry,
        dayMood: 'sport',
      })),
    });
    const page = await pageRecords(sport);
    const records = await serverRecords(sport);
    assert.equal(page.outfitWorn.length, 0, 'the page records none');
    assert.equal(records?.outfitWorn, undefined);
    // Its pose take is still recorded, as the page notes it.
    assert.ok(page.poseQueued.length > 0);
    assert.deepEqual(withoutSeed(records?.poseQueued), withoutSeed(page.poseQueued));
  });
});

describe('a run’s Shot saved before the plate’s cut-out finished (test film run 1)', () => {
  it('is queued on the page’s finished cut-out, not stopped as pending', async () => {
    // Prepared as Start was pressed, before the cut-out finished: an outfit with no plate.
    const { result, runState, queued, sourceKey, firstId } = await takeOnFirstShot({}, finishedCutout);
    assert.equal(result.error, null);
    assert.ok(queued > 0, 'the take was queued');
    assert.equal(runState.sceneTool.activeSceneId, firstId);
    assert.equal(runState.sceneTool.plateIsolateSourceKey, sourceKey);
    assert.equal(runState.sceneTool.plateImageFilename, 'e2e-scene-cutout.png');
  });
});

describe('a run’s Shot saved on the uncut picture (#264)', () => {
  it('with no cut-out key: queued on the page’s finished cut-out', async () => {
    const { result, runState, queued } = await takeOnFirstShot({ ...uncutPlate }, finishedCutout);
    assert.equal(result.error, null);
    assert.ok(queued > 0, 'the take was queued');
    assert.equal(runState.sceneTool.plateImageFilename, 'e2e-scene-cutout.png');
  });

  it('with the cut-out key (saved with Isolate off): pending, never sent as cut out', async () => {
    // No cut-out anywhere: the page too holds the uncut picture under the cut-out's key.
    const keyed = (key: string) => ({ ...uncutPlate, plateIsolateSourceKey: key });
    const { result, queued, sourceKey } = await takeOnFirstShot(
      { ...uncutPlate, plateIsolateSourceKey: 'cast:e2e-scene.png' },
      keyed
    );
    assert.equal(sourceKey, 'cast:e2e-scene.png');
    assert.match(result.error ?? '', /still has its original background/);
    assert.equal(queued, 0, 'nothing was queued');
  });
});

describe('what the queue changed reaches the take (#317)', () => {
  const note =
    'Image 4 still guided the picture, but the prompt can’t refer to it: the edit model here reads 3 pictures.';

  it('runServerTake reports the queue’s notes, and the take’s reference note says them', async () => {
    const { result, runState, queued } = await takeOnFirstShot({}, finishedCutout, [note]);
    assert.equal(result.error, null);
    assert.deepEqual(result.report?.queueNotes, [note]);
    // The take's still (the last job queued) says it, in the run and in the page's patch.
    const still = runState.sceneTool.stills?.find(entry => entry.promptId === `e2e-cutout-${queued}`);
    assert.match(String(still?.referenceNote ?? ''), /Image 4 still guided the picture/);
  });

  it('a reference picture that doesn’t fit its role: the run’s take carries the card’s note (settings-parity C3)', async () => {
    // The face crop is forced: a stand-in take never has one to check (its 1×1 plate has no
    // face to crop), so the take's own step is handed one; the rest is the take's own path.
    const asked: string[] = [];
    const { result, runState, queued } = await takeOnFirstShot({}, finishedCutout, undefined, {
      referenceInput: input => ({ ...input, face: { filename: 'stand-in-face.png' } }),
      referenceCheck: async input => {
        asked.push(`${input.role}:${input.filename}`);
        return {
          status: 'mismatch',
          issues: [],
          message: 'Stand-in: this picture does not fit its role.',
        };
      },
    });
    assert.equal(result.error, null);
    assert.ok(asked.includes('face:stand-in-face.png'), asked.join());
    const still = runState.sceneTool.stills?.find(entry => entry.promptId === `e2e-cutout-${queued}`);
    assert.match(String(still?.referenceNote ?? ''), /Stand-in: this picture does not fit its role\./);
  });

  it('nothing changed: no notes on the report', async () => {
    const { result } = await takeOnFirstShot({}, finishedCutout);
    assert.equal(result.report?.queueNotes, undefined);
  });
});

describe('"Pick the best engine per pose" from the run’s own setting (#321)', () => {
  const MODEL = 'qwen-image-2.1-edit-turbo-8';

  for (const stored of [false, true]) {
    it(`stored ${stored ? 'on' : 'off'}, the Day tool's flag the opposite: page and server queue the run's setting`, async () => {
      const { registerAppFlag } = await import('../app/flags');
      const { resolveRuntimeForQueue } = await import('../comfyui/runtime-for-model');
      const { queueRuntimeOptionsFor } = await import('../queue/queue-runtime-options');
      // The browser's flag (the Day tool's copy) says the opposite of the run's setting.
      registerAppFlag('render.keepPickedEngine', () => stored);
      try {
        const bodies: unknown[] = [];
        const sends: Array<{ prompt: string; options: Record<string, unknown> | undefined }> = [];
        const { result } = await takeOnFirstShot({}, finishedCutout, undefined, {
          model: MODEL,
          sceneTool: { bestEnginePerPose: stored },
          bodies,
          onSend: (prompt, options) =>
            sends.push({ prompt, options: options as Record<string, unknown> | undefined }),
        });
        assert.equal(result.error, null);
        // The server leg: the still's request as buildServerQueueRequest built it.
        const still = bodies.at(-1) as {
          comfy?: { qwenRenderer?: string; qwenImage21KeepEngine?: boolean };
        };
        assert.equal(still.comfy?.qwenRenderer, 'qwen-image-2.1');
        const server = still.comfy?.qwenImage21KeepEngine === true;
        // The page leg: the options runDayTake handed the still's send, resolved as the page's
        // queue (usePromptResultComfyUiQueueSingle) resolves them — its own settings, the flag.
        const options = sends.at(-1)!.options as Parameters<typeof queueRuntimeOptionsFor>[0];
        const page = resolveRuntimeForQueue(
          (options?.queueModel ?? MODEL) as never,
          options?.queueTool ?? 'day',
          queueRuntimeOptionsFor(options)
        );
        assert.equal(page.qwenRenderer, 'qwen-image-2.1');
        assert.equal(server, !stored, 'per-pose off keeps the picked engine');
        assert.equal(page.qwenImage21KeepEngine === true, server, 'the page queues what the server does');
      } finally {
        registerAppFlag('render.keepPickedEngine', () => false);
      }
    });
  }
});

describe('Two takes on a server run (the owner’s rule, 2026-12-14)', () => {
  it('queues both takes of an intimate still, the second right behind the first', async () => {
    const png = await sharp({ create: { width: 1, height: 1, channels: 4, background: '#000' } })
      .png()
      .toBuffer();
    const original = globalThis.fetch;
    const fetchImpl = (async (input: string | URL | Request, init?: RequestInit) => {
      const url = new URL(String(input instanceof Request ? input.url : input), 'http://app');
      if (url.pathname === '/view' || url.host === 'app' || url.origin === serverOwnOrigin()) {
        if (init?.method === 'HEAD' && url.pathname === '/view') {
          return new Response(null, { status: 404 });
        }
        return new Response(new Uint8Array(png), { headers: { 'content-type': 'image/png' } });
      }
      if (url.pathname === '/upload/image' && init?.method === 'POST') {
        return Response.json({ name: 'e2e-upload.png', subfolder: '', type: 'input' });
      }
      return new Response(null, { status: 404 });
    }) as typeof fetch;
    globalThis.fetch = fetchImpl;
    try {
      const { DEFAULT_SHARED_SETTINGS, normalizeSharedSettingsInPlace } = await import(
        '../settings/cache'
      );
      const { loadComfyUiSettings } = await import('../comfyui/settings');
      const { loadQueueParamsSettings } = await import('../queue/params-settings');
      const { runServerTake, runTakeState } = await import('./run-take-server');
      const shared = { ...DEFAULT_SHARED_SETTINGS, activeCharacterId: CAST };
      normalizeSharedSettingsInPlace(shared);
      const base = sceneWithTakes();
      const sceneTool = {
        ...base,
        dayMood: 'intimate',
        twoTakesIntimate: true,
        stills: [],
        scenes: base.scenes.map(entry => ({ ...entry, dayMood: 'intimate' })),
      };
      const bundle = {
        version: 1 as const,
        runId: 'run-two-takes',
        castId: CAST,
        capturedAt: 1,
        settings: {
          model: shared.model,
          intimateEnabled: true,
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
        page: { sceneTool, gallery: [], leanChrome: false, locations: [], poseLibrary: [] },
      };
      const prompts: string[] = [];
      const runState = runTakeState(bundle.page as never);
      const result = await runServerTake(bundle as never, runState, 'scene-e2e', {
        comfyUrl: COMFY,
        appOrigin: 'http://app',
        inventory: null,
        catalog: await serverCatalog(),
        dressPlateStore: { all: () => [], find: () => null, save: () => undefined },
        fetchImpl,
        sleep: async () => undefined,
        status: async promptId => ({
          promptId,
          status: 'completed',
          comfyUrl: COMFY,
          images: [{ filename: 'e2e-dress-plate.png', subfolder: '', type: 'output' }],
        }),
        queue: async (_body, prompt) => {
          prompts.push(prompt);
          return { ok: true, promptId: `e2e-two-${prompts.length}` } as never;
        },
      });
      assert.equal(result.error, null);
      const still = runState.sceneTool.stills?.find(entry => entry.slotId === 'evening');
      // The same prompt, queued twice back to back: the take, then its second.
      assert.equal(still?.promptId, `e2e-two-${prompts.length - 1}`);
      assert.deepEqual(still?.twoTakes, {
        promptId: `e2e-two-${prompts.length}`,
        status: 'queued',
      });
      assert.equal(prompts.at(-1), prompts.at(-2));
    } finally {
      globalThis.fetch = original;
    }
  });
});

describe('an adult Shot with Adult off: the run refuses it, and its run-list row says so (audit A4)', () => {
  type Tool = Record<string, unknown> & { scenes: Array<Record<string, unknown>> };
  /** The page's settings with each Shot's own mood set (`moods` by Shot id), Adult off. */
  const withMoods =
    (moods: Record<string, Record<string, unknown>>, working: Record<string, unknown> = {}) =>
    (base: Record<string, unknown>) => {
      const tool = base as Tool;
      return {
        ...tool,
        ...working,
        scenes: tool.scenes.map(entry => ({ ...entry, ...(moods[String(entry.id)] ?? {}) })),
      };
    };
  const firstOf = (tool: Record<string, unknown>) =>
    (tool as Tool).scenes.find(entry => entry.id === 'scene-first') as never;

  it('the adult Shot: refused before anything is queued, its row "Won’t render: Adult is off"', async () => {
    const { DAY_ADULT_OFF_QUEUE_BLOCKED_MESSAGE } = await import('./still-prompt');
    const { SHOT_ADULT_OFF_LINE, shotMoodLine } = await import('./shot-mood-line');
    let page: Record<string, unknown> = {};
    const { result, queued } = await takeOnFirstShot({}, finishedCutout, undefined, {
      // The open Shot is Everyday: only the run's own Shot's mood counts.
      toolSettings: base => {
        page = withMoods({ 'scene-first': { dayMood: 'intimate', intimatePlayful: true } })(base);
        return page;
      },
    });
    assert.equal(result.error, DAY_ADULT_OFF_QUEUE_BLOCKED_MESSAGE);
    assert.equal(queued, 0, 'nothing was queued');
    assert.equal(shotMoodLine(firstOf(page), false), SHOT_ADULT_OFF_LINE);
  });

  it('an Everyday Shot while an adult Shot is open: rendered, and its row says its own mood', async () => {
    const { SHOT_ADULT_OFF_LINE, shotMoodLine } = await import('./shot-mood-line');
    let page: Record<string, unknown> = {};
    const { result, queued } = await takeOnFirstShot({}, finishedCutout, undefined, {
      toolSettings: base => {
        page = withMoods(
          { 'scene-open': { dayMood: 'intimate' }, 'scene-first': { dayMood: 'everyday' } },
          { dayMood: 'intimate' }
        )(base);
        return page;
      },
    });
    assert.equal(result.error, null);
    assert.ok(queued > 0, 'the take was queued');
    const line = shotMoodLine(firstOf(page), false);
    assert.notEqual(line, SHOT_ADULT_OFF_LINE);
    assert.match(line, /^Everyday/);
  });
});

describe('Best of two’s one-job pair on a server take (settings-parity B4)', () => {
  const HARD = 'lying on her side on the sofa, propped on one elbow, reading a book';
  /** The take's requests, with Math.random seeded as the golden test seeds it. */
  async function hardPoseTake(bestOfTwoHardPoses: boolean) {
    let seed = TAKE_DRAW_SEED;
    const random = Math.random;
    Math.random = () => {
      seed = (seed + 0x6d2b79f5) | 0;
      let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
    const bodies: unknown[] = [];
    try {
      await takeOnFirstShot({}, finishedCutout, undefined, {
        bodies,
        toolSettings: base => {
          const scenes = (base.scenes as Array<Record<string, unknown>>).map(entry => ({
            ...entry,
            slot: { ...(entry.slot as object), sceneHints: HARD },
          }));
          return {
            ...base,
            scenes,
            slots: [scenes[0]!.slot],
            autoReviewStills: false,
            bestOfTwoHardPoses,
          };
        },
      });
    } finally {
      Math.random = random;
    }
    return normalized(bodies.map(body => JSON.stringify(body)));
  }

  it('POSE_MISS_MAY_ACT off: the request is the same with Best of two on as off, object_info never asked', async () => {
    const { POSE_MISS_MAY_ACT } = await import('../pose/score');
    assert.equal(POSE_MISS_MAY_ACT, false, 'this test is for the flag as shipped');
    const asked: string[] = [];
    const wrap = globalThis.fetch;
    const spy = ((input: string | URL | Request, init?: RequestInit) => {
      asked.push(String(input instanceof Request ? input.url : input));
      return wrap(input, init);
    }) as typeof fetch;
    globalThis.fetch = spy;
    try {
      const on = await hardPoseTake(true);
      const off = await hardPoseTake(false);
      assert.ok(on.length > 0);
      assert.deepEqual(on, off);
    } finally {
      globalThis.fetch = wrap;
    }
    assert.ok(!asked.some(url => url.includes('/object_info')), asked.join('\n'));
  });

  it('the run’s node types come from its own ComfyUI only, read-only (no more a fixed "none")', async () => {
    const { serverTakeNodeTypes } = await import('./run-take-server');
    const comfy = 'http://127.0.0.1:18199';
    const asked: Array<{ url: string; method: string }> = [];
    const original = globalThis.fetch;
    globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
      const url = String(input instanceof Request ? input.url : input);
      asked.push({ url, method: (init?.method ?? 'GET').toUpperCase() });
      if (url.endsWith('/object_info')) {
        return Response.json({ CastcutBestOfTwo: {}, KSampler: {} });
      }
      return new Response(null, { status: 404 });
    }) as typeof fetch;
    const { resetEngineAddressesForTests } = await import('@/lib/server/engine-addresses');
    const savedUrl = process.env.COMFYUI_API_URL;
    try {
      // An address the server isn't configured with is never asked: no node types.
      process.env.COMFYUI_API_URL = 'http://127.0.0.1:18198';
      resetEngineAddressesForTests();
      assert.equal(await serverTakeNodeTypes(comfy), null);
      assert.equal(asked.length, 0);
      // The run's own, configured ComfyUI: its node types.
      process.env.COMFYUI_API_URL = comfy;
      resetEngineAddressesForTests();
      const types = await serverTakeNodeTypes(comfy);
      assert.ok(types?.has('CastcutBestOfTwo'));
    } finally {
      globalThis.fetch = original;
      if (savedUrl === undefined) delete process.env.COMFYUI_API_URL;
      else process.env.COMFYUI_API_URL = savedUrl;
      resetEngineAddressesForTests();
    }
    assert.ok(asked.length > 0);
    assert.ok(asked.every(entry => entry.url.startsWith(`${comfy}/`)), JSON.stringify(asked));
    assert.ok(asked.every(entry => entry.method === 'GET'), JSON.stringify(asked));
  });
});

describe('a two-person still on a run: the partner’s Outfit Keep (settings-parity B10)', () => {
  it('the partner wears their kept outfit, read from the bundle’s gallery, not dressed from the kit', async () => {
    const png = await sharp({ create: { width: 1, height: 1, channels: 4, background: '#000' } })
      .png()
      .toBuffer();
    const original = globalThis.fetch;
    const fetched: string[] = [];
    let uploaded = 0;
    const fetchImpl = (async (input: string | URL | Request, init?: RequestInit) => {
      const url = new URL(String(input instanceof Request ? input.url : input), 'http://app');
      if (url.pathname === '/view' || url.host === 'app' || url.origin === serverOwnOrigin()) {
        if (init?.method === 'HEAD' && url.pathname === '/view') {
          return new Response(null, { status: 404 });
        }
        fetched.push(`${url.pathname}${url.search}`);
        return new Response(new Uint8Array(png), { headers: { 'content-type': 'image/png' } });
      }
      if (url.pathname === '/upload/image' && init?.method === 'POST') {
        uploaded += 1;
        const sent = ((init.body as FormData).get('image') as File | null)?.name;
        return Response.json({
          name: `e2e-upload-${uploadKind(sent)}-${uploaded}.png`,
          subfolder: '',
          type: 'input',
        });
      }
      return new Response(null, { status: 404 });
    }) as typeof fetch;
    globalThis.fetch = fetchImpl;
    try {
      const { DEFAULT_SHARED_SETTINGS, normalizeSharedSettingsInPlace } = await import(
        '../settings/cache'
      );
      const { loadComfyUiSettings } = await import('../comfyui/settings');
      const { loadQueueParamsSettings } = await import('../queue/params-settings');
      const { runServerTake, runTakeState } = await import('./run-take-server');
      // The partner's body goes in on Qwen-Image 2.1 (the two-person still that dresses them).
      const shared = {
        ...DEFAULT_SHARED_SETTINGS,
        activeCharacterId: CAST,
        model: 'qwen-image-2.1-edit-turbo-8',
      };
      normalizeSharedSettingsInPlace(shared);
      const slot = {
        id: 'evening',
        label: 'Evening',
        location: 'small kitchen',
        sceneHints: 'Scene Cast and Theo, the two of them together, cooking risotto at the stove',
      };
      const base = sceneWithTakes();
      const sceneTool = {
        ...base,
        partnerCharacterId: PARTNER,
        allowCompanions: true,
        slots: [slot],
        scenes: base.scenes.map(entry => ({ ...entry, slot, partnerCharacterId: PARTNER })),
      };
      // Theo's Outfit Keep: a kept picture of him in his outfit, among the bundle's keepers.
      const look = { id: 'theo-look', name: 'Theo', keeperEntryIds: ['theo-keep'] };
      const partner = { ...cast[1], looks: [look], activeLookId: 'theo-look' };
      const keep = {
        id: 'theo-keep',
        promptId: 'theo-keep',
        status: 'completed',
        createdAt: 1,
        images: [{ filename: 'theo-kept-outfit.png', subfolder: '', type: 'output' }],
      };
      const bundle = {
        version: 1 as const,
        runId: 'run-partner-keep',
        castId: CAST,
        capturedAt: 1,
        settings: {
          model: shared.model,
          intimateEnabled: false,
          allowCompanions: true,
          bestEnginePerPose: false,
          partnerCharacterId: PARTNER,
          clothingGender: 'women' as const,
        },
        pagePlate: { hasPlate: true },
        cast: [cast[0], partner] as never,
        scenes: [],
        metrics: { weakLayouts: [] },
        queue: {
          shared,
          comfyUi: loadComfyUiSettings(),
          workflowFiles: [],
          queueParams: loadQueueParamsSettings(),
          samplerMemory: {},
        },
        page: { sceneTool, gallery: [keep], leanChrome: false, locations: [], poseLibrary: [] },
      };
      const prompts: string[] = [];
      const result = await runServerTake(
        bundle as never,
        runTakeState(bundle.page as never),
        'scene-e2e',
        {
          comfyUrl: COMFY,
          appOrigin: 'http://app',
          inventory: null,
          catalog: await serverCatalog(),
          dressPlateStore: { all: () => [], find: () => null, save: () => undefined },
          fetchImpl,
          sleep: async () => undefined,
          status: async promptId => ({
            promptId,
            status: 'completed',
            comfyUrl: COMFY,
            images: [{ filename: 'e2e-dress-plate.png', subfolder: '', type: 'output' }],
          }),
          queue: async (_body, prompt) => {
            prompts.push(prompt);
            return { ok: true, promptId: `e2e-partner-${prompts.length}` } as never;
          },
        },
        { drawRandom: createDeterministicRandom(TAKE_DRAW_SEED) }
      );
      assert.equal(result.error, null);
      assert.ok(
        fetched.some(entry => entry.includes('theo-kept-outfit.png')),
        `the partner's kept picture was read: ${fetched.join(', ')}`
      );
    } finally {
      globalThis.fetch = original;
    }
  });
});

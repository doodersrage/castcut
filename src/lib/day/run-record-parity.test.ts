/**
 * A server run and a page run of the same shots leave the same record (the user's ask,
 * 2026-12-08: "a server run and a page run of the same shot leave the same record"). Each shot's
 * clip is animated, heard and checked for drift with the same stand-in answers, through each
 * path's own writer: the page's (animate-kept.ts with the Gallery's play checks, its take marked
 * as useScenePage.markTakeClipFailed does) and the server's (run-loop-server.ts, its patches
 * filed in a Gallery by run-patches-client.ts applyServerClipTake). Compared field by field: each
 * clip's Gallery entry (what Cut, the Gallery and the clip checks read) and each kept take.
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, describe, it, mock } from 'node:test';
import sharp from 'sharp';

mock.module('server-only', { defaultExport: {}, namedExports: {} });
const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'castcut-run-parity-'));
process.env.CASTCUT_INPUT_STORE_DIR = path.join(scratch, 'comfy-inputs');
process.env.PROMPT_DATA_DIR = scratch;
process.env.LLM_API_BASE_URL = 'http://127.0.0.1:9/v1';

const COMFY = 'http://127.0.0.1:8188';
const CAST = 'parity-cast';
const STILL_ENTRY = (sceneId: string) => `entry-${sceneId}-t`;

/** The clip each path queues: the same words and settings (day-animate-run.ts's options). */
const CLIP_PROMPT = 'She stays where she is with small natural movements.';
/** What the queue said of the clip's graph (#393: its kept voice dropped), on both paths' entries. */
const CLIP_QUEUE_NOTES = [
  'The voice is one MiniMax-H3 made up, not the kept voice: this ComfyUI doesn’t have MiniMax-H3’s voice-reference node (MiniMaxH3AddGuide). Update ComfyUI, then make the clip again.',
];
const CLIP_OPTIONS = {
  queueTool: 'video',
  queueModel: 'minimax-h3',
  derivedKind: 'i2v',
  queueParamsBase: {
    videoFrames: 97,
    videoFps: 16,
    videoStillHold: 'on',
    // The line's delivery label (issue #281): kept on both paths' entries.
    videoLineDelivery: 'whispering',
  },
};

type Verdict = { wrong: boolean; transcript?: string; talksAtSec?: number; lineEndSec?: number };
/** The stand-in answers, per shot: what each try is heard saying, and its drift. */
const HEARD: Record<string, Verdict[]> = {
  // No line, talks on every try: set aside.
  s1: [
    { wrong: true, transcript: 'Some words' },
    { wrong: true, transcript: 'Some words' },
    { wrong: true, transcript: 'Some words', talksAtSec: 1.5 },
  ],
  // Its line, said twice on the last try: Cut ends it after the line.
  s2: [
    { wrong: true, transcript: 'Hello. Hello.' },
    { wrong: true, transcript: 'Hello. Hello.' },
    { wrong: true, transcript: 'Hello. Hello.', lineEndSec: 1.25 },
  ],
  // No line, quiet, holds its shot.
  s3: [{ wrong: false }],
};
const DRIFT: Record<string, { drifted: boolean; reasons: string[] }> = {
  s3: { drifted: false, reasons: [] },
};
/**
 * Its line not read in the kept voice (day-animate-run.ts voiceReadNote, issue #281): what each
 * try's Animate answers for the shot with a line — the same on every try, so said once.
 */
const VOICE_NOTE: Record<string, string> = {
  s2: 'Parity’s kept voice wasn’t used for this line — the voice engine failed; the written delivery (“softly”) went unused',
};
/** What it did's lines about the voice read, as each path logged them. */
const voiceLines = (log: ReadonlyArray<{ sceneId?: string; event: string; detail?: string }>) =>
  log
    .filter(entry => entry.detail?.includes('kept voice'))
    .map(entry => ({ sceneId: entry.sceneId, event: entry.event, detail: entry.detail }));

const scene = (id: string, name: string, line = '') => ({
  id,
  castId: CAST,
  name,
  slot: {
    id: 'evening',
    label: 'Evening',
    location: 'small kitchen',
    sceneHints: 'standing by the window',
    ...(line ? { line } : {}),
  },
  dayMood: 'everyday',
  takes: [{ id: `${id}-t`, promptId: `${id}-t`, imageUrl: `/${id}.png`, at: 1 }],
  keptTakeId: `${id}-t`,
  createdAt: 1,
  updatedAt: 1,
});

const SCENES = [scene('s1', 'Window'), scene('s2', 'Door', 'Hello.'), scene('s3', 'Table')];

type Entry = Record<string, unknown> & {
  id: string;
  promptId: string;
  playChecks?: Record<string, unknown>;
};

/** A Gallery with the shots' stills in it, as both paths start. */
function galleryWithStills(): Map<string, Entry> {
  return new Map(
    SCENES.map(entry => [
      `${entry.id}-t`,
      { id: STILL_ENTRY(entry.id), promptId: `${entry.id}-t`, tool: 'day', status: 'completed' },
    ])
  );
}

async function recordChecksInto(gallery: Map<string, Entry>, promptId: string, checks: object) {
  const { mergeGalleryPlayChecks } = await import('../gallery/play-checks');
  const entry = gallery.get(promptId);
  if (!entry) return;
  entry.playChecks = mergeGalleryPlayChecks(entry.playChecks as never, checks as never, 0) as never;
}

/** The page's path: the shared loop with the page's writers. */
async function pageRun() {
  const { animateKeptWithChecks, withVoiceNote } = await import('./animate-kept');
  const { normalizeSavedScenes, withTakeClipFailed, withTakeClipRejected } = await import('./scenes');
  const { comfyOutputViewUrl } = await import('../comfyui/job-wait-server');
  const { mergeGalleryPlayChecks } = await import('../gallery/play-checks');
  const gallery = galleryWithStills();
  let scenes = normalizeSavedScenes(SCENES);
  const flagged: Record<string, string> = {};
  const log: Array<{ sceneId?: string; event: string; detail?: string }> = [];
  for (const original of SCENES) {
    const sceneId = original.id;
    const heard = [...HEARD[sceneId]!];
    let tries = 0;
    const keptTake = () => {
      const current = scenes.find(entry => entry.id === sceneId)!;
      return current.takes.find(take => take.id === current.keptTakeId)!;
    };
    const outcome = await animateKeptWithChecks({
      name: original.name,
      line: original.slot.line ?? '',
      steps: {
        // The page's Animate: its queue files the clip in the Gallery (tool, parent, settings),
        // its poll finishes it, and the clip joins the kept take.
        animateOnce: async () => {
          tries += 1;
          const promptId = `clip-${sceneId}-${tries}`;
          const images = [{ filename: `${promptId}.mp4`, subfolder: '', type: 'output' }];
          gallery.set(promptId, {
            id: `entry-${promptId}`,
            promptId,
            prompt: CLIP_PROMPT,
            tool: CLIP_OPTIONS.queueTool,
            model: CLIP_OPTIONS.queueModel,
            derivedKind: CLIP_OPTIONS.derivedKind,
            parentGalleryEntryId: STILL_ENTRY(sceneId),
            characterId: CAST,
            queueParams: { ...CLIP_OPTIONS.queueParamsBase },
            queueNotes: [...CLIP_QUEUE_NOTES],
            status: 'completed',
            images,
          });
          const clipUrl = comfyOutputViewUrl({ images, comfyUrl: COMFY })!;
          scenes = scenes.map(entry =>
            entry.id === sceneId
              ? {
                  ...entry,
                  takes: entry.takes.map(take =>
                    take.id === entry.keptTakeId ? { ...take, clipUrl, clipPromptId: promptId } : take
                  ),
                }
              : entry
          );
          // useSceneRun: what the page's Animate said of the read, with the try's answer.
          return withVoiceNote(true, VOICE_NOTE[sceneId]);
        },
        kept: () => ({ clipUrl: keptTake().clipUrl, clipPromptId: keptTake().clipPromptId }),
        hear: async () => heard.shift() ?? { wrong: false },
        drift: async () => DRIFT[sceneId] ?? null,
        recordChecks: (clipId, checks) => {
          const entry = gallery.get(clipId);
          if (entry) entry.playChecks = mergeGalleryPlayChecks(entry.playChecks as never, checks, 0) as never;
        },
        log: (event, detail) => void log.push({ sceneId, event, detail }),
      },
    });
    // useScenePage.markTakeClipFailed, as useSceneRun calls it.
    scenes = scenes.map(entry => {
      if (entry.id !== sceneId) return entry;
      const marked = withTakeClipFailed(entry, `${sceneId}-t`, outcome.ok ? undefined : outcome.clipFailed);
      return outcome.rejected ? withTakeClipRejected(marked, `${sceneId}-t`, outcome.rejected, 1) : marked;
    });
    if (outcome.flag) flagged[sceneId] = outcome.flag;
  }
  return { gallery, scenes, flagged, log };
}

/** The server's path: run-loop-server.ts, its patches filed in a Gallery as the page files them. */
async function serverRun() {
  const { DEFAULT_SHARED_SETTINGS, normalizeSharedSettingsInPlace } = await import('../settings/cache');
  const { loadComfyUiSettings } = await import('../comfyui/settings');
  const { loadQueueParamsSettings } = await import('../queue/params-settings');
  const { runSceneRunOnServer, serverRunState } = await import('./run-loop-server');
  const { serverClipQueued } = await import('./run-animate-server');
  const { applyServerClipTake } = await import('./run-patches-client');
  const { normalizeSavedScenes } = await import('./scenes');
  const shared = { ...DEFAULT_SHARED_SETTINGS, activeCharacterId: CAST };
  normalizeSharedSettingsInPlace(shared);
  const first = SCENES[0]!;
  const bundle = {
    version: 1 as const,
    runId: 'run-parity',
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
    cast: [
      {
        id: CAST,
        name: 'Parity',
        version: 1,
        updatedAt: 1,
        descriptor: 'a woman in her thirties with short dark hair',
        traits: { sex: 'woman' },
      },
    ] as never,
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
      sceneTool: {
        isolateSubject: false,
        scenes: JSON.parse(JSON.stringify(SCENES)),
        activeSceneId: first.id,
        slots: [first.slot],
        stills: [],
        stillsCharacterId: CAST,
        dayMood: 'everyday',
        run: {
          id: 'run-parity',
          castId: CAST,
          label: 'Parity',
          items: SCENES.map(entry => ({ sceneId: entry.id, include: true })),
          maxTakes: 10,
          maxMinutes: 600,
          skipKept: true,
          onServer: true,
          state: 'prepared',
          position: 0,
          log: [],
          createdAt: 1,
          updatedAt: 1,
          auto: { keep: true, redo: 0, animate: true },
        },
      },
      gallery: [],
      leanChrome: false,
      locations: [],
      poseLibrary: [],
    },
  };
  const png = await sharp({ create: { width: 1, height: 1, channels: 4, background: '#000' } })
    .png()
    .toBuffer();
  const fetchImpl = (async () =>
    new Response(new Uint8Array(png), { headers: { 'content-type': 'image/png' } })) as typeof fetch;
  const patches: Array<{ takes?: Array<Record<string, unknown>>; scene?: unknown }> = [];
  const tries: Record<string, number> = {};
  const heard = Object.fromEntries(Object.entries(HEARD).map(([id, list]) => [id, [...list]]));
  const original = globalThis.fetch;
  globalThis.fetch = fetchImpl;
  try {
    const state = serverRunState(bundle as never)!;
    const sceneOfClip = (clipPromptId?: string) => clipPromptId?.split('-')[1] ?? '';
    const run = await runSceneRunOnServer(bundle as never, state, {
      comfyUrl: COMFY,
      appOrigin: 'http://app',
      inventory: null,
      catalog: [],
      dressPlateStore: { all: () => [], find: () => null, save: () => undefined },
      fetchImpl,
      sleep: async () => undefined,
      saveState: () => undefined,
      appendPatch: (patch: unknown) => patches.push(JSON.parse(JSON.stringify(patch))),
      checkTake: async () => undefined,
      queue: async () => ({ ok: false }) as never,
      status: async () => null as never,
      jobStatus: async (promptId: string) => ({
        promptId,
        status: 'completed' as const,
        comfyUrl: COMFY,
        images: [{ filename: `${promptId}.mp4`, subfolder: '', type: 'output' }],
      }),
      animate: async ({ sceneId }: { sceneId: string }) => {
        tries[sceneId] = (tries[sceneId] ?? 0) + 1;
        return {
          promptId: `clip-${sceneId}-${tries[sceneId]}`,
          endPoseNote: '',
          ...(VOICE_NOTE[sceneId] ? { voiceReadNote: VOICE_NOTE[sceneId] } : {}),
          queued: { ...serverClipQueued(CLIP_PROMPT, CLIP_OPTIONS), queueNotes: [...CLIP_QUEUE_NOTES] },
        };
      },
      hearClip: async (kept: { clipPromptId?: string }) =>
        heard[sceneOfClip(kept?.clipPromptId)]?.shift() ?? { wrong: false },
      clipDrift: async (kept: { clipPromptId?: string }) => DRIFT[sceneOfClip(kept?.clipPromptId)] ?? null,
    } as never);
    // The page applies the patches in order: the clips into its Gallery.
    const gallery = galleryWithStills();
    const known = new Set(gallery.keys());
    for (const patch of patches) {
      for (const take of patch.takes ?? []) {
        if (take.kind !== 'clip') continue;
        applyServerClipTake(take as never, { characterId: CAST }, {
          known,
          find: promptId => gallery.get(promptId),
          register: job =>
            void gallery.set(job.promptId, { id: `entry-${job.promptId}`, ...job, status: 'pending' }),
          update: (promptId, patchFields) =>
            void Object.assign(gallery.get(promptId) ?? {}, patchFields),
          record: (promptId, checks) => void recordChecksInto(gallery, promptId, checks),
          poll: () => undefined,
          adult: (promptId, check) =>
            void Object.assign(gallery.get(promptId) ?? {}, { adultCheck: { ...check, at: 1 } }),
        });
      }
    }
    // Let the checks' writes settle (recordChecksInto imports once).
    await new Promise(resolve => setTimeout(resolve, 20));
    return {
      gallery,
      scenes: normalizeSavedScenes(state.sceneTool.scenes),
      flagged: run?.flagged ?? {},
      log: run?.log ?? [],
      patches,
    };
  } finally {
    globalThis.fetch = original;
  }
}

/** What a clip's entry says, as Cut, the Gallery and the clip checks read it. */
function clipRecord(entry: Entry | undefined) {
  if (!entry) return null;
  const { at: _at, ...checks } = (entry.playChecks ?? {}) as Record<string, unknown>;
  const params = (entry.queueParams ?? {}) as Record<string, unknown>;
  return {
    prompt: entry.prompt,
    tool: entry.tool,
    model: entry.model,
    derivedKind: entry.derivedKind,
    parentGalleryEntryId: entry.parentGalleryEntryId,
    characterId: entry.characterId,
    status: entry.status,
    images: entry.images,
    queueParams: Object.fromEntries(
      [
        'videoSpeech',
        'videoVoiceRead',
        'videoLineDelivery',
        'videoStillHold',
        'videoFrames',
        'videoFps',
      ]
        .filter(key => key in params)
        .map(key => [key, params[key]])
    ),
    queueNotes: entry.queueNotes,
    playChecks: checks,
  };
}

/** What the kept take says of its clip. */
function takeRecord(scene: { takes: Array<Record<string, unknown>>; keptTakeId?: string }) {
  const take = scene.takes.find(entry => entry.id === scene.keptTakeId)!;
  const rejected = take.rejectedClip as Record<string, unknown> | undefined;
  const { at: _at, ...rejectedClip } = rejected ?? {};
  return {
    clipUrl: take.clipUrl,
    clipPromptId: take.clipPromptId,
    clipFailed: take.clipFailed,
    rejectedClip: rejected ? rejectedClip : undefined,
    clipTalks: take.clipTalks,
  };
}

describe('a server run and a page run of the same shots leave the same record', () => {
  after(() => fs.rmSync(scratch, { recursive: true, force: true }));

  it('each clip’s Gallery entry and each kept take, field by field', async () => {
    const page = await pageRun();
    const server = await serverRun();
    const clipIds = [...page.gallery.keys()].filter(id => id.startsWith('clip-')).sort();
    assert.deepEqual(
      [...server.gallery.keys()].filter(id => id.startsWith('clip-')).sort(),
      clipIds,
      'every clip either path made is in the Gallery'
    );
    assert.equal(clipIds.length, 3 + 3 + 1);
    for (const id of clipIds) {
      assert.deepEqual(clipRecord(server.gallery.get(id)), clipRecord(page.gallery.get(id)), id);
    }
    for (const sceneId of ['s1', 's2', 's3']) {
      const mine = page.scenes.find(entry => entry.id === sceneId)!;
      const theirs = server.scenes.find(entry => entry.id === sceneId)!;
      assert.deepEqual(takeRecord(theirs as never), takeRecord(mine as never), sceneId);
    }
    assert.deepEqual(server.flagged, page.flagged, 'To check');
    // What it did: a line not read in the kept voice, said alike, once (#281).
    assert.deepEqual(voiceLines(server.log), voiceLines(page.log), 'What it did');
    assert.deepEqual(voiceLines(page.log), [
      { sceneId: 's2', event: 'animated', detail: `Door: ${VOICE_NOTE.s2}` },
    ]);

    // What the records say (so the two can't agree on nothing).
    assert.equal(page.flagged.s1, 'talked on every try');
    assert.equal(takeRecord(page.scenes[0] as never).rejectedClip?.reason, 'talked');
    assert.deepEqual(clipRecord(page.gallery.get('clip-s1-3'))?.playChecks, {
      clipTalks: true,
      clipTalksAt: 1.5,
    });
    assert.deepEqual(clipRecord(page.gallery.get('clip-s2-3'))?.playChecks, { clipLineEnd: 1.25 });
    assert.deepEqual(clipRecord(page.gallery.get('clip-s3-1'))?.playChecks, { clipDrift: '' });
    assert.equal(clipRecord(server.gallery.get('clip-s3-1'))?.parentGalleryEntryId, 'entry-s3-t');
  });
});

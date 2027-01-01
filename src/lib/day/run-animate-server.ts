/**
 * A server run animating a Scene's kept take (an episode run's clips, Make the short's): the page's
 * Animate (day-animate-run.ts, runDayAnimate) with the server's steps — the Video settings the
 * run's bundle kept, the still's prompt as the run queued it, its framing and crop read here
 * (talking-clip-framing-server.ts), the line's delivery and its read in the speaker's kept voice
 * (line-delivery-server.ts, narration-server.ts), a widescreen film's still widened by an edit
 * on the run's own queue, and the clip queued on the same queue as the takes. Run-loop-server.ts
 * waits for it and files it on the still and its take.
 */
import { copyToInputs } from '@/lib/media/picture-io';
import sharp from 'sharp';
import {
  runDayAnimate,
  type DayAnimateOptions,
  type DayAnimateResult,
} from '@/hooks/day-planner/day-animate-run';
import type { CharacterRecord } from '@/lib/character/os';
import { castVoiceIsBase, castVoiceOf } from '@/lib/cast/voice';
import {
  voiceReadOutcome,
  VOICE_READ_NO_VOICE,
  VOICE_READ_SAMPLE_UNREADABLE,
} from '@/lib/cast/voice-read-url';
import { installedModelCheckFrom, resolveCastPlatePrepareModel } from '@/lib/cast/plate-prepare';
import {
  fetchComfyObjectInfoNodeTypes,
  fetchComfyObjectInfoPayload,
  type ComfyUiModelLists,
} from '@/lib/comfyui/object-info';
import { writeLineDeliveries } from '@/lib/film/line-delivery-server';
import { ReadStoppedError, renderNarration } from '@/lib/film/narration-server';
import { voiceInputReadableNow } from '@/lib/cast/voice-input-access-server';
import { speakerSeed } from '@/lib/film/still-lines';
import {
  FILM_WIDE_CANVAS,
  FILM_WIDEN_NEGATIVE,
  FILM_WIDEN_PROMPT,
  WIDE_ENOUGH_ASPECT,
} from '@/lib/film/widen';
import { serverPictureIo } from '@/lib/media/picture-io-server';
import type { DayToolCache } from '@/lib/play/settings';
import {
  framedTalkingStillOnServer,
  talkingStillBodyCheckOnServer,
  talkingStillBodyOnServer,
  talkingStillFramingCheckOnServer,
  talkingStillFramingOnServer,
} from '@/lib/clip/talking-clip-framing-server';
import { dayClipEngineFor } from './clip-engine';
import { runEnsureVoiceClip, runVoiceClips } from './run-voice-clip-server';
import { voiceAnchorFromClipUrl, voiceAnchorWords } from '@/lib/cast/voice-anchor-server';
import { VoiceClipNotReadyError } from '@/lib/cast/voice-words';
import { serverDressPlateDeps } from './dress-plate-server';
import { serverFacePlateOps } from './face-plate-ops-server';
import { normalizeDaySlotStills } from './planner';
import type { RunBundle } from './run-bundle';
import { runTierEngine } from './run-tier';
import type { RunTakeState, ServerTakeDeps } from './run-take-server';
import { sceneSlotOf, sceneWorkingPatch, type SceneToolCache } from './scenes';
import { dayMoodFlavor } from './mood-flavor';
import { preparedDeliveries } from './run-deliveries-server';

export { runLlmOptions } from './run-llm-options';
import { runLlmOptions } from './run-llm-options';

/**
 * What the clip was queued with, kept so the page can file it in its Gallery as a page run's clip
 * is (run-patches-client.ts applyServerRunTakes): its words, engine and the queue's speech and
 * hold settings — the fields the Gallery, Cut and the clip checks read on a clip's entry.
 */
export type ServerClipQueued = {
  prompt: string;
  model?: string;
  queueParams?: Record<string, string | number | boolean>;
  /** What the queue changed in its graph (ComfyQueueResult.queueNotes), as the page's entry keeps. */
  queueNotes?: string[];
};

export type ServerAnimateResult = DayAnimateResult & {
  error?: string;
  queued?: ServerClipQueued;
  /** Voice clips this run cut for itself, said once per Cast in What it did (B11). */
  voiceClipsPrepared?: Array<{ castId: string; who: string }>;
  /** No talking clip: the speaker's voice clip couldn't be prepared (B11; voice-words.ts). */
  voiceClipNotMade?: { castId: string; who: string; reason: string };
  /**
   * Its engine and words were chosen without the still's words, and why (the still's prompt
   * wasn't found: run-still-words-server.ts). What it did says it once for the Shot.
   */
  stillWordsNote?: string;
};

/** The queue settings a clip's Gallery entry keeps (as the page's queue stores them). */
const CLIP_QUEUE_PARAMS = [
  'videoSpeech',
  'videoVoiceRead',
  'videoLineDelivery',
  'videoStillHold',
  'videoReaction',
  'videoFrames',
  'videoFps',
  'videoDraft',
] as const;

/** {@link ServerClipQueued} of a clip queue call's prompt and options. Pure. */
export function serverClipQueued(
  prompt: string,
  options: Record<string, unknown>
): ServerClipQueued {
  const base = (options.queueParamsBase ?? {}) as Record<string, unknown>;
  const queueParams: Record<string, string | number | boolean> = {};
  for (const key of CLIP_QUEUE_PARAMS) {
    const value = base[key];
    if (typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean') {
      queueParams[key] = value;
    }
  }
  const model = typeof options.queueModel === 'string' ? options.queueModel.trim() : '';
  return {
    prompt,
    ...(model ? { model } : {}),
    ...(Object.keys(queueParams).length ? { queueParams } : {}),
  };
}

/** The clip's file among a finished job's outputs (a video before any preview picture). */
export function clipOutputOf(
  images: ReadonlyArray<{ filename?: string; subfolder?: string; type?: string }> | undefined
): { filename: string; subfolder: string; type: string } | null {
  const list = (images ?? []).filter(image => image?.filename);
  const clip =
    list.find(image => /\.(mp4|webm|mov|mkv)$/i.test(image.filename!)) ??
    list.find(image => /\.(gif|webp)$/i.test(image.filename!)) ??
    list[0];
  return clip
    ? { filename: clip.filename!, subfolder: clip.subfolder ?? '', type: clip.type || 'output' }
    : null;
}

/**
 * Queue the clip of `sceneId`'s kept take (its card opened on it first, as the page shows a kept
 * take). The still's prompt, as the run queued it, comes from `prompts`.
 */
export async function runServerAnimate(
  bundle: RunBundle,
  state: RunTakeState,
  sceneId: string,
  deps: ServerTakeDeps,
  prompts: (promptId: string) => string | undefined,
  options?: DayAnimateOptions,
  /** How the run's lines are said, written before it started (run-deliveries-server.ts). */
  deliveries?: Record<string, string>
): Promise<ServerAnimateResult> {
  const { queue } = bundle;
  if (!queue)
    return { endPoseNote: '', error: 'This run was started before the server could animate.' };
  const scene = state.sceneTool.scenes?.find(entry => entry.id === sceneId);
  if (!scene) return { endPoseNote: '', error: 'The Shot is gone.' };
  // The kept take on the card (as the page opens a Scene): the still the clip starts from.
  const working = sceneWorkingPatch(scene, state.sceneTool, 'all');
  state.sceneTool = { ...state.sceneTool, ...working, activeSceneId: sceneId };
  state.patches.push({ ...working, activeSceneId: sceneId });
  const slot = sceneSlotOf(state.sceneTool.slots);
  const stills = normalizeDaySlotStills(state.sceneTool.stills);
  const still = stills.find(entry => entry.slotId === slot.id);
  const imageUrl = still?.status === 'completed' ? still.imageUrl?.trim() : '';
  if (!still || !imageUrl)
    return { endPoseNote: '', error: 'Its kept take has no still to animate.' };

  const stored = state.sceneTool as SceneToolCache;
  const flavor = dayMoodFlavor(stored);
  const toolSettings = (
    flavor === stored.dayMood ? stored : { ...stored, dayMood: flavor }
  ) as DayToolCache;
  const tierEngine = runTierEngine(state.sceneTool.run);
  const shared = tierEngine ? { ...queue.shared, model: tierEngine } : queue.shared;
  // The models of the ComfyUI this run renders on, asked once and only when a widen needs them:
  // without them Qwen-Image 2.1 Turbo was never counted as installed (2026-12-14).
  let inventoryOnce: Promise<ComfyUiModelLists | null> | null = null;
  const inventory = () =>
    (inventoryOnce ??= fetchComfyObjectInfoPayload({ apiUrl: deps.comfyUrl })
      .then(payload => payload?.models ?? null)
      .catch(() => null));
  const castById = new Map(bundle.cast.map(record => [record.id, record]));
  const lookup = (id: string | undefined | null) =>
    (id ? castById.get(id) : undefined) as CharacterRecord | undefined;
  const character = lookup(shared.activeCharacterId) ?? lookup(bundle.castId);
  // The run's voice clips (B11): cut once per run per Cast, on this run's ComfyUI.
  const voiceClips = runVoiceClips(
    bundle,
    deps.voiceClip ?? {
      cut: async fromClipUrl => {
        const anchor = await voiceAnchorFromClipUrl({
          clipUrl: fromClipUrl,
          baseUrl: deps.comfyUrl,
          ...(deps.appOrigin ? { requestOrigin: deps.appOrigin } : {}),
          userId: deps.userId ?? null,
        });
        return anchor
          ? { clip: anchor.clip, ...(anchor.words !== undefined ? { words: anchor.words } : {}) }
          : null;
      },
      words: clip => voiceAnchorWords(deps.comfyUrl, clip),
    }
  );
  const prepared: Array<{ castId: string; who: string }> = [];
  const video = bundle.video ?? {};

  const plateDeps = serverDressPlateDeps({
    settings: queue,
    config: { model: shared.model, tool: 'day', hints: toolSettings.notes },
    comfyUrl: deps.comfyUrl,
    ...(deps.appOrigin ? { appOrigin: deps.appOrigin } : {}),
    ...(deps.userId !== undefined ? { userId: deps.userId } : {}),
    inventory: deps.inventory,
    ...(character ? { character } : {}),
    store: deps.dressPlateStore,
    ...(deps.readVram ? { readVram: deps.readVram } : {}),
    ...(deps.fetchImpl ? { fetchImpl: deps.fetchImpl } : {}),
    ...(deps.status ? { status: deps.status } : {}),
    ...(deps.sleep ? { sleep: deps.sleep } : {}),
    ...(deps.queue ? { queue: deps.queue } : {}),
  });
  const io = serverPictureIo({
    comfyUrl: deps.comfyUrl,
    ...(deps.appOrigin ? { appOrigin: deps.appOrigin } : {}),
    ...(deps.userId !== undefined ? { userId: deps.userId } : {}),
    ...(deps.fetchImpl ? { fetchImpl: deps.fetchImpl } : {}),
  });
  const faceOps = serverFacePlateOps({
    comfyUrl: deps.comfyUrl,
    ...(deps.userId !== undefined ? { userId: deps.userId } : {}),
    ...(deps.fetchImpl ? { fetchImpl: deps.fetchImpl } : {}),
  });
  const framingSteps = {
    io,
    locate: async (blob: Blob) => (faceOps.locate ? faceOps.locate(blob) : null),
    comfyUrl: deps.comfyUrl,
  };
  const llm = runLlmOptions({ queue: { ...queue, shared } });

  let queued: ServerClipQueued | undefined;
  try {
    const result = await runDayAnimate({
      slot,
      still,
      imageUrl,
      stills,
      slots: [slot],
      toolSettings,
      shared,
      ...(character ? { character } : {}),
      lookup,
      ...(options ? { options } : {}),
      steps: {
        galleryEntry: promptId => {
          const prompt = prompts(promptId);
          return prompt ? { prompt } : undefined;
        },
        clipEngine: input =>
          dayClipEngineFor({
            stillPrompt: input.stillPromptId ? prompts(input.stillPromptId) : undefined,
            dayMood: input.dayMood,
            sharedModel: input.sharedModel,
            speaking: input.speaking,
            video,
          }),
        videoTool: () => video,
        nodeTypes: () =>
          fetchComfyObjectInfoNodeTypes({ apiUrl: deps.comfyUrl } as never).catch(() => null),
        uploadInput: async ({ imageUrl: url, filename }) =>
          (await copyToInputs(io, url, filename))?.filename,
        framing: url => talkingStillFramingOnServer(framingSteps, url),
        framingCheck: url => talkingStillFramingCheckOnServer(framingSteps, url),
        framedStill: async url => {
          const filename = await framedTalkingStillOnServer(framingSteps, url);
          return filename ? { inputImageFilename: filename } : null;
        },
        stillBody: (url, prompt) => talkingStillBodyOnServer(framingSteps, url, prompt),
        stillBodyCheck: (url, prompt) => talkingStillBodyCheckOnServer(framingSteps, url, prompt),
        // Written before the run; a line changed since is asked now, as before.
        lineDeliveries: lines =>
          Promise.resolve(preparedDeliveries(deliveries, lines)).then(
            prepared => prepared ?? writeLineDeliveries(lines, llm).catch(() => ({}))
          ),
        readLine: async input => {
          const id = input.castId?.trim();
          const voice = castVoiceOf(id, lookup);
          if (!id || !voice?.sample) return { notRead: VOICE_READ_NO_VOICE };
          // The saved Cast names the voice: read aloud only if the run's owner may have that file
          // (the ComfyUI owner rule, voice-input-access-server.ts) — else not read, as a failed read.
          if (!(await voiceInputReadableNow(voice.sample, deps.comfyUrl))) {
            return { notRead: VOICE_READ_SAMPLE_UNREADABLE };
          }
          const read = await renderNarration({
            line: input.line,
            speaker: input.speaker,
            seed: speakerSeed(id),
            voiceSample: voice.sample,
            ...(castVoiceIsBase(voice) ? { voiceBase: true } : {}),
            ...(input.delivery?.trim() ? { delivery: input.delivery.trim() } : {}),
            engineOnly: true,
            acted: true,
            comfyUrl: deps.comfyUrl,
            runStopped: () => Boolean(deps.shouldStop?.()),
          }).then(
            done => done,
            (error: unknown) => {
              // Stopped while it waited: no clip is queued.
              if (error instanceof ReadStoppedError) throw error;
              return { error };
            }
          );
          return voiceReadOutcome(read);
        },
        // A voice kept before voice clips were cut: cut for this run only, in memory, the Cast
        // left as it is (B11, run-voice-clip-server.ts); couldn't be: no talking clip.
        ensureVoiceClip: runEnsureVoiceClip(castById, voiceClips, prepared),
        wideStill: async (_slotId, url) => {
          // Shot 16:9 to begin with: it starts the clip as it is.
          const blob = await io.loadBlob([url]).catch(() => null);
          if (!blob) return null;
          const meta = await sharp(Buffer.from(await blob.arrayBuffer()))
            .metadata()
            .catch(() => null);
          if (meta?.width && meta.height && meta.width / meta.height >= WIDE_ENOUGH_ASPECT)
            return url;
          const id = await plateDeps
            .sendComfyUi(FILM_WIDEN_PROMPT, null, undefined, {
              inputImageUrl: url,
              identityLock: false,
              queueModel: resolveCastPlatePrepareModel(
                shared.model,
                installedModelCheckFrom(await inventory(), shared.modelCheckpointMap)
              ),
              queueTool: 'fitting',
              turboEditStrength: 'balanced',
              castPlateReference: true,
              figurePixelSize: { ...FILM_WIDE_CANVAS },
              explicitNegative: FILM_WIDEN_NEGATIVE,
              queueHints: '',
              ...(shared.activeCharacterId ? { characterId: shared.activeCharacterId } : {}),
              sourceImageUrl: url,
            })
            .catch(() => undefined);
          const promptId = typeof id === 'string' ? id.trim() : '';
          if (!promptId || !plateDeps.waitForPromptIds || !plateDeps.resultUrl) return null;
          const [entry] = await plateDeps.waitForPromptIds([promptId], {
            timeoutMs: 4 * 60_000,
            pollMs: 2_500,
          });
          return (entry ? plateDeps.resultUrl(entry)?.trim() : '') || null;
        },
        sendComfyUi: (prompt, queueOptions) => {
          const clip = serverClipQueued(prompt, queueOptions);
          queued = clip;
          return plateDeps.sendComfyUi(prompt, null, undefined, {
            ...queueOptions,
            // Kept with the clip, as the page's queue keeps them (#393: a dropped kept voice).
            onQueueNotes: (notes: string[]) => {
              clip.queueNotes = [...new Set([...(clip.queueNotes ?? []), ...notes])];
            },
          } as typeof queueOptions);
        },
      },
    });
    const said = prepared.length ? { voiceClipsPrepared: prepared } : {};
    return result.promptId && queued ? { ...result, queued, ...said } : { ...result, ...said };
  } catch (error) {
    return {
      endPoseNote: '',
      error: error instanceof Error ? error.message : 'Could not queue the clip.',
      ...(prepared.length ? { voiceClipsPrepared: prepared } : {}),
      ...(error instanceof VoiceClipNotReadyError
        ? { voiceClipNotMade: { castId: error.castId, who: error.who, reason: error.reason } }
        : {}),
    };
  }
}

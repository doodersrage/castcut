/**
 * Server: "Make it 30 s" (clip-extend.ts). A background job renders the new segments one after
 * another — each continuing from the end of the last — then crossfades them into one MP4 kept as
 * a ComfyUI input. In-memory jobs, polled by the client.
 */

import { linkToolJobOutput, type ToolOutputSource } from '@/lib/adult/tool-output-server';
import { isAuthEnabled } from '@/lib/auth/store';
import { runAsComfyOwner } from '@/lib/comfyui/file-owner-server';
import { renderSeed } from '../comfyui/test-seed';
import { promises as fs } from 'node:fs';
import { CLIP_AUDIO_FORMAT_ARGS } from './audio-args';
import { writeClipSource } from './clip-source-server';
import {
  frameStats,
  grabFrame,
  normalizePiece,
  PIECE_AUDIO_BITRATE,
  probe,
} from './clip-pieces-server';
import { randomUUID } from 'node:crypto';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { uploadComfyInputContent, type UploadMadeFrom } from '../comfyui/comfy-input-upload-server';
import { readComfyInputCopy } from '../comfyui/input-store-server';
import {
  extendDoneNoticeBody,
  EXTEND_OTHER_VOICE,
  extendLinesHeardWrongNote,
  extendVoiceFallbackNote,
  extendWithoutFaceNote,
  type H3ReferenceGaps,
  extendPartsHardCutNote,
  extendReferenceReport,
  gatherH3References,
  type H3ReferenceGathered,
} from './extend-references';
import { fileSoundLevel, loudestDb } from './hear-server';
import {
  checkComfyNode,
  comfyBaseUrl,
  COMFY_TRANSCRIBE_NODE,
  foundComfyNode,
  resolveComfyNode,
  runComfyUtilityGraph,
  transcribeInComfy,
  transcribeNodeWhy,
  type ComfyHistoryEntry,
  type ComfyImageRef,
} from '../comfyui/comfy-utility-graph-server';
import {
  buildExtendBeatsMessages,
  CLIP_EXTEND_MAX_SEGMENTS,
  colorMatchFilter,
  colorMatchGains,
  laplacianVariance,
  median,
  pairDuoLines,
  spokeInOtherVoice,
  voicedPitches,
  pickStartSharpenIndex,
  WAN_START_SHARPEN_STEPS,
  extendSegmentCount,
  extendStitchFilter,
  groupH3Blocks,
  FACE_ANCHOR_STEP,
  FACE_ANCHOR_WINDOW,
  fallbackExtendBeats,
  h3LookWithoutStartFrame,
  pickAnchorFrame,
  withPartAction,
  isWanClipGraph,
  parseExtendBeats,
  patchWanReplayGraph,
  WAN_EXTEND_BLEND_FRAMES,
  type ClipExtendJob,
  type LineHearingOptions,
  parseShotInventory,
  bestPartTry,
  lineHeardWrong,
  type PartTry,
  safeExtendBeat,
  screenExtendBeat,
  loudestWindow,
  wordlessSpeaks,
  WORDLESS_SPEECH_DB,
  SHOT_INVENTORY_SYSTEM,
  type ShotInventory,
  betterKeyframeDraft,
  keyframeDraftClean,
  keyframeDraftWorthRedrawing,
  keyframeNoteLines,
  extendPartNumber,
  scoreKeyframeDraft,
  type KeyframeCheckAnswer,
  type KeyframeDraftScore,
  extendRestoreSkippedNote,
  type ExtendRestoreSkip,
  type ExtendRestoreReport,
  type WordlessPartNote,
} from './extend';
import {
  hearSoundLine,
  lineSounds,
  soundLevelText,
  soundNotSaidText,
  type SoundLevel,
} from './sound-line';
import {
  LLM_FALLBACK_REASON_TEXT,
  llmFailureReason,
  type LlmFallbackReason,
} from '../llm/fallback-tally';
import {
  buildLtx25ExtendGraph,
  extendSegmentPrompt,
  LTX25_EXTEND_OVERLAP,
  LTX25_EXTEND_SAVE_NODE,
  LTX25_FACE_RESTORE_NODE,
  LTX25_FPS,
  conversationSpeakers,
  normalizeSpokenLineTone,
} from '../video/ltx25-renderer';
import {
  h3PartPrompt,
  H3_PART_FRAMES,
  h3GridFrames,
  H3_GUIDE_NODE,
  H3_REF_FILES,
  H3_REF_NODE,
  H3_REQUIRED_NODE,
  h3ReplaySource,
  withH3Conversation,
  withH3PartSpeaker,
  withH3References,
  withH3Dialogue,
  H3_VOICE_CLIP_FRAMES,
  withH3PartVoiceLine,
  h3PartVoiceAnchor,
  h3PicturesWithoutFace,
  isH3ClipGraph,
  patchH3ReplayGraph,
} from '../engine/h3-renderer';
import { chatCompletion, visionCompletion } from '../llm/client';
import {
  voiceAnchorClip,
  VoiceClipNotRecordedError,
  type VoiceAnchor,
} from '../cast/voice-anchor-server';
import { VOICE_CLIP_NOT_RECORDED } from '../cast/voice-words';
import {
  resolveRequestLlmEnabled,
  resolveRequestLlmEndpoint,
  resolveRequestLlmModel,
  type LlmRequestOptions,
} from '../llm/request-options';
import { restoreModelOptions } from '../play/checks-readiness-server';
import type { SpokenLineHeat } from '../audio/spoken-line';
import { filmTempOsDir, resolveFfmpegBinary } from '../video/server-encode';
import { buildStillUpscaleGraph, STILL_UPSCALE_SAVE_NODE } from '../still/upscale';
import { buildRelightGraph, RELIGHT_SAVE_NODE, relightSize } from '../edit/relight';
import { pickRelightCheckpoint } from '../edit/relight-server';
import { countDuoStillInComfy } from '../checks/duo-still-check-server';
import { CLIP_FINISH_MODELS } from './finish';
import { COMFY_RUN_READ_MS } from '../comfyui/read-limits';
import { journalServerJob, readJournaledServerJob } from '../sqlite/server-jobs';
import { addServerNotice } from '../sqlite/server-notices';
import { rethrowIfAbandoned } from '../server/request-abort';

/**
 * Shared by every route module: dev builds can load this file more than once, and a second copy
 * with its own maps answered a poll from the job's start record, `0/0` and running, for as long
 * as the real job ran (#240). As clip-jobs-server.ts and assemble-jobs.ts keep theirs.
 */
const shared = globalThis as {
  __castcutClipExtendJobs?: Map<string, ClipExtendJob>;
  __castcutClipExtendOwners?: Map<string, string | null>;
};
const jobs = (shared.__castcutClipExtendJobs ??= new Map<string, ClipExtendJob>());
/** Who started each held job (the signed-in user's id; null with sign-in off). */
const owners = (shared.__castcutClipExtendOwners ??= new Map<string, string | null>());
const MAX_JOBS = 20;

/** A job as recorded, with whose it is (`owner`, absent on a row from before owners were kept). */
type RecordedClipExtendJob = ClipExtendJob & { owner?: string };

/** A job, from memory while this process holds it, else as recorded (sqlite/server-jobs.ts). */
export function getClipExtendJob(id: string): ClipExtendJob | null {
  const job = jobs.get(id.trim());
  if (job) return { ...job };
  const recorded = readJournaledServerJob<RecordedClipExtendJob>('extend', id);
  if (!recorded) return null;
  const { owner: _owner, ...rest } = recorded;
  return rest;
}

/** Whose a job is: its owner's id, null when none was recorded; undefined: no such job. */
export function clipExtendJobOwner(id: string): string | null | undefined {
  const key = id.trim();
  if (jobs.has(key)) return owners.get(key) ?? null;
  const recorded = readJournaledServerJob<RecordedClipExtendJob>('extend', id);
  return recorded ? recorded.owner || null : undefined;
}

/** The jobs this process holds, as getClipExtendJob gives each (the jobs status, api/jobs). */
export function listClipExtendJobs(): Array<ClipExtendJob & { owner: string | null }> {
  return [...jobs.values()].map(job => ({ ...job, owner: owners.get(job.id) ?? null }));
}

function run(bin: string, args: string[]): Promise<string> {
  return new Promise((resolve, reject) => {
    const child = spawn(bin, args, { stdio: ['ignore', 'ignore', 'pipe'] });
    let stderr = '';
    child.stderr.on('data', chunk => {
      stderr += String(chunk);
    });
    child.on('error', reject);
    child.on('close', code =>
      code === 0 ? resolve(stderr) : reject(new Error(stderr.trim() || `ffmpeg exited ${code}`))
    );
  });
}

async function frameDetail(input: Buffer | string, width?: number): Promise<number> {
  const sharp = (await import('sharp')).default;
  const grey = sharp(input).greyscale();
  const { data, info } = await (width ? grey.resize({ width }) : grey)
    .raw()
    .toBuffer({ resolveWithObject: true });
  return laplacianVariance(data, info.width, info.height);
}

/** The first clip's detail at full size and at DETAIL_HALF_WIDTH: what a start frame is held to. */
export type DetailTarget = { full: number; half: number };
const DETAIL_HALF_WIDTH = 512;

async function detailTarget(file: string): Promise<DetailTarget> {
  return { full: await frameDetail(file), half: await frameDetail(file, DETAIL_HALF_WIDTH) };
}

/**
 * Whether a start frame has really gone soft: under the first clip's detail at full size and at
 * half. Live (v3.4.6, the bar clip without keyframes): H3's frames lost fine detail (full size
 * 93–226 against 220) while their mid-scale texture rose (half size 379 → 839 against 468), so a
 * full-size test alone sent every part to the restorer, whose texture compounded — stringy legs
 * and patterned sand by the fourth part.
 */
async function startFrameSoft(png: Buffer, target: DetailTarget): Promise<boolean> {
  if ((await frameDetail(png)) >= target.full) return false;
  return (await frameDetail(png, DETAIL_HALF_WIDTH)) < target.half;
}

/**
 * Keyframes for a longer H3 clip (M11 T14): the next part's start edited from this one — "the same
 * photo a few seconds later: <beat>" on the Rapid AIO edit checkpoint (Sketch's plain edit) — and
 * checked for a second face or extra hands (duo-still-check), redrawn on a new seed up to
 * KEYFRAME_TRIES times. Live (2026-10-29, the beach clip, 3 × 5 s): the joins landed on their
 * keyframes (a change of 0.3 against 1.8 between frames), texture held flat over the clip, and
 * each part kept H3's own sound. Null when the edit checkpoint is not installed.
 */
const KEYFRAME_TRIES = 3;
/** What the frame shows the person holding (the vision model; nothing when it can't say). */
/**
 * What the clip's last frame shows (the vision model): what is held, and how many people. When it
 * can't say — the LLM off, unreachable, busy, an empty or unreadable reply — `unread` says why
 * (#417): the parts are then made as for one person (or for two, when the lines name a partner,
 * shotForParts), and the job says so, never quietly.
 */
export async function describeShot(
  png: Buffer,
  llm?: LlmRequestOptions
): Promise<ShotInventory & { unread?: LlmFallbackReason }> {
  let reply: string;
  try {
    const { resolveGalleryVisionTarget } = await import('../gallery/vision-review');
    const target = await resolveGalleryVisionTarget({ llm });
    reply = await visionCompletion({
      ...target,
      systemPrompt: SHOT_INVENTORY_SYSTEM,
      textPrompt: 'What is the person holding?',
      imageDataUrl: `data:image/png;base64,${png.toString('base64')}`,
      maxTokens: 600,
      temperature: 0.1,
      usageContext: { route: 'clip-extend' },
    });
  } catch (error) {
    return { held: [], unread: llmFailureReason(error) };
  }
  const text = (reply ?? '').replace(/<think>[\s\S]*?<\/think>/gi, '').trim();
  if (!text) return { held: [], unread: 'empty' };
  const json = text.match(/\{[\s\S]*\}/)?.[0];
  let readable = false;
  try {
    readable = Boolean(json && JSON.parse(json));
  } catch {
    readable = false;
  }
  return readable ? parseShotInventory(reply) : { held: [], unread: 'unreadable' };
}

/**
 * The shot the parts are made for. A last frame the vision model couldn't look at is taken as one
 * person — unless the lines give a part to a partner, which only a two-shot has (#417): then two.
 * `unreadLine` says what was done and why (the job, its notice, a toast); undefined when the
 * frame was looked at.
 */
export function shotForParts(
  shot: ShotInventory & { unread?: LlmFallbackReason },
  input: Pick<ClipExtendInput, 'speakers'>
): { shot: ShotInventory; unreadLine?: string } {
  const { unread, ...seen } = shot;
  if (!unread) return { shot: seen };
  const partner = Boolean(input.speakers?.includes('partner'));
  return {
    shot: partner ? { ...seen, people: Math.max(2, seen.people ?? 2) } : seen,
    unreadLine: extendShotUnreadLine(unread, partner),
  };
}

/** Said when the clip's last frame couldn't be looked at (#417), in plain words. */
export function extendShotUnreadLine(reason: LlmFallbackReason, twoPeople: boolean): string {
  const why = LLM_FALLBACK_REASON_TEXT[reason] ?? LLM_FALLBACK_REASON_TEXT.other;
  return twoPeople
    ? `The clip’s last frame couldn’t be looked at (${why}), so the added parts were made for two people because the lines give a part to a partner, and anything held in it may not stay in hand.`
    : `The clip’s last frame couldn’t be looked at (${why}), so the added parts were made as for one person, and anything held in it may not stay in hand.`;
}

/** A yes/no reply read; neither is an answer it couldn't give ('unreadable'). */
function yesNoAnswer(reply: string): KeyframeCheckAnswer {
  const answer = reply
    .replace(/<think>[\s\S]*?<\/think>/gi, '')
    .trim()
    .toLowerCase();
  if (/^yes\b/.test(answer)) return { answer: true };
  if (/^no\b/.test(answer)) return { answer: false };
  return { answer: null, reason: answer ? 'unreadable' : 'empty' };
}

/**
 * Whether `after` (the same place moments later) shows an object, light or part of the place that
 * `before` does not — the vision model with both pictures (no answer, with why, when it can't
 * say). Measured on live keyframes: 4 of 5 right; its miss called a streetlight's glow new (one
 * redraw too many).
 */
async function addsSomething(
  before: Buffer,
  after: Buffer,
  llm?: LlmRequestOptions
): Promise<KeyframeCheckAnswer> {
  try {
    const { resolveGalleryVisionTarget } = await import('../gallery/vision-review');
    const target = await resolveGalleryVisionTarget({ llm });
    const reply = await visionCompletion({
      ...target,
      systemPrompt: 'Answer with one word: yes or no.',
      textPrompt:
        "The second picture is the same place a few seconds after the first. Ignoring the person's pose and what they hold, does the second picture show any object, lamp, light, sign, smoke or piece of the place that is not in the first?",
      imageDataUrl: `data:image/png;base64,${before.toString('base64')}`,
      extraImageDataUrls: [`data:image/png;base64,${after.toString('base64')}`],
      maxTokens: 300,
      temperature: 0,
      usageContext: { route: 'clip-extend' },
    });
    return yesNoAnswer(reply);
  } catch (error) {
    return { answer: null, reason: llmFailureReason(error) };
  }
}

/** What a keyframe is asked about the person, beside the place (personChanged). */
const PERSON_CHANGED_QUESTION =
  'The second picture is the same person a few seconds after the first. Ignoring how they pose or move, does the person wear or hold anything in one picture that they do not wear or hold in the other — sunglasses, glasses, a hat, a scarf, jewellery, a bag, a phone, a cup, a glass, a book?';

/** The same, for two people in the shot (M11 T21). */
const PEOPLE_CHANGED_QUESTION =
  'The second picture is the same two people a few seconds after the first. Ignoring how they pose or move, does either person wear or hold anything in one picture that they do not wear or hold in the other — sunglasses, glasses, a hat, a scarf, jewellery, a bag, a phone, a cup, a glass, a book — or is one of the two people missing?';

/**
 * Whether the person wears or holds something in one picture and not the other (no answer, with
 * why, when the vision model can't say). Live (2026-10-31): a keyframe put sunglasses on her that the first
 * clip never showed, and a later one took them off — addsSomething looks past the person.
 */
async function personChanged(
  before: Buffer,
  after: Buffer,
  llm?: LlmRequestOptions,
  people = 1
): Promise<KeyframeCheckAnswer> {
  try {
    const { resolveGalleryVisionTarget } = await import('../gallery/vision-review');
    const target = await resolveGalleryVisionTarget({ llm });
    const reply = await visionCompletion({
      ...target,
      systemPrompt: 'Answer with one word: yes or no.',
      textPrompt: people >= 2 ? PEOPLE_CHANGED_QUESTION : PERSON_CHANGED_QUESTION,
      imageDataUrl: `data:image/png;base64,${before.toString('base64')}`,
      extraImageDataUrls: [`data:image/png;base64,${after.toString('base64')}`],
      maxTokens: 300,
      temperature: 0,
      usageContext: { route: 'clip-extend' },
    });
    return yesNoAnswer(reply);
  } catch (error) {
    return { answer: null, reason: llmFailureReason(error) };
  }
}

/** Whether the person in `png` still holds `item` (no answer, with why, when it can't say). */
async function stillHolds(
  png: Buffer,
  item: string,
  llm?: LlmRequestOptions
): Promise<KeyframeCheckAnswer> {
  try {
    const { resolveGalleryVisionTarget } = await import('../gallery/vision-review');
    const target = await resolveGalleryVisionTarget({ llm });
    const reply = await visionCompletion({
      ...target,
      systemPrompt: 'Answer with one word: yes or no.',
      textPrompt: `Is the person holding ${item.replace(/\s+in (his|her|their) (left|right) hand$/i, '')} in a hand?`,
      imageDataUrl: `data:image/png;base64,${png.toString('base64')}`,
      maxTokens: 300,
      temperature: 0,
      usageContext: { route: 'clip-extend' },
    });
    return yesNoAnswer(reply);
  } catch (error) {
    return { answer: null, reason: llmFailureReason(error) };
  }
}

/** The share of a 24 × 24 grid whose brightness changed a lot between two pictures (0–1). */
async function pictureChanged(a: Buffer, b: Buffer): Promise<number> {
  const sharp = (await import('sharp')).default;
  const grid = (png: Buffer) =>
    sharp(png).greyscale().resize(24, 24, { fit: 'fill' }).raw().toBuffer();
  const [x, y] = await Promise.all([grid(a), grid(b)]);
  let changed = 0;
  for (let i = 0; i < x.length; i += 1) if (Math.abs(x[i]! - y[i]!) > 40) changed += 1;
  return changed / x.length;
}

async function keyframeEditor(
  baseUrl: string,
  llm: LlmRequestOptions | undefined,
  /** What the frames it is given are made from by then. */
  madeFrom: () => UploadMadeFrom
): Promise<{
  edit: (
    png: Buffer,
    beat: string,
    lead: 'woman' | 'man',
    seed: number,
    place?: string,
    held?: readonly string[],
    people?: number,
    /** An input-folder picture with every face clear (two people: Image 2, faces only). */
    faces?: string
  ) => Promise<{
    png: Buffer;
    beat: string;
    /** What the used draft still failed when every draft did (the least-bad one), else none. */
    misses: string[];
    /** The used draft's checks that couldn't look (never clean): "… not checked (why)". */
    unchecked: string[];
    /** Why the first of those couldn't. */
    uncheckedReason?: LlmFallbackReason;
  }>;
} | null> {
  const response = await fetch(`${baseUrl}/models/checkpoints`, {
    signal: AbortSignal.timeout(8000),
  }).catch(() => null);
  const names = response?.ok ? ((await response.json()) as unknown) : [];
  const checkpoint = pickRelightCheckpoint(
    Array.isArray(names) ? names.filter((name): name is string => typeof name === 'string') : []
  );
  if (!checkpoint) return null;
  const sharp = (await import('sharp')).default;
  return {
    async edit(png, beat, lead, seed, place, held = [], people = 1, faces) {
      // Two people in the shot (M11 T21): both kept, two faces expected, four hands allowed.
      const two = people >= 2;
      const meta = await sharp(png).metadata();
      const width = meta.width ?? 1024;
      const height = meta.height ?? 1024;
      const uploaded = await uploadComfyInputContent({
        baseUrl,
        bytes: new Uint8Array(png),
        filename: 'castcut-extend-keyframe-from.png',
        mimeType: 'image/png',
        madeFrom: madeFrom(),
      });
      const their = lead === 'man' ? 'his' : 'her';
      const setting = place?.trim().replace(/[.\s]+$/, '');
      const where = setting ? ` (${setting})` : '';
      // Held exactly as before, how many included (live, two people: one shared glass was drawn
      // as two), each firmly in a hand (a glass floated between them).
      const holding = held.length
        ? two
          ? ` Still held exactly as before: ${held.join(' and ')} — the same number of each, nothing doubled, each one firmly in a hand.`
          : ` ${lead === 'man' ? 'He' : 'She'} is still holding ${held.join(' and ')}, in the same hand, firmly.`
        : '';
      let best: { png: Buffer; beat: string; score: KeyframeDraftScore } | null = null;
      // Every draft failed its checks (live: all three put on sunglasses the beat asked for):
      // one more with a safe beat, rather than the least-bad draft.
      for (let attempt = 0; attempt <= KEYFRAME_TRIES; attempt += 1) {
        if (attempt === KEYFRAME_TRIES && (!best || best.score.extra === 0)) break;
        const drawnBeat = attempt === KEYFRAME_TRIES ? safeExtendBeat(seed, people) : beat;
        const action = drawnBeat.trim().replace(/[.\s]+$/, '');
        const run = await runComfyUtilityGraph<ComfyImageRef>({
          baseUrl,
          label: 'extend-keyframe',
          priority: 'queue',
          timeoutMs: 15 * 60_000,
          prompt: buildRelightGraph({
            checkpoint,
            image: uploaded.name,
            // The moment after the action, settled (live: keyframes drawn mid-gesture held a raised
            // arm for a whole part), and what she wears unchanged (sunglasses came and went).
            prompt: two
              ? `The same photo a few seconds later, just after this: ${action}. The gesture is finished and both are settled and relaxed — arms resting, no hand held up in the air. Keep both people exactly — each one's face, hair, clothes and everything they wear, nothing put on or taken off — and both stay in the picture, in the same place${where}, light and camera framing: the location does not change, only their poses do, and nothing new appears — no smoke, mist or new light.${holding}${faces ? " Image 2 shows the same two people a little earlier, both faces clear: each person keeps their own face exactly as in Image 2 — they are two different people with different faces, and neither takes on the other's features. Image 2 is only for their faces; the picture is Image 1 a few seconds later." : ''} Photorealistic, sharp, natural skin texture; exactly two people, each with two arms and two hands.`
              : `The same photo a few seconds later, just after this: ${action}. The gesture is finished and ${their} body is settled and relaxed — arms resting, no hand held up in the air. Keep the same ${lead} exactly — ${their} face, hair, clothes and everything ${lead === 'man' ? 'he' : 'she'} wears, nothing put on or taken off — and the same place${where}, light and camera framing: the location does not change, only ${their} pose does, and nothing new appears — no smoke, mist or new light.${holding} Photorealistic, sharp, natural skin texture; one person, two arms, two hands.`,
            ...relightSize(width, height),
            seed: seed + attempt * 101,
            prefix: 'Castcut-extend-keyframe',
            noLora: true,
            ...(two && faces ? { reference: faces } : {}),
          }),
          read: entry =>
            (entry.outputs?.[RELIGHT_SAVE_NODE] as { images?: ComfyImageRef[] } | undefined)
              ?.images?.[0],
        });
        if (!run.result) continue;
        const view = await fetch(
          `${baseUrl}/view?${new URLSearchParams({
            filename: run.result.filename,
            subfolder: run.result.subfolder ?? '',
            type: run.result.type || 'output',
          }).toString()}`,
          { signal: AbortSignal.timeout(60_000) }
        );
        if (!view.ok) continue;
        const drawn = await sharp(Buffer.from(await view.arrayBuffer()))
          .resize(width, height, { kernel: 'lanczos3', fit: 'cover' })
          .png()
          .toBuffer();
        // A second face or more than two hands (an edit can add an arm): draw it again.
        const viewUrl = `/api/comfyui/view?${new URLSearchParams({
          filename: run.result.filename,
          subfolder: run.result.subfolder ?? '',
          type: run.result.type || 'output',
        }).toString()}`;
        const counted = await countDuoStillInComfy({ imageUrl: viewUrl, comfyUrl: baseUrl }).catch(
          () => null
        );
        const counts = counted?.available ? counted.counts : null;
        const countUnchecked = !counted
          ? 'faces and hands not checked (the detector did not answer)'
          : !counted.available
            ? `faces and hands not checked (${counted.reason?.trim() || 'the detector failed'})`
            : counts && counts.faces == null && counts.hands == null
              ? 'faces and hands not checked (the detector did not answer)'
              : counts && counts.faces == null
                ? 'faces not checked (the detector did not answer)'
                : counts && counts.hands == null
                  ? 'hands not checked (the detector did not answer)'
                  : null;
        // A new place, not a new pose (a beat that "glanced around the room" moved her indoors):
        // most of the picture changed — a redraw, ranked last.
        const moved = await pictureChanged(png, drawn);
        // What she held is still in her hand (live: an "adjust the collar" keyframe dropped her
        // phone, and a later one raised it again) — asked of the vision model.
        const heldAnswers = held.length
          ? await Promise.all(held.map(item => stillHolds(drawn, item, llm)))
          : [];
        // Nothing new in the place (live: a beat that lit up "string lamps above" hung a
        // chandelier that stayed for the rest of the clip).
        const adds = await addsSomething(png, drawn, llm);
        // Nothing put on, taken off or brought in on the person (sunglasses came and went).
        const changed = await personChanged(png, drawn, llm, people);
        // A face more or fewer than the shot has (two people: one dropped is a defect too).
        const faceOff = counts ? Math.abs((counts.faces ?? people) - people) : 0;
        const handsOver = counts ? Math.max(0, (counts.hands ?? 2 * people) - 2 * people) : 0;
        // A check that couldn't answer is not a pass (2026-12-06): the draft is unchecked, not
        // clean, and a checked draft with the same misses is preferred.
        const score = scoreKeyframeDraft({
          held: heldAnswers,
          adds,
          personChanged: changed,
          faceOff,
          handsOver,
          countUnchecked,
          moved,
        });
        if (betterKeyframeDraft(score, best?.score ?? null)) {
          best = { png: drawn, beat: drawnBeat, score };
        }
        // Stop at a clean draft (or one no redraw could check better: the LLM off, no vision).
        if (keyframeDraftClean(score) || !keyframeDraftWorthRedrawing(score)) break;
      }
      if (!best) throw new Error('A keyframe could not be drawn — check the ComfyUI log.');
      return {
        png: best.png,
        beat: best.beat,
        misses: best.score.extra > 0 ? best.score.misses : [],
        unchecked: best.score.unchecked,
        ...(best.score.uncheckedReasons[0]
          ? { uncheckedReason: best.score.uncheckedReasons[0] }
          : {}),
      };
    },
  };
}

/** How large SeedVR2 restores a start frame (its long side, at most), before it is set back. */
const RESTORE_LONG_SIDE = 2048;
/** How much of the restored frame goes into the start frame. */
const RESTORE_MIX = 0.5;

/** What the SeedVR2 check found: listed, not listed, or ComfyUI couldn't be read (#373). */
export type SeedVrCheck = 'installed' | 'missing' | 'unchecked';

/**
 * Whether ComfyUI lists the SeedVR2 model the restore step uses. Read with a time limit (#367):
 * a ComfyUI that stalled on this read held the Make it 30 s job until the socket gave up. A read
 * that fails, times out or isn't OK is "couldn't check" (#294): the part is left unrestored, and
 * the job says which (#373).
 */
export async function seedVrCheck(
  baseUrl: string,
  timeoutMs: number = COMFY_RUN_READ_MS
): Promise<SeedVrCheck> {
  try {
    const response = await fetch(`${baseUrl}/object_info/UNETLoader`, {
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (!response.ok) return 'unchecked';
    const unets = (await response.json()) as Record<
      string,
      { input?: { required?: Record<string, unknown[]> } }
    >;
    const names = unets?.UNETLoader?.input?.required?.unet_name?.[0];
    return Array.isArray(names) && names.includes(CLIP_FINISH_MODELS.seedvr)
      ? 'installed'
      : 'missing';
  } catch {
    return 'unchecked';
  }
}

/** Whether ComfyUI lists the SeedVR2 model (seedVrCheck; "couldn't check" is false). */
export async function seedVrInstalled(
  baseUrl: string,
  timeoutMs: number = COMFY_RUN_READ_MS
): Promise<boolean> {
  return (await seedVrCheck(baseUrl, timeoutMs)) === 'installed';
}

/** The parts restoreStartFrame calls, swapped in tests (#373). */
export type StartFrameRestoreDeps = {
  /** What the frame is made from: without it, it isn't sent to be restored. */
  madeFrom?: UploadMadeFrom;
  check?: (baseUrl: string) => Promise<SeedVrCheck>;
  restore?: (baseUrl: string, png: Buffer, width: number, height: number) => Promise<Buffer | null>;
};

/**
 * A part's start frame with its fine detail restored (SeedVR2, the one-step restore Sharpen &
 * smooth and Upscale use, at 2× and set back to its size): each part starts from a frame of the
 * last, and over five or six parts skin went waxy and hair soft (live, a 30 s H3 chain) — an
 * unsharp mask brings back edges but not texture. When it isn't restored, why (#373): SeedVR2 not
 * installed, ComfyUI couldn't be checked, or the restore failed — or null, too large to restore
 * (not a skip). The frame is then sharpened as before. A job stopped through its signal
 * (RequestAbandonedError, #142) is rethrown, never a failed restore.
 */
export async function restoreStartFrame(
  baseUrl: string,
  png: Buffer,
  target: DetailTarget,
  deps: StartFrameRestoreDeps = {}
): Promise<Buffer | { skipped: ExtendRestoreSkip | null }> {
  try {
    // Only once the frame has lost detail against the first clip's: restored every part, the
    // restorer's own texture compounded (sand turned blotchy, skin oily by the fourth part).
    if (!(await startFrameSoft(png, target))) return png;
    const sharp = (await import('sharp')).default;
    const meta = await sharp(png).metadata();
    if (!meta.width || !meta.height) return { skipped: 'failed' };
    // Too large to restore: never would have been, whatever ComfyUI has — not a skip.
    if (Math.max(meta.width, meta.height) >= RESTORE_LONG_SIDE) return { skipped: null };
    const check = await (deps.check ?? seedVrCheck)(baseUrl);
    if (check !== 'installed') {
      return { skipped: check === 'missing' ? 'not-installed' : 'unchecked' };
    }
    const restore: NonNullable<StartFrameRestoreDeps['restore']> =
      deps.restore ??
      ((url, frame, width, height) => {
        if (!deps.madeFrom) throw new Error('A start frame must name what it was made from.');
        return seedVrRestore(url, frame, width, height, deps.madeFrom);
      });
    const restored = await restore(baseUrl, png, meta.width, meta.height);
    return restored ?? { skipped: 'failed' };
  } catch (error) {
    rethrowIfAbandoned(error);
    console.warn('[extend] start-frame restore failed; sharpening instead:', error);
    return { skipped: 'failed' };
  }
}

/**
 * A part's start frame restored (SeedVR2 at up to 2×, set back to its size, half mixed in), or
 * null when the run gave nothing back. Throws on a failed upload or run.
 */
async function seedVrRestore(
  baseUrl: string,
  png: Buffer,
  width: number,
  height: number,
  madeFrom: UploadMadeFrom
): Promise<Buffer | null> {
  const sharp = (await import('sharp')).default;
  const scale = Math.min(2, RESTORE_LONG_SIDE / Math.max(width, height));
  if (scale <= 1) return null;
  const even = (value: number) => Math.max(2, Math.round((value * scale) / 2) * 2);
  const uploaded = await uploadComfyInputContent({
    baseUrl,
    bytes: new Uint8Array(png),
    filename: 'castcut-extend-restore.png',
    mimeType: 'image/png',
    madeFrom: madeFrom,
  });
  const graph = buildStillUpscaleGraph({
    image: uploaded.name,
    width: even(width),
    height: even(height),
    seed: 7,
    prefix: 'Castcut-extend-restore',
  });
  // A preview (ComfyUI's temp folder), not a saved picture: one per part would pile up.
  graph[STILL_UPSCALE_SAVE_NODE] = {
    class_type: 'PreviewImage',
    inputs: {
      images: (graph[STILL_UPSCALE_SAVE_NODE] as { inputs: { images: unknown } }).inputs.images,
    },
  };
  const run = await runComfyUtilityGraph<ComfyImageRef>({
    baseUrl,
    label: 'extend-restore',
    priority: 'queue',
    timeoutMs: 10 * 60_000,
    prompt: graph,
    read: entry =>
      (entry.outputs?.[STILL_UPSCALE_SAVE_NODE] as { images?: ComfyImageRef[] } | undefined)
        ?.images?.[0],
  });
  if (!run.result) return null;
  const view = await fetch(
    `${baseUrl}/view?${new URLSearchParams({
      filename: run.result.filename,
      subfolder: run.result.subfolder ?? '',
      type: run.result.type || 'temp',
    }).toString()}`,
    { signal: AbortSignal.timeout(60_000) }
  );
  if (!view.ok) return null;
  const restored = await sharp(Buffer.from(await view.arrayBuffer()))
    .resize(width, height, { kernel: 'lanczos3' })
    .png()
    .toBuffer();
  // Half restored, half as it was: enough detail back, little of the restorer's own.
  const half = await sharp(restored).ensureAlpha(RESTORE_MIX).png().toBuffer();
  return await sharp(png)
    .composite([{ input: half, blend: 'over' }])
    .png()
    .toBuffer();
}

/**
 * A part's start frame as the next part gets it: restored where it can be (restoreStartFrame),
 * else sharpened back toward the first clip's detail. Counted on `job` (#373): every join that
 * went through here (restoreJoins), the ones whose restore was skipped (restoreSkippedParts), and
 * the first skip's reason (restoreSkipped) — one note per job, not one per part.
 */
export async function extendStartFrame(
  baseUrl: string,
  png: Buffer,
  target: DetailTarget,
  job: ExtendRestoreReport,
  deps?: StartFrameRestoreDeps
): Promise<Buffer> {
  const restored = await restoreStartFrame(baseUrl, png, target, deps);
  job.restoreJoins = (job.restoreJoins ?? 0) + 1;
  if (Buffer.isBuffer(restored)) return restored;
  if (restored.skipped) {
    job.restoreSkipped ??= restored.skipped;
    job.restoreSkippedParts = (job.restoreSkippedParts ?? 0) + 1;
  }
  return sharpenStartFrame(png, target);
}

/**
 * A WAN hop's start frame sharpened back toward the clip's own detail (WAN_START_SHARPEN_STEPS):
 * each part starts from the last one's softest frame, and the softening otherwise compounds.
 */
async function sharpenStartFrame(png: Buffer, reference: DetailTarget): Promise<Buffer> {
  const sharp = (await import('sharp')).default;
  if (!(await startFrameSoft(png, reference))) return png;
  const target = reference.full;
  const tries: Buffer[] = [];
  const detail: number[] = [];
  for (const m2 of WAN_START_SHARPEN_STEPS) {
    const out = await sharp(png).sharpen({ sigma: 1, m1: 0, m2 }).png().toBuffer();
    tries.push(out);
    detail.push(await frameDetail(out));
    if (detail[detail.length - 1]! > target) break;
  }
  const chosen = pickStartSharpenIndex(target, detail);
  return chosen < 0 ? png : tries[chosen]!;
}

/**
 * One frame of `file` at `seconds` as a PNG. The seek is on the output side (decode up to it):
 * ffmpeg cannot seek into an animated WebP — WAN's output — and an input-side `-ss` there exited 0
 * with no frame written, so every WAN segment's colour match silently fell away.
 */
/** Beats from the scene and direction alone (M11 T2: the Animate sheet, no clip yet). */
export async function writeClipBeats(input: {
  scene: string;
  setting?: string;
  count: number;
  heat: SpokenLineHeat;
  direction?: string;
  whole?: string;
  llm?: LlmRequestOptions;
}): Promise<string[]> {
  return writeBeats(input);
}

async function writeBeats(input: {
  scene: string;
  setting?: string;
  count: number;
  heat: SpokenLineHeat;
  direction?: string;
  /** The whole clip, start to end (the Animate sheet's scene). */
  whole?: string;
  /** A talking clip: who speaks (the beats keep them in place). */
  talking?: { speaker: 'She' | 'He' };
  /** What the first frame shows them holding. */
  held?: readonly string[];
  /** What the first frame shows, in a sentence. */
  shows?: string;
  /** People in view (two: beats for both). */
  people?: number;
  llm?: LlmRequestOptions;
}): Promise<string[]> {
  const fallback = (count: number) => fallbackExtendBeats(count, input.heat, input.talking);
  if (resolveRequestLlmEnabled(input.llm)) {
    try {
      const reply = await chatCompletion({
        messages: buildExtendBeatsMessages({ ...input, talking: Boolean(input.talking) }),
        maxTokens: 60 * input.count,
        temperature: 0.8,
        model: resolveRequestLlmModel(input.llm),
        endpoint: resolveRequestLlmEndpoint(input.llm),
        usageContext: { route: 'clip-extend' },
      });
      const beats = parseExtendBeats(reply);
      if (beats.length >= input.count) return beats.slice(0, input.count);
      if (beats.length) {
        return [...beats, ...fallback(input.count - beats.length)];
      }
    } catch {
      // The fallback below keeps the shot going.
    }
  }
  return fallback(input.count);
}

/**
 * The frame of `piece` (24 fps, `frames` long) the next part starts from (M11 T4): the candidates
 * in its last second scored against the reference face, the best picked (pickAnchorFrame). Null
 * when the face check can't run here (no FaceAnalysis, no face in the reference).
 */
async function faceAnchorFrame(input: {
  ffmpeg: string;
  piece: string;
  frames: number;
  referenceUrl: string;
  baseUrl: string;
  comfyUrl?: string;
  at: (name: string) => string;
  tag: string;
  madeFrom: UploadMadeFrom;
}): Promise<{ index: number; similarity: number | null } | null> {
  const { measureFaceMatchInComfy, FaceMatchNoFaceError } = await import('../face/match-server');
  const last = input.frames - 1;
  const indexes: number[] = [];
  for (let back = 0; back < FACE_ANCHOR_WINDOW && last - back >= 0; back += FACE_ANCHOR_STEP) {
    indexes.push(last - back);
  }
  const candidates: Array<{ index: number; similarity: number | null }> = [];
  for (const index of indexes) {
    const file = input.at(`anchor-${input.tag}-${index}.png`);
    await run(input.ffmpeg, [
      '-y',
      '-v',
      'error',
      '-i',
      input.piece,
      '-vf',
      `select=eq(n\\,${index})`,
      '-frames:v',
      '1',
      file,
    ]);
    const uploaded = await uploadComfyInputContent({
      baseUrl: input.baseUrl,
      bytes: new Uint8Array(await fs.readFile(/* turbopackIgnore: true */ file)),
      filename: 'castcut-extend-anchor.png',
      mimeType: 'image/png',
      madeFrom: input.madeFrom,
    });
    const result = await measureFaceMatchInComfy({
      referenceUrl: input.referenceUrl,
      imageUrl: `/api/comfyui/view?${new URLSearchParams({ filename: uploaded.name, type: 'input' }).toString()}`,
      comfyUrl: input.comfyUrl,
      timeoutMs: 60_000,
    }).catch(error => {
      if (error instanceof FaceMatchNoFaceError) return null;
      throw error;
    });
    if (result && !result.available) return null;
    candidates.push({ index, similarity: result?.available ? result.similarity : null });
  }
  return pickAnchorFrame(candidates, last);
}

/** `piece` cut to its first `frames` frames, video and sound (a part ending on its anchor frame). */
async function cutPiece(ffmpeg: string, piece: string, frames: number, out: string): Promise<void> {
  await run(ffmpeg, [
    '-y',
    '-v',
    'error',
    '-i',
    piece,
    '-vf',
    `trim=end_frame=${frames},setpts=PTS-STARTPTS`,
    '-af',
    `atrim=end=${frames / 24},asetpts=PTS-STARTPTS`,
    '-c:v',
    'libx264',
    '-crf',
    '14',
    '-pix_fmt',
    'yuv420p',
    '-c:a',
    'aac',
    '-b:a',
    PIECE_AUDIO_BITRATE,
    out,
  ]);
}

/**
 * The Cast's pictures in ComfyUI's input folder for H3's reference model (M11) — none when this
 * ComfyUI lacks the node, the reference transformer or its Turbo LoRA, or a picture can't be read.
 */
/** How long two people's face check may wait behind the job ComfyUI is running. */
const DUO_FACE_LOCATE_TIMEOUT_MS = 30 * 60_000;

/** Two people's face check failed or never ran: the clip stops rather than lose the partner's face. */
export class DuoFacesUnfoundError extends Error {
  constructor(reason: string) {
    super(
      `Couldn't find the two people's faces in the clip (${reason.replace(/[.\s]+$/, '')}). Nothing was rendered — try Make it longer again.`
    );
  }
}

/**
 * Two people in the shot (M11 T21): each one's face cut from the first clip's opening frame and
 * uploaded, left then right, for H3's reference model — with no keyframes, whose edits invented a
 * face turned away from them (the partner took on the lead's). Live on the bar clip, one part,
 * the same seed: on the plain model the partner's face drifted to a generic one by mid-part; given
 * both faces she kept hers to the end, and the lead matched hers better too. Null when the
 * reference model or face finding is missing, or two faces aren't found.
 */
async function duoFacePictures(
  baseUrl: string,
  framePath: string,
  madeFrom: UploadMadeFrom
): Promise<{ pictures: Array<{ image: string; shows: string }>; look: string } | null> {
  // Its parts pin their frames with the guide node (withH3Speakers).
  if (!(await h3ReferenceModelReady(baseUrl, { guide: true }))) return null;
  const sharp = (await import('sharp')).default;
  const frame = await fs.readFile(/* turbopackIgnore: true */ framePath);
  const staged = await uploadComfyInputContent({
    baseUrl,
    bytes: new Uint8Array(frame),
    filename: 'castcut-extend-faces.png',
    mimeType: 'image/png',
    madeFrom: madeFrom,
  });
  const { locateFacesInComfy } = await import('../face/locate-server');
  // The check waits for the job ComfyUI is running (a long render: minutes). On a 60 s limit it
  // timed out behind one, read as "no faces", and the clip went on the one-person path — the
  // partner with no face of their own (2026-11-04). Now it waits, and a failure stops the clip.
  const located = await locateFacesInComfy({
    imageName: staged.name,
    comfyUrl: baseUrl,
    timeoutMs: DUO_FACE_LOCATE_TIMEOUT_MS,
    throwOnFailure: true,
  }).catch(error => {
    throw new DuoFacesUnfoundError(error instanceof Error ? error.message : String(error));
  });
  const boxes = located.slice(0, 2).sort((a, b) => a.x - b.x);
  if (boxes.length < 2) return null;
  const meta = await sharp(frame).metadata();
  const width = meta.width ?? 1024;
  const height = meta.height ?? 1024;
  const pictures: Array<{ image: string; shows: string }> = [];
  for (const [index, box] of boxes.entries()) {
    // The head with some hair and neck: the box grown 1.8× each way, centred on it.
    const w = Math.min(width, Math.round(box.width * 1.8));
    const h = Math.min(height, Math.round(box.height * 1.8));
    const left = Math.max(0, Math.min(width - w, Math.round(box.x + box.width / 2 - w / 2)));
    const top = Math.max(0, Math.min(height - h, Math.round(box.y + box.height / 2 - h / 2)));
    const crop = await sharp(frame)
      .extract({ left, top, width: w, height: h })
      .resize({ width: 512, kernel: 'lanczos3' })
      .png()
      .toBuffer();
    const uploaded = await uploadComfyInputContent({
      baseUrl,
      bytes: new Uint8Array(crop),
      filename: 'castcut-extend-face.png',
      mimeType: 'image/png',
      madeFrom: madeFrom,
    });
    pictures.push({
      image: uploaded.name,
      shows: `the face of the person on the ${index === 0 ? 'left' : 'right'}`,
    });
  }
  return {
    pictures,
    // Picture 1 is the start frame (withH3References); the faces follow it.
    look: 'The person on the left has exactly the face in <Picture 2>; the person on the right has exactly the face in <Picture 3> — two different people, each keeping their own face the whole time.',
  };
}

/** How long each two-person reference video runs: H3's reference clips' own length. */
const DUO_VIDEO_FRAMES = H3_VOICE_CLIP_FRAMES;

/**
 * A two-person part's reference videos (M11 T21): the last ~1.6 s of the part before, which it
 * carries straight on from, and the first clip's opening ~1.6 s, how the two people and the place
 * really look — silent, 512 px high. Live on the bar clip (30 s, the same seed): their faces held
 * the first clip's skin and makeup through 20 s and only softened a little after, against grit
 * and a painted look by 30 s with the start frame alone, restored or not.
 */
async function duoReferenceVideos(
  ffmpeg: string,
  baseUrl: string,
  previous: string,
  firstClip: string,
  at: (name: string) => string,
  k: number,
  madeFrom: UploadMadeFrom
): Promise<Array<{ video: string; tells: string }>> {
  const cut = async (from: string, tail: boolean, name: string) => {
    await run(ffmpeg, [
      '-y',
      '-v',
      'error',
      ...(tail ? ['-sseof', String(-(DUO_VIDEO_FRAMES + 2) / 24)] : []),
      '-i',
      from,
      '-frames:v',
      String(DUO_VIDEO_FRAMES),
      '-an',
      '-vf',
      'scale=-2:512',
      '-c:v',
      'libx264',
      '-crf',
      '12',
      at(name),
    ]);
    return (
      await uploadComfyInputContent({
        baseUrl,
        bytes: new Uint8Array(await fs.readFile(/* turbopackIgnore: true */ at(name))),
        filename: 'castcut-extend-ref.mp4',
        mimeType: 'video/mp4',
        madeFrom: madeFrom,
      })
    ).name;
  };
  return [
    {
      video: await cut(previous, true, `ref-before${k}.mp4`),
      tells:
        'is the last moment before this shot: the video carries straight on from its end, with the same motion, look and detail.',
    },
    {
      video: await cut(firstClip, false, `ref-look${k}.mp4`),
      tells: DUO_LOOK_VIDEO,
    },
  ];
}

/** What the first clip's opening tells a two-person part. */
const DUO_LOOK_VIDEO =
  'shows how the two people and the place really look: their skin, hair and light — every frame keeps exactly that look and fine detail, natural skin, never waxy, painted or grainy.';

/**
 * What this ComfyUI lacks of H3's reference model (#418): its node, its transformer and turbo LoRA
 * — and, with `guide`, the guide node that pins a part's frames, which only the graphs built by
 * withH3VoiceAnchor and the two-person parts (withH3Speakers) use; the Cast pictures don't
 * (#426 review). Both lists empty: ready. Throws when ComfyUI couldn't be asked (unreachable, an
 * unreadable answer), so that isn't read as "not installed" (2026-12-09, #294).
 */
export async function h3ReferenceModelGaps(
  baseUrl: string,
  { guide }: { guide: boolean }
): Promise<H3ReferenceGaps> {
  const ask = async (loader: string) => {
    const response = await fetch(`${baseUrl}/object_info/${loader}`, {
      signal: AbortSignal.timeout(8000),
    });
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    return response.json();
  };
  const [unets, loras] = await Promise.all([ask('UNETLoader'), ask('LoraLoaderModelOnly')]);
  // ComfyUI answered: a node it can't find is not installed. Asked fresh; a lookup ComfyUI didn't
  // answer throws, like the reads above — never "not installed" (#294).
  const nodes: string[] = [];
  for (const node of guide ? [H3_REF_NODE, H3_GUIDE_NODE] : [H3_REF_NODE]) {
    const check = await checkComfyNode(baseUrl, [node], { fresh: true });
    if (check.state === 'unknown') throw new Error(check.why);
    if (!foundComfyNode(check)) nodes.push(node);
  }
  const names = (info: unknown, loader: string, field: string): string[] => {
    const options = (
      info as Record<string, { input?: { required?: Record<string, unknown[]> } }>
    )?.[loader]?.input?.required?.[field]?.[0];
    return Array.isArray(options) ? options.map(String) : [];
  };
  const files = [
    names(unets, 'UNETLoader', 'unet_name').includes(H3_REF_FILES.transformer)
      ? ''
      : H3_REF_FILES.transformer,
    names(loras, 'LoraLoaderModelOnly', 'lora_name').includes(H3_REF_FILES.turboLora)
      ? ''
      : H3_REF_FILES.turboLora,
  ].filter(Boolean);
  return { nodes, files };
}

/**
 * Whether this ComfyUI has H3's reference model (its node, transformer and turbo LoRA; with
 * `guide`, the guide node too): 'ready', 'missing' — or it throws when ComfyUI couldn't be asked.
 */
export async function h3ReferenceModelState(
  baseUrl: string,
  { guide = false }: { guide?: boolean } = {}
): Promise<'ready' | 'missing'> {
  const gaps = await h3ReferenceModelGaps(baseUrl, { guide });
  return gaps.nodes.length || gaps.files.length ? 'missing' : 'ready';
}

/** Whether this ComfyUI has H3's reference model; false when it couldn't be asked too. */
async function h3ReferenceModelReady(
  baseUrl: string,
  options: { guide?: boolean } = {}
): Promise<boolean> {
  return (
    (await h3ReferenceModelState(baseUrl, options).catch(() => 'missing' as const)) === 'ready'
  );
}

/**
 * A voice clip Make longer was given (a ComfyUI input), read before anything is rendered: what a
 * part speaking in it makes is held while the clip the voice came from is. ComfyUI's, else the
 * app's own copy.
 */
async function givenVoice(baseUrl: string, name: string): Promise<ToolOutputSource> {
  const file = { filename: name, subfolder: '', type: 'input' };
  const params = new URLSearchParams({ filename: name, type: 'input' });
  const response = await fetch(`${baseUrl}/view?${params.toString()}`, {
    signal: AbortSignal.timeout(60_000),
  }).catch(() => null);
  // The limit can run out while the body is read, too.
  const read = response?.ok ? await response.arrayBuffer().catch(() => null) : null;
  const bytes = read ? new Uint8Array(read) : readComfyInputCopy(file);
  if (!bytes) throw new Error('That voice is gone from ComfyUI — keep a voice again.');
  return { url: `/api/comfyui/view?${params.toString()}`, bytes, readFrom: null };
}

/**
 * The longer clip, kept in ComfyUI's input folder and held while anything it was made from is: the
 * first clip, the pictures its parts were given and the voice clips they spoke in
 * (adult/tool-output-server.ts).
 */
export async function keepExtendedClip(input: {
  baseUrl: string;
  userId?: string | null;
  bytes: Uint8Array;
  clip: ToolOutputSource;
  gathered: H3ReferenceGathered | null;
  voices?: readonly ToolOutputSource[];
}): Promise<Awaited<ReturnType<typeof uploadComfyInputContent>>> {
  return uploadComfyInputContent({
    baseUrl: input.baseUrl,
    bytes: input.bytes,
    filename: 'castcut-extended.mp4',
    mimeType: 'video/mp4',
    madeFrom: {
      owner: input.userId ?? null,
      sources: [input.clip, ...(input.gathered?.sources ?? []), ...(input.voices ?? [])],
    },
  });
}

async function h3ReferencePictures(
  baseUrl: string,
  input: ClipExtendInput
): Promise<H3ReferenceGathered> {
  return gatherH3References(input, {
    modelState: () => h3ReferenceModelState(baseUrl),
    fetchBytes: async url => {
      const { fetchFilmShotBytes } = await import('../video/shot-fetch');
      return fetchFilmShotBytes({ url, requestOrigin: input.requestOrigin, userId: input.userId });
    },
    upload: (source, mimeType) =>
      uploadComfyInputContent({
        baseUrl,
        bytes: source.bytes,
        filename: 'castcut-extend-reference.png',
        mimeType,
        madeFrom: { sources: source },
      }),
  });
}

type Graph = Record<string, { class_type?: string; inputs?: Record<string, unknown> }>;

/**
 * The first clip's graph from ComfyUI's history, to replay its engine for the parts (#389). A
 * graph ComfyUI no longer has (`/history` answers 404, or has no entry or graph for the id — after
 * a restart, its history lives in memory) is `missing`, with why: the parts fall back to LTX-2.5,
 * said. A history that can't be read (a network error, a timeout, another status) throws with
 * why: guessing the engine then would render the wrong one, quietly.
 */
export async function readFirstClipGraph(
  baseUrl: string,
  promptId: string | undefined
): Promise<{ graph: Graph; missing?: undefined } | { graph: null; missing: string }> {
  const id = promptId?.trim();
  if (!id) {
    return { graph: null, missing: 'the first clip has no ComfyUI job to read its graph from' };
  }
  const gone = {
    graph: null,
    missing: 'ComfyUI no longer has the first clip’s graph (it may have restarted since)',
  } as const;
  let response: Response;
  try {
    response = await fetch(`${baseUrl}/history/${encodeURIComponent(id)}`, {
      signal: AbortSignal.timeout(COMFY_RUN_READ_MS),
    });
  } catch (error) {
    throw new Error(firstClipGraphUnreadable(unreachableWhy(error)));
  }
  if (response.status === 404) return gone;
  if (!response.ok) {
    throw new Error(firstClipGraphUnreadable(`it answered HTTP ${response.status}`));
  }
  let body: Record<string, { prompt?: unknown[] }>;
  try {
    body = (await response.json()) as typeof body;
  } catch (error) {
    throw new Error(
      firstClipGraphUnreadable(
        isTimedOut(error) ? 'it didn’t answer in time' : 'its answer wasn’t readable'
      )
    );
  }
  const graph = body?.[id]?.prompt?.[2];
  return graph && typeof graph === 'object' ? { graph: graph as Graph } : gone;
}

const isTimedOut = (error: unknown) =>
  error instanceof Error && (error.name === 'TimeoutError' || error.name === 'AbortError');

/** Why ComfyUI couldn't be read, in plain words (as nodeLookupFailure says it): never the raw error. */
const unreachableWhy = (error: unknown) =>
  isTimedOut(error) ? 'it didn’t answer in time' : 'it couldn’t be reached';

const firstClipGraphUnreadable = (why: string) =>
  `Couldn’t read the first clip’s graph from ComfyUI (${why}), so nothing was made. Try again when ComfyUI answers.`;

/** Said when the parts fall back to LTX-2.5 because the first clip's graph is missing (#389). */
export function extendEngineFallbackLine(missing: string): string {
  return `The added parts were made with LTX-2.5, not the first clip’s engine: ${missing}.`;
}

/**
 * The parts' engine from the first clip's graph (its H3 reference graph replayed as the
 * first/last-frame one it was made from), and the fallback line when the graph is missing.
 */
export async function firstClipEngine(baseUrl: string, promptId: string | undefined) {
  const read = await readFirstClipGraph(baseUrl, promptId);
  const raw = read.graph;
  const history = raw ? ((h3ReplaySource(raw) as Graph | null) ?? raw) : null;
  return {
    raw,
    history,
    engine: partEngine(history),
    ...(read.missing ? { engineFallback: extendEngineFallbackLine(read.missing) } : {}),
  };
}

/**
 * A clip whose later parts are silent given the place's sound: LTX-2.5 writes the soundtrack for
 * the whole clip (dub-server.ts, the picture unchanged), and it comes in under the parts — the
 * first clip keeps its own sound, crossfaded over SOUND_FADE seconds. Without it (the dub fails),
 * quiet room tone. Returns the file to keep.
 */
async function soundLongParts(
  ffmpeg: string,
  input: {
    clip: string;
    firstSec: number;
    hadSound: boolean;
    out: string;
    scene: string;
    place?: string;
    heat?: SpokenLineHeat;
    lead?: 'woman' | 'man';
    comfyUrl?: string;
    userId?: string | null;
    /** What the clip was made from: its sound's copies of it follow them. */
    madeFrom: readonly ToolOutputSource[];
  }
): Promise<string> {
  const SOUND_FADE = 0.4;
  let sound: string;
  try {
    const { dubClipWithVoice } = await import('./dub-server');
    const url = await dubClipWithVoice({
      clipUrl: `data:video/mp4;base64,${(await fs.readFile(/* turbopackIgnore: true */ input.clip)).toString('base64')}`,
      scene: input.scene,
      place: input.place,
      heat:
        input.heat === 'explicit' || input.heat === 'sensual' || input.heat === 'flirty'
          ? input.heat
          : 'clean',
      lead: input.lead,
      comfyUrl: input.comfyUrl,
      userId: input.userId,
      alsoFrom: input.madeFrom,
    });
    const view = await fetch(
      `${comfyBaseUrl(input.comfyUrl)}${url.replace(/^\/api\/comfyui/, '')}`,
      { signal: AbortSignal.timeout(120_000) }
    );
    if (!view.ok) throw new Error(`HTTP ${view.status}`);
    sound = `${input.out}.dub.mp4`;
    await fs.writeFile(/* turbopackIgnore: true */ sound, Buffer.from(await view.arrayBuffer()));
  } catch (error) {
    console.warn('[extend] sound for the long parts failed; room tone instead:', error);
    sound = 'anoisesrc=color=brown:amplitude=0.004:sample_rate=48000';
  }
  const tone = !sound.endsWith('.mp4');
  const head = (input.firstSec + SOUND_FADE).toFixed(3);
  const filter = input.hadSound
    ? `[0:a]atrim=end=${head},asetpts=PTS-STARTPTS[a0];[1:a]atrim=start=${input.firstSec.toFixed(3)},asetpts=PTS-STARTPTS[a1];[a0][a1]acrossfade=d=${SOUND_FADE}[a]`
    : `[1:a]anull[a]`;
  await run(ffmpeg, firstClipSoundArgs({ clip: input.clip, sound, tone, filter, out: input.out }));
  return input.out;
}

/** ffmpeg args attaching `sound` to the first clip (`extend-server.ts`, #756). */
export function firstClipSoundArgs(input: {
  clip: string;
  sound: string;
  tone: boolean;
  filter: string;
  out: string;
}): string[] {
  return [
    '-y',
    '-i',
    input.clip,
    ...(input.tone ? ['-f', 'lavfi', '-i', input.sound] : ['-i', input.sound]),
    '-filter_complex',
    input.filter,
    '-map',
    '0:v',
    '-map',
    '[a]',
    '-c:v',
    'copy',
    '-c:a',
    'aac',
    '-b:a',
    PIECE_AUDIO_BITRATE,
    ...CLIP_AUDIO_FORMAT_ARGS,
    '-shortest',
    '-movflags',
    '+faststart',
    input.out,
  ];
}

/** What a part was heard saying, or why it couldn't be heard (#240: never read as a pass). */
export type PartHearing = { heard: string } | { unheard: string };

/**
 * What a rendered part (a local MP4) says, transcribed on ComfyUI by CastcutTranscribe; why not
 * when the node is missing or the hearing fails.
 */
export async function hearPart(
  baseUrl: string,
  file: string,
  /** What the part is made from; null: not said, so it isn't sent. */
  madeFrom: UploadMadeFrom | null
): Promise<PartHearing> {
  const transcriber = await checkComfyNode(baseUrl, [COMFY_TRANSCRIBE_NODE]);
  if (transcriber.state !== 'found') {
    // Unknown (ComfyUI slow or down) is "couldn't be heard" too — never a pass (#294).
    return { unheard: transcribeNodeWhy(transcriber) };
  }
  if (!madeFrom) return { unheard: 'what its part is made from isn’t known' };
  const uploaded = await uploadComfyInputContent({
    baseUrl,
    bytes: new Uint8Array(await fs.readFile(/* turbopackIgnore: true */ file)),
    filename: 'castcut-extend-hear.mp4',
    mimeType: 'video/mp4',
    madeFrom: madeFrom,
  }).catch(() => null);
  if (!uploaded) return { unheard: 'its part couldn’t be sent to ComfyUI' };
  const transcript = await transcribeInComfy(baseUrl, uploaded.name);
  return transcript === null
    ? { unheard: 'Whisper gave nothing usable back' }
    : { heard: transcript };
}

/**
 * The prompt a part's MiniMax-H3 graph sends — its reference node's, else the plain one's ('' for
 * none): the labels, look and clothes sentences a part must not say aloud (#554).
 */
export function h3PromptText(graph: Record<string, unknown>): string {
  const nodes = Object.values(graph) as Array<
    { class_type?: unknown; inputs?: { prompt?: unknown } } | null | undefined
  >;
  const node =
    nodes.find(other => other?.class_type === H3_REF_NODE) ??
    nodes.find(other => other?.class_type === H3_REQUIRED_NODE);
  return typeof node?.inputs?.prompt === 'string' ? node.inputs.prompt : '';
}

/** A part's hearing: heard wrong or not; `unheard` (why) when it couldn't be heard at all. */
export type PartHearingVerdict = { wrong: boolean; unheard?: string };

/**
 * Whether a part was heard saying the wrong thing: a talking part not its `line` (or more), a
 * wordless one any words at all. A part that couldn't be heard is `unheard` (why), never a pass:
 * the job lists it (linesUnheard, #240).
 */
export async function partHeardWrong(
  ffmpeg: string,
  baseUrl: string,
  file: string,
  line: string,
  /** What was heard and the verdict, for the server log (#240). */
  note: (heard: string, wrong: boolean) => void = () => undefined,
  hear: (baseUrl: string, file: string) => Promise<PartHearing> = (url, part) =>
    hearPart(url, part, null),
  /** A sound-only line's level (fileSoundLevel); null when its sound can't be read. */
  readLevel: (ffmpeg: string, file: string) => Promise<SoundLevel | null> = fileSoundLevel,
  /**
   * The voice clips' words sent with the part, its lines one by one (#275), and its own prompt
   * text (#554).
   */
  voice: Pick<LineHearingOptions, 'voiceClipWords' | 'lines' | 'promptText'> = {}
): Promise<PartHearingVerdict> {
  const heardOrWhy = async (): Promise<PartHearing> =>
    hear(baseUrl, file).catch((error: unknown) => {
      const said = error instanceof Error ? error.message.replace(/\s+/g, ' ').trim() : '';
      return {
        unheard: said ? `the hearing failed (${said.slice(0, 120)})` : 'the hearing failed',
      };
    });
  if (line && lineSounds(line)) {
    // Only a sound (owner 2026-12-12, "B"): its level, then Whisper, as hearClip hears it.
    const level = await readLevel(ffmpeg, file).catch(() => null);
    const hearing = await hearSoundLine({ line, level, transcribe: heardOrWhy });
    const levelSaid = hearing.level ? ` (${soundLevelText(hearing.level)})` : '';
    if ('unheard' in hearing) return { wrong: false, unheard: `${hearing.unheard}${levelSaid}` };
    if ('notSaid' in hearing) {
      note(`(nothing — ${soundNotSaidText(hearing.notSaid)})${levelSaid}`, true);
      return { wrong: true };
    }
    note(`${hearing.heard}${levelSaid}`, hearing.wrong);
    return { wrong: hearing.wrong };
  }
  if (line) {
    const hearing = await heardOrWhy();
    if ('unheard' in hearing) return { wrong: false, unheard: hearing.unheard };
    const wrong = lineHeardWrong(hearing.heard, line, voice);
    note(hearing.heard, wrong);
    return { wrong };
  }
  // Loudness first: a quiet part holds no voice, and needs no ComfyUI call.
  const loudest = await loudestDb(ffmpeg, file);
  if (loudest === null) {
    // No sound track holds no voice; one that couldn't be read wasn't checked (#391).
    const read = await probe(ffmpeg, file).catch(() => null);
    return read && !read.audio
      ? { wrong: false }
      : { wrong: false, unheard: 'its sound couldn’t be read' };
  }
  if (!(loudest > WORDLESS_SPEECH_DB)) return { wrong: false };
  const hearing = await heardOrWhy();
  if ('unheard' in hearing) return { wrong: false, unheard: hearing.unheard };
  const wrong = wordlessSpeaks(hearing.heard, loudest);
  note(hearing.heard, wrong);
  return { wrong };
}

/**
 * One line in the server log for each part heard: which part and render, the line it should say,
 * what Whisper heard, and the verdict. A part made again three times looked like a stalled job
 * (#240), and nothing said what was heard.
 */
export function partHearingLogLine(input: {
  part: number;
  parts: number;
  render: number;
  renders: number;
  line: string;
  heard: string;
  wrong: boolean;
}): string {
  const clip = (text: string) => (text.length > 160 ? `${text.slice(0, 157)}…` : text);
  return `[extend] part ${input.part}/${input.parts}, render ${input.render}/${input.renders}: ${
    !input.wrong
      ? 'heard right'
      : input.render < input.renders
        ? 'heard wrong, made again'
        : 'heard wrong, no more tries'
  } — line ${JSON.stringify(clip(input.line))}, heard ${JSON.stringify(clip(input.heard))}`;
}

/** A part where one says a line and the other answers (~6 s, as a conversation's first clip). */
const H3_CONVERSATION_PART_FRAMES = h3GridFrames(6 * 24 + 1);

/** The pitches of a file's voice (voicedPitches); empty when it can't be read. */
async function filePitches(ffmpeg: string, file: string): Promise<number[]> {
  const rate = 16000;
  const pcm = await new Promise<Buffer>(resolve => {
    const child = spawn(
      ffmpeg,
      ['-v', 'error', '-i', file, '-vn', '-ac', '1', '-ar', String(rate), '-f', 's16le', '-'],
      { stdio: ['ignore', 'pipe', 'ignore'] }
    );
    const chunks: Buffer[] = [];
    child.stdout.on('data', chunk => chunks.push(chunk as Buffer));
    child.on('error', () => resolve(Buffer.alloc(0)));
    child.on('close', () => resolve(Buffer.concat(chunks)));
  });
  if (pcm.length < rate / 10) return [];
  return voicedPitches(
    new Int16Array(pcm.buffer, pcm.byteOffset, Math.floor(pcm.length / 2)),
    rate
  );
}

/** A voice clip's pitch (a ComfyUI input, fetched once); 0 when it can't be read. */
async function voiceClipPitch(
  ffmpeg: string,
  baseUrl: string,
  clip: string,
  at: (name: string) => string
): Promise<number> {
  try {
    const params = new URLSearchParams({ filename: clip, type: 'input' });
    const response = await fetch(`${baseUrl}/view?${params.toString()}`);
    if (!response.ok) return 0;
    const file = at(`pitch-${clip.replace(/[^\w.-]/g, '_')}`);
    await fs.writeFile(
      /* turbopackIgnore: true */ file,
      new Uint8Array(await response.arrayBuffer())
    );
    return median(await filePitches(ffmpeg, file));
  } catch {
    return 0;
  }
}

/** How far a wordless part that still speaks after its retries is turned down (dB). */
const WORDLESS_DUCK_DB = -24;

/** ffmpeg's arguments turning a wordless part's sound down to the room; same picture. */
export function wordlessQuietArgs(source: string, out: string): string[] {
  return [
    '-y',
    '-v',
    'error',
    '-i',
    source,
    '-map',
    '0',
    '-c:v',
    'copy',
    '-af',
    `volume=${WORDLESS_DUCK_DB}dB`,
    '-c:a',
    'aac',
    '-b:a',
    PIECE_AUDIO_BITRATE,
    ...CLIP_AUDIO_FORMAT_ARGS,
    '-f',
    'mp4',
    out,
  ];
}

/** Times a part with a hard cut is rendered again, and what a cut is. */
const CUT_RETRIES = 2;
const CUT_RATIO = 7;
const CUT_MIN_CHANGE = 30;

/**
 * Whether a clip cuts to a new shot: one frame-to-frame change (mean brightness difference on a
 * 64 × 64 grey copy) at least CUT_RATIO times the clip's median and CUT_MIN_CHANGE outright.
 * Calibrated on the live clips: cuts to a new shot changed 34–60, a fast hand at most 28.
 */
async function hasHardCut(ffmpeg: string, file: string): Promise<boolean> {
  const raw = await new Promise<Buffer>(resolve => {
    const child = spawn(
      ffmpeg,
      ['-v', 'error', '-i', file, '-vf', 'scale=64:64,format=gray', '-f', 'rawvideo', '-'],
      { stdio: ['ignore', 'pipe', 'ignore'] }
    );
    const chunks: Buffer[] = [];
    child.stdout.on('data', chunk => chunks.push(chunk as Buffer));
    child.on('error', () => resolve(Buffer.alloc(0)));
    child.on('close', () => resolve(Buffer.concat(chunks)));
  });
  const size = 64 * 64;
  const frames = Math.floor(raw.length / size);
  if (frames < 3) return false;
  const changes: number[] = [];
  for (let f = 1; f < frames; f += 1) {
    let sum = 0;
    for (let i = 0; i < size; i += 1)
      sum += Math.abs(raw[f * size + i]! - raw[(f - 1) * size + i]!);
    changes.push(sum / size);
  }
  const sorted = [...changes].sort((a, b) => a - b);
  const median = Math.max(0.5, sorted[Math.floor(sorted.length / 2)]!);
  return changes.some(change => change >= CUT_MIN_CHANGE && change >= median * CUT_RATIO);
}

/** The graph with every noise seed replaced (a part rendered again). */
function reseeded(graph: Record<string, unknown>, seed: number): Record<string, unknown> {
  const copy = JSON.parse(JSON.stringify(graph)) as Record<
    string,
    { class_type?: string; inputs?: Record<string, unknown> }
  >;
  for (const node of Object.values(copy)) {
    if (node?.class_type === 'RandomNoise' && node.inputs) node.inputs.noise_seed = seed % 2 ** 32;
  }
  return copy;
}

/** A file's mean sound level (dBFS), or null without sound or a reading. */
async function meanVolume(ffmpeg: string, file: string): Promise<number | null> {
  return (await volumeLevels(ffmpeg, file))?.mean ?? null;
}

/** A file's mean and peak sound levels (dBFS), or null without sound or a reading. */
async function volumeLevels(
  ffmpeg: string,
  file: string
): Promise<{ mean: number; peak: number } | null> {
  const log = await new Promise<string>(resolve => {
    const child = spawn(ffmpeg, ['-i', file, '-af', 'volumedetect', '-f', 'null', '-'], {
      stdio: ['ignore', 'ignore', 'pipe'],
    });
    let stderr = '';
    child.stderr.on('data', chunk => {
      stderr += String(chunk);
    });
    child.on('error', () => resolve(''));
    child.on('close', () => resolve(stderr));
  });
  const mean = log.match(/mean_volume:\s*(-?[\d.]+) dB/);
  const peak = log.match(/max_volume:\s*(-?[\d.]+) dB/);
  return mean ? { mean: Number(mean[1]), peak: peak ? Number(peak[1]) : 0 } : null;
}

/**
 * How far a part's sound is brought toward the first clip's level (dB), and what is silence: a
 * quiet keyframed part came out near −50 dB against −14.
 */
const LEVEL_GAIN = { min: -6, max: 20 };
const SILENT_DB = -65;

/** Headroom a raised part keeps under full scale (dB): its peak lands at −1 dBFS at most. */
const PEAK_CEILING_DB = -1;

/**
 * `file`'s sound brought to `target` dBFS (within LEVEL_GAIN), in place; silence left alone.
 * Plain gain, no further than its peak allows — a limiter (alimiter) here cost a part's speech
 * 0.14–0.33 of DNSMOS SIG, the main "robotic" step in the chain (live, 2026-10-30).
 */
async function levelPieceAudio(
  ffmpeg: string,
  file: string,
  target: number | null,
  scratch: string
): Promise<void> {
  if (target === null || target < SILENT_DB) return;
  const levels = await volumeLevels(ffmpeg, file);
  if (!levels || levels.mean < SILENT_DB) return;
  const gain = Math.min(
    LEVEL_GAIN.max,
    PEAK_CEILING_DB - levels.peak,
    Math.max(LEVEL_GAIN.min, target - levels.mean)
  );
  if (Math.abs(gain) < 1.5) return;
  await run(ffmpeg, [
    '-y',
    '-v',
    'error',
    '-i',
    file,
    '-af',
    `volume=${gain.toFixed(1)}dB`,
    '-c:v',
    'copy',
    '-c:a',
    'aac',
    '-b:a',
    PIECE_AUDIO_BITRATE,
    scratch,
  ]);
  await fs.rename(/* turbopackIgnore: true */ scratch, /* turbopackIgnore: true */ file);
}

/** How many of an H3 part's last decoded frames are kept lossless, and their preview node. */
const TAIL_FRAMES = 30;
const TAIL_PREVIEW_NODE = 'castcut_tail_preview';

/**
 * The part's last TAIL_FRAMES decoded frames, previewed (PNGs in ComfyUI's temp folder) beside the
 * saved MP4: the next part starts from one of these — the face anchor's pick is in its last
 * second — and not from the MP4 compressed twice over (ComfyUI's save, then the piece), a
 * generation lost at every hop.
 */
function withTailPreview(graph: Record<string, unknown>, frames: number): void {
  const nodes = graph as Record<string, { class_type?: string; inputs?: Record<string, unknown> }>;
  const create = Object.values(nodes).find(node => node?.class_type === 'CreateVideo');
  const images = create?.inputs?.images;
  if (!Array.isArray(images)) return;
  nodes.castcut_tail = {
    class_type: 'ImageFromBatch',
    inputs: { image: images, batch_index: frames - TAIL_FRAMES, length: TAIL_FRAMES },
  };
  nodes[TAIL_PREVIEW_NODE] = {
    class_type: 'PreviewImage',
    inputs: { images: ['castcut_tail', 0] },
  };
}

/**
 * One lossless tail frame as the piece has it — the piece's size, its colour match — written to
 * `out`. False when it cannot be had (the caller takes the piece's frame instead).
 */
async function tailFrame(
  baseUrl: string,
  ffmpeg: string,
  file: ComfyImageRef,
  size: { width: number; height: number },
  match: string | undefined,
  out: string
): Promise<boolean> {
  try {
    const source = `${out}.src.png`;
    await download(baseUrl, file, source);
    await run(ffmpeg, [
      '-y',
      '-v',
      'error',
      '-i',
      source,
      '-vf',
      `scale=${size.width}:${size.height}:flags=lanczos,setsar=1${match ? `,${match}` : ''}`,
      '-frames:v',
      '1',
      out,
    ]);
    return true;
  } catch {
    return false;
  }
}

function firstOutput(entry: ComfyHistoryEntry, node?: string): ComfyImageRef | undefined {
  const outputs = (entry.outputs ?? {}) as Record<string, Record<string, ComfyImageRef[]>>;
  const pick = (out?: Record<string, ComfyImageRef[]>) =>
    [...(out?.images ?? []), ...(out?.videos ?? []), ...(out?.gifs ?? [])].find(
      file => file?.filename
    );
  return node ? pick(outputs[node]) : Object.values(outputs).map(pick).find(Boolean);
}

/**
 * The rendered part's saved video (#478). When `saveNode` is known, read only that node — never
 * fall back to another node (a voice `LoadVideo` preview or temp file would be taken as the part).
 * When `saveNode` is unset (an engine with no save node), keep the any-node lookup.
 */
export function readPartOutput(
  entry: ComfyHistoryEntry,
  saveNode?: string
): ComfyImageRef | undefined {
  return saveNode ? firstOutput(entry, saveNode) : firstOutput(entry);
}

async function download(baseUrl: string, ref: ComfyImageRef, file: string): Promise<void> {
  const view = new URLSearchParams({
    filename: ref.filename,
    subfolder: ref.subfolder ?? '',
    type: ref.type || 'output',
  });
  const response = await fetch(`${baseUrl}/view?${view.toString()}`);
  if (!response.ok) throw new Error(`Could not fetch a segment (HTTP ${response.status}).`);
  await fs.writeFile(/* turbopackIgnore: true */ file, Buffer.from(await response.arrayBuffer()));
}

/**
 * Whether Make longer would keep a voice (the lead's, the first clip's, the partner's when they
 * speak, or the first talking part's for the parts after it) — so a missing H3 reference model is
 * never silent when only the partner has a kept voice (#529).
 */
export function extendVoiceWouldBeKept(input: {
  spokenCount: number;
  voiceClip?: string;
  voiceSample?: string;
  firstSpeaks: boolean;
  partnerVoiceClip?: string;
  partnerSpeaks: boolean;
}): boolean {
  return (
    input.spokenCount > 0 &&
    Boolean(
      input.voiceClip?.trim() ||
      input.voiceSample?.trim() ||
      input.firstSpeaks ||
      input.spokenCount > 1 ||
      (input.partnerSpeaks && input.partnerVoiceClip?.trim())
    )
  );
}

export type ClipExtendInput = {
  clipUrl: string;
  clipPromptId?: string;
  scene: string;
  setting?: string;
  heat?: SpokenLineHeat;
  targetSec?: number;
  /** Make it this many seconds longer instead of up to `targetSec` (Cut's "Make longer"). */
  extendBySec?: number;
  direction?: string;
  /** The player's beats, used as written (more beats than needed make it longer, up to the cap). */
  beats?: string[];
  /** Each part's length in seconds (same order; 0 = the engine's own): shorter is trimmed. */
  partSeconds?: number[];
  /**
   * The Cast's pictures (its look plate, …) with what each shows (M11): H3 parts render on H3's
   * reference model with them, when this ComfyUI has it, and `look` says her appearance.
   */
  references?: Array<{ url: string; shows: string }>;
  look?: string;
  /** The Cast's kept voice clip (ComfyUI input): talking H3 parts speak in it (M11 T16). */
  voiceClip?: string;
  /** What the voice clip says (Whisper, kept with the Cast's voice): H3 is told never to say it. */
  voiceClipWords?: string;
  /**
   * Or, with no clip (a voice from the player's recording), its sample alone (ComfyUI input): its
   * parts get the first clip's form of prompt. They can still say the recording's words (#443).
   */
  voiceSample?: string;
  /** A spoken line per beat (same order; empty = no line). LTX parts only — WAN cannot lip-sync. */
  lines?: string[];
  /** How each line is said (same order). */
  tones?: string[];
  /** Who speaks the lines. */
  lead?: 'woman' | 'man';
  /** Two people (M11 T21): who says each line (same order as lines; '' = the lead). */
  speakers?: Array<'lead' | 'partner' | ''>;
  /** The other person: 'woman' or 'man' (default: not the lead). */
  partner?: 'woman' | 'man';
  /** The partner's kept voice clip (a Cast member's; ComfyUI input) and what it says. */
  partnerVoiceClip?: string;
  partnerVoiceClipWords?: string;
  comfyUrl?: string;
  requestOrigin?: string;
  userId?: string | null;
  llm?: LlmRequestOptions;
};

/** The player's beats, padded with written ones up to `count`. */
async function resolveBeats(
  input: ClipExtendInput,
  count: number,
  shot: ShotInventory = { held: [] }
): Promise<string[]> {
  // In place (M11): a part left empty is written, the ones given keep their place.
  const given = Array.from({ length: count }, (_, k) => input.beats?.[k]?.trim() ?? '');
  const missing = given.flatMap((beat, k) => (beat ? [] : [k]));
  if (!missing.length) return given;
  const written = await writeBeats({
    scene: [input.scene, ...given.filter(Boolean)].join(' Then: '),
    setting: input.setting,
    count: missing.length,
    heat: input.heat ?? 'clean',
    direction: input.direction,
    held: shot.held,
    shows: shot.shows,
    people: shot.people,
    // Dialogue parts (a line each): the speaker stays where they are.
    ...(input.lines?.some(line => line.trim())
      ? { talking: { speaker: input.lead === 'man' ? ('He' as const) : ('She' as const) } }
      : {}),
    llm: input.llm,
  });
  missing.forEach((k, at) => {
    // Written beats are screened: nothing worn appears or goes, nothing handled from empty hands.
    given[k] = screenExtendBeat(
      written[at] ?? '',
      { shows: shot.shows, held: shot.held, direction: input.direction, people: shot.people },
      k
    );
  });
  return given;
}

export type ClipExtendEngine = 'ltx' | 'wan' | 'h3';

/** Which engine renders the parts: the clip's own WAN or H3 graph replayed, else LTX-2.5. */
function partEngine(history: Graph | null): ClipExtendEngine {
  if (history && isWanClipGraph(history)) return 'wan';
  if (history && isH3ClipGraph(history)) return 'h3';
  return 'ltx';
}

/** How many parts the clip needs (the player's beats can ask for more, up to the cap). */
function partCount(
  input: ClipExtendInput,
  clipSec: number,
  engine: ClipExtendEngine,
  wanSegmentSec: number
): { total: number; partSec: number } {
  // WAN parts last as long as the clip did; H3 ones its own shot (~5.2 s); LTX ones 121 frames.
  const segmentSec =
    engine === 'wan' ? wanSegmentSec : engine === 'h3' ? H3_PART_FRAMES / 24 : 121 / 24;
  // WAN and H3 parts start on the previous last frame (dropped); LTX's overlap is blended.
  const overlapSec = (engine === 'ltx' ? LTX25_EXTEND_OVERLAP : 1) / 24;
  const needed = extendSegmentCount({
    currentSec: clipSec,
    targetSec:
      input.extendBySec && input.extendBySec > 0 ? clipSec + input.extendBySec : input.targetSec,
    segmentSec,
    overlapSec,
  });
  const asked = (input.beats ?? []).filter(beat => beat.trim()).length;
  return {
    total: Math.min(CLIP_EXTEND_MAX_SEGMENTS, Math.max(needed, asked)),
    partSec: Math.round((segmentSec - overlapSec) * 10) / 10,
  };
}

/** The parts and the beats for them, nothing rendered ("Write the beats"). */
export async function planClipExtend(input: ClipExtendInput): Promise<{
  total: number;
  beats: string[];
  partSec: number;
  engine: ClipExtendEngine;
  /** The last frame couldn't be looked at: what the parts were made for, and why (#417). */
  shotUnread?: string;
  /** The parts fall back to LTX-2.5: the first clip's graph is missing (#389), said. */
  engineFallback?: string;
  people?: number;
}> {
  const ffmpeg = await resolveFfmpegBinary();
  if (!ffmpeg) throw new Error('ffmpeg is not available on this server.');
  const { fetchFilmShotBytes } = await import('../video/shot-fetch');
  const fetched = await fetchFilmShotBytes({
    url: input.clipUrl,
    requestOrigin: input.requestOrigin,
    userId: input.userId,
  });
  const dir = path.join(/* turbopackIgnore: true */ filmTempOsDir(), `extend-plan-${randomUUID()}`);
  await fs.mkdir(/* turbopackIgnore: true */ dir, { recursive: true });
  try {
    const source = path.join(/* turbopackIgnore: true */ dir, 'clip.bin');
    const at24 = path.join(/* turbopackIgnore: true */ dir, 'at24.mp4');
    await writeClipSource(ffmpeg, fetched.buffer, source);
    const original = await probe(ffmpeg, source);
    const clip = await normalizePiece(ffmpeg, source, at24, {
      width: original.width & ~1,
      height: original.height & ~1,
    });
    const { engine, engineFallback } = await firstClipEngine(
      comfyBaseUrl(input.comfyUrl),
      input.clipPromptId
    );
    const { total, partSec } = partCount(input, clip.frames / 24, engine, clip.frames / 24);
    if (!total) throw new Error('This clip is already that long.');
    const end = path.join(/* turbopackIgnore: true */ dir, 'end.png');
    await grabFrame(ffmpeg, at24, Math.max(0, (clip.frames - 1) / 24), end);
    const { shot, unreadLine } = shotForParts(
      await describeShot(await fs.readFile(/* turbopackIgnore: true */ end), input.llm),
      input
    );
    return {
      total,
      partSec,
      engine,
      ...(unreadLine ? { shotUnread: unreadLine } : {}),
      ...(engineFallback ? { engineFallback } : {}),
      beats: await resolveBeats({ ...input, beats: [] }, total, shot),
      ...(shot.people ? { people: shot.people } : {}),
    };
  } finally {
    await fs
      .rm(/* turbopackIgnore: true */ dir, { recursive: true, force: true })
      .catch(() => undefined);
  }
}

/**
 * A job as the journal keeps it (sqlite/server-jobs.ts): its stored shape, without the live
 * answer's linesHeardWrong and linesUnheard (#240), wordlessParts (#391), shotUnread (#417),
 * engineFallback (#389), voiceFallback (#418) and the restore counts (#373), so no stored job
 * record gains a field.
 */
export function storedExtendJob(
  job: ClipExtendJob
): Omit<
  ClipExtendJob,
  | 'linesHeardWrong'
  | 'linesUnheard'
  | 'wordlessParts'
  | 'partsHardCut'
  | 'shotUnread'
  | 'engineFallback'
  | 'voiceFallback'
  | 'faceDropped'
  | keyof ExtendRestoreReport
> {
  const {
    linesHeardWrong: _heard,
    linesUnheard: _unheard,
    wordlessParts: _wordless,
    partsHardCut: _hardCut,
    shotUnread: _shot,
    engineFallback: _engine,
    voiceFallback: _voice,
    faceDropped: _faceDropped,
    restoreSkipped: _restore,
    restoreSkippedParts: _restoreParts,
    restoreJoins: _restoreJoins,
    ...stored
  } = job;
  return stored;
}

/** The notice a finished job leaves (the page that started it may be closed). */
export function extendJobNotice(job: ClipExtendJob): {
  title: string;
  body?: string;
  tone: 'success' | 'danger';
} {
  if (job.status !== 'completed') {
    return {
      title: 'Making the clip longer didn’t finish',
      ...(job.error ? { body: job.error } : {}),
      tone: 'danger',
    };
  }
  if (job.linesHeardWrong?.length || job.linesUnheard?.length || job.wordlessParts?.length) {
    return {
      // Never said as if it passed (#240): which part still says something else, or couldn't
      // be heard.
      title: 'Your longer clip is ready — check what it says',
      body: [
        extendLinesHeardWrongNote(job.linesHeardWrong, job.linesUnheard, job.wordlessParts),
        extendPartsHardCutNote(job.partsHardCut),
        job.shotUnread?.trim() ?? '',
        job.engineFallback?.trim() ?? '',
        job.faceDropped?.trim() ?? '',
        extendDoneNoticeBody(job),
        extendRestoreSkippedNote(job),
      ]
        .filter(Boolean)
        .join(' '),
      tone: 'danger',
    };
  }
  // The Cast's pictures it was made without (2026-12-09), a last frame that couldn't be looked at
  // (#417) and the engine it fell back to (#389), said here too: the page that started it may be
  // closed. And a start frame left unrestored, with why (#373).
  const body = [
    extendPartsHardCutNote(job.partsHardCut),
    job.shotUnread?.trim() ?? '',
    job.engineFallback?.trim() ?? '',
    job.faceDropped?.trim() ?? '',
    extendDoneNoticeBody(job),
    extendRestoreSkippedNote(job),
  ]
    .filter(Boolean)
    .join(' ');
  return {
    title: job.partsHardCut?.length
      ? 'Your longer clip is ready — check its cuts'
      : 'Your longer clip is ready',
    ...(body ? { body } : {}),
    tone: job.partsHardCut?.length ? 'danger' : 'success',
  };
}

/**
 * Start a job; returns at once. Poll with {@link getClipExtendJob}. The whole job runs as
 * `comfyOwner` (comfyOwnerOfRequest, taken as it starts; else the input's account): the request may
 * be over by the time a file is sent.
 */
export function startClipExtendJob(
  input: ClipExtendInput,
  comfyOwner: string | null = input.userId?.trim() || (isAuthEnabled() ? null : '')
): ClipExtendJob {
  const job: ClipExtendJob = { id: randomUUID(), status: 'running', done: 0, total: 0 };
  const owner = input.userId?.trim() || null;
  const record = () =>
    journalServerJob('extend', { ...storedExtendJob(job), ...(owner ? { owner } : {}) });
  jobs.set(job.id, job);
  owners.set(job.id, owner);
  record();
  // The oldest finished ones go first; a running job is never forgotten.
  for (const [id, held] of jobs) {
    if (jobs.size <= MAX_JOBS) break;
    if (held.status !== 'running') {
      jobs.delete(id);
      owners.delete(id);
    }
  }
  const begin = () => extendClip(input, progress => Object.assign(job, progress));
  void (comfyOwner === null ? begin() : runAsComfyOwner(comfyOwner, begin))
    .then(result => Object.assign(job, { status: 'completed', ...result }))
    .catch(error =>
      Object.assign(job, {
        status: 'error',
        error: error instanceof Error ? error.message : 'The extension failed.',
      })
    )
    .finally(() => {
      record();
      addServerNotice({
        key: `extend:${job.id}`,
        owner: input.userId,
        ...extendJobNotice(job),
      });
    });
  return { ...job };
}

export async function extendClip(
  input: ClipExtendInput,
  onProgress: (progress: Partial<ClipExtendJob>) => void = () => undefined
): Promise<{
  url: string;
  seconds: number;
  faces?: Array<number | null>;
  keyframeMisses?: string[];
  keyframeUnchecked?: string[];
  keyframeUncheckedReason?: LlmFallbackReason;
  referenceDrops?: string[];
  referenceDropsAll?: boolean;
  referenceModelMissing?: boolean;
  voiceFallback?: string;
  linesHeardWrong?: string[];
  partsHardCut?: number[];
  linesUnheard?: string[];
  wordlessParts?: WordlessPartNote[];
  shotUnread?: string;
  engineFallback?: string;
  faceDropped?: string;
  restoreSkipped?: ExtendRestoreSkip;
  restoreSkippedParts?: number;
  restoreJoins?: number;
}> {
  const baseUrl = comfyBaseUrl(input.comfyUrl);
  // The parts' engine first (#389): a history that can't be read fails the job before anything is
  // made; a missing graph falls back to LTX-2.5, said in the job, its notice and What it did.
  const { raw, history, engine, engineFallback } = await firstClipEngine(
    baseUrl,
    input.clipPromptId
  );
  const ffmpeg = await resolveFfmpegBinary();
  if (!ffmpeg) throw new Error('ffmpeg is not available on this server.');
  const { fetchFilmShotBytes } = await import('../video/shot-fetch');
  const fetched = await fetchFilmShotBytes({
    url: input.clipUrl,
    requestOrigin: input.requestOrigin,
    userId: input.userId,
  });
  const dir = path.join(/* turbopackIgnore: true */ filmTempOsDir(), `extend-${randomUUID()}`);
  await fs.mkdir(/* turbopackIgnore: true */ dir, { recursive: true });
  const at = (name: string) => path.join(/* turbopackIgnore: true */ dir, name);
  try {
    await writeClipSource(ffmpeg, fetched.buffer, at('clip.bin'));
    const original = await probe(ffmpeg, at('clip.bin'));
    // Even sides for x264; the clip's own size.
    const size = { width: original.width & ~1, height: original.height & ~1 };
    const first = await normalizePiece(ffmpeg, at('clip.bin'), at('piece0.mp4'), size);
    // The first clip's first frame: the detail parts are sharpened back toward, and the face they
    // keep (each part's colours are matched at its seam instead).
    await grabFrame(ffmpeg, at('piece0.mp4'), 0, at('reference.png'));
    const referenceDetail = await detailTarget(at('reference.png'));
    // A clip on H3's reference model (a kept voice, two people talking) is replayed as the
    // first/last-frame graph it was made from (h3ReplaySource; read above, firstClipEngine).
    const wan = engine === 'wan' ? history : null;
    const h3 = engine === 'h3' ? history : null;
    // H3 parts on the reference model, with the Cast's pictures (M11), when this ComfyUI has it.
    // A picture that couldn't be sent is said (the job, its notice, the Gallery entry), never
    // dropped quietly (2026-12-09); a ComfyUI without the reference model is only noted.
    const gathered =
      h3 && input.references?.length ? await h3ReferencePictures(baseUrl, input) : null;
    const h3Pictures = gathered?.pictures ?? [];
    const h3Look = gathered?.look;
    const { total } = partCount(input, first.frames / 24, engine, first.frames / 24);
    if (!total) throw new Error('This clip is already that long.');
    onProgress({ total, done: 0 });
    // What she holds at the end of the clip, kept in hand by the beats, keyframes and parts.
    await grabFrame(ffmpeg, at('piece0.mp4'), Math.max(0, (first.frames - 1) / 24), at('end0.png'));
    // A frame it couldn't look at is said (#417): one person, or two when the lines name a partner.
    const { shot, unreadLine: shotUnread } = shotForParts(
      await describeShot(await fs.readFile(/* turbopackIgnore: true */ at('end0.png')), input.llm),
      input
    );
    const { held } = shot;
    const beats = await resolveBeats(input, total, shot);
    // Talking H3 parts speak in the first clip's voice (M11 T16): each part on its own invented a
    // new one, the last two "someone else entirely".
    // The first clip's voice only when it speaks a line (its prompt quotes one): a wordless
    // clip's wind and street sound passed for speech and the parts spoke in a 113 Hz rumble (live).
    const firstSpeaks = h3
      ? /\bsays\b[^"]{0,24}"[^"]+"/.test(
          String(
            Object.values(h3).find(node => node?.class_type === 'MiniMaxH3ImageToVideo')?.inputs
              ?.prompt ?? ''
          )
        )
      : false;
    // A first clip where two people talk ((S2) in its dialogue) has both voices in it: the lead's
    // is not cut from it (the loudest stretch may be the partner's).
    const firstConversation = Boolean(
      h3 &&
      raw &&
      /\(S2\)/.test(
        String(
          Object.values(raw).find(node => node?.class_type === H3_REF_NODE)?.inputs?.prompt ?? ''
        )
      )
    );
    // A talking part in a kept voice goes on H3's reference model: without it (a node or a file
    // missing) ComfyUI turned the whole job down with a bare HTTP 400 (#418). Checked first: the
    // parts then speak on the plain model, as a first clip does (#393), and the job says why.
    // Couldn't ask ComfyUI: tried as before.
    const talks = Boolean(h3 && input.lines?.some(line => line?.trim()));
    const voiceGaps = talks
      ? await h3ReferenceModelGaps(baseUrl, { guide: true }).catch(() => null)
      : null;
    const voiceModel = !voiceGaps || (!voiceGaps.nodes.length && !voiceGaps.files.length);
    // Said only when a voice would have been kept: the Cast's, the first clip's own, or the first
    // talking part's for the parts after it. A line made only of sounds goes with none (#302).
    const spoken = (input.lines ?? []).filter(line => line?.trim() && lineSounds(line) === null);
    const voiceKept = extendVoiceWouldBeKept({
      spokenCount: spoken.length,
      voiceClip: input.voiceClip,
      voiceSample: input.voiceSample,
      firstSpeaks,
      partnerVoiceClip: input.partnerVoiceClip,
      partnerSpeaks: Boolean(input.speakers?.includes('partner')),
    });
    const voiceFallback =
      voiceGaps && !voiceModel && voiceKept
        ? extendVoiceFallbackNote(voiceGaps, {
            partner: Boolean(input.speakers?.includes('partner')),
          })
        : '';
    // The voice clips (or the plain sample) given, each read once, and those a part has been sent so far: what is made
    // from such a part follows them too.
    const givenVoices = new Map<string, ToolOutputSource>();
    if (talks && voiceModel) {
      for (const name of [input.voiceClip?.trim(), input.partnerVoiceClip?.trim()])
        if (name && !givenVoices.has(name)) givenVoices.set(name, await givenVoice(baseUrl, name));
    }
    // The plain sample is spoken from only without a voice clip, and not by every line: one that
    // can't be read stops the job only when a part is about to be sent it.
    const sample = input.voiceClip?.trim() ? '' : (input.voiceSample?.trim() ?? '');
    let sampleUnread: unknown = null;
    if (talks && voiceModel && sample && !givenVoices.has(sample)) {
      try {
        givenVoices.set(sample, await givenVoice(baseUrl, sample));
      } catch (error) {
        sampleUnread = error;
      }
    }
    const voicesUsed = new Set<ToolOutputSource>();
    // What anything cut from the clip or its parts so far is made from: the first clip, the
    // pictures the parts were given and the voice clips they spoke in. Each file the job sends to
    // ComfyUI is recorded as made from them before it is sent, under the job's owner.
    const madeOf = (): ToolOutputSource[] => [
      {
        url: input.clipUrl,
        ...(input.clipPromptId ? { entryId: input.clipPromptId } : {}),
        bytes: fetched.buffer,
        readFrom: fetched.readFrom,
      },
      ...(gathered?.sources ?? []),
      ...voicesUsed,
    ];
    const madeFrom = (): UploadMadeFrom => ({ sources: madeOf() });
    // A voice clip cut from the first clip or a part made from it, held while either is. One that
    // can't be recorded isn't kept: the parts go on without it, and the job says so.
    let voiceNotRecorded = false;
    const cutVoice = (clip: string, out: string): Promise<VoiceAnchor | null> =>
      voiceAnchorClip({
        ffmpeg,
        baseUrl,
        clip,
        out,
        userId: input.userId ?? null,
        madeFrom: madeOf(),
      }).catch(error => {
        if (error instanceof VoiceClipNotRecordedError) voiceNotRecorded = true;
        return null;
      });
    let voiceAnchor: VoiceAnchor | null =
      h3 && voiceModel && input.lines?.some(line => line?.trim())
        ? (input.voiceClip?.trim()
            ? {
                clip: input.voiceClip.trim(),
                ...(input.voiceClipWords !== undefined ? { words: input.voiceClipWords } : {}),
              }
            : null) ||
          (firstSpeaks && !firstConversation && !input.voiceSample?.trim()
            ? await cutVoice(at('piece0.mp4'), at('voice.mp4'))
            : null)
        : null;
    // Wordless H3 parts render long (M11 T13): their beats as timed blocks, up to 15 s a part —
    // fewer hops, and each hop is where detail went. With a spoken line, parts stay H3's own
    // length with its own sound.
    // Keyframes first (M11 T14): each part runs between two clean stills, the next edited from
    // the last, so no part starts from a generated frame. Long parts when there is no edit model.
    // CASTCUT_EXTEND_KEYFRAMES=off: chained parts (an operator's switch, and the long-part test).
    // Two people talking (M11 T21): the partner's kept voice, else the first part they speak in
    // sets it for the parts after.
    let partnerAnchor: VoiceAnchor | null = input.partnerVoiceClip?.trim()
      ? {
          clip: input.partnerVoiceClip.trim(),
          ...(input.partnerVoiceClipWords ? { words: input.partnerVoiceClipWords } : {}),
        }
      : null;
    const [leadNoun, partnerNoun] = conversationSpeakers(
      input.lead === 'man' ? 'man' : 'woman',
      input.partner ?? (input.lead === 'man' ? 'woman' : 'man')
    );
    const leadWho = input.lead === 'man' ? ('He' as const) : ('She' as const);
    const partnerWho = /\bman\b/.test(partnerNoun) ? ('He' as const) : ('She' as const);
    // Two people: each part on H3's reference model given both faces, no keyframes (duoFacePictures).
    const duoFaces =
      h3 && (shot.people ?? 1) >= 2
        ? await duoFacePictures(baseUrl, at('reference.png'), madeFrom()).catch(error => {
            // A face check that failed stops the clip; anything else keeps the one-person path.
            if (error instanceof DuoFacesUnfoundError) throw error;
            return null;
          })
        : null;
    // Two people talking (M11 T21): a line and the other person's answer straight after it
    // share one part (pairDuoLines) — half the joins in a back-and-forth.
    let replies: string[] = [];
    if (h3 && duoFaces && input.speakers?.includes('partner')) {
      const paired = pairDuoLines({
        beats,
        lines: input.lines,
        speakers: input.speakers,
        tones: input.tones,
        partSeconds: input.partSeconds,
      });
      if (paired.length < beats.length) {
        beats.splice(0, beats.length, ...paired.map(part => part.beat));
        input = {
          ...input,
          lines: paired.map(part => part.line),
          speakers: paired.map(part => part.speaker),
          tones: paired.map(part => part.tone),
          partSeconds: paired.map(part => part.partSeconds),
        };
        replies = paired.map(part => part.reply ?? '');
        onProgress({ total: paired.length, done: 0 });
      }
    }
    const keyframes =
      h3 && !duoFaces && process.env.CASTCUT_EXTEND_KEYFRAMES !== 'off'
        ? await keyframeEditor(baseUrl, input.llm, madeFrom)
        : null;
    const groups =
      h3 && !keyframes && !input.lines?.some(line => line?.trim())
        ? groupH3Blocks(beats, input.partSeconds)
        : null;
    const renders = groups?.length ?? beats.length;
    if (groups) onProgress({ total: renders, done: 0 });
    let restoreFace: string | undefined;
    if (engine === 'ltx') {
      const reactor = await resolveComfyNode(baseUrl, [LTX25_FACE_RESTORE_NODE]);
      const models = restoreModelOptions(reactor?.info);
      restoreFace =
        models.find(name => /codeformer/i.test(name)) ?? models.find(name => /gfpgan/i.test(name));
    }
    const longSide = Math.min(
      1152,
      Math.max(768, Math.round(Math.max(size.width, size.height) / 64) * 64)
    );
    const pieces = [at('piece0.mp4')];
    const lengths = [first.frames];
    const overlaps: number[] = [];
    // An H3 part's last TAIL_FRAMES decoded frames as ComfyUI previews (lossless), by piece: the
    // next part starts from one of them rather than from the twice-compressed piece.
    let firstLoudness: number | null | undefined;
    const tails: Array<{ files: ComfyImageRef[]; from: number; match?: string } | undefined> = [];
    const seed = renderSeed('extend');
    // The Cast's face as the first clip shows it (M11 T4): each part after the first starts from
    // the frame of the part before that matches it best. Off when the face check can't run.
    let faceReference: string | null = null;
    // The same picture by its input-folder name: two people's keyframes see both faces in it (live:
    // a keyframe drawn from a frame where the partner was turned away gave her the lead's face).
    let facesImage: string | undefined;
    try {
      const uploaded = await uploadComfyInputContent({
        baseUrl,
        bytes: new Uint8Array(await fs.readFile(/* turbopackIgnore: true */ at('reference.png'))),
        filename: 'castcut-extend-face.png',
        mimeType: 'image/png',
        madeFrom: madeFrom(),
      });
      faceReference = `/api/comfyui/view?${new URLSearchParams({ filename: uploaded.name, type: 'input' }).toString()}`;
      facesImage = uploaded.name;
    } catch {
      faceReference = null;
    }
    const faces: Array<number | null> = [];
    const linesHeardWrong: string[] = [];
    // Parts that still had a hard cut after every retry (#532).
    const partsHardCut: number[] = [];
    // Parts that couldn't be heard at all, and why (#240): listed like linesHeardWrong.
    const linesUnheard: string[] = [];
    // Parts with no line that spoke, or couldn't be checked for speech (#391).
    const wordlessParts: WordlessPartNote[] = [];
    // Parts kept from a redo made without the face picture (#443), and whether each says its line.
    const withoutFace: Array<{ part: number; lineRight: boolean }> = [];
    const keyframeMisses: string[] = [];
    // Parts whose keyframe a check couldn't look at: said, never "clean" (2026-12-06).
    const keyframeUnchecked: string[] = [];
    let keyframeUncheckedReason: LlmFallbackReason | undefined;
    // A start frame left unrestored, and why: once per job, the first reason (#373).
    const restore: ExtendRestoreReport = {};
    // Each voice clip's pitch, read once (two people talking: whose voice a part spoke in).
    const voicePitch: Record<string, number> = {};
    for (let k = 0; k < renders; k += 1) {
      const group = groups?.[k];
      // Who says this part's line (two people, M11 T21): the partner, else the lead.
      const partnerSpeaks = Boolean(duoFaces) && input.speakers?.[k] === 'partner';
      // The other person's answer in the same part (pairDuoLines).
      const reply = replies[k] ?? '';
      // A talking part with two people in it.
      const duoTalk = Boolean(h3 && duoFaces && !group && input.lines?.[k]?.trim());
      // The part's frames: its blocks and the start frame it drops (H3's own shot otherwise).
      const partFrames = group
        ? h3GridFrames(Math.round(group.seconds * 24) + 1)
        : reply
          ? H3_CONVERSATION_PART_FRAMES
          : H3_PART_FRAMES;
      // A generated part (never the player's own clip) cut at its best face frame.
      // Two people: not by face match — the Cast's face picked the frames where the partner looked
      // most like her.
      if (k > 0 && faceReference && !keyframes && (shot.people ?? 1) < 2) {
        const anchor = await faceAnchorFrame({
          ffmpeg,
          piece: pieces[k]!,
          frames: lengths[k]!,
          referenceUrl: faceReference,
          baseUrl,
          comfyUrl: input.comfyUrl,
          at,
          tag: String(k),
          madeFrom: madeFrom(),
        }).catch(() => null);
        if (!anchor) {
          faceReference = null;
        } else {
          faces.push(anchor.similarity);
          // Never shorter than what blends into the part before it, plus a second.
          if (anchor.index < lengths[k]! - 1 && anchor.index + 1 > overlaps[k - 1]! + 24) {
            await cutPiece(ffmpeg, pieces[k]!, anchor.index + 1, at(`piece${k}-cut.mp4`));
            pieces[k] = at(`piece${k}-cut.mp4`);
            lengths[k] = anchor.index + 1;
          }
        }
      }
      const previous = pieces[k]!;
      const prevFrames = lengths[k]!;
      // The last frame (start / canvas): from the part's lossless tail when it has it, else from
      // the piece; and, for LTX, the last 17 frames (the guide).
      const tail = tails[k];
      const tailFile = tail?.files[prevFrames - 1 + 1 - tail.from];
      // A keyframed part starts on the keyframe the last one ended on (a clean still).
      if (keyframes && k > 0) await fs.copyFile(at(`keyframe${k}.png`), at(`last${k}.png`));
      const fromTail =
        (keyframes && k > 0) ||
        (tailFile
          ? await tailFrame(baseUrl, ffmpeg, tailFile, size, tail?.match, at(`last${k}.png`))
          : false);
      if (!fromTail)
        await run(ffmpeg, [
          '-y',
          '-v',
          'error',
          '-sseof',
          '-0.25',
          '-i',
          previous,
          '-update',
          '1',
          '-frames:v',
          '1',
          at(`last${k}.png`),
        ]);
      // The start frame as the part before ends — its colours untouched. Matching it to the first
      // frame's colours recoloured whatever the shot had become (a wide of sand vs a close-up of an
      // orange swimsuit), and each seam jumped in colour and saturation.
      const matched = await fs.readFile(/* turbopackIgnore: true */ at(`last${k}.png`));
      // Sharpened back toward the first clip's detail on WAN and H3 (M11 T3): each part starts from
      // the last one's softest frame, and the softening compounds.
      // Restored (SeedVR2) where it can be, else sharpened back toward the first clip's detail.
      // Two people: untouched — H3 carries on whatever texture it is given, and restored or
      // sharpened start frames turned their skin gritty then painted by 30 s (live, v3.4.7);
      // softened ones, waxy. Their parts see the first clip's own look instead (DUO_LOOK_VIDEO).
      const startBytes =
        (wan || h3) && !(keyframes && k > 0) && !duoFaces
          ? await extendStartFrame(baseUrl, matched, referenceDetail, restore, {
              madeFrom: madeFrom(),
            })
          : matched;
      const lastFrame = await uploadComfyInputContent({
        baseUrl,
        bytes: new Uint8Array(startBytes),
        filename: 'castcut-extend-frame.png',
        mimeType: 'image/png',
        madeFrom: madeFrom(),
      });
      const prefix = 'Castcut-extend';
      let prompt: Record<string, unknown>;
      let saveNode: string | undefined;
      // What the voice clips sent with this part say: never to be heard outside its line (#275).
      let partClipWords: Array<string | undefined> = [];
      // The same part without the face picture: its redo after other words than its line (#443).
      let faceFreePrompt: Record<string, unknown> | null = null;
      // The part's own prompt as sent (labels, look, clothes): never heard outside its line (#554).
      let partPromptText = '';
      // The keyframe this part ends on: the start edited a few seconds on, by its beat.
      let endFrame: string | undefined;
      if (keyframes) {
        const drawn = await keyframes.edit(
          await fs.readFile(/* turbopackIgnore: true */ at(`last${k}.png`)),
          beats[k]!,
          input.lead === 'man' ? 'man' : 'woman',
          seed + k * 13,
          input.setting,
          held,
          shot.people,
          facesImage
        );
        const png = drawn.png;
        // Every draft failed and the least-bad one is used (M12 T3): said on the clip. Numbered as
        // the page numbers the parts (the first new part is part 1, as the hearing notes, #392).
        const notes = keyframeNoteLines(k, drawn);
        if (notes.miss) keyframeMisses.push(notes.miss);
        if (notes.unchecked) {
          keyframeUnchecked.push(notes.unchecked);
          keyframeUncheckedReason ??= drawn.uncheckedReason;
        }
        // The part runs the beat its keyframe was drawn with (a safe one when every draft failed).
        beats[k] = drawn.beat;
        await fs.writeFile(/* turbopackIgnore: true */ at(`keyframe${k + 1}.png`), png);
        endFrame = (
          await uploadComfyInputContent({
            baseUrl,
            bytes: new Uint8Array(png),
            filename: 'castcut-extend-keyframe.png',
            mimeType: 'image/png',
            madeFrom: madeFrom(),
          })
        ).name;
      }
      if (h3) {
        const clipPrompt = Object.values(h3).find(
          node => node?.class_type === 'MiniMaxH3ImageToVideo'
        )?.inputs?.prompt;
        const patched = patchH3ReplayGraph(h3, {
          lastFrame: lastFrame.name,
          // The clip's prompt with this part's beat as its action (M11 T1): the first clip's action
          // stays in the first clip.
          prompt: h3PartPrompt(
            typeof clipPrompt === 'string'
              ? (withPartAction(clipPrompt, group ? 'as timed above' : beats[k]!) ?? clipPrompt)
              : '',
            {
              beat: group ? '' : beats[k]!,
              place: input.setting,
              line: group ? undefined : input.lines?.[k],
              wordless: Boolean(
                !group && !input.lines?.[k]?.trim() && input.lines?.some(line => line?.trim())
              ),
              speaker: partnerSpeaks ? partnerWho : leadWho,
              ...(reply ? { reply, replier: partnerSpeaks ? leadWho : partnerWho } : {}),
              held,
              people: shot.people,
              ...(group ? { blocks: group.blocks } : {}),
            }
          ),
          seed: seed + k * 7,
          prefix,
          ...(group ? { frames: partFrames, silent: true } : reply ? { frames: partFrames } : {}),
          ...(endFrame ? { endFrame } : {}),
        });
        if (!patched) throw new Error('Could not replay this clip’s MiniMax-H3 graph.');
        const voiceAudio = voiceAnchor || !voiceModel ? undefined : input.voiceSample?.trim();
        const speaks = Boolean((voiceAnchor || voiceAudio) && !group && input.lines?.[k]?.trim());
        // Two people talking (M11 T21): both voices on the part, the line said by its speaker and
        // the other listening — one voice alone made both speak in it.
        const leadSpeaker = {
          noun: leadNoun,
          who: leadWho,
          ...(voiceAnchor ? { voiceClip: voiceAnchor.clip, clipWords: voiceAnchor.words } : {}),
        };
        const partnerSpeaker = {
          noun: partnerNoun,
          who: partnerWho,
          ...(partnerAnchor
            ? { voiceClip: partnerAnchor.clip, clipWords: partnerAnchor.words }
            : {}),
        };
        const twoVoices =
          duoTalk && (voiceAnchor || partnerAnchor)
            ? reply
              ? // A line and its answer: as a conversation's first clip, (S1) the one who starts.
                withH3Conversation(patched.graph, {
                  first: partnerSpeaks ? partnerSpeaker : leadSpeaker,
                  second: partnerSpeaks ? leadSpeaker : partnerSpeaker,
                  pictures: duoFaces?.pictures,
                  look: duoFaces?.look,
                })
              : withH3PartSpeaker(patched.graph, {
                  first: leadSpeaker,
                  second: partnerSpeaker,
                  speaking: partnerSpeaks ? 'second' : 'first',
                  pictures: duoFaces?.pictures,
                  look: duoFaces?.look,
                })
            : null;
        const oneVoice = (pictures: ReadonlyArray<{ image: string; shows: string }>) =>
          withH3PartVoiceLine(
            patched.graph,
            // A line made only of sounds goes with no voice clip or sample (#302). A sample
            // alone (the player's own recording) gets the first clip's form of prompt (#443).
            h3PartVoiceAnchor(
              input.lines?.[k],
              voiceAnchor
                ? { voiceClip: voiceAnchor.clip, clipWords: voiceAnchor.words }
                : { voiceAudio },
              {
                pictures,
                // The start frame is pinned here, not sent as <Picture 1>: her pictures start at 1.
                look: duoFaces?.look ?? h3LookWithoutStartFrame(h3Look),
                who: input.lead === 'man' ? 'He' : 'She',
              }
            )
          );
        const anchored = twoVoices
          ? twoVoices
          : speaks && !duoTalk
            ? oneVoice(duoFaces?.pictures ?? h3Pictures)
            : null;
        // One person speaking in a kept voice with the Cast's face picture: a redo after other
        // words than the line goes without it (#443; owner chose it 2026-12-20): with the face
        // picture, the recording's words were often said with the line; the redo without it said
        // only the line in every part of the final test. Two people, and a Cast with only a face
        // picture, keep theirs.
        const faceless =
          anchored && !twoVoices && !duoFaces ? h3PicturesWithoutFace(h3Pictures) : null;
        faceFreePrompt = faceless ? oneVoice(faceless) : null;
        // The reference model has no end frame of its own: without a voice to keep, keyframed
        // parts keep the first/last-frame one (a talking part pins its frames with guides).
        // A talking part with no voice to keep (the plain model): its line timed all the same.
        const timed = (graph: typeof patched.graph) =>
          !group && input.lines?.[k]?.trim()
            ? withH3Dialogue(graph, partnerSpeaks ? partnerWho : leadWho)
            : graph;
        // Two people: the moment before the part and the first clip's opening as videos, beside
        // their faces (a talking part's <Video 1> is its voice: none there).
        const videos =
          duoFaces && !anchored && !endFrame
            ? await duoReferenceVideos(
                ffmpeg,
                baseUrl,
                previous,
                at('piece0.mp4'),
                at,
                k,
                madeFrom()
              )
            : undefined;
        prompt = anchored
          ? anchored
          : (duoFaces?.pictures ?? h3Pictures).length && !endFrame
            ? timed(
                withH3References(patched.graph, {
                  pictures: [
                    {
                      image: lastFrame.name,
                      shows:
                        'the first frame: the shot as it is now, which the video starts from exactly',
                    },
                    ...(duoFaces?.pictures ?? h3Pictures),
                  ],
                  look: duoFaces?.look ?? h3Look,
                  ...(videos ? { videos } : {}),
                }) ?? patched.graph
              )
            : timed(patched.graph);
        saveNode = patched.saveNode;
        partClipWords = twoVoices
          ? [leadSpeaker.clipWords, partnerSpeaker.clipWords]
          : anchored && voiceAnchor
            ? [voiceAnchor.words]
            : [];
        partPromptText = h3PromptText(prompt);
        if (!endFrame) {
          withTailPreview(prompt, partFrames);
          if (faceFreePrompt) withTailPreview(faceFreePrompt, partFrames);
        }
      } else if (wan) {
        const patched = patchWanReplayGraph(wan, {
          lastFrame: lastFrame.name,
          // The clip's own prompt follows; WAN pushed in a little every hop without this.
          beat: `${beats[k]!} The camera stays still; the framing stays exactly as in the first frame.`,
          seed: seed + k * 7,
          prefix,
        });
        if (!patched) throw new Error('Could not replay this clip’s WAN graph.');
        prompt = patched.graph;
        saveNode = patched.saveNode;
      } else {
        await run(ffmpeg, [
          '-y',
          '-v',
          'error',
          '-i',
          previous,
          '-vf',
          `select='gte(n\\,${prevFrames - LTX25_EXTEND_OVERLAP})',setpts=N/${LTX25_FPS}/TB`,
          '-fps_mode',
          'passthrough',
          '-an',
          '-c:v',
          'libx264',
          '-crf',
          '12',
          '-pix_fmt',
          'yuv420p',
          at(`tail${k}.mp4`),
        ]);
        const tail = await uploadComfyInputContent({
          baseUrl,
          bytes: new Uint8Array(await fs.readFile(/* turbopackIgnore: true */ at(`tail${k}.mp4`))),
          filename: 'castcut-extend-tail.mp4',
          mimeType: 'video/mp4',
          madeFrom: madeFrom(),
        });
        prompt = buildLtx25ExtendGraph({
          lastFrame: lastFrame.name,
          tailVideo: tail.name,
          prompt: extendSegmentPrompt(beats[k]!, input.setting, {
            line: input.lines?.[k],
            speaker: input.lead === 'man' ? 'He' : 'She',
            tone: normalizeSpokenLineTone(input.tones?.[k]),
          }),
          speaks: Boolean(input.lines?.[k]?.trim()),
          seed: seed + k * 7,
          prefix,
          longSide,
          restoreFace,
        });
        saveNode = LTX25_EXTEND_SAVE_NODE;
      }
      const sent = JSON.stringify([prompt, faceFreePrompt]);
      if (sampleUnread && sent.includes(JSON.stringify(sample))) throw sampleUnread;
      for (const [name, voice] of givenVoices) {
        if (sent.includes(JSON.stringify(name))) voicesUsed.add(voice);
      }
      let tailFiles: ComfyImageRef[] | undefined;
      // A rendered part and its last frames, recorded as soon as the job has them: the job's own
      // record leaves out a sound it loaded (graphJobSources), such as the plain voice sample.
      let partJob = '';
      const linkPart = (part: ComfyImageRef, tails: readonly ComfyImageRef[] = []) =>
        linkToolJobOutput(input.userId, partJob, madeOf(), [part, ...tails]);
      const rendered = await runComfyUtilityGraph<ComfyImageRef>({
        onQueued: id => (partJob = id),
        baseUrl,
        label: 'clip-extend',
        // A part waits its turn: six of them must not hold up renders already queued. The timeout
        // covers the wait behind them.
        priority: 'queue',
        timeoutMs: 45 * 60_000,
        prompt,
        read: entry => {
          tailFiles = (
            entry.outputs?.[TAIL_PREVIEW_NODE] as { images?: ComfyImageRef[] } | undefined
          )?.images;
          return readPartOutput(entry, saveNode);
        },
      });
      if (!rendered.result)
        throw new Error(
          saveNode
            ? "the part's video wasn't saved"
            : 'A segment finished without a clip — check the ComfyUI log.'
        );
      linkPart(rendered.result, tailFiles);
      await download(baseUrl, rendered.result, at(`seg${k}.bin`));
      // H3 can cut to a new shot mid-part (a wide of the sea between two close keyframes, live), or
      // say more than its line (about 1 in 10 voice-anchored parts, M11 T19 — heard by Castcut's
      // transcribe node when ComfyUI has it): rendered again on another seed, up to CUT_RETRIES.
      const partLine =
        h3 && !group ? [input.lines?.[k]?.trim() ?? '', reply].filter(Boolean).join(' ') : '';
      // A wordless part of a talking clip: H3's plain model made up garbled speech in 2 of 3 live
      // ("Nobody speaks" in the prompt notwithstanding) — heard like a talking part.
      const wordlessPart = Boolean(
        h3 && !group && !partLine && input.lines?.some(line => line?.trim())
      );
      // Two people talking (M11 T21): said in the other person's voice — re-rendered like a wrong
      // line (live: a part of his opened with her voice clip's words in her voice).
      // (A line and its answer hold both voices: not checked by pitch.)
      const speakerClip =
        duoTalk && !reply ? (partnerSpeaks ? partnerAnchor : voiceAnchor)?.clip : undefined;
      const otherClip =
        duoTalk && !reply ? (partnerSpeaks ? voiceAnchor : partnerAnchor)?.clip : undefined;
      const speakerHz = speakerClip
        ? (voicePitch[speakerClip] ??= await voiceClipPitch(ffmpeg, baseUrl, speakerClip, at))
        : 0;
      const otherHz = otherClip
        ? (voicePitch[otherClip] ??= await voiceClipPitch(ffmpeg, baseUrl, otherClip, at))
        : 0;
      // Every render of the part, each with its own file, last frames and hearing: the best one is
      // kept, not the last (bestPartTry), and what follows reads that one's only.
      const partLines = [input.lines?.[k]?.trim() ?? '', reply].filter(Boolean);
      // (`heard` is what the log line and the player's note say: a sound line's has its level.)
      const tries: Array<
        PartTry & {
          file: string;
          tails?: ComfyImageRef[];
          heard: string;
          wordsWrong: boolean;
          withoutFace?: boolean;
        }
      > = [];
      let file = at(`seg${k}.bin`);
      // This render was made without the face picture (#443): never the first one.
      let renderWithoutFace = false;
      for (let render = 1; h3 && render <= CUT_RETRIES + 1; render += 1) {
        const cut = await hasHardCut(ffmpeg, file);
        let heard = '';
        let words: string | undefined;
        const hearing =
          !cut && (partLine || wordlessPart)
            ? await partHeardWrong(
                ffmpeg,
                baseUrl,
                file,
                partLine,
                (said, isWrong) => {
                  heard = said;
                  console.info(
                    partHearingLogLine({
                      part: k + 1,
                      parts: renders,
                      render,
                      renders: CUT_RETRIES + 1,
                      line: partLine,
                      heard: said,
                      wrong: isWrong,
                    })
                  );
                },
                async (url, clip) => {
                  const result = await hearPart(url, clip, madeFrom());
                  if ('heard' in result) words = result.heard;
                  return result;
                },
                undefined,
                { voiceClipWords: partClipWords, lines: partLines, promptText: partPromptText }
              ).catch((): PartHearingVerdict => ({ wrong: false, unheard: 'the hearing failed' }))
            : null;
        if (hearing?.unheard) {
          console.info(
            `[extend] part ${k + 1}/${renders}, render ${render}/${CUT_RETRIES + 1}: couldn’t be heard (${hearing.unheard}) — line ${JSON.stringify(partLine.slice(0, 160))}`
          );
        }
        // Its words and its voice, apart: a part wrong only for the voice is said as that.
        const wordsWrong = Boolean(!cut && hearing?.wrong);
        const otherVoice =
          !cut &&
          Boolean(partLine || wordlessPart) &&
          speakerHz > 0 &&
          otherHz > 0 &&
          spokeInOtherVoice(await filePitches(ffmpeg, file).catch(() => []), speakerHz, otherHz);
        const wrong = wordsWrong || otherVoice;
        tries.push({
          file,
          tails: tailFiles,
          cut,
          wrong,
          wordsWrong,
          otherVoice,
          heard,
          words,
          unheard: hearing?.unheard,
          ...(renderWithoutFace ? { withoutFace: true } : {}),
        });
        if ((!cut && !wrong) || render > CUT_RETRIES) break;
        // Other words than its line (not a cut, not only the other voice): made again without the
        // face picture, and so is every try after it (#443).
        if (wordsWrong && faceFreePrompt) renderWithoutFace = true;
        let againTails: ComfyImageRef[] | undefined;
        const again = await runComfyUtilityGraph<ComfyImageRef>({
          onQueued: id => (partJob = id),
          baseUrl,
          label: 'clip-extend',
          priority: 'queue',
          timeoutMs: 45 * 60_000,
          prompt: reseeded(
            renderWithoutFace && faceFreePrompt ? faceFreePrompt : prompt,
            seed + k * 7 + render * 1009
          ),
          read: entry => {
            againTails = (
              entry.outputs?.[TAIL_PREVIEW_NODE] as { images?: ComfyImageRef[] } | undefined
            )?.images;
            return readPartOutput(entry, saveNode);
          },
        });
        // Finished without a file: the best of the tries so far.
        if (!again.result) break;
        linkPart(again.result, againTails);
        file = at(`seg${k}-${render + 1}.bin`);
        await download(baseUrl, again.result, file);
        tailFiles = againTails;
      }
      const best = tries.length ? bestPartTry(tries, partLines) : 0;
      const keptTry = tries[best];
      // Still saying something other than its line: not a voice to keep.
      const lineWrong = Boolean(keptTry?.wrong);
      if (keptTry) {
        tailFiles = keptTry.tails;
        if (best > 0) await fs.rename(keptTry.file, at(`seg${k}.bin`));
        if (tries.length > 1) {
          console.info(
            `[extend] part ${k + 1}/${renders}: kept render ${best + 1} of ${tries.length}${
              keptTry.withoutFace ? ' (made without the face picture)' : ''
            }`
          );
        }
        if (keptTry.withoutFace) {
          withoutFace.push({ part: extendPartNumber(k), lineRight: !keptTry.wordsWrong });
        }
        // Kept, but never as if it passed (#240): a talking part that never said its line, with
        // what was heard; one said in the other person's voice (its words may be right); and any
        // part that couldn't be heard or had nothing to hear.
        if (keptTry.wordsWrong && partLine && keptTry.heard) {
          linesHeardWrong.push(`part ${extendPartNumber(k)}: “${keptTry.heard.slice(0, 120)}”`);
        } else if (keptTry.otherVoice && partLine) {
          linesHeardWrong.push(`part ${extendPartNumber(k)}: ${EXTEND_OTHER_VOICE}`);
        }
        const unheard =
          keptTry.unheard ||
          (keptTry.wordsWrong && partLine && !keptTry.heard
            ? 'Whisper gave nothing usable back'
            : '');
        if (keptTry.cut) {
          partsHardCut.push(extendPartNumber(k));
        }
        if (wordlessPart) {
          // One that spoke is said below, with whether turning it down worked. A cut one was never
          // listened to.
          const why = unheard || (keptTry.cut ? 'it still has a hard cut' : '');
          if (!lineWrong && why) {
            wordlessParts.push({ part: extendPartNumber(k), state: 'unchecked', why });
          }
        } else if (unheard) {
          linesUnheard.push(`part ${extendPartNumber(k)}: couldn’t be heard — ${unheard}`);
        }
      }
      // A wordless part still speaking after its retries: turned down to the room, so it says
      // nothing you can hear instead of garble (its sounds go down with it).
      if (wordlessPart && lineWrong) {
        const lowered = await run(
          ffmpeg,
          wordlessQuietArgs(at(`seg${k}.bin`), at(`seg${k}-quiet.bin`))
        )
          .then(() => fs.rename(at(`seg${k}-quiet.bin`), at(`seg${k}.bin`)))
          .then(() => true)
          .catch((error: unknown) => {
            console.warn(`[extend] part ${k + 1}/${renders}: turning it down failed`, error);
            return false;
          });
        if (lowered) {
          console.info(`[extend] part ${k + 1}/${renders}: no line but it spoke, turned down`);
        }
        const said = keptTry?.wordsWrong ? keptTry.heard.trim().slice(0, 120) : '';
        wordlessParts.push({
          part: extendPartNumber(k),
          state: lowered ? 'lowered' : 'loud',
          ...(said ? { heard: said } : {}),
        });
      }
      // The segment's colours matched at the seam: its first frame shows what the frame it started
      // from shows (WAN / H3: that frame; LTX: the tail's first frame), so the difference is only
      // the engine's colour shift — taken out of the whole part, and the seam stays the same colour.
      const seamFrame = engine === 'ltx' ? at(`tailfirst${k}.png`) : at(`last${k}.png`);
      if (engine === 'ltx')
        await grabFrame(ffmpeg, at(`tail${k}.mp4`), 0, seamFrame).catch(() => undefined);
      const segMatch = await grabFrame(ffmpeg, at(`seg${k}.bin`), 0, at(`first${k}.png`))
        .then(async () =>
          colorMatchFilter(
            colorMatchGains(await frameStats(seamFrame), await frameStats(at(`first${k}.png`)))
          )
        )
        .catch(() => undefined);
      // A WAN or H3 segment starts on the previous last frame: drop it; LTX keeps its overlap to
      // blend.
      const fromLastFrame = engine !== 'ltx';
      const overlap = fromLastFrame ? WAN_EXTEND_BLEND_FRAMES : LTX25_EXTEND_OVERLAP;
      // A part asked to be shorter (M11 T2) keeps its first seconds plus what blends into the
      // part before; the next part starts from its new last frame.
      const asked = group ? group.seconds : input.partSeconds?.[k];
      const piece = await normalizePiece(
        ffmpeg,
        at(`seg${k}.bin`),
        at(`piece${k + 1}.mp4`),
        size,
        fromLastFrame ? 1 : 0,
        segMatch,
        asked && asked > 0 ? Math.round(asked * 24) + overlap : undefined
      );
      // Its sound at the first clip's level: H3 writes each part's sound on its own, and a part
      // came out 25 dB quieter than the one before (live, keyframed parts).
      // A wordless part turned down for its garble stays down.
      if (h3 && !group && first.audio && !(wordlessPart && lineWrong)) {
        firstLoudness ??= await meanVolume(ffmpeg, at('piece0.mp4'));
        await levelPieceAudio(
          ffmpeg,
          at(`piece${k + 1}.mp4`),
          firstLoudness,
          at(`piece${k + 1}-l.mp4`)
        );
      }
      // No voice to keep yet (a wordless first clip, no kept Cast voice): the first part that
      // speaks sets it for the parts after it.
      if (
        h3 &&
        voiceModel &&
        !voiceAnchor &&
        !partnerSpeaks &&
        !reply &&
        !lineWrong &&
        !input.voiceSample?.trim() &&
        !group &&
        input.lines?.[k]?.trim()
      ) {
        voiceAnchor = await cutVoice(at(`piece${k + 1}.mp4`), at(`voice${k + 1}.mp4`));
      }
      // The partner's, likewise, from the first part they speak in.
      if (
        h3 &&
        voiceModel &&
        !partnerAnchor &&
        partnerSpeaks &&
        !reply &&
        !lineWrong &&
        !group &&
        input.lines?.[k]?.trim()
      ) {
        partnerAnchor = await cutVoice(at(`piece${k + 1}.mp4`), at(`partner-voice${k + 1}.mp4`));
      }
      pieces.push(at(`piece${k + 1}.mp4`));
      // Piece frame i is the segment's frame i + 1 (its first is dropped).
      tails[k + 1] =
        h3 && fromLastFrame && tailFiles?.length === TAIL_FRAMES
          ? { files: tailFiles, from: partFrames - TAIL_FRAMES, match: segMatch }
          : undefined;
      lengths.push(piece.frames);
      overlaps.push(overlap);
      onProgress({ done: k + 1 });
    }
    const filter = extendStitchFilter(lengths, overlaps);
    const last = lengths.length - 1;
    await run(ffmpeg, [
      '-y',
      ...pieces.flatMap(piece => ['-i', piece]),
      '-filter_complex',
      filter,
      '-map',
      `[v${last}]`,
      '-map',
      `[a${last}]`,
      '-c:v',
      'libx264',
      '-crf',
      '18',
      '-pix_fmt',
      'yuv420p',
      '-c:a',
      'aac',
      '-b:a',
      PIECE_AUDIO_BITRATE,
      '-movflags',
      '+faststart',
      at('extended.mp4'),
    ]);
    // Long parts render silent: the place's sound written for the whole clip (LTX-2.5, as Add
    // sound does), crossfaded in from the first clip's own sound where the parts begin.
    const final = groups
      ? await soundLongParts(ffmpeg, {
          clip: at('extended.mp4'),
          firstSec: lengths[0]! / 24,
          hadSound: first.audio,
          out: at('sounded.mp4'),
          scene: input.scene,
          place: input.setting,
          heat: input.heat,
          lead: input.lead,
          comfyUrl: input.comfyUrl,
          userId: input.userId,
          madeFrom: madeOf(),
        })
      : at('extended.mp4');
    const done = await probe(ffmpeg, final);
    const kept = await keepExtendedClip({
      baseUrl,
      userId: input.userId,
      bytes: new Uint8Array(await fs.readFile(/* turbopackIgnore: true */ final)),
      clip: { url: input.clipUrl, bytes: fetched.buffer, readFrom: fetched.readFrom },
      gathered,
      voices: [...voicesUsed],
    });
    return {
      url: `/api/comfyui/view?${new URLSearchParams({ filename: kept.name, type: 'input' }).toString()}`,
      seconds: Math.round((done.frames / 24) * 10) / 10,
      ...(faces.length ? { faces } : {}),
      ...(gathered ? extendReferenceReport(gathered) : {}),
      ...(gathered?.modelMissing ? { referenceModelMissing: true } : {}),
      ...(voiceFallback || voiceNotRecorded
        ? {
            voiceFallback:
              voiceFallback || `Parts were made without a kept voice: ${VOICE_CLIP_NOT_RECORDED}.`,
          }
        : {}),
      ...(keyframeMisses.length ? { keyframeMisses } : {}),
      ...(linesHeardWrong.length ? { linesHeardWrong } : {}),
      ...(partsHardCut.length ? { partsHardCut } : {}),
      ...(linesUnheard.length ? { linesUnheard } : {}),
      ...(wordlessParts.length ? { wordlessParts } : {}),
      ...(shotUnread ? { shotUnread } : {}),
      ...(engineFallback ? { engineFallback } : {}),
      ...(withoutFace.length ? { faceDropped: extendWithoutFaceNote(withoutFace) } : {}),
      ...(keyframeUnchecked.length
        ? {
            keyframeUnchecked,
            ...(keyframeUncheckedReason ? { keyframeUncheckedReason } : {}),
          }
        : {}),
      ...(restore.restoreSkipped
        ? {
            restoreSkipped: restore.restoreSkipped,
            restoreSkippedParts: restore.restoreSkippedParts,
            restoreJoins: restore.restoreJoins,
          }
        : {}),
    };
  } finally {
    await fs
      .rm(/* turbopackIgnore: true */ dir, { recursive: true, force: true })
      .catch(() => undefined);
  }
}

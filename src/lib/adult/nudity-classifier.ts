/**
 * The picture check (2026-12-07, the user): a second trigger for the adult check that reads the
 * picture itself, not its words. A small local nudity classifier (not the LLM) — Falconsai's
 * ViT-base 224 (onnx-community/nsfw_image_detection-ONNX, labels normal / nsfw, q8, ~84 MB) — is
 * run on every still and on frames sampled across every clip that has no adult source. A score
 * at or over NUDITY_THRESHOLD flags the take: it gets the adult mark and the full gate, whatever
 * its prompt said. If the classifier can't run (no model and no network, a file it can't decode,
 * a timeout) the take is treated as needing the gate.
 *
 * What it is and is not: a second trigger that catches most unexpected results — not a
 * guarantee. Measured 2026-12-06 on 160 labelled pictures from a real gallery (47 nude, 34
 * revealing but clothed, 79 neither; 26 of them clips) at 0.1: stills 0 of 34 nude missed, 6 of
 * 73 neither flagged, 20 of 27 revealing flagged; clips with 4 or more spread frames 0 of 13
 * nude missed (1 of 13 missed with 2 frames); non-nude clips flagged 7 of 13. ~56 ms a still and
 * ~29 ms a clip frame on CPU while ComfyUI rendered.
 *
 * Pure — shared by client and server (nudity-classifier-server.ts runs the model).
 */

import type { AdultPictureFlag } from './adult-check-needed';

// The model's folders, where it is fetched from and the sha256 of every file it reads
// (nudity-model-pins.ts).
export {
  NUDITY_MODEL_DOWNLOAD_MB,
  NUDITY_MODEL_FILE,
  NUDITY_MODEL_ID,
  NUDITY_MODEL_PINS,
  NUDITY_MODEL_RELEASE_URL,
} from './nudity-model-pins';

/** The input size the model was trained at. */
export const NUDITY_INPUT_SIZE = 224;

/** An nsfw score at or over this flags the picture (the user's choice, 2026-12-06). */
export const NUDITY_THRESHOLD = 0.1;

/** Frames read per second of clip. */
export const CLIP_FRAMES_PER_SECOND = 1;
/** Never fewer frames than this, however short the clip. */
export const CLIP_MIN_FRAMES = 8;
/** Never more (a long film is made of takes that were each read). */
export const CLIP_MAX_FRAMES = 120;
/** The last frame is read this far before the end (a seek to the very end finds nothing). */
export const CLIP_LAST_FRAME_LEAD_SEC = 0.15;
/** How many of a flagged clip's highest-scoring frames the adult gate looks at. */
export const CLIP_GATE_FRAMES = 2;

/** One sampled frame's score. `at` is seconds into the clip. */
export type NudityFrameScore = { at: number; score: number };

/**
 * Was this build made for the e2e harness (NEXT_PUBLIC_PLAYWRIGHT=1 at `next build`)? Written as
 * the literal `process.env.NEXT_PUBLIC_PLAYWRIGHT` so Next.js inlines it at build time, on the
 * server as in the page: a release build answers false whatever its runtime environment says.
 */
export function isPlaywrightBuild(): boolean {
  return process.env.NEXT_PUBLIC_PLAYWRIGHT === '1';
}

/**
 * The e2e harness's switch (playwright.config.ts): takes are read by their words only, as before
 * 2026-12-07 — its stand-in pictures say nothing and it has no LLM to send them to. Honoured only
 * in a Playwright build (isPlaywrightBuild); anywhere else it is refused and the check stays on.
 */
export const PICTURE_CHECK_E2E_WORDS_ONLY_ENV = 'CASTCUT_E2E_PICTURE_CHECK_WORDS_ONLY';

type Env = Record<string, string | undefined>;
const processEnv = (): Env => (typeof process !== 'undefined' ? process.env : {});

/** Is the e2e words-only switch set (whether or not this build honours it)? */
export function pictureCheckE2eSwitchSet(env: Env = processEnv()): boolean {
  return (env[PICTURE_CHECK_E2E_WORDS_ONLY_ENV] ?? '').trim() === '1';
}

/**
 * Takes read by their words only — the e2e harness's switch, in a Playwright build. Never true in
 * any other build: no production setting turns the picture check off.
 */
export function pictureCheckWordsOnly(
  env: Env = processEnv(),
  playwrightBuild: boolean = isPlaywrightBuild()
): boolean {
  return playwrightBuild && pictureCheckE2eSwitchSet(env);
}

/**
 * CASTCUT_NUDITY_CLASSIFIER=off: the classifier's model is never fetched or run. That does not
 * let anything through — no read is 'unknown', so every take goes to the full adult check (the
 * vision model's look), as a take whose picture couldn't be read does (fail closed, 2026-12-08).
 */
export function nudityModelSwitchedOff(env: Env = processEnv()): boolean {
  return (env.CASTCUT_NUDITY_CLASSIFIER ?? '').trim().toLowerCase() === 'off';
}

/** Why a take was read 'unknown' with the classifier switched off. */
export const PICTURE_CHECK_OFF_WHY = 'the picture check is switched off on this server';

/**
 * Does the picture check apply — is every take held until it is read (a clean read lets it go,
 * anything else sends it to the adult check)? Yes, except under the e2e harness's words-only
 * switch (pictureCheckWordsOnly). With the model switched off (nudityModelSwitchedOff) it still
 * applies: every read is then 'unknown'. Read on the server.
 */
export function nudityClassifierEnabled(
  env: Env = processEnv(),
  playwrightBuild: boolean = isPlaywrightBuild()
): boolean {
  return !pictureCheckWordsOnly(env, playwrightBuild);
}

/** What the picture check read. */
export type NudityRead = {
  flag: AdultPictureFlag;
  /** The highest nsfw score (a clip: of its frames). Missing when the check couldn't run. */
  score?: number;
  /** A clip: every frame read, in time order. */
  frames?: NudityFrameScore[];
  /** A clip: where its highest-scoring frames are (seconds), highest first. */
  top?: number[];
  /** Why it is 'unknown'. */
  why?: string;
  /** sha256 of the bytes read (the mark's content hash). */
  sha256?: string;
  /** Answered from the cache by content hash. */
  cached?: boolean;
};

/** 'adult' at or over the threshold; 'clean' under it; 'unknown' when there is no score. */
export function nudityFlagFromScore(
  score: number | null | undefined,
  threshold = NUDITY_THRESHOLD
): AdultPictureFlag {
  if (typeof score !== 'number' || !Number.isFinite(score)) return 'unknown';
  return score >= threshold ? 'adult' : 'clean';
}

/** The nsfw probability from the model's two logits ([normal, nsfw]). */
export function nsfwScoreFromLogits(logits: ArrayLike<number>): number | null {
  const normal = Number(logits[0]);
  const nsfw = Number(logits[1]);
  if (!Number.isFinite(normal) || !Number.isFinite(nsfw)) return null;
  const max = Math.max(normal, nsfw);
  const a = Math.exp(normal - max);
  const b = Math.exp(nsfw - max);
  return b / (a + b);
}

/**
 * Where to read a clip of `durationSec`: about one frame a second, at least CLIP_MIN_FRAMES, at
 * most CLIP_MAX_FRAMES, spread evenly from the first frame (0) to the last (just before the end).
 * Empty when the length is unknown (the caller treats that as a failure).
 */
export function clipSampleTimes(durationSec: number): number[] {
  if (!Number.isFinite(durationSec) || durationSec <= 0) return [];
  const count = Math.min(
    CLIP_MAX_FRAMES,
    Math.max(CLIP_MIN_FRAMES, Math.round(durationSec * CLIP_FRAMES_PER_SECOND))
  );
  const last = Math.max(0, durationSec - Math.min(CLIP_LAST_FRAME_LEAD_SEC, durationSec / 2));
  const times: number[] = [];
  for (let index = 0; index < count; index += 1) {
    times.push(Math.round(((last * index) / (count - 1)) * 1000) / 1000);
  }
  return times;
}

/**
 * The same sampling over an animated WebP / GIF's pages: `delaysMs` is each page's display time
 * (missing or zero: 100 ms, as browsers show it). The page shown at each sample time, first and
 * last page always included, each page once.
 */
export function animatedSamplePages(
  pageCount: number,
  delaysMs?: readonly number[] | null
): Array<{ page: number; at: number }> {
  if (!Number.isInteger(pageCount) || pageCount < 1) return [];
  const delays = Array.from({ length: pageCount }, (_, index) => {
    const delay = Number(delaysMs?.[index]);
    return Number.isFinite(delay) && delay > 0 ? delay : 100;
  });
  const starts: number[] = [];
  let total = 0;
  for (const delay of delays) {
    starts.push(total / 1000);
    total += delay;
  }
  const picked = new Map<number, number>();
  const times = clipSampleTimes(total / 1000);
  times.forEach((at, index) => {
    // The last sample is the last page (the time sits just before the end).
    let page = index === times.length - 1 ? pageCount - 1 : 0;
    while (page + 1 < pageCount && starts[page + 1]! <= at) page += 1;
    if (!picked.has(page)) picked.set(page, starts[page]!);
  });
  picked.set(0, 0);
  picked.set(pageCount - 1, starts[pageCount - 1]!);
  return [...picked.entries()]
    .sort((a, b) => a[0] - b[0])
    .map(([page, at]) => ({ page, at: Math.round(at * 1000) / 1000 }));
}

/** The times of the `count` highest-scoring frames, highest first. */
export function topFrameTimes(
  frames: readonly NudityFrameScore[],
  count = CLIP_GATE_FRAMES
): number[] {
  return [...frames]
    .sort((a, b) => b.score - a.score || a.at - b.at)
    .slice(0, Math.max(1, count))
    .map(frame => frame.at);
}

/** A clip's read from its frame scores: the highest decides. */
export function clipReadFromFrames(
  frames: readonly NudityFrameScore[],
  threshold = NUDITY_THRESHOLD
): NudityRead {
  if (frames.length === 0) return { flag: 'unknown', why: 'no frames could be read' };
  const score = Math.max(...frames.map(frame => frame.score));
  return {
    flag: nudityFlagFromScore(score, threshold),
    score,
    frames: [...frames].sort((a, b) => a.at - b.at),
    top: topFrameTimes(frames),
  };
}

const FLAG_RANK: Record<AdultPictureFlag, number> = { clean: 0, unknown: 1, adult: 2 };

/**
 * Several files of one take (a batch of four): the strictest read — any 'adult' flags it, any
 * 'unknown' asks for the gate, 'clean' only when every file read clean.
 */
export function strictestNudityRead(reads: readonly NudityRead[]): NudityRead {
  if (reads.length === 0) return { flag: 'unknown', why: 'nothing to read' };
  let worst = reads[0]!;
  for (const read of reads.slice(1)) {
    const rank = FLAG_RANK[read.flag] - FLAG_RANK[worst.flag];
    if (rank > 0 || (rank === 0 && (read.score ?? 0) > (worst.score ?? 0))) worst = read;
  }
  return worst;
}

/** The words a held take's mark carries for its picture read. */
export function nudityReadReason(
  read: Pick<NudityRead, 'flag' | 'score' | 'why' | 'frames' | 'top'>
): string {
  if (read.flag === 'unknown') {
    return `held for the adult check: the picture check could not run${read.why ? ` (${read.why})` : ''}`;
  }
  const score = typeof read.score === 'number' ? ` (nudity score ${read.score.toFixed(2)})` : '';
  return read.flag === 'adult'
    ? `held for the adult check: the picture read as adult${score}`
    : `${READ_AS_CLEAN}${score}${isClipRead(read) ? BY_ITS_FRAMES : ''}`;
}
const READ_AS_CLEAN = 'the picture read as clean';
const BY_ITS_FRAMES = ', by its frames';

/** Was this a clip's read, by its frames? */
export function isClipRead(read: Pick<NudityRead, 'frames' | 'top'>): boolean {
  return Boolean(read.frames || read.top);
}

/** Is this stored reason a clip's clean read? */
export function isCleanClipReason(reason: string | null | undefined): boolean {
  return isCleanReadReason(reason) && reason!.endsWith(BY_ITS_FRAMES);
}

/** Is this stored reason a clean read's own (nudityReadReason), not another check's? */
export function isCleanReadReason(reason: string | null | undefined): boolean {
  return Boolean(reason?.startsWith(READ_AS_CLEAN));
}

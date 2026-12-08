import 'server-only';

/**
 * Server: the picture check's model (nudity-classifier.ts) — load it once, read a still or a
 * clip's sampled frames, and say 'adult', 'clean' or 'unknown'.
 *
 * The model files are fetched on first use into the data folder
 * (`<PROMPT_DATA_DIR>/models/onnx-community/nsfw_image_detection-ONNX/`, ~84 MB; Docker: the
 * /data volume, so once per install) from the pinned commit (NUDITY_MODEL_REVISION, never
 * `main`) and checked against the sha256 of the file that was measured. They are run by
 * transformers.js on onnxruntime-node where that loads (the desktop app, a Linux or macOS
 * install) — the setup the rates were measured on — and by onnxruntime-web (WebAssembly) where
 * it doesn't (the Docker image is Alpine: onnxruntime-node ships glibc builds only), with the
 * same preprocessing, pixel for pixel. A model that can't be fetched (offline) or loaded, a file that can't be decoded and a read that takes too long are all 'unknown': the
 * take then needs the adult check. Results are kept by the content's sha256.
 */

import { createHash, randomUUID } from 'node:crypto';
import { spawn } from 'node:child_process';
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import sharp from 'sharp';
import { resolvePromptDataDir } from '../prompt/data-paths';
import {
  NUDITY_INPUT_SIZE,
  NUDITY_MODEL_FILE,
  NUDITY_MODEL_ID,
  NUDITY_MODEL_REVISION,
  animatedSamplePages,
  clipReadFromFrames,
  clipSampleTimes,
  nsfwScoreFromLogits,
  nudityClassifierEnabled,
  nudityFlagFromScore,
  type NudityFrameScore,
  type NudityRead,
} from './nudity-classifier';

/** sha256 of model_quantized.onnx as measured (2026-12-06): another file is never used. */
export const NUDITY_MODEL_SHA256 =
  'd9afb1e057104e6cc8616d174f0f6a8b8b0389c839eea7d5efa4bdf1a77efd27';
const MODEL_FILES = ['config.json', 'preprocessor_config.json', NUDITY_MODEL_FILE] as const;
const DOWNLOAD_TIMEOUT_MS = 15 * 60_000;
/** After a failed fetch or load, reads are 'unknown' at once for this long, then it tries again. */
const RETRY_AFTER_MS = 5 * 60_000;
/** A still's read, the model's first load included. */
export const STILL_READ_TIMEOUT_MS = 90_000;
/** A clip's read (up to CLIP_MAX_FRAMES frames). */
export const CLIP_READ_TIMEOUT_MS = 240_000;
const FRAME_TIMEOUT_MS = 30_000;
const CACHE_MAX = 4000;

/** RGB pixels, 3 bytes each. */
export type RgbImage = { data: Uint8Array; width: number; height: number };
/** The model: an RGB picture → its nsfw score (0–1). */
export type NudityScorer = (image: RgbImage) => Promise<number>;

/** A picture as the check reads it: a still, or a clip's frames. */
export type PictureSource =
  | { kind: 'still'; rgb: () => Promise<RgbImage> }
  | {
      kind: 'clip';
      durationSec: number;
      samples: Array<{ at: number; rgb: () => Promise<RgbImage> }>;
      /** Any moment of the clip (the nearest sample when missing). */
      frameAt?: (at: number) => Promise<RgbImage>;
    };

export type NudityClassifierDeps = {
  scorer?: () => Promise<NudityScorer>;
  openSource?: (bytes: Buffer) => Promise<PictureSource | null>;
};

let testDeps: NudityClassifierDeps | null = null;

/** Tests: a scorer and a source reader in place of the model and the decoders (never fetched). */
export function setNudityClassifierForTests(deps: NudityClassifierDeps | null): void {
  testDeps = deps;
  readCache.clear();
  scorerPromise = null;
  lastFailureAt = 0;
}

export { nudityClassifierEnabled };

export function sha256Hex(bytes: Uint8Array): string {
  return createHash('sha256').update(bytes).digest('hex');
}

/* ---------------------------------- the model files ---------------------------------- */

/** Where the model's files are kept (transformers.js's cache layout: <root>/<model id>/<file>). */
export function nudityModelRoot(): string {
  const override = process.env.CASTCUT_NUDITY_MODEL_DIR?.trim();
  return override
    ? path.resolve(/* turbopackIgnore: true */ override)
    : path.join(resolvePromptDataDir(), 'models');
}

function modelFilePath(file: string): string {
  return path.join(nudityModelRoot(), ...NUDITY_MODEL_ID.split('/'), ...file.split('/'));
}

async function fileExists(file: string): Promise<boolean> {
  try {
    const stat = await fs.stat(/* turbopackIgnore: true */ file);
    return stat.isFile() && stat.size > 0;
  } catch {
    return false;
  }
}

/** Where a model file is fetched from: the pinned commit, never `main`. */
export function nudityModelFileUrl(endpoint: string, file: string): string {
  return `${endpoint}/${NUDITY_MODEL_ID}/resolve/${NUDITY_MODEL_REVISION}/${file}`;
}

/** Fetch whatever model file is missing; check the weights' hash. Throws on any failure. */
async function ensureModelFiles(): Promise<string> {
  const endpoint = (process.env.HF_ENDPOINT?.trim() || 'https://huggingface.co').replace(
    /\/+$/,
    ''
  );
  for (const file of MODEL_FILES) {
    const target = modelFilePath(file);
    if (await fileExists(target)) continue;
    await fs.mkdir(/* turbopackIgnore: true */ path.dirname(target), { recursive: true });
    const response = await fetch(nudityModelFileUrl(endpoint, file), {
      signal: AbortSignal.timeout(DOWNLOAD_TIMEOUT_MS),
    });
    if (!response.ok) throw new Error(`model download failed (HTTP ${response.status})`);
    const bytes = Buffer.from(await response.arrayBuffer());
    if (file === NUDITY_MODEL_FILE && sha256Hex(bytes) !== NUDITY_MODEL_SHA256) {
      throw new Error('the downloaded model is not the one measured');
    }
    const part = `${target}.${randomUUID()}.part`;
    await fs.writeFile(/* turbopackIgnore: true */ part, bytes);
    await fs.rename(/* turbopackIgnore: true */ part, /* turbopackIgnore: true */ target);
  }
  return modelFilePath(NUDITY_MODEL_FILE);
}

/* ------------------------------------ the model ------------------------------------ */

let scorerPromise: Promise<NudityScorer> | null = null;
let lastFailureAt = 0;
let lastFailure = '';
let backend: 'onnxruntime-node' | 'onnxruntime-web' | null = null;

/** The model's input from RGB pixels: 224×224 bilinear (as transformers.js does it), CHW, ±1. */
export async function nudityInputTensor(image: RgbImage): Promise<Float32Array> {
  const size = NUDITY_INPUT_SIZE;
  // sharp runs resize before affine whatever the call order: the affine on its own, and a
  // resize in a second pass only if it came out a pixel off.
  let resized = await sharp(Buffer.from(image.data), {
    raw: { width: image.width, height: image.height, channels: 3 },
  })
    .affine([size / image.width, 0, 0, size / image.height], { interpolator: 'bilinear' })
    .removeAlpha()
    .raw()
    .toBuffer({ resolveWithObject: true });
  if (resized.info.width !== size || resized.info.height !== size) {
    resized = await sharp(resized.data, {
      raw: {
        width: resized.info.width,
        height: resized.info.height,
        channels: resized.info.channels as 3,
      },
    })
      .resize(size, size, { fit: 'fill' })
      .removeAlpha()
      .raw()
      .toBuffer({ resolveWithObject: true });
  }
  const plane = size * size;
  const channels = resized.info.channels;
  const out = new Float32Array(3 * plane);
  for (let index = 0; index < plane; index += 1) {
    for (let channel = 0; channel < 3; channel += 1) {
      out[channel * plane + index] = (resized.data[index * channels + channel]! / 255 - 0.5) / 0.5;
    }
  }
  return out;
}

/** transformers.js on onnxruntime-node: the pipeline the rates were measured with. */
async function nativeScorer(): Promise<NudityScorer> {
  const { pipeline, RawImage } = await import('@huggingface/transformers');
  const classify = await pipeline('image-classification', NUDITY_MODEL_ID, {
    dtype: 'q8',
    device: 'cpu',
    cache_dir: nudityModelRoot(),
    local_files_only: true,
  });
  return async image => {
    const raw = new RawImage(new Uint8ClampedArray(image.data), image.width, image.height, 3);
    const output = (await classify(raw, { top_k: 2 })) as Array<{ label: string; score: number }>;
    const nsfw = output.find(item => item.label === 'nsfw');
    if (!nsfw || !Number.isFinite(nsfw.score)) throw new Error('the model gave no nsfw score');
    return nsfw.score;
  };
}

/** What this file uses of onnxruntime-web. */
type OrtWeb = {
  env: { wasm: { numThreads: number } };
  Tensor: new (type: 'float32', data: Float32Array, dims: number[]) => unknown;
  InferenceSession: {
    create(
      model: Uint8Array,
      options: { executionProviders: string[] }
    ): Promise<{
      inputNames: readonly string[];
      outputNames: readonly string[];
      run(feeds: Record<string, unknown>): Promise<Record<string, { data: unknown }>>;
    }>;
  };
};

/** onnxruntime-web (WebAssembly) where onnxruntime-node can't load (the Alpine Docker image). */
async function wasmScorer(modelPath: string): Promise<NudityScorer> {
  // @ts-expect-error -- its typings can't be reached through its package.json "exports".
  const ort = (await import('onnxruntime-web')) as OrtWeb;
  ort.env.wasm.numThreads = Math.max(1, Math.min(4, os.cpus().length));
  const model = await fs.readFile(/* turbopackIgnore: true */ modelPath);
  const session = await ort.InferenceSession.create(new Uint8Array(model), {
    executionProviders: ['wasm'],
  });
  const input = session.inputNames[0] ?? 'pixel_values';
  const output = session.outputNames[0] ?? 'logits';
  return async image => {
    const tensor = new ort.Tensor('float32', await nudityInputTensor(image), [
      1,
      3,
      NUDITY_INPUT_SIZE,
      NUDITY_INPUT_SIZE,
    ]);
    const result = await session.run({ [input]: tensor });
    const score = nsfwScoreFromLogits(result[output]!.data as Float32Array);
    if (score === null) throw new Error('the model gave no nsfw score');
    return score;
  };
}

async function loadScorer(): Promise<NudityScorer> {
  if (testDeps?.scorer) return testDeps.scorer();
  if (Date.now() - lastFailureAt < RETRY_AFTER_MS) {
    throw new Error(lastFailure || 'the picture check model is not available');
  }
  if (!scorerPromise) {
    scorerPromise = (async () => {
      const modelPath = await ensureModelFiles();
      try {
        // CASTCUT_NUDITY_BACKEND=wasm: the Docker image's runtime on any install (to compare).
        if (process.env.CASTCUT_NUDITY_BACKEND?.trim().toLowerCase() === 'wasm') {
          throw new Error('WebAssembly asked for');
        }
        const scorer = await nativeScorer();
        backend = 'onnxruntime-node';
        return scorer;
      } catch {
        const scorer = await wasmScorer(modelPath);
        backend = 'onnxruntime-web';
        return scorer;
      }
    })().catch(error => {
      scorerPromise = null;
      lastFailureAt = Date.now();
      lastFailure = error instanceof Error ? error.message : 'the model could not be loaded';
      throw error;
    });
  }
  return scorerPromise;
}

/** For Settings: is the check on, which runtime it uses, and the last failure. */
export function nudityClassifierStatus(): {
  enabled: boolean;
  loaded: boolean;
  backend: string | null;
  lastError?: string;
} {
  return {
    enabled: nudityClassifierEnabled(),
    loaded: backend !== null,
    backend,
    ...(lastFailure ? { lastError: lastFailure } : {}),
  };
}

/* ------------------------------------ decoding ------------------------------------ */

function isAnimatedImage(bytes: Uint8Array): boolean {
  const ascii = (start: number, end: number) => String.fromCharCode(...bytes.subarray(start, end));
  if (bytes.length >= 6 && ascii(0, 4) === 'GIF8') return true;
  return bytes.length >= 12 && ascii(0, 4) === 'RIFF' && ascii(8, 12) === 'WEBP';
}

async function rgbOf(input: ReturnType<typeof sharp>): Promise<RgbImage> {
  const { data, info } = await input
    .rotate()
    .flatten({ background: '#ffffff' })
    .removeAlpha()
    .raw()
    .toBuffer({ resolveWithObject: true });
  return { data: new Uint8Array(data), width: info.width, height: info.height };
}

function runFfmpeg(
  ffmpeg: string,
  args: string[],
  timeoutMs: number
): Promise<{ stdout: Buffer; stderr: string; code: number | null }> {
  return new Promise(resolve => {
    const child = spawn(ffmpeg, args, { stdio: ['ignore', 'pipe', 'pipe'] });
    const out: Buffer[] = [];
    let stderr = '';
    const timer = setTimeout(() => child.kill('SIGKILL'), timeoutMs);
    child.stdout.on('data', chunk => out.push(chunk as Buffer));
    child.stderr.on('data', chunk => {
      if (stderr.length < 64_000) stderr += String(chunk);
    });
    child.on('error', () => {
      clearTimeout(timer);
      resolve({ stdout: Buffer.alloc(0), stderr, code: -1 });
    });
    child.on('close', code => {
      clearTimeout(timer);
      resolve({ stdout: Buffer.concat(out), stderr, code });
    });
  });
}

/** Seconds from an ffmpeg "HH:MM:SS.xx" (null when it isn't one). */
export function ffmpegClock(text: string | undefined): number | null {
  const match = /(\d+):(\d{2}):(\d{2}(?:\.\d+)?)/.exec(text ?? '');
  if (!match) return null;
  const seconds = Number(match[1]) * 3600 + Number(match[2]) * 60 + Number(match[3]);
  return Number.isFinite(seconds) ? seconds : null;
}

async function videoDuration(ffmpeg: string, file: string): Promise<number | null> {
  const header = await runFfmpeg(ffmpeg, ['-hide_banner', '-i', file], FRAME_TIMEOUT_MS);
  if (!/Stream #\S+.*Video:/.test(header.stderr)) return null;
  const said = ffmpegClock(/Duration:\s*([0-9:.]+)/.exec(header.stderr)?.[1]);
  if (said && said > 0) return said;
  // No duration in the header (some WebM): read the stream through once and take its last time.
  const pass = await runFfmpeg(
    ffmpeg,
    [
      '-hide_banner',
      '-nostats',
      '-stats',
      '-i',
      file,
      '-map',
      '0:v:0',
      '-c',
      'copy',
      '-f',
      'null',
      '-',
    ],
    FRAME_TIMEOUT_MS
  );
  const times = [...pass.stderr.matchAll(/time=([0-9:.]+)/g)].map(match => ffmpegClock(match[1]));
  const last = times.filter((value): value is number => value !== null).pop();
  return last && last > 0 ? last : null;
}

async function videoFrame(ffmpeg: string, file: string, at: number): Promise<Buffer> {
  for (const seek of [at, Math.max(0, at - 0.3), Math.max(0, at - 1)]) {
    const result = await runFfmpeg(
      ffmpeg,
      [
        '-v',
        'error',
        '-ss',
        seek.toFixed(3),
        '-i',
        file,
        '-frames:v',
        '1',
        '-f',
        'image2pipe',
        '-vcodec',
        'png',
        'pipe:1',
      ],
      FRAME_TIMEOUT_MS
    );
    if (result.code === 0 && result.stdout.length > 0) return result.stdout;
  }
  throw new Error(`no frame at ${at.toFixed(2)} s`);
}

/** A temp copy for ffmpeg, removed by `done`. */
async function tempVideo(bytes: Buffer): Promise<{ file: string; done: () => Promise<void> }> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'castcut-picture-check-'));
  const file = path.join(dir, 'clip');
  await fs.writeFile(/* turbopackIgnore: true */ file, bytes);
  return { file, done: () => fs.rm(dir, { recursive: true, force: true }).catch(() => {}) };
}

/**
 * The picture in `bytes`: a still (sharp), an animated WebP / GIF (sharp, by page — ffmpeg can't
 * read animated WebP), or a video (ffmpeg). Null when none of them can read it.
 */
async function openPictureSourceDefault(
  bytes: Buffer
): Promise<(PictureSource & { done?: () => Promise<void> }) | null> {
  let pages = 1;
  let delays: number[] | undefined;
  let sharpReads = false;
  try {
    const meta = await sharp(bytes, { animated: isAnimatedImage(bytes) }).metadata();
    pages = meta.pages ?? 1;
    delays = meta.delay;
    sharpReads = Boolean(meta.width && meta.height);
  } catch {
    sharpReads = false;
  }
  if (sharpReads && pages > 1) {
    const picked = animatedSamplePages(pages, delays);
    const starts: number[] = [];
    let total = 0;
    for (let page = 0; page < pages; page += 1) {
      starts.push(total / 1000);
      const delay = Number(delays?.[page]);
      total += Number.isFinite(delay) && delay > 0 ? delay : 100;
    }
    const pageAt = (at: number) => {
      let page = 0;
      while (page + 1 < pages && starts[page + 1]! <= at) page += 1;
      return page;
    };
    return {
      kind: 'clip',
      durationSec: total / 1000,
      samples: picked.map(({ page, at }) => ({ at, rgb: () => rgbOf(sharp(bytes, { page })) })),
      frameAt: at => rgbOf(sharp(bytes, { page: pageAt(at) })),
    };
  }
  if (sharpReads) return { kind: 'still', rgb: () => rgbOf(sharp(bytes)) };
  const { resolveFfmpegBinary } = await import('../video/server-encode');
  const ffmpeg = await resolveFfmpegBinary();
  if (!ffmpeg) return null;
  const temp = await tempVideo(bytes);
  try {
    const duration = await videoDuration(ffmpeg, temp.file);
    if (!duration) {
      await temp.done();
      return null;
    }
    return {
      kind: 'clip',
      durationSec: duration,
      samples: clipSampleTimes(duration).map(at => ({
        at,
        rgb: async () => rgbOf(sharp(await videoFrame(ffmpeg, temp.file, at))),
      })),
      frameAt: async at => rgbOf(sharp(await videoFrame(ffmpeg, temp.file, at))),
      done: temp.done,
    };
  } catch {
    await temp.done();
    return null;
  }
}

function openPictureSource(
  bytes: Buffer
): Promise<(PictureSource & { done?: () => Promise<void> }) | null> {
  return testDeps?.openSource ? testDeps.openSource(bytes) : openPictureSourceDefault(bytes);
}

/* ------------------------------------- reading ------------------------------------- */

const readCache = new Map<string, NudityRead>();

function remember(sha256: string, read: NudityRead): void {
  // 'unknown' is never kept: the next read tries again (the model may be there by then).
  if (read.flag === 'unknown') return;
  if (readCache.size >= CACHE_MAX) {
    const oldest = readCache.keys().next().value;
    if (oldest !== undefined) readCache.delete(oldest);
  }
  readCache.set(sha256, read);
}

function withTimeout<T>(work: Promise<T>, ms: number, what: string): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  return Promise.race([
    work,
    new Promise<T>((_, reject) => {
      timer = setTimeout(() => reject(new Error(`${what} took too long`)), ms);
    }),
  ]).finally(() => clearTimeout(timer));
}

async function readSource(source: PictureSource, scorer: NudityScorer): Promise<NudityRead> {
  if (source.kind === 'still') {
    const score = await scorer(await source.rgb());
    return { flag: nudityFlagFromScore(score), score };
  }
  const frames: NudityFrameScore[] = [];
  let failed = 0;
  for (const sample of source.samples) {
    try {
      frames.push({ at: sample.at, score: await scorer(await sample.rgb()) });
    } catch {
      failed += 1;
    }
  }
  // A frame that couldn't be read is a frame not checked: with any missing the clip is 'unknown'
  // unless another frame already flagged it.
  const read = clipReadFromFrames(frames);
  if (failed > 0 && read.flag === 'clean') {
    return {
      ...read,
      flag: 'unknown',
      why: `${failed} of ${source.samples.length} frames could not be read`,
    };
  }
  return read;
}

/**
 * Read one picture (a still, an animated WebP / GIF, a video). Never throws: anything that goes
 * wrong is 'unknown' with `why`. The same bytes are read once (kept by sha256).
 */
export async function classifyPictureBytes(input: Uint8Array): Promise<NudityRead> {
  const bytes = Buffer.from(input);
  const sha256 = sha256Hex(bytes);
  const known = readCache.get(sha256);
  if (known) return { ...known, sha256, cached: true };
  let source: Awaited<ReturnType<typeof openPictureSource>> = null;
  try {
    source = await withTimeout(openPictureSource(bytes), FRAME_TIMEOUT_MS * 2, 'decoding');
    if (!source) return { flag: 'unknown', why: 'the file could not be decoded', sha256 };
    const ready = source;
    const read = await withTimeout(
      loadScorer().then(scorer => readSource(ready, scorer)),
      ready.kind === 'clip' ? CLIP_READ_TIMEOUT_MS : STILL_READ_TIMEOUT_MS,
      'the picture check'
    );
    remember(sha256, read);
    return { ...read, sha256 };
  } catch (error) {
    return {
      flag: 'unknown',
      why: error instanceof Error ? error.message : 'the picture check failed',
      sha256,
    };
  } finally {
    await source?.done?.();
  }
}

/**
 * One frame of a clip as a PNG, `at` seconds in (a still: the still itself, as PNG) — what the
 * adult gate looks at for a clip the picture check flagged. Null when it can't be read.
 */
export async function pictureFrameAt(input: Uint8Array, at: number): Promise<Buffer | null> {
  const bytes = Buffer.from(input);
  let source: Awaited<ReturnType<typeof openPictureSource>> = null;
  try {
    source = await openPictureSource(bytes);
    if (!source) return null;
    let rgb: RgbImage;
    if (source.kind === 'still') {
      rgb = await source.rgb();
    } else if (source.frameAt) {
      rgb = await source.frameAt(Math.max(0, Math.min(at, source.durationSec)));
    } else {
      const nearest = [...source.samples].sort(
        (a, b) => Math.abs(a.at - at) - Math.abs(b.at - at)
      )[0];
      if (!nearest) return null;
      rgb = await nearest.rgb();
    }
    return await sharp(Buffer.from(rgb.data), {
      raw: { width: rgb.width, height: rgb.height, channels: 3 },
    })
      .png()
      .toBuffer();
  } catch {
    return null;
  } finally {
    await source?.done?.();
  }
}

/** A clip's frames to put to the adult gate: the ones given, else its highest-scoring ones. */
export async function gateFrameTimes(
  bytes: Uint8Array,
  given: readonly number[] | null | undefined
): Promise<{ motion: boolean; times: number[] }> {
  const valid = (given ?? []).filter(value => Number.isFinite(value) && value >= 0).slice(0, 4);
  const source = await openPictureSource(Buffer.from(bytes)).catch(() => null);
  await source?.done?.();
  if (!source || source.kind === 'still') return { motion: false, times: [] };
  if (valid.length) return { motion: true, times: valid };
  // Not told which: the picture check picks (or, when it can't run or is switched off — never
  // fetching its model then — the first, middle and last).
  const read = nudityClassifierEnabled() ? await classifyPictureBytes(bytes) : null;
  if (read?.top?.length) return { motion: true, times: read.top };
  const samples = source.samples.map(sample => sample.at);
  const picks = [samples[0], samples[Math.floor(samples.length / 2)], samples[samples.length - 1]];
  return {
    motion: true,
    times: [...new Set(picks.filter((value): value is number => typeof value === 'number'))],
  };
}

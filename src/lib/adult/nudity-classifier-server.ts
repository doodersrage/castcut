import 'server-only';

/**
 * Server: the picture check's model (nudity-classifier.ts) — load it once, read a still or a
 * clip's sampled frames, and say 'adult', 'clean' or 'unknown'.
 *
 * The model's files are read from the copy that ships with the app when the install has one
 * (CASTCUT_NUDITY_BUNDLED_MODEL_DIR: the Docker image and the desktop installers). That copy is
 * then the only source: a file missing from it or failing the check holds every take ("reinstall
 * the app") — never a download, never the data folder. An install without one (a source install,
 * `npm run dev`) reads the data folder (`<PROMPT_DATA_DIR>/models/onnx-community/
 * nsfw_image_detection-ONNX/`, ~87 MB), where a missing file is downloaded on first use from our
 * pinned release asset (NUDITY_MODEL_RELEASE_URL). The model integrity check hashes every
 * file (the weights, config.json, preprocessor_config.json) against nudity-model-pins.ts on every
 * load, wherever it came from: a file that doesn't match is never used, never deleted and never
 * replaced on its own — every take is held for the adult check until the owner re-fetches from
 * Heal & ready (fetchNudityModel). The weights are run on onnxruntime-node where that loads (the
 * desktop app, a Linux or macOS install) and on onnxruntime-web (WebAssembly) where it doesn't (the
 * Docker image is Alpine: onnxruntime-node ships glibc builds only). Either way the session is made
 * from the very bytes the check hashed, with the same preprocessing (nudityInputTensor), and the
 * load makes no network request. Falling back to WebAssembly is logged and shown in Settings with
 * the reason (nudityClassifierStatus backendWhy). A model that is missing,
 * can't be fetched (offline), fails the integrity check or can't be loaded, a file that can't be
 * decoded and a read that takes too long are all 'unknown': the take then needs the adult check.
 * Results are kept by the content's sha256.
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
  NUDITY_MODEL_PINS,
  animatedSamplePages,
  clipReadFromFrames,
  clipSampleTimes,
  nsfwScoreFromLogits,
  PICTURE_CHECK_OFF_WHY,
  isPlaywrightBuild,
  nudityClassifierEnabled,
  nudityFlagFromScore,
  nudityModelSwitchedOff,
  pictureCheckE2eSwitchSet,
  pictureCheckWordsOnly,
  type NudityFrameScore,
  type NudityRead,
} from './nudity-classifier';
import {
  NUDITY_BUNDLED_MODEL_ID,
  NUDITY_MODEL_RELEASE_URL,
  nudityModelAssetName,
  type NudityModelFilePin,
} from './nudity-model-pins';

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

/**
 * A picture or a clip read from where it is, never loaded whole: its content's hash, and whether
 * the file is still the one that hash was taken of.
 */
export type PictureFile = { path: string; sha256: string; unchanged: () => boolean };
export type PictureInput = Uint8Array | PictureFile;

export type NudityClassifierDeps = {
  scorer?: () => Promise<NudityScorer>;
  openSource?: (bytes: Buffer) => Promise<PictureSource | null>;
  /**
   * Tests: the runtime, after the model integrity check has passed (in place of
   * onnxruntime). Given where the files were read and the weights' bytes.
   */
  runtime?: (files: { root: string; weights: Buffer }) => Promise<NudityScorer>;
  /** Tests: the pinned files in place of the real ones (whose weights are ~87 MB). */
  pins?: readonly NudityModelFilePin[];
  /** Tests: what a model file is fetched with. */
  fetch?: typeof fetch;
  /** Tests: onnxruntime-node's scorer (to make it fail); the real one when absent. */
  native?: NativeScorerOverride;
};

let testDeps: NudityClassifierDeps | null = null;

/** Tests: a scorer and a source reader in place of the model and the decoders (never fetched). */
export function setNudityClassifierForTests(deps: NudityClassifierDeps | null): void {
  testDeps = deps;
  readCache.clear();
  scorerPromise = null;
  lastFailureAt = 0;
  lastFailure = '';
  backend = null;
  backendWhy = null;
  loadedFrom = null;
  fetchPromise = null;
  fetchError = '';
  replaced.length = 0;
  hashMemo.clear();
  hashReads.clear();
}

export { nudityClassifierEnabled };

export function sha256Hex(bytes: Uint8Array): string {
  return createHash('sha256').update(bytes).digest('hex');
}

/* ---------------------------------- the model files ---------------------------------- */

function modelPins(): readonly NudityModelFilePin[] {
  return testDeps?.pins ?? NUDITY_MODEL_PINS;
}

/** Where the model's files are kept (transformers.js's cache layout: <root>/<model id>/<file>). */
export function nudityModelRoot(): string {
  const override = process.env.CASTCUT_NUDITY_MODEL_DIR?.trim();
  return override
    ? path.resolve(/* turbopackIgnore: true */ override)
    : path.join(resolvePromptDataDir(), 'models');
}

/**
 * A copy that ships with the app (same layout), read first and never written: null when this
 * install has none.
 */
export function nudityBundledModelRoot(): string | null {
  const dir = process.env.CASTCUT_NUDITY_BUNDLED_MODEL_DIR?.trim();
  return dir ? path.resolve(/* turbopackIgnore: true */ dir) : null;
}

/** The model's folder under a root: the shipped copy's name, or the data folder's (kept). */
function modelIdFor(bundled: boolean): string {
  return bundled ? NUDITY_BUNDLED_MODEL_ID : NUDITY_MODEL_ID;
}

function modelFilePath(root: string, file: string, bundled = false): string {
  return path.join(root, ...modelIdFor(bundled).split('/'), ...file.split('/'));
}

async function fileExists(file: string): Promise<boolean> {
  try {
    const stat = await fs.stat(/* turbopackIgnore: true */ file);
    return stat.isFile() && stat.size > 0;
  } catch {
    return false;
  }
}

/** Where a model file is downloaded from: our pinned release asset (one flat asset per file). */
export function nudityModelFileUrl(file: string): string {
  return `${NUDITY_MODEL_RELEASE_URL}/${nudityModelAssetName(file)}`;
}

/**
 * Which copy is read: the one that ships with the app whenever the install has one (complete or
 * not — a missing file there holds every take, it never falls back), else the data folder's.
 */
function modelSource(): { root: string; bundled: boolean } {
  const bundled = nudityBundledModelRoot();
  if (bundled) return { root: bundled, bundled: true };
  return { root: nudityModelRoot(), bundled: false };
}

/** Said when the shipped copy is incomplete or fails the check, or a fetch is asked for it. */
export const NUDITY_BUNDLED_REPAIR = 'reinstall the app';

function bundledMissingMessage(files: readonly string[]): string {
  return `the copy of the model that ships with the app is incomplete (${files.join(', ')} missing) — ${NUDITY_BUNDLED_REPAIR}`;
}

type FileCheck = { pin: NudityModelFilePin; path: string; state: 'ok' | 'missing' | 'mismatch' };

/**
 * Status only (Settings asks often): a file's hash is remembered while its size and mtime stay
 * the same. A load never uses this — it always hashes the bytes again.
 */
const hashMemo = new Map<string, { key: string; sha256: string }>();
/** Status only: the read of a file under way, which every ask made meanwhile waits for. */
const hashReads = new Map<string, { key: string; sha256: Promise<string> }>();

async function fileKeyNow(file: string): Promise<string> {
  const stat = await fs.stat(/* turbopackIgnore: true */ file);
  return `${stat.size}:${stat.mtimeMs}:${stat.ino}`;
}

/**
 * Status only: a file's sha256, read once for all who ask at the same time (the weights are ~87 MB,
 * and every picture queued asks). A read that fails is good for no one, and the next ask reads again.
 */
async function statusHash(file: string): Promise<string> {
  const key = await fileKeyNow(file);
  const known = hashMemo.get(file);
  if (known?.key === key) return known.sha256;
  const running = hashReads.get(file);
  if (running?.key === key) return running.sha256;
  const reading = async () => {
    const sha256 = sha256Hex(await fs.readFile(/* turbopackIgnore: true */ file));
    // Changed meanwhile: not remembered, so the next ask reads it as it is then.
    if ((await fileKeyNow(file)) === key) hashMemo.set(file, { key, sha256 });
    return sha256;
  };
  const read = {
    key,
    sha256: reading().finally(() => {
      if (hashReads.get(file) === read) hashReads.delete(file);
    }),
  };
  hashReads.set(file, read);
  return read.sha256;
}

async function checkModelFile(
  root: string,
  pin: NudityModelFilePin,
  memo: boolean,
  bundled = false
): Promise<FileCheck & { bytes?: Buffer }> {
  const file = modelFilePath(root, pin.file, bundled);
  if (!(await fileExists(file))) return { pin, path: file, state: 'missing' };
  if (memo) {
    const sha256 = await statusHash(file);
    return { pin, path: file, state: sha256 === pin.sha256 ? 'ok' : 'mismatch' };
  }
  const bytes = await fs.readFile(/* turbopackIgnore: true */ file);
  return {
    pin,
    path: file,
    state: sha256Hex(bytes) === pin.sha256 ? 'ok' : 'mismatch',
    bytes,
  };
}

/** The model integrity check's message for files that don't match their pins. */
function integrityMessage(files: readonly string[], bundled: boolean): string {
  return `model integrity check failed: ${files.join(', ')} ${files.length === 1 ? "doesn't" : "don't"} match the pinned ${bundled ? `copy that ships with the app — ${NUDITY_BUNDLED_REPAIR}` : 'model — re-fetch it from Settings → Overview → Heal & ready'}`;
}

/**
 * One file from the pinned release asset (GitHub answers with a redirect, which fetch follows),
 * checked against its pin — size, then sha256 — before anything is written. A missing asset is a
 * failed download, said as such: there is no other source.
 */
async function downloadPinned(pin: NudityModelFilePin): Promise<Buffer> {
  const get = testDeps?.fetch ?? fetch;
  const response = await get(nudityModelFileUrl(pin.file), {
    redirect: 'follow',
    signal: AbortSignal.timeout(DOWNLOAD_TIMEOUT_MS),
  });
  if (!response.ok) throw new Error(`model download failed (HTTP ${response.status})`);
  const bytes = Buffer.from(await response.arrayBuffer());
  if (bytes.length !== pin.bytes) {
    throw new Error(
      `model integrity check failed: the downloaded ${pin.file} is ${bytes.length} bytes, not the pinned ${pin.bytes}`
    );
  }
  if (sha256Hex(bytes) !== pin.sha256) {
    throw new Error(
      `model integrity check failed: the downloaded ${pin.file} is not the pinned file`
    );
  }
  return bytes;
}

async function writeAtomically(target: string, bytes: Buffer): Promise<void> {
  await fs.mkdir(/* turbopackIgnore: true */ path.dirname(target), { recursive: true });
  const part = `${target}.${randomUUID()}.part`;
  await fs.writeFile(/* turbopackIgnore: true */ part, bytes);
  await fs.rename(/* turbopackIgnore: true */ part, /* turbopackIgnore: true */ target);
}

/**
 * Every file, checked on this load: a file that doesn't match its pin stops the load (nothing is
 * deleted or replaced); a missing one is fetched into the data folder (never into the bundled
 * copy). Returns where the files are and the weights' checked bytes. Throws on any failure.
 */
async function ensureModelFiles(
  afterFetch = false
): Promise<{ root: string; bundled: boolean; weights: Buffer }> {
  const source = modelSource();
  const checks = [];
  for (const pin of modelPins()) {
    checks.push(await checkModelFile(source.root, pin, false, source.bundled));
  }
  const mismatched = checks.filter(check => check.state === 'mismatch');
  if (mismatched.length) {
    throw new Error(
      integrityMessage(
        mismatched.map(check => check.pin.file),
        source.bundled
      )
    );
  }
  const missing = checks.filter(check => check.state === 'missing');
  // The shipped copy is the only source: incomplete, it holds every take (never a download).
  if (missing.length && source.bundled) {
    throw new Error(bundledMissingMessage(missing.map(check => check.pin.file)));
  }
  if (missing.length) {
    if (afterFetch) throw new Error('the model files are still missing after the fetch');
    // Fetched into the data folder (an install without a shipped copy).
    const fetched = await fetchNudityModel({ fromLoad: true });
    if (!fetched.ok) throw new Error(fetched.error ?? 'the model could not be fetched');
    return ensureModelFiles(true);
  }
  const weights = checks.find(check => check.pin.file === NUDITY_MODEL_FILE)?.bytes;
  if (!weights) throw new Error('the model has no weights file');
  return { ...source, weights };
}

/** A fetch started from Heal & ready (or by a load), shared by whoever asks meanwhile. */
let fetchPromise: Promise<NudityModelFetchResult> | null = null;
let fetchError = '';
/**
 * What re-fetches replaced (said in Heal & ready's What it did). In memory: since this server
 * started only (the row says so; Heal & ready keeps no log of its own). The server log has each
 * line too.
 */
const replaced: string[] = [];

export type NudityModelFetchResult = {
  ok: boolean;
  /** 'bundled': refused — the install's model ships with the app (nothing fetched or written). */
  refused?: 'bundled';
  /** One line per thing it did, for What it did. */
  whatItDid: string[];
  error?: string;
};

/**
 * Fetch the pinned files that are missing from the data folder. A file that is there and doesn't
 * match its pin is replaced only when `replaceMismatched` (the owner pressed Re-fetch): the old
 * file is kept beside it as `<file>.not-pinned-<time>-<id>`, and the replacement is said in What it did.
 * Refused on an install with a shipped copy.
 */
export async function fetchNudityModel(options?: {
  replaceMismatched?: boolean;
  /** Asked by a load, which goes on to load the files itself. */
  fromLoad?: boolean;
}): Promise<NudityModelFetchResult> {
  // An install with a shipped copy never downloads: that copy is the only one read, so a fetch
  // into the data folder would change nothing. Refused, and nothing written.
  if (nudityBundledModelRoot()) {
    return {
      ok: false,
      refused: 'bundled',
      whatItDid: [],
      error: `This install's model ships with the app and is never downloaded — ${NUDITY_BUNDLED_REPAIR} to repair it.`,
    };
  }
  if (fetchPromise) return fetchPromise;
  fetchPromise = (async (): Promise<NudityModelFetchResult> => {
    const root = nudityModelRoot();
    const whatItDid: string[] = [];
    try {
      for (const pin of modelPins()) {
        const check = await checkModelFile(root, pin, false);
        if (check.state === 'ok') continue;
        if (check.state === 'mismatch' && !options?.replaceMismatched) {
          throw new Error(integrityMessage([pin.file], false));
        }
        const bytes = await downloadPinned(pin);
        if (check.state === 'mismatch') {
          // A new name each time: never over an earlier one (or any file the app didn't make).
          const stamp = new Date().toISOString().replace(/[:.]/g, '-');
          const aside = `${check.path}.not-pinned-${stamp}-${randomUUID().slice(0, 8)}`;
          await fs.rename(
            /* turbopackIgnore: true */ check.path,
            /* turbopackIgnore: true */ aside
          );
          await writeAtomically(check.path, bytes);
          const line = `Replaced ${pin.file}: it failed the model integrity check; the pinned file was fetched and the old one kept as ${path.basename(aside)}.`;
          whatItDid.push(line);
          replaced.push(line);
          console.warn(`[picture check] ${line}`);
        } else {
          await writeAtomically(check.path, bytes);
          whatItDid.push(
            `Fetched ${pin.file} (${pin.bytes.toLocaleString('en-US')} bytes, sha256 checked).`
          );
        }
      }
      fetchError = '';
      if (!options?.fromLoad) {
        // The next read loads the checked files at once, not after the retry wait.
        scorerPromise = null;
        lastFailureAt = 0;
        lastFailure = '';
      }
      if (!whatItDid.length) whatItDid.push('The model was already there and matched its pins.');
      return { ok: true, whatItDid };
    } catch (error) {
      fetchError = error instanceof Error ? error.message : 'the model could not be fetched';
      return { ok: false, whatItDid, error: fetchError };
    }
  })().finally(() => {
    fetchPromise = null;
  });
  return fetchPromise;
}

export type NudityModelState =
  /** CASTCUT_NUDITY_CLASSIFIER=off. */
  | 'off'
  /** The copy that ships with the app, every file matching its pin. */
  | 'bundled'
  /** The data folder's copy, every file matching its pin. */
  | 'downloaded'
  /** Being fetched now. */
  | 'fetching'
  /** One or more files aren't there (fetched on the first take, or from Heal & ready). */
  | 'missing'
  /** One or more files fail the model integrity check: every take is held for the adult check. */
  | 'mismatch';

export type NudityModelStatus = {
  state: NudityModelState;
  /**
   * Which copy is read: the one that ships with the app (never downloaded or re-fetched — the fix
   * is to reinstall), or the data folder's. Absent when the model is off.
   */
  source?: 'bundled' | 'data';
  /** The files that fail the model integrity check, or that are missing. */
  files?: string[];
  /** Why the last fetch or load failed. */
  lastError?: string;
  /** Files a re-fetch replaced since the server started (What it did). */
  replaced?: string[];
  /** The model is loaded, and on which runtime. */
  loaded: boolean;
  backend: string | null;
  /** Where the loaded model was read from. */
  loadedFrom: 'bundled' | 'downloaded' | null;
  /** About this much is fetched. */
  downloadMb: number;
};

/** The model files' state, for Heal & ready and Settings → Play checks. Never throws. */
export async function nudityModelStatus(): Promise<NudityModelStatus> {
  const base = {
    loaded: backend !== null,
    backend,
    loadedFrom,
    downloadMb: Math.round(modelPins().reduce((sum, pin) => sum + pin.bytes, 0) / 1_000_000),
    ...(replaced.length ? { replaced: [...replaced] } : {}),
  };
  const lastError = fetchError || lastFailure;
  const withError = lastError ? { lastError } : {};
  // Off: the e2e words-only switch, or the model switched off (every take then goes to the adult
  // check — classifyPictureBytes).
  if (!nudityClassifierEnabled() || nudityModelSwitchedOff()) return { ...base, state: 'off' };
  const source = modelSource();
  const from = { source: source.bundled ? ('bundled' as const) : ('data' as const) };
  if (fetchPromise && !source.bundled) return { ...base, ...from, state: 'fetching' };
  try {
    const checks: FileCheck[] = [];
    for (const pin of modelPins()) {
      checks.push(await checkModelFile(source.root, pin, true, source.bundled));
    }
    const mismatched = checks.filter(check => check.state === 'mismatch').map(c => c.pin.file);
    if (mismatched.length) {
      return {
        ...base,
        ...from,
        state: 'mismatch',
        files: mismatched,
        lastError: integrityMessage(mismatched, source.bundled),
      };
    }
    const missing = checks.filter(check => check.state === 'missing').map(c => c.pin.file);
    if (missing.length) {
      return source.bundled
        ? {
            ...base,
            ...from,
            state: 'missing',
            files: missing,
            lastError: bundledMissingMessage(missing),
          }
        : { ...base, ...withError, ...from, state: 'missing', files: missing };
    }
    return { ...base, ...withError, ...from, state: source.bundled ? 'bundled' : 'downloaded' };
  } catch (error) {
    return {
      ...base,
      ...from,
      state: 'missing',
      lastError: error instanceof Error ? error.message : 'the model files could not be read',
    };
  }
}

/* ------------------------------------ the model ------------------------------------ */

let scorerPromise: Promise<NudityScorer> | null = null;
let lastFailureAt = 0;
let lastFailure = '';
let backend: 'onnxruntime-node' | 'onnxruntime-web' | 'test' | null = null;
let loadedFrom: 'bundled' | 'downloaded' | null = null;

/** preprocessor_config.json's rescale_factor (1/255), as transformers.js applies it. */
const NUDITY_RESCALE = 0.00392156862745098;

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
      // In float32 steps, as transformers.js does it (rescale_factor, then mean and std): the
      // 8-bit model's scores move by up to ~0.01 on a last-bit difference in its input.
      const rescaled = Math.fround(resized.data[index * channels + channel]! * NUDITY_RESCALE);
      out[channel * plane + index] = (rescaled - 0.5) / 0.5;
    }
  }
  return out;
}

/** What this file uses of onnxruntime (onnxruntime-node and onnxruntime-web share this API). */
type OrtRuntime = {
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

/**
 * A session made from the bytes the model integrity check hashed (never a second read of the
 * file), fed by nudityInputTensor: one scorer for both runtimes.
 */
async function sessionScorer(
  ort: OrtRuntime,
  model: Buffer,
  executionProvider: 'cpu' | 'wasm'
): Promise<NudityScorer> {
  const session = await ort.InferenceSession.create(new Uint8Array(model), {
    executionProviders: [executionProvider],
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

/**
 * onnxruntime-node, on the checked bytes: no other file is read and no server is asked. (Earlier
 * versions loaded it through transformers.js's pipeline(), whose own file lookup does not follow
 * local_files_only, and which read the weights from disk again after the check.)
 */
async function nativeScorer(model: Buffer): Promise<NudityScorer> {
  const ort = (await import('onnxruntime-node')) as unknown as OrtRuntime;
  return sessionScorer(ort, model, 'cpu');
}

/** onnxruntime-web (WebAssembly) where onnxruntime-node can't load (the Alpine Docker image). */
async function wasmScorer(model: Buffer): Promise<NudityScorer> {
  // @ts-expect-error -- its typings can't be reached through its package.json "exports".
  const ort = (await import('onnxruntime-web')) as OrtRuntime & {
    env: { wasm: { numThreads: number } };
  };
  ort.env.wasm.numThreads = Math.max(1, Math.min(4, os.cpus().length));
  return sessionScorer(ort, model, 'wasm');
}

/** Why the reads run on WebAssembly (null on onnxruntime-node): a log line and Settings say it. */
let backendWhy: string | null = null;

/** Tests: onnxruntime-node failing to start, to check the fallback is said. */
export type NativeScorerOverride = (model: Buffer) => Promise<NudityScorer>;

async function loadScorer(): Promise<NudityScorer> {
  if (testDeps?.scorer) return testDeps.scorer();
  if (Date.now() - lastFailureAt < RETRY_AFTER_MS) {
    throw new Error(lastFailure || 'the picture check model is not available');
  }
  if (!scorerPromise) {
    scorerPromise = (async () => {
      // The model integrity check, on every load: every file hashed against its pin.
      const files = await ensureModelFiles();
      const from = files.bundled ? ('bundled' as const) : ('downloaded' as const);
      if (testDeps?.runtime) {
        const scorer = await testDeps.runtime(files);
        backend = 'test';
        loadedFrom = from;
        return scorer;
      }
      // CASTCUT_NUDITY_BACKEND=wasm: the Docker image's runtime on any install (to compare).
      let why: string;
      if (process.env.CASTCUT_NUDITY_BACKEND?.trim().toLowerCase() === 'wasm') {
        why = 'asked for (CASTCUT_NUDITY_BACKEND=wasm)';
      } else {
        try {
          const scorer = await (testDeps?.native ?? nativeScorer)(files.weights);
          backend = 'onnxruntime-node';
          backendWhy = null;
          loadedFrom = from;
          return scorer;
        } catch (error) {
          why = `onnxruntime-node could not start: ${error instanceof Error ? error.message : String(error)}`;
        }
      }
      const scorer = await wasmScorer(files.weights);
      backend = 'onnxruntime-web';
      backendWhy = why;
      loadedFrom = from;
      console.warn(`[picture check] reading on onnxruntime-web (WebAssembly): ${why}`);
      return scorer;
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
let refusedSwitchLogged = false;

/** The e2e words-only switch set outside a Playwright build: refused, and said so once. */
function noteRefusedE2eSwitch(): void {
  if (refusedSwitchLogged || !pictureCheckE2eSwitchSet() || isPlaywrightBuild()) return;
  refusedSwitchLogged = true;
  console.warn(
    '[picture check] CASTCUT_E2E_PICTURE_CHECK_WORDS_ONLY is a test-build setting and is ignored here: every take is still checked.'
  );
}

/**
 * For Settings and the page: is the model on (`enabled`), which runtime it uses, the last
 * failure, and `wordsOnly` — the e2e harness's switch (takes read by their words only; never true
 * outside a Playwright build). `enabled: false` without `wordsOnly` is the model switched off:
 * every take then goes to the adult check.
 */
export function nudityClassifierStatus(): {
  enabled: boolean;
  wordsOnly: boolean;
  loaded: boolean;
  backend: string | null;
  /** Why the reads run on onnxruntime-web rather than onnxruntime-node (absent otherwise). */
  backendWhy?: string;
  lastError?: string;
} {
  noteRefusedE2eSwitch();
  const wordsOnly = pictureCheckWordsOnly();
  return {
    enabled: nudityClassifierEnabled() && !nudityModelSwitchedOff(),
    wordsOnly,
    loaded: backend !== null,
    backend,
    ...(backend === 'onnxruntime-web' && backendWhy ? { backendWhy } : {}),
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

/** A temp copy for ffmpeg, removed by `done`; a file is read where it is. */
async function tempVideo(
  bytes: Buffer | string
): Promise<{ file: string; done: () => Promise<void> }> {
  if (typeof bytes === 'string') return { file: bytes, done: async () => {} };
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'castcut-picture-check-'));
  const file = path.join(dir, 'clip');
  await fs.writeFile(/* turbopackIgnore: true */ file, bytes);
  return { file, done: () => fs.rm(dir, { recursive: true, force: true }).catch(() => {}) };
}

/** A file's first bytes. */
async function headOf(file: string): Promise<Uint8Array> {
  const handle = await fs.open(/* turbopackIgnore: true */ file, 'r');
  try {
    const { buffer, bytesRead } = await handle.read(Buffer.alloc(16), 0, 16, 0);
    return buffer.subarray(0, bytesRead);
  } finally {
    await handle.close();
  }
}

/**
 * The picture in `bytes` (or in the file at that path): a still (sharp), an animated WebP / GIF (sharp, by page — ffmpeg can't
 * read animated WebP), or a video (ffmpeg). Null when none of them can read it.
 */
async function openPictureSourceDefault(
  bytes: Buffer | string
): Promise<(PictureSource & { done?: () => Promise<void> }) | null> {
  let pages = 1;
  let delays: number[] | undefined;
  let sharpReads = false;
  try {
    const head = typeof bytes === 'string' ? await headOf(bytes) : bytes;
    const meta = await sharp(bytes, { animated: isAnimatedImage(head) }).metadata();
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

async function openPictureSource(
  input: PictureInput
): Promise<(PictureSource & { done?: () => Promise<void> }) | null> {
  const bytes = input instanceof Uint8Array ? Buffer.from(input) : input.path;
  if (!testDeps?.openSource) return openPictureSourceDefault(bytes);
  return testDeps.openSource(typeof bytes === 'string' ? await fs.readFile(bytes) : bytes);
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
export async function classifyPictureBytes(input: PictureInput): Promise<NudityRead> {
  const file = input instanceof Uint8Array ? null : input;
  const sha256 = file ? file.sha256 : sha256Hex(input as Uint8Array);
  // The model switched off (CASTCUT_NUDITY_CLASSIFIER=off): never fetched or run, and no read is
  // 'unknown' — the take goes to the adult check, never let through (fail closed).
  if (nudityModelSwitchedOff()) {
    noteRefusedE2eSwitch();
    return { flag: 'unknown', why: PICTURE_CHECK_OFF_WHY, sha256 };
  }
  const known = readCache.get(sha256);
  if (known) return { ...known, sha256, cached: true };
  let source: Awaited<ReturnType<typeof openPictureSource>> = null;
  try {
    source = await withTimeout(openPictureSource(input), FRAME_TIMEOUT_MS * 2, 'decoding');
    if (!source) return { flag: 'unknown', why: 'the file could not be decoded', sha256 };
    const ready = source;
    const read = await withTimeout(
      loadScorer().then(scorer => readSource(ready, scorer)),
      ready.kind === 'clip' ? CLIP_READ_TIMEOUT_MS : STILL_READ_TIMEOUT_MS,
      'the picture check'
    );
    if (file && !file.unchanged()) {
      return { flag: 'unknown', why: 'its file changed while it was read', sha256 };
    }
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
export async function pictureFrameAt(input: PictureInput, at: number): Promise<Buffer | null> {
  let source: Awaited<ReturnType<typeof openPictureSource>> = null;
  try {
    source = await openPictureSource(input);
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
  bytes: PictureInput,
  given: readonly number[] | null | undefined
): Promise<{ motion: boolean; times: number[] }> {
  const valid = (given ?? []).filter(value => Number.isFinite(value) && value >= 0).slice(0, 4);
  const source = await openPictureSource(bytes).catch(() => null);
  await source?.done?.();
  if (!source || source.kind === 'still') return { motion: false, times: [] };
  if (valid.length) return { motion: true, times: valid };
  // Not told which: the picture check picks (or, when it can't run, the first, middle and last).
  const read = await classifyPictureBytes(bytes);
  if (read.top?.length) return { motion: true, times: read.top };
  const samples = source.samples.map(sample => sample.at);
  const picks = [samples[0], samples[Math.floor(samples.length / 2)], samples[samples.length - 1]];
  return {
    motion: true,
    times: [...new Set(picks.filter((value): value is number => typeof value === 'number'))],
  };
}

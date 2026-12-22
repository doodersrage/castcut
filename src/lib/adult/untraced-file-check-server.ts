/**
 * Server: the check of a ComfyUI file no one could be traced to (untraced-file-check.ts), started
 * by the file reader (/api/comfyui/view) the first time the file is opened. One read per file and
 * content: the result is kept by file key and sha256 (sqlite/comfy-file-owners.ts
 * comfy_file_checks), and a file waiting for its read is read once. Reads run one at a time in the
 * background; the reader never waits for them.
 *
 * The hold is kept in the shared ('global') adult register under `untraced:<file key>`: every
 * route that sends media out refuses it for every user while it is pending or withheld.
 */

import { refreshPictureCheckReady } from './picture-check-ready-server';
import { adultFileKey } from '@/lib/gallery/adult-check';
import { recordAdultHeldFile } from '@/lib/sqlite/adult-held';
import { SERVER_CHECK_HOLD_WHY } from './untraced-waiting';
import { settlePictureCheckIntents } from '@/lib/sqlite/picture-check-intents';
import {
  readComfyFileCheck,
  writeComfyFileCheck,
  type ComfyFileCheckState,
  type ComfyFileRef,
} from '@/lib/sqlite/comfy-file-owners';
import type { AdultGateVisionResult } from './adult-appearance-gate-server';
import type { NudityRead } from './nudity-classifier';
import { nudityClassifierEnabled } from './nudity-classifier';
import { UNTRACED_RETRY_AFTER_MS } from './untraced-waiting';
import { checkUntracedFile, type UntracedFileVerdict } from './untraced-file-check';
import {
  fileJobIds,
  gateFileKey,
  jobGraphRating,
  readGateVerdict,
  writeGateVerdict,
} from './server-verdict-server';

/**
 * An app-queued job's output whose graph (as the server sent it) has adult words: the gate was
 * needed, so only a gate verdict lets it go (P3 ruling 5). Never throws (no: false).
 */
function gateNeededFor(file: ComfyFileRef, engine?: string | null): boolean {
  if (engine?.trim()) return false;
  try {
    return fileJobIds(file).some(id => jobGraphRating(id) === 'adult');
  } catch {
    return false;
  }
}

/** Files waiting for their read; more are held and read on a later open. */
const QUEUE_MAX = 200;
/** Bytes kept with a waiting file up to this size; a bigger file is fetched again when read. */
const KEEP_BYTES_MAX = 8 * 1024 * 1024;

export { UNTRACED_RETRY_AFTER_MS } from './untraced-waiting';

export type UntracedCheckDeps = {
  classify: (bytes: Uint8Array) => Promise<NudityRead>;
  /** One picture (a data URL) put to the vision model. */
  ask: (imageDataUrl: string) => Promise<AdultGateVisionResult>;
  /** A clip's frames to the gate (null: the bytes are a still). */
  askClip: (
    bytes: Uint8Array,
    frames: readonly number[],
    ask: (imageDataUrl: string) => Promise<AdultGateVisionResult>
  ) => Promise<AdultGateVisionResult | null>;
  passes: (reply: AdultGateVisionResult['reply']) => boolean;
  log: (line: string) => void;
};

let testDeps: Partial<UntracedCheckDeps> | null = null;

/** Tests: stand-ins for the classifier, the vision model and the log. */
export function setUntracedCheckDepsForTests(deps: Partial<UntracedCheckDeps> | null): void {
  testDeps = deps;
  for (const item of queue.splice(0)) item.onDone?.();
  waiting.clear();
}

async function resolveDeps(): Promise<UntracedCheckDeps> {
  const loaded: Partial<UntracedCheckDeps> = { ...(testDeps ?? {}) };
  if (!loaded.classify) {
    const { classifyPictureBytes } = await import('./nudity-classifier-server');
    loaded.classify = classifyPictureBytes;
  }
  if (!loaded.ask) {
    const { askAdultAppearanceVision } = await import('./adult-appearance-gate-server');
    loaded.ask = imageDataUrl => askAdultAppearanceVision({ imageDataUrl });
  }
  if (!loaded.askClip || !loaded.passes) {
    const gate = await import('./clip-frame-gate-server');
    loaded.askClip ??= (bytes, frames, ask) =>
      gate.askAboutClipFrames(Buffer.from(bytes), [...frames], ask);
    loaded.passes ??= gate.frameReplyPasses;
  }
  loaded.log ??= line => console.info(line);
  return loaded as UntracedCheckDeps;
}

type Waiting = {
  id: string;
  file: Required<ComfyFileRef>;
  fileKey: string;
  /** Its own record: the hold's id in the register and the check's key (scoped by engine). */
  holdId: string;
  checkKey: string;
  sha256: string;
  mime: string;
  load: () => Promise<Uint8Array>;
  /** The picture check's read already made of these bytes (not read again). */
  read?: NudityRead;
  /** Only the gate lets it go (gateNeededFor). */
  needsGate?: boolean;
  /** A job's output the app queued (its hold says it waits for the server's check). */
  traced?: boolean;
  /** Called once its check has run (or the queue was cleared). */
  onDone?: () => void;
};

const queue: Waiting[] = [];
const waiting = new Set<string>();
let draining: Promise<void> | null = null;

/**
 * The register's record id of an untraced file. Another engine's output (Fal, Luma, Diffusers…)
 * carries its engine: file keys don't name the engine, so a ComfyUI file and an engine's under
 * the same name keep their own holds, and one's check never takes the other's hold off.
 */
export function untracedHoldId(fileKey: string, engine?: string | null): string {
  const scope = engine?.trim();
  return scope ? `untraced:${scope}:${fileKey}` : `untraced:${fileKey}`;
}

/** The key an untraced file's check is kept under (comfy_file_checks), scoped as its hold. */
export function untracedCheckKey(fileKey: string, engine?: string | null): string {
  const scope = engine?.trim();
  return scope ? `${scope}:${fileKey}` : fileKey;
}

/** A hold that couldn't be written: the file isn't shown (the reader answers 503). */
export class UntracedHoldFailed extends Error {
  constructor(cause: unknown) {
    super(
      `the adult check hold could not be recorded${cause instanceof Error ? ` (${cause.message})` : ''}`,
      { cause }
    );
    this.name = 'UntracedHoldFailed';
  }
}

let holdFailures = 0;
let lastHoldFailure = '';

/** Holds that couldn't be written since the server started. */
export function untracedHoldFailureCount(): number {
  return holdFailures;
}

/**
 * Write (or take off) an untraced file's hold. Never silent: a failed write is counted, logged
 * (the first, every 100th, and when the reason changes) and thrown, so nothing is served on it.
 */
function hold(
  item: Pick<Waiting, 'file' | 'holdId'> & { traced?: boolean },
  state: 'pending' | 'withheld' | null,
  sha256: string
) {
  try {
    // '' : the shared register — held for every user's routes out. An output of a job the app
    // queued says so (its waiting is said as the server's picture check, not as untraced).
    recordAdultHeldFile(
      '',
      item.holdId,
      { file: item.file, sha256 },
      state,
      state === 'pending' && item.traced ? SERVER_CHECK_HOLD_WHY : undefined
    );
  } catch (error) {
    holdFailures += 1;
    const failed = new UntracedHoldFailed(error);
    if (holdFailures === 1 || holdFailures % 100 === 0 || failed.message !== lastHoldFailure) {
      lastHoldFailure = failed.message;
      console.error(
        `[file-owner] an untraced file's ${state ?? 'release'}: ${failed.message} — ${holdFailures} failed so far`
      );
    }
    throw failed;
  }
}

/**
 * The file was opened and no one could be traced to it: its state now ('pending' until read),
 * and its read queued the first time. `load` gives its bytes (the reader's own, or a fetch).
 */
export function ensureUntracedFileCheck(input: {
  file: ComfyFileRef;
  sha256: string;
  mime?: string;
  load: () => Promise<Uint8Array>;
  now?: number;
  /** Another engine's output: its engine id (its own hold and check record). Unset: ComfyUI's. */
  engine?: string | null;
  /**
   * Queue it again even though a check of it started lately (one a restart cut short — at
   * start-up, for a picture an MCP client is waiting on: picture-check-intents.ts).
   */
  requeue?: boolean;
  /** The picture check's read already made of these bytes: the queued check starts at the gate. */
  read?: NudityRead;
  /** Called once its check has run, when this call queued it (untracedCheckWaiting says so). */
  onDone?: () => void;
  /** An output of a job the app queued, checked before it first leaves (P3 ruling 5). */
  traced?: boolean;
}): ComfyFileCheckState {
  // Switched off: nothing reads it and nothing holds it (the owner rule still applies).
  if (!nudityClassifierEnabled()) return 'clear';
  const fileKey = adultFileKey(input.file);
  if (!fileKey || !input.sha256) return 'pending';
  const now = input.now ?? Date.now();
  const holdId = untracedHoldId(fileKey, input.engine);
  const checkKey = untracedCheckKey(fileKey, input.engine);
  const id = `${checkKey}|${input.sha256}`;
  let known: ReturnType<typeof readComfyFileCheck> = null;
  try {
    known = readComfyFileCheck(checkKey, input.sha256);
  } catch {
    known = null;
  }
  const needsGate = gateNeededFor(input.file, input.engine);
  if (needsGate) {
    // A clean picture read isn't enough: only the gate's own verdict on these bytes.
    const gate = readGateVerdict(gateFileKey(input.file), input.sha256);
    if (gate?.state === 'withheld' || known?.state === 'withheld') return 'withheld';
    if (gate?.state === 'clear' && (gate.asked.has('age') || gate.asked.has('frames'))) {
      return 'clear';
    }
    if (known?.state === 'clear') known = { ...known, state: 'pending' };
  }
  if (known && known.state !== 'pending') return known.state;
  if (waiting.has(id)) return 'pending';
  if (known && !input.requeue && now - known.at < UNTRACED_RETRY_AFTER_MS) return 'pending';
  const file = {
    filename: input.file.filename?.trim() ?? '',
    subfolder: input.file.subfolder?.trim() ?? '',
    type: input.file.type?.trim() || 'output',
  };
  // Held from this moment, before the reader sends a byte; a hold that can't be written throws
  // (UntracedHoldFailed), and the reader doesn't send it.
  hold({ file, holdId, traced: input.traced === true }, 'pending', input.sha256);
  try {
    writeComfyFileCheck(checkKey, input.sha256, 'pending', 'waiting for the picture check', now);
  } catch {
    // read again on the next open
  }
  if (queue.length >= QUEUE_MAX) return 'pending';
  waiting.add(id);
  queue.push({
    id,
    file,
    fileKey,
    holdId,
    checkKey,
    sha256: input.sha256,
    mime: input.mime ?? 'image/png',
    load: input.load,
    ...(input.read ? { read: input.read } : {}),
    ...(needsGate ? { needsGate: true } : {}),
    ...(input.traced ? { traced: true } : {}),
    ...(input.onDone ? { onDone: input.onDone } : {}),
  });
  // Said with what waits (picture-check-ready-server.ts).
  if (!testDeps) void refreshPictureCheckReady();
  draining ??= drain().finally(() => {
    draining = null;
  });
  return 'pending';
}

/**
 * The picture check's read of these bytes, now (the classifier with its own time limits, or the
 * tests' stand-in). A read that fails is 'unknown', never clean. Never throws.
 */
export async function readPictureBytesNow(bytes: Uint8Array): Promise<NudityRead> {
  try {
    const deps = await resolveDeps();
    return await deps.classify(bytes);
  } catch (error) {
    return {
      flag: 'unknown',
      why: error instanceof Error ? error.message : 'the picture check failed',
    };
  }
}

/** Is the check of this content under this key queued or running now? */
export function untracedCheckWaiting(checkKey: string, sha256: string): boolean {
  return waiting.has(`${checkKey}|${sha256}`);
}

/** Tests: wait until every queued read has run. */
export async function untracedChecksIdle(): Promise<void> {
  while (draining) await draining;
}

async function drain(): Promise<void> {
  const deps = await resolveDeps();
  for (let item = queue.shift(); item; item = queue.shift()) {
    try {
      await runOne(item, deps);
    } catch (error) {
      deps.log(`[file-owner] untraced file check failed: ${String(error)}`);
    } finally {
      waiting.delete(item.id);
      item.onDone?.();
    }
  }
}

async function runOne(item: Waiting, deps: UntracedCheckDeps): Promise<UntracedFileVerdict> {
  let bytes: Promise<Uint8Array> | null = null;
  const fileBytes = () => (bytes ??= item.load());
  const verdict = await checkUntracedFile({
    hold: (state, sha256) => hold(item, state, sha256 ?? item.sha256),
    classify: async () => item.read ?? deps.classify(await fileBytes()),
    gate: async frames => {
      const data = await fileBytes();
      const clip = await deps.askClip(data, frames, deps.ask);
      if (clip) return clip;
      return deps.ask(`data:${item.mime};base64,${Buffer.from(data).toString('base64')}`);
    },
    passes: deps.passes,
    ...(item.needsGate ? { needsGate: true } : {}),
  });
  try {
    writeComfyFileCheck(item.checkKey, item.sha256, verdict.state, verdict.reason);
    // The gate's own pass (or a plain fail) is kept as a gate verdict too (P3).
    const gateKey = gateFileKey(item.file);
    if (gateKey && (verdict.gated || verdict.state === 'withheld')) {
      writeGateVerdict(gateKey, item.sha256, verdict.state, ['age'], verdict.reason);
    }
  } catch {
    // the hold stands; read again on a later open
  }
  // A Gallery picture an MCP client asked for waits on this answer: withheld holds its entry.
  settlePictureCheckIntents(item.checkKey, item.sha256, verdict.state);
  if (verdict.state !== 'clear') {
    deps.log(`[file-owner] an untraced file is ${verdict.state}: ${verdict.reason}`);
  }
  return verdict;
}

/** Bytes to keep with a waiting file (small ones), else null: fetched again when read. */
export function keepableBytes(bytes: Uint8Array): Uint8Array | null {
  return bytes.byteLength <= KEEP_BYTES_MAX ? bytes : null;
}

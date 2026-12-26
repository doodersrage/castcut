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
import { adultFileKeyNeedsFullCheck, recordAdultHeldFile } from '@/lib/sqlite/adult-held';
import { SERVER_CHECK_HOLD_WHY } from './untraced-waiting';
import { addServerNotice } from '@/lib/sqlite/server-notices';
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
  fileJobIdsByKey,
  gateKeyOf,
  jobGraphRating,
  readGateVerdict,
  writeFileCheckUnlessWithheld,
  writeGateVerdict,
} from './server-verdict-server';

/**
 * An app-queued job's output whose graph (as the server sent it) has adult words: the gate was
 * needed, so only a gate verdict lets it go (P3 ruling 5). Never throws (no: false).
 */
export function gateNeededFor(fileKey: string, engine?: string | null): boolean {
  if (engine?.trim()) return false;
  if (adultFileKeyNeedsFullCheck(fileKey)) return true;
  try {
    return fileJobIdsByKey(fileKey).some(id => jobGraphRating(id) === 'adult');
  } catch {
    return false;
  }
}

/** Files waiting for their read; more are held and read on a later open. */
const QUEUE_MAX = 200;
/** A check's reason until its first answer. */
const NEVER_READ = 'waiting for the picture check';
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
  /** The accounts it is a kept picture of ('' without sign-in): told if it is withheld. */
  keptBy: Set<string>;
  /** A second look (the last read gave no final answer): when that answer was. */
  answeredAt?: number;
  /** Called once its check has run, it lost its place, or the queue was cleared. */
  onDone?: () => void;
};

const queue: Waiting[] = [];
const waiting = new Map<string, Waiting>();
let draining: Promise<void> | null = null;

/**
 * The next to read: files never read as they came, then second looks, longest-ago answer first.
 * A whole library is asked about in the same order each time: without this the same second looks
 * take every place, and the files behind them are never read.
 */
function takeNext(): Waiting | undefined {
  let next = 0;
  for (let at = 1; at < queue.length && queue[next]!.answeredAt !== undefined; at += 1) {
    if ((queue[at]!.answeredAt ?? -1) < queue[next]!.answeredAt!) next = at;
  }
  return queue.splice(next, 1)[0];
}

/**
 * Is there a place? In a full queue the second look answered last gives up its own to a file never
 * read, or to one answered before it. It stays held, and the next ask may queue it again.
 */
function placeFor(answeredAt: number | undefined): boolean {
  if (queue.length < QUEUE_MAX) return true;
  let last = 0;
  queue.forEach((item, at) => {
    if ((item.answeredAt ?? -1) > (queue[last]!.answeredAt ?? -1)) last = at;
  });
  const lost = queue[last]!;
  if (lost.answeredAt === undefined || (answeredAt ?? -1) >= lost.answeredAt) return false;
  queue.splice(last, 1);
  waiting.delete(lost.id);
  try {
    const known = readComfyFileCheck(lost.checkKey, lost.sha256);
    if (known?.state === 'pending') {
      writeComfyFileCheck(lost.checkKey, lost.sha256, 'pending', known.reason, lost.answeredAt);
    }
  } catch {
    // asked about again after the retry time
  }
  lost.onDone?.();
  return true;
}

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
  item: Pick<Waiting, 'file' | 'fileKey' | 'holdId'> & { traced?: boolean },
  state: 'pending' | 'withheld' | null,
  sha256: string
): boolean {
  try {
    // '' : the shared register — held for every user's routes out. An output of a job the app
    // queued says so (its waiting is said as the server's picture check, not as untraced).
    return recordAdultHeldFile(
      '',
      item.holdId,
      { file: item.file, fileKey: item.fileKey, sha256 },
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
  /**
   * The key of the file these bytes are a copy of, when only its key is known (a kept copy's link:
   * kept-copy-server.ts): checked, held and let go as that file, not as `file`.
   */
  fileKey?: string;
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
  /** Only the gate lets it go, whatever the file's own job says (a copy of a job's output). */
  needsGate?: boolean;
  /** A kept picture: whose it is ('' without sign-in), told if its check withholds it. */
  keptBy?: string;
}): ComfyFileCheckState {
  // Switched off: nothing reads it and nothing holds it (the owner rule still applies).
  if (!nudityClassifierEnabled()) return 'clear';
  const fileKey = input.fileKey ?? adultFileKey(input.file);
  if (!fileKey || !input.sha256) return 'pending';
  const now = input.now ?? Date.now();
  const holdId = untracedHoldId(fileKey, input.engine);
  const checkKey = untracedCheckKey(fileKey, input.engine);
  const id = `${checkKey}|${input.sha256}`;
  // The gate's answer on these bytes comes first.
  if (readGateVerdict(gateKeyOf(fileKey), input.sha256)?.state === 'withheld') return 'withheld';
  let known: ReturnType<typeof readComfyFileCheck> = null;
  try {
    known = readComfyFileCheck(checkKey, input.sha256);
  } catch {
    known = null;
  }
  const needsGate = input.needsGate === true || gateNeededFor(fileKey, input.engine);
  if (needsGate) {
    // A clean picture read isn't enough: only the gate's own verdict on these bytes.
    const gate = readGateVerdict(gateKeyOf(fileKey), input.sha256);
    if (gate?.state === 'withheld' || known?.state === 'withheld') return 'withheld';
    if (gate?.state === 'clear' && (gate.asked.has('age') || gate.asked.has('frames'))) {
      return 'clear';
    }
    if (known?.state === 'clear') known = { ...known, state: 'pending', reason: NEVER_READ };
  }
  if (known && known.state !== 'pending') return known.state;
  const running = waiting.get(id);
  if (running) {
    if (input.keptBy !== undefined) running.keptBy.add(input.keptBy);
    return 'pending';
  }
  if (known && !input.requeue && now - known.at < UNTRACED_RETRY_AFTER_MS) return 'pending';
  const file = {
    filename: input.file.filename?.trim() ?? '',
    subfolder: input.file.subfolder?.trim() ?? '',
    type: input.file.type?.trim() || 'output',
  };
  // Held from this moment, before the reader sends a byte; a hold that can't be written throws
  // (UntracedHoldFailed), and the reader doesn't send it.
  hold({ file, fileKey, holdId, traced: input.traced === true }, 'pending', input.sha256);
  // No room for it now: held all the same, and queued by the next ask, not after the retry time.
  // An earlier answer is kept with its reason: only its time changes, so a restart still knows it.
  const answered = known && known.reason !== NEVER_READ ? known : null;
  const full = !placeFor(answered?.at);
  if (full && answered) return 'pending';
  try {
    writeComfyFileCheck(
      checkKey,
      input.sha256,
      'pending',
      answered ? answered.reason : NEVER_READ,
      full ? now - UNTRACED_RETRY_AFTER_MS : now
    );
  } catch {
    // read again on the next open
  }
  if (full) return 'pending';
  const item: Waiting = {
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
    ...(answered ? { answeredAt: answered.at } : {}),
    keptBy: new Set(input.keptBy !== undefined ? [input.keptBy] : []),
    ...(input.onDone ? { onDone: input.onDone } : {}),
  };
  waiting.set(id, item);
  queue.push(item);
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
  for (let item = takeNext(); item; item = takeNext()) {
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

/** Said once a day to the account whose kept pictures the check withheld. */
function noticeKeptWithheld(owner: string): void {
  addServerNotice({
    key: `kept-withheld:${owner}:${new Date().toISOString().slice(0, 10)}`,
    owner,
    title: 'Kept pictures were withheld',
    body:
      "The picture check didn't pass them, so they aren't shown or sent out. " +
      'The files are still on the server. A Pictures backup says how many.',
    tone: 'danger',
  });
}

async function runOne(item: Waiting, deps: UntracedCheckDeps): Promise<UntracedFileVerdict> {
  let bytes: Promise<Uint8Array> | null = null;
  const fileBytes = () => (bytes ??= item.load());
  // Only the hold this check was about is taken off (recordAdultHeldFile).
  let stays = false;
  const checked = await checkUntracedFile({
    hold: (state, sha256) => {
      if (!hold(item, state, sha256 ?? item.sha256)) stays = true;
    },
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
  let verdict: UntracedFileVerdict =
    stays && checked.state === 'clear'
      ? { state: 'pending', reason: 'its hold changed while it was checked', read: checked.read }
      : checked;
  try {
    // A stored 'withheld' for these bytes has the last word.
    if (!writeFileCheckUnlessWithheld(item.checkKey, item.sha256, verdict.state, verdict.reason)) {
      verdict = { state: 'withheld', reason: 'another check withheld it', read: checked.read };
    }
    // The gate's own pass (or a plain fail) is kept as a gate verdict too (P3).
    const gateKey = gateKeyOf(item.fileKey);
    if (verdict.gated || verdict.state === 'withheld') {
      writeGateVerdict(gateKey, item.sha256, verdict.state, ['age'], verdict.reason);
    }
  } catch {
    // the hold stands; read again on a later open
  }
  // A Gallery picture an MCP client asked for waits on this answer: withheld holds its entry.
  settlePictureCheckIntents(item.checkKey, item.sha256, verdict.state);
  if (verdict.state === 'withheld') for (const owner of item.keptBy) noticeKeptWithheld(owner);
  if (verdict.state !== 'clear') {
    deps.log(`[file-owner] an untraced file is ${verdict.state}: ${verdict.reason}`);
  }
  return verdict;
}

/** Bytes to keep with a waiting file (small ones), else null: fetched again when read. */
export function keepableBytes(bytes: Uint8Array): Uint8Array | null {
  return bytes.byteLength <= KEEP_BYTES_MAX ? bytes : null;
}

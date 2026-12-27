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
import { sha256Hex } from '@/lib/gallery/adult-seal-server';
import {
  adultFileKeyNeedsFullCheck,
  galleryRowsOnFullCheck,
  liftAdultHeldFile,
  readAdultHeldRegister,
  recordAdultHeldFile,
} from '@/lib/sqlite/adult-held';
import { SERVER_CHECK_HOLD_WHY } from './untraced-waiting';
import { addServerNotice } from '@/lib/sqlite/server-notices';
import { settlePictureCheckIntents } from '@/lib/sqlite/picture-check-intents';
import {
  comfyFileCheckOpen,
  readComfyFileCheck,
  writeComfyFileCheck,
  type ComfyFileCheckState,
  type ComfyFileRef,
} from '@/lib/sqlite/comfy-file-owners';
import type { AdultGateVisionResult } from './adult-appearance-gate-server';
import type { NudityRead } from './nudity-classifier';
import { nudityClassifierEnabled } from './nudity-classifier';
import { UNTRACED_RETRY_AFTER_MS } from './untraced-waiting';
import {
  checkUntracedFile,
  GATE_PASSED_REASON,
  FILE_CHANGED,
  hadNoUsableAnswer,
  NEVER_READ,
  reasonToKeep,
  sawNobodyIn,
  type UntracedFileVerdict,
} from './untraced-file-check';
import {
  anyAdultRating,
  bareAnswerStands,
  fileAskedAboutBareSkin,
  GATE_BARE_PENDING_WHY,
  fileJobIdsByKey,
  gateAskedLately,
  gateKeyOf,
  gateVerdictCovers,
  judgeGateResult,
  jobGraphRating,
  readFileJobIds,
  readGateVerdict,
  refusedContents,
  sceneMustStayClothed,
  stillQuestionsFor,
  gateAnswersOnFile,
  gateWithheldFile,
  passedFileRefusedSince,
  readAsCleanFile,
  writeFileCheckUnlessWithheld,
  writeGateVerdict,
  type GateAsked,
  type GateVerdict,
} from './server-verdict-server';

/**
 * The gate was needed for this file, so only a gate verdict lets it go (P3 ruling 5): the graph of
 * its job (as the server sent it) has adult words, or its scene has an adult rating or must stay
 * clothed (jobNeedsGate), or a Gallery row that names it asks for it
 * (galleryRowsOnFullCheck), or the graph of the job such a row names. Never throws: an answer that
 * can't be had is yes.
 */
export function gateNeededFor(fileKey: string, engine?: string | null): boolean {
  if (engine?.trim()) return false;
  if (adultFileKeyNeedsFullCheck(fileKey)) return true;
  try {
    const rows = galleryRowsOnFullCheck(fileKey);
    return rows.needed || [...readFileJobIds(fileKey), ...rows.jobs].some(jobNeedsGate);
  } catch {
    return true;
  }
}

/**
 * What the server's own record of a job says: adult words in its graph, or a scene that has an
 * adult rating or must stay clothed. Throws when its graph or rating can't be read.
 */
const jobNeedsGate = (id: string): boolean =>
  jobGraphRating(id) === 'adult' || sceneMustStayClothed([id]) || anyAdultRating([id]);

/**
 * Does the full check's "yes" cover all this file needs: a clip's frames, or the age question and,
 * unless the graph of a job it is known by says otherwise, the bare-skin one? What can't be told: no.
 */
function gateCoversFile(gate: GateVerdict, fileKey: string): boolean {
  if (gateVerdictCovers(gate, { clip: true, bare: false })) return true;
  try {
    const jobs = { own: readFileJobIds(fileKey), page: galleryRowsOnFullCheck(fileKey).jobs };
    const clothed = sceneMustStayClothed([...jobs.own, ...jobs.page]);
    return gateVerdictCovers(gate, { clip: false, bare: clothed || stillQuestionsFor(jobs).bare });
  } catch {
    return false;
  }
}

/**
 * A file that can't be read now, in a film that is made already: did the server's own check pass it
 * under this very name, as strong as it needs, with no other answer waiting or refused there? Only
 * what the server stored about the file itself counts. May throw.
 */
export function storedFilePassStands(fileKey: string): boolean {
  if (comfyFileCheckOpen(fileKey) || gateWithheldFile(fileKey)) return false;
  if (passedFileRefusedSince(fileKey)) return false;
  const full = gateAnswersOnFile(fileKey);
  const passes = full.filter(answer => gateCoversFile(answer, fileKey));
  if (full.some(answer => answer.state !== 'clear' && !passes.includes(answer))) return false;
  if (full.length > 0 && passes.length === full.length) return true;
  // A clean read is enough only for a file that doesn't need the full check.
  return readAsCleanFile(fileKey) && !gateNeededFor(fileKey);
}

/** Files waiting for their read; more are held and read on a later open. */
const QUEUE_MAX = 200;
/** Bytes kept with a waiting file up to this size; a bigger file is fetched again when read. */
const KEEP_BYTES_MAX = 8 * 1024 * 1024;

export { UNTRACED_RETRY_AFTER_MS } from './untraced-waiting';

export type UntracedCheckDeps = {
  classify: (bytes: Uint8Array) => Promise<NudityRead>;
  /** One picture (a data URL) put to the vision model; `clothed`: about bare skin too. */
  ask: (imageDataUrl: string, clothed?: boolean) => Promise<AdultGateVisionResult>;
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
    loaded.ask = (imageDataUrl, clothed) =>
      askAdultAppearanceVision({ imageDataUrl, ...(clothed ? { clothed } : {}) });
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
  /** A still is asked about bare skin too (fileAskedAboutBareSkin). */
  bare?: boolean;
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

/** Is its own hold written, about these bytes or others? `unread`: the answer when that can't be told. */
function hasOwnHold(holdId: string, unread: boolean): boolean {
  try {
    return Object.hasOwn(readAdultHeldRegister('').entries, holdId);
  } catch {
    return unread;
  }
}

/** Its own hold off, if it is about these bytes; one that couldn't be taken off stands. */
function liftOwnHold(holdId: string, sha256: string): 'lifted' | 'other' | 'none' {
  try {
    return liftAdultHeldFile('', holdId, sha256);
  } catch (error) {
    console.error('[file-owner] a hold could not be taken off:', error);
    return 'other';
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
  /** Ask about bare skin too, whatever the file's own job says (a copy of a job's output). */
  bare?: boolean;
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
  // The stored answers on these bytes come first.
  if (refusedContents().has(input.sha256)) return 'withheld';
  let known: ReturnType<typeof readComfyFileCheck> = null;
  try {
    known = readComfyFileCheck(checkKey, input.sha256);
  } catch {
    known = null;
  }
  const needsGate = input.needsGate === true || gateNeededFor(fileKey, input.engine);
  const file = {
    filename: input.file.filename?.trim() ?? '',
    subfolder: input.file.subfolder?.trim() ?? '',
    type: input.file.type?.trim() || 'output',
  };
  const held = { file, fileKey, holdId, traced: input.traced === true };
  const gate = readGateVerdict(gateKeyOf(fileKey), input.sha256);
  // It read as adult and a full check saw nobody in it (its own, or its take's): that stands.
  if (
    known?.state !== 'withheld' &&
    (sawNobodyIn(known?.reason) || (gate?.state === 'pending' && sawNobodyIn(gate.why)))
  ) {
    if (!hasOwnHold(holdId, false)) hold(held, 'pending', input.sha256);
    return 'pending';
  }
  const bare = input.bare === true || (!input.engine?.trim() && fileAskedAboutBareSkin(fileKey));
  // A clip's frames are asked only the age question.
  const gateAnswered =
    gateVerdictCovers(gate, { clip: true, bare: false }) ||
    gateVerdictCovers(gate, { clip: false, bare });
  if (needsGate || known?.state !== 'clear') {
    // The gate answered on these bytes, or was asked a short while ago: it isn't asked again.
    const own = bareAnswerStands(gate) ? fileJobIdsByKey(fileKey) : null;
    const stands = own && (bare || sceneMustStayClothed(own) || stillQuestionsFor({ own }).bare);
    if (stands || (!input.requeue && (needsGate || known) && gateAskedLately(gate, now))) {
      hold(held, 'pending', input.sha256);
      return 'pending';
    }
  }
  if (needsGate) {
    // A clean picture read isn't enough: only the gate's own verdict on these bytes.
    if (known?.state === 'withheld') return 'withheld';
    if (gateAnswered) {
      if (known?.state === 'clear') return 'clear';
      // Its own check had no usable answer (or only waited for the full one), and the full check of
      // its take passed these bytes since, on every question they need: its own hold comes off
      // here, as on its own pass. Any other hold stands, and its own check looks again (below).
      if (
        !waiting.has(id) &&
        (!known || hadNoUsableAnswer(known.reason)) &&
        gate &&
        gateCoversFile(gate, fileKey)
      ) {
        const lift = liftOwnHold(holdId, input.sha256);
        if (lift === 'lifted') {
          try {
            // A stored 'withheld' has the last word.
            const why = GATE_PASSED_REASON;
            if (!writeFileCheckUnlessWithheld(checkKey, input.sha256, 'clear', why))
              return 'withheld';
          } catch {
            // asked about again after the retry time
          }
          return 'clear';
        }
        // The name is held for other bytes: theirs is never written over by a look at these.
        if (lift === 'other') return 'pending';
      }
      if (!known && !hasOwnHold(holdId, true)) return 'clear';
    }
    if (known?.state === 'clear') known = { ...known, state: 'pending', reason: NEVER_READ };
  } else if (
    bare &&
    !gateAnswered &&
    known?.state === 'clear' &&
    known.reason === GATE_PASSED_REASON
  ) {
    // Passed on the age question alone.
    known = { ...known, state: 'pending', reason: NEVER_READ };
  }
  if (known && known.state !== 'pending') return known.state;
  const running = waiting.get(id);
  if (running) {
    if (input.keptBy !== undefined) running.keptBy.add(input.keptBy);
    return 'pending';
  }
  if (known && !input.requeue && now - known.at < UNTRACED_RETRY_AFTER_MS) return 'pending';
  // Held from this moment, before the reader sends a byte; a hold that can't be written throws
  // (UntracedHoldFailed), and the reader doesn't send it.
  hold(held, 'pending', input.sha256);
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
    ...(bare ? { bare: true } : {}),
    ...(input.traced ? { traced: true } : {}),
    ...(answered ? { answeredAt: answered.at } : {}),
    keptBy: new Set(input.keptBy !== undefined ? [input.keptBy] : []),
    ...(input.onDone ? { onDone: input.onDone } : {}),
  };
  waiting.set(id, item);
  queue.push(item);
  // Said with what waits (picture-check-ready-server.ts).
  if (!testDeps) void refreshPictureCheckReady();
  draining ??= drain();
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

/**
 * Checks someone asked for that are going now. On globalThis: Next.js can load this module more than
 * once, and the background picture check has to see every copy's.
 */
const askedFor = ((
  globalThis as { __castcutAskedPictureChecks?: { going: number } }
).__castcutAskedPictureChecks ??= { going: 0 });

/** Is a picture being checked now because someone asked for it? The background check gives way. */
export function askedPictureCheckGoing(): boolean {
  return askedFor.going > 0;
}

async function drain(): Promise<void> {
  askedFor.going += 1;
  try {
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
  } finally {
    // In the same step as the last look: one queued from here on starts it again.
    draining = null;
    askedFor.going -= 1;
  }
}

/** The notices of noticeSawNobody: one per picture, by its content. */
export const ADULT_NOBODY_REVIEW_KEY = 'adult-nobody-review:';

/**
 * Told to the administrator, once per picture, whichever check answered (owned by no one, as the
 * bare-skin notice in adult-release-server.ts): it stays held, and isn't asked about again by
 * itself. `id`: the take's, or the file's fingerprint; no names, prompts or files.
 */
export function noticeSawNobody(sha256: string, id: string): void {
  addServerNotice({
    key: `${ADULT_NOBODY_REVIEW_KEY}${sha256}`,
    title: 'A picture stays held: nobody seen in it',
    body:
      'The picture check read it as adult, but the adult check saw nobody in it. It can’t leave ' +
      `the app; it can still be used inside it. (${id})`,
    tone: 'danger',
  });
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
  // An answer goes with the content it was asked about.
  let changed = false;
  const fileBytes = () =>
    (bytes ??= item.load().then(read => {
      if (sha256Hex(read) === item.sha256) return read;
      changed = true;
      throw new Error(FILE_CHANGED);
    }));
  // Only the hold this check was about is taken off (recordAdultHeldFile).
  let stays = false;
  let asked = false;
  // The questions put to the gate: a still's, or a clip's frames'.
  let questions: GateAsked[] = item.bare ? ['age', 'bare'] : ['age'];
  let checked = await checkUntracedFile({
    hold: (state, sha256) => {
      if (changed) return;
      if (!hold(item, state, sha256 ?? item.sha256)) stays = true;
    },
    classify: async () => item.read ?? deps.classify(await fileBytes()),
    gate: async frames => {
      asked = true;
      const data = await fileBytes();
      const clip = await deps.askClip(data, frames, imageDataUrl => deps.ask(imageDataUrl));
      if (clip) {
        if (item.bare) questions = ['age', 'frames'];
        return clip;
      }
      const picture = `data:${item.mime};base64,${Buffer.from(data).toString('base64')}`;
      return item.bare ? deps.ask(picture, true) : deps.ask(picture);
    },
    passes: deps.passes,
    waits: reply => {
      if (!questions.includes('bare')) return null;
      const { why } = judgeGateResult({ available: true, reply }, { bare: true });
      return why === GATE_BARE_PENDING_WHY ? why : null;
    },
    ...(item.needsGate ? { needsGate: true } : {}),
  });
  if (changed) {
    try {
      // A check's own answer about it, kept earlier, stands with its reason.
      const reason = reasonToKeep(
        readComfyFileCheck(item.checkKey, item.sha256)?.reason,
        FILE_CHANGED
      );
      writeFileCheckUnlessWithheld(item.checkKey, item.sha256, 'pending', reason);
    } catch {
      // the hold stands
    }
    deps.log(`[file-owner] an untraced file is pending: ${FILE_CHANGED}`);
    return { state: 'pending', reason: FILE_CHANGED, read: checked.read };
  }
  // Bare skin on a scene the server knows must stay clothed is a "no", as in every other check.
  if (checked.waits && sceneMustStayClothed(fileJobIdsByKey(item.fileKey))) {
    hold(item, 'withheld', item.sha256);
    checked = { state: 'withheld', reason: checked.reason, read: checked.read };
  }
  let verdict: UntracedFileVerdict =
    stays && checked.state === 'clear'
      ? { state: 'pending', reason: 'its hold changed while it was checked', read: checked.read }
      : checked;
  // Said before the answer is kept: kept, the picture isn't asked about again.
  if (sawNobodyIn(verdict.reason)) noticeSawNobody(item.sha256, `file id: ${item.fileKey}`);
  try {
    const reason =
      verdict.state === 'pending'
        ? reasonToKeep(readComfyFileCheck(item.checkKey, item.sha256)?.reason, verdict.reason)
        : verdict.reason;
    // A stored 'withheld' for these bytes has the last word.
    if (!writeFileCheckUnlessWithheld(item.checkKey, item.sha256, verdict.state, reason)) {
      verdict = { state: 'withheld', reason: 'another check withheld it', read: checked.read };
    }
    // The gate's own pass (or a plain fail) is kept as a gate verdict too (P3).
    const gateKey = gateKeyOf(item.fileKey);
    if (verdict.gated || verdict.state === 'withheld') {
      writeGateVerdict(gateKey, item.sha256, verdict.state, questions, verdict.reason);
    } else if (asked && checked.state === 'pending') {
      // No usable answer, or bare skin: the other checks of this file wait as long as this one.
      writeGateVerdict(gateKey, item.sha256, 'pending', questions, verdict.reason);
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

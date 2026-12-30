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

import { AsyncLocalStorage } from 'node:async_hooks';
import { readFile } from 'node:fs/promises';
import { refreshPictureCheckReady } from './picture-check-ready-server';
import { adultFileKey } from '@/lib/gallery/adult-check';
import { sha256Hex } from '@/lib/gallery/adult-seal-server';
import {
  adultFileKeyNeedsFullCheck,
  galleryRowsListing,
  galleryRowsOnFullCheck,
  liftAdultHeldFile,
  readAdultHeldRegister,
  recordAdultHeldFile,
} from '@/lib/sqlite/adult-held';
import { SERVER_CHECK_HOLD_WHY } from './untraced-waiting';
import { otherVersionsOf, versionsOf } from '@/lib/sqlite/picture-versions';
import { addServerNotice } from '@/lib/sqlite/server-notices';
import { settlePictureCheckIntents } from '@/lib/sqlite/picture-check-intents';
import { ownSaveMadeOf } from '@/lib/gallery/own-saves';
import {
  comfyFileCheckOpen,
  comfyFileContentsSeen,
  comfyFileOwnersByKey,
  readComfyFileCheck,
  readStoredFileCheck,
  writeComfyFileCheck,
  type ComfyFileCheckState,
  type ComfyFileRef,
} from '@/lib/sqlite/comfy-file-owners';
import { rememberNeed } from '@/lib/sqlite/db-changes';
import type { AdultGateVisionResult } from './adult-appearance-gate-server';
import type { NudityRead } from './nudity-classifier';
import {
  isCleanClipReason,
  isCleanReadReason,
  isClipRead,
  nudityClassifierEnabled,
  nudityReadReason,
} from './nudity-classifier';
import type { PictureInput } from './nudity-classifier-server';
import { UNTRACED_RETRY_AFTER_MS } from './untraced-waiting';
import {
  contentNeed,
  entryRows,
  entrySourcesNeed,
  fileSourcesNeed,
  contentMadeFromOrdinary,
  madeFromOrdinary,
  needsOfTakes,
  sourceAnswerOn,
  type OwnNeeds,
  type SourcesNeed,
  type TakeNeed,
} from './full-check-sources-server';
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
  ageUnsettled,
  anyAdultRating,
  bareAnswerStands,
  fileAskedAboutBareSkin,
  GATE_AGE_UNSETTLED_WHY,
  GATE_BARE_PENDING_WHY,
  NOT_ORDINARY_WHY,
  fileJobIdsByKey,
  gateAskedLately,
  gateKeyOf,
  gateVerdictCovers,
  judgeGateResult,
  judgeStillResult,
  jobGraphRating,
  readFileJobIds,
  readGateVerdict,
  refusedContents,
  clothedSceneOf,
  sceneMustStayClothed,
  type ClothedScene,
  stillAnswered,
  stillQuestionsFor,
  anyWaitsForPerson,
  gateAnswersOnContent,
  gateAnswersOnFile,
  gateWithheldFile,
  ordinaryNotAdult,
  ordinaryPass,
  passedFileRefusedSince,
  readAsCleanFile,
  waitsUnderOtherKeys,
  writeFileCheckUnlessWithheld,
  writeGateVerdict,
  type GateAsked,
  type GateVerdict,
} from './server-verdict-server';
import {
  NO_MODEL_RETRY_MS,
  noModelAnswered,
  noteAdultModel,
  noteAdultReply,
} from './adult-check-model-server';
import { askAboutStill, type StillQuestion } from './still-questions';

/**
 * The gate was needed for this file, so only a gate verdict lets it go (P3 ruling 5): the graph of
 * its job (as the server sent it) has adult words, or its scene has an adult rating or must stay
 * clothed (jobNeedsGate), or a Gallery row that names it asks for it
 * (galleryRowsOnFullCheck), or the graph of the job such a row names, or anything it was made from
 * needs it (full-check-sources-server.ts). Never throws: an answer that can't be had is yes.
 */
export function gateNeededFor(fileKey: string, engine?: string | null): boolean {
  return fullCheckOf(fileKey, engine).full;
}

/** gateNeededFor, without what the file was made from. May throw. */
function needsGateItself(fileKey: string): boolean {
  return rememberNeed(`full ${fileKey}`, () => readNeedsGateItself(fileKey));
}
function readNeedsGateItself(fileKey: string): boolean {
  if (adultFileKeyNeedsFullCheck(fileKey)) return true;
  const rows = galleryRowsOnFullCheck(fileKey);
  return rows.needed || [...readFileJobIds(fileKey), ...rows.jobs].some(id => jobNeedsGate(id));
}

/**
 * Does this file need the full check (gateNeededFor), and is a still asked about bare skin then: by
 * its own job (fileAskedAboutBareSkin), or by what it was made from? `now`: the content it was just
 * read as. Another engine's output: only by its sources. Never throws: not known is yes.
 */
export function fullCheckOf(fileKey: string, engine?: string | null, now?: string): SourcesNeed {
  const another = Boolean(engine?.trim());
  try {
    const sources = fileSourcesNeed(fileKey, OWN_NEEDS, now);
    const full = sources.full || (!another && needsGateItself(fileKey));
    const bare =
      sources.bare ||
      (!another &&
        // With no job of its own, it takes its sources' questions.
        (fileAskedAboutBareSkin(fileKey) || (full && sources.bySources && sources.skin === true)));
    return { full, bare };
  } catch {
    return { full: true, bare: true };
  }
}

const MOVING_NAME = /\.(?:mp4|m4v|webm|mov|mkv|avi|gif)$/i;
/** Is this a clip's name? */
export const isClipName = (name: string | null | undefined): boolean =>
  MOVING_NAME.test(name?.trim() ?? '');

/** The Gallery rows that list this file as their own, whoever's. May throw. */
const rowsWith = (fileKey: string) =>
  [...new Set(galleryRowsListing(fileKey).map(({ id }) => id))].flatMap(rowsOfEntry);

/**
 * Is this file a clip: by a name it is known by (a file's key is worked out from its name), or by
 * the server's own read of it? Not known is no. May throw.
 */
function isClipFile(fileKey: string, name?: string | null): boolean {
  if (isClipName(name)) return true;
  const named = rowsWith(fileKey).some(row =>
    (row.images ?? []).some(image => isClipName(image?.filename) && adultFileKey(image) === fileKey)
  );
  // (A pass from before that is no answer now still says what it was asked of.)
  const askedOfFrames = ({ asked, earlier }: GateVerdict) => (earlier ?? asked).has('frames');
  if (named || gateAnswersOnFile(fileKey).some(askedOfFrames)) return true;
  return readAsCleanFile(fileKey, isCleanClipReason);
}

/**
 * What a still needs before it leaves, and whether a clean picture read is enough for it (`clean`):
 * the one rule every way out goes by. It is asked about bare skin (`skin`) when a job, a Gallery row
 * or something it was made from speaks for it, unless those ask for nudity; what they ask can't be
 * told (no graph kept, from before ratings were kept): it is asked. A file with none of these, and
 * an own upload (own-saves.ts) with no job or source on record, are as fullCheckOf says. `skin` is
 * about stills; `bare` is for a clip (`clip`).
 * `of`: the Gallery entry it is a kept copy of.
 * Never throws: not known is the strictest.
 */
export function stillNeedOf(
  fileKey: string,
  options: { engine?: string | null; now?: string; of?: string; name?: string | null } = {}
): StillNeed {
  const { full, bare } = fullCheckOf(fileKey, options.engine, options.now);
  if (options.engine?.trim()) return { full, bare, skin: bare, clip: false, clean: !full };
  try {
    const skin = bare || skinCalledFor(fileKey, options.now, options.of);
    const clip = isClipFile(fileKey, options.name);
    return { full, bare, skin, clip, clean: !full && (clip || !skin) };
  } catch {
    return { full, bare, skin: true, clip: false, clean: false };
  }
}
export type StillNeed = SourcesNeed & { skin: boolean; clip: boolean; clean: boolean };

/** By its jobs and its sources; when neither says: does anyone speak for it? May throw. */
function skinCalledFor(fileKey: string, now?: string, of?: string): boolean {
  const jobs = readFileJobIds(fileKey);
  if (clothedSceneOfFile(fileKey).mustStayClothed) return true;
  const { skin, bySources } = fileSourcesNeed(fileKey, OWN_NEEDS, now);
  if (jobs.length > 0 || bySources) return skin !== false;
  if (comfyFileOwnersByKey(fileKey).some(row => row.origin === 'output')) return skin !== false;
  const rows = [...rowsWith(fileKey), ...(of ? rowsOfEntry(of) : [])];
  const speak = rows.some(
    row => ownSaveMadeOf(row) !== 'nothing' || Boolean(row.parentGalleryEntryId?.trim())
  );
  return speak && skin !== false;
}

/** An entry's rows, whoever's. */
const rowsOfEntry = (entryId: string) => entryRows(entryId, OWN_NEEDS);

/**
 * Was it made from an ordinary picture that didn't read as clearly adult (still-questions.ts)? An
 * adult picture then stays, though it passes by itself. `copyOf`: its entry (`e:…`). `now`: the
 * content it has, where that is known: what the other files with that picture were made from counts
 * too. Never throws: not known is yes.
 */
export function restsOnOrdinary(fileKey: string, copyOf?: string, now?: string | null): boolean {
  const of = [fileKey, ...(copyOf ? [copyOf] : [])];
  try {
    if (madeFromOrdinary(of, OWN_NEEDS)) return true;
    return now ? contentMadeFromOrdinary(now, OWN_NEEDS, of) : false;
  } catch {
    return true;
  }
}

/**
 * Is this an adult picture by its content: a file on record with it, or with another version of the
 * picture, needs the full check, or passed by neither a clean read nor as an ordinary picture? May
 * throw.
 */
function adultByContent(sha256: string): boolean {
  if (contentFullCheck(sha256).full) return true;
  return versionsOf(sha256).some(each =>
    contentFullCheck(each).files.some(key => {
      const gate = readGateVerdict(gateKeyOf(key), each);
      const read = readStoredFileCheck(key, each);
      if (gate?.state !== 'clear' && read?.state !== 'clear') return false;
      return !ordinaryPass(gate) && !isCleanReadReason(read?.reason);
    })
  );
}

/**
 * Does a picture that passed stay all the same: an adult one, made from an ordinary picture that
 * didn't read as clearly adult (restsOnOrdinary)? The one place that says so. `adult`: it counts as
 * one by its own name. Else by its content (`contents`: what it has, or may have), and then a file
 * that is only a copy of it is no source. Never throws: not known is yes.
 */
export function staysWithOrdinary(
  adult: boolean,
  contents: readonly string[],
  fileKey?: string | null,
  copyOf?: string
): boolean {
  try {
    if (ordinaryNotAdult().contents.size === 0) return false;
    const of = [fileKey, copyOf].flatMap(each => each || []);
    if (adult && madeFromOrdinary(of, OWN_NEEDS)) return true;
    return contents.some(
      each => (adult || adultByContent(each)) && contentMadeFromOrdinary(each, OWN_NEEDS, of)
    );
  } catch {
    return true;
  }
}

/** What this file was made from asks of it (part of fullCheckOf). Not known is yes. */
export function fullCheckBySources(fileKey: string): SourcesNeed {
  try {
    const { full, bare } = fileSourcesNeed(fileKey, OWN_NEEDS);
    return { full, bare };
  } catch {
    return { full: true, bare: true };
  }
}

/**
 * What a content needs, as the files on record with it (contentNeed). `runs`: a check of one of
 * those files is going now. `asks`: a clean read isn't enough. `files`: those. Not known is yes.
 */
export function contentFullCheck(
  sha256: string
): SourcesNeed & { asks: boolean; passed: boolean; runs: boolean; files: string[] } {
  try {
    const { files, others, ...need } = contentNeed(sha256, OWN_NEEDS);
    const runs = files.some(key => untracedCheckWaiting(key, sha256));
    if (need.full) return { ...need, asks: true, runs, files };
    // A still that a clean read isn't enough for, under one of those names.
    const asks = [...files.map(key => ({ key, sha256 })), ...others].some(
      each => !stillNeedOf(each.key, { now: each.sha256 }).clean
    );
    if (!asks) return { ...need, asks, runs, files };
    const answers = gateAnswersOnContent(sha256);
    const passed =
      answers.every(answer => answer.state === 'clear') &&
      answers.some(answer => stillAnswered(answer, { full: false, bare: true }));
    return { full: false, bare: true, asks, passed, runs, files };
  } catch {
    return { full: true, bare: true, asks: true, passed: false, runs: true, files: [] };
  }
}

/**
 * Does an answer on another version of this picture (sqlite/picture-versions.ts) keep it waiting?
 * Bare skin as for a content under another name: where the files on record with it are asked about
 * that. Looked up each time, never written down. Throws when it can't be read.
 */
export function waitsByAnotherVersion(sha256: string): boolean {
  const others = otherVersionsOf(sha256);
  if (others.length === 0) return false;
  if (anyWaitsForPerson(others, GATE_BARE_PENDING_WHY)) return true;
  return anyWaitsForPerson(others) && contentFullCheck(sha256).bare;
}

/**
 * Does an answer on this very content under another name keep it waiting? As for another version:
 * bare skin only where the files on record with it are asked about that, looked up each time, never
 * written down. `own`: the keys the file's own answers are under; the caller goes by those first.
 * Throws when it can't be read.
 */
export function waitsUnderAnotherName(sha256: string, own: readonly string[] = []): boolean {
  if (waitsUnderOtherKeys(sha256, own, GATE_BARE_PENDING_WHY)) return true;
  return waitsUnderOtherKeys(sha256, own) && contentFullCheck(sha256).bare;
}

/** What an entry was made from asks of the copies kept for it. Not known is yes. */
export function keptCopyFullCheck(entryId: string): SourcesNeed {
  try {
    return entrySourcesNeed(entryId, OWN_NEEDS);
  } catch {
    return { full: true, bare: true };
  }
}

/** needsOfTakes, by the rules here. */
export const takesNeed = (entryIds: readonly string[]): Map<string, TakeNeed> =>
  needsOfTakes(entryIds, OWN_NEEDS);

/**
 * What the server's own record of a job says: adult words in its graph, or a scene that has an
 * adult rating or must stay clothed. Throws when its graph or rating can't be read.
 */
const jobNeedsGate = (id: string): boolean =>
  rememberNeed(
    `job ${id}`,
    () => jobGraphRating(id) === 'adult' || sceneMustStayClothed([id]) || anyAdultRating([id])
  );

const OWN_NEEDS: OwnNeeds = { file: needsGateItself, job: id => jobNeedsGate(id) };

/**
 * Does the full check's "yes" cover all this file needs: a clip's frames, or the age question and,
 * unless the graph of a job it is known by says otherwise, the bare-skin one (with no job of its
 * own: as its sources are asked)? `bare`: told by the caller, who knows more of it. What can't be
 * told: no.
 */
function gateCoversFile(gate: GateVerdict, fileKey: string, bare?: boolean): boolean {
  if (gateVerdictCovers(gate, { clip: true, bare: false })) return true;
  try {
    const asks = bare ?? fileSourcesNeed(fileKey, OWN_NEEDS).skin !== false;
    return gateVerdictCovers(gate, { clip: false, bare: asks });
  } catch {
    return false;
  }
}

/** clothedSceneOf, of a file: by the jobs recorded for it, and by those its rows name. May throw. */
const clothedSceneOfFile = (fileKey: string): ClothedScene =>
  clothedSceneOf({ own: readFileJobIds(fileKey), page: galleryRowsOnFullCheck(fileKey).jobs });

/**
 * All a file in a film needs, by its name (fullCheckOf). `skin`: is the skin question among all it
 * is asked, as gateCoversFile goes by (null: neither a job nor a source of it says)? With it, must
 * its scene stay clothed and does bare skin withhold it (clothedSceneOf), and does every job it is
 * known by say that it needs no full check, with nothing it was made from asking for one (`told`)?
 * From the database only. Never throws: not known is the strictest.
 */
export function filmFileNeedOf(fileKey: string): {
  full: boolean;
  skin: boolean | null;
  told: boolean;
} & ClothedScene {
  try {
    const { full, bare } = fullCheckOf(fileKey);
    const { skin } = fileSourcesNeed(fileKey, OWN_NEEDS);
    const all = [...readFileJobIds(fileKey), ...galleryRowsOnFullCheck(fileKey).jobs];
    const { mustStayClothed, bareWithholds } = clothedSceneOfFile(fileKey);
    return {
      full,
      skin: bare || mustStayClothed ? true : skin,
      mustStayClothed,
      bareWithholds,
      told: !full && all.length > 0 && all.every(id => jobGraphRating(id) === 'plain'),
    };
  } catch {
    return { full: true, skin: true, mustStayClothed: false, bareWithholds: false, told: false };
  }
}

/**
 * A file that can't be read now, in a film that is made already: did the server's own check pass it
 * under this very name, as strong as it needs, with no other answer waiting or refused there? Only
 * what the server stored about the file itself counts. May throw.
 * `bare`: is the skin question asked of it, where the caller knows more than its name says?
 * `now`: the content it has, where that is known. A pass of an older content that asked too little
 * then doesn't count against it; a "no", or an answer that waits, still does.
 */
export function storedFilePassStands(
  fileKey: string,
  bare?: boolean,
  now?: string | null,
  /** Its name, and the entry it is a kept copy of. */
  at: { name?: string | null; of?: string } = {}
): boolean {
  if (comfyFileCheckOpen(fileKey) || gateWithheldFile(fileKey)) return false;
  if (passedFileRefusedSince(fileKey)) return false;
  if (comfyFileContentsSeen(fileKey).some(waitsByAnotherVersion)) return false;
  const contents = now ? [now] : comfyFileContentsSeen(fileKey);
  if (contents.some(each => waitsUnderAnotherName(each, [fileKey]))) return false;
  const need = stillNeedOf(fileKey, at);
  // An adult picture stays with an ordinary one it was made from (staysWithOrdinary).
  const read = readAsCleanFile(fileKey);
  if (staysWithOrdinary(need.full || !read, contents, fileKey, at.of && `e:${at.of}`)) return false;
  const full = gateAnswersOnFile(fileKey);
  const passes = full.filter(
    answer => gateCoversFile(answer, fileKey, bare) || (!need.full && ordinaryPass(answer))
  );
  if (full.some(answer => answer.state !== 'clear' && !passes.includes(answer))) return false;
  if (full.length > 0 && passes.length === full.length) return true;
  if (passes.some(answer => answer.sha256 === now)) return true;
  return read && need.clean;
}

/** sourceAnswerOn; none when that can't be told. */
function sourceAnswer(of: readonly string[], sha256: string, bare: boolean): GateVerdict | null {
  try {
    return sourceAnswerOn(of, sha256, bare, OWN_NEEDS);
  } catch {
    return null;
  }
}

/** Files waiting for their read; more are held and read on a later open. */
const QUEUE_MAX = 200;
/** Bytes kept with a waiting file up to this size; a bigger file is fetched again when read. */
const KEEP_BYTES_MAX = 8 * 1024 * 1024;

export { UNTRACED_RETRY_AFTER_MS } from './untraced-waiting';

export type UntracedCheckDeps = {
  classify: (bytes: Uint8Array) => Promise<NudityRead>;
  /** One picture (a data URL) put to the vision model; `clothed`: about bare skin too. */
  ask: (
    imageDataUrl: string,
    clothed?: boolean,
    /** Only: is it clearly an ordinary picture (still-questions.ts)? */
    ordinary?: true,
    /** The server's own idea (askQuietly). */
    quiet?: boolean
  ) => Promise<AdultGateVisionResult>;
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
    loaded.ask = (imageDataUrl, clothed, ordinary, quiet) =>
      askAdultAppearanceVision({
        imageDataUrl,
        own: true,
        ...(clothed ? { clothed } : {}),
        ...(ordinary ? { ordinary } : {}),
        ...(quiet ? { quiet } : {}),
      });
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
  /** Its flagged picture was asked about both questions before too (fullCheckOf). */
  askedBefore?: boolean;
  /** Started by the check of the older pictures (askQuietly). */
  quiet?: boolean;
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
 * A file's own check waits with no usable answer, and the full check passed the same bytes under its
 * name on every question it needs: it waits no longer. Its own hold comes off if it is about these
 * bytes; any other hold, answer or refusal stands. `bare`: the one that asked for its check wants
 * the skin question answered too, whatever its name says. Never throws.
 */
export function endOwnWaitOnFullPass(fileKey: string, sha256: string, bare = false): void {
  try {
    const known = readComfyFileCheck(fileKey, sha256);
    if (known?.state !== 'pending' || !hadNoUsableAnswer(known.reason)) return;
    const gate = readGateVerdict(gateKeyOf(fileKey), sha256);
    if (gate?.state !== 'clear' || !gateCoversFile(gate, fileKey)) return;
    // (With no read on record, both questions count.)
    const skin = bare || known.reason === NEVER_READ;
    if (skin && !gateCoversFile(gate, fileKey, true)) return;
    // (One that runs now has its own say first; it ends here too.)
    if (untracedCheckWaiting(fileKey, sha256)) return;
    if (liftOwnHold(untracedHoldId(fileKey), sha256) !== 'lifted') return;
    writeFileCheckUnlessWithheld(fileKey, sha256, 'clear', GATE_PASSED_REASON);
  } catch (error) {
    console.error('[file-owner] a file that waits could not be looked at again:', error);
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

const quietly = new AsyncLocalStorage<true>();
const slowly = new AsyncLocalStorage<true>();
/**
 * What `run` asks about again waits its whole time, also when no model answered.
 */
export const withoutQuickRetry = <T>(run: () => Promise<T>): Promise<T> => slowly.run(true, run);
/**
 * The checks started in `run` are the server's own idea (older-pictures-check-server.ts): asked with
 * the vision model the settings name, without asking ComfyUI for room.
 */
export const askQuietly = <T>(run: () => Promise<T>): Promise<T> => quietly.run(true, run);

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
  /** A kept picture checked as itself: the entry it is of (`e:…`), for what that was made from. */
  copyOf?: string;
  /** The small copy of a clip: a frame of it, asked about as that. */
  ofClip?: boolean;
  /** Say only what is stored of it: 'pending' when it needs a check, which isn't started. */
  knownOnly?: boolean;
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
  if (waitsByAnotherVersion(input.sha256)) return 'pending';
  let known: ReturnType<typeof readComfyFileCheck> = null;
  try {
    known = readComfyFileCheck(checkKey, input.sha256);
  } catch {
    known = null;
  }
  const need = stillNeedOf(fileKey, {
    engine: input.engine,
    now: input.sha256,
    ...(input.copyOf ? { of: input.copyOf.slice(2) } : {}),
    // (The name it is checked under; a copy known by its source's key only has that one's.)
    ...(input.fileKey ? {} : { name: input.file.filename }),
  });
  const needsGate = input.needsGate === true || need.full;
  const isClip = input.ofClip === true || need.clip || isCleanClipReason(known?.reason);
  // It passed: unless it is an adult picture made from an ordinary one that isn't clearly adult.
  const passed = (byGate: boolean): ComfyFileCheckState => {
    if (!staysWithOrdinary(needsGate || byGate, [input.sha256], fileKey, input.copyOf))
      return 'clear';
    if (!input.knownOnly) hold(held, 'pending', input.sha256);
    return 'pending';
  };
  const file = {
    filename: input.file.filename?.trim() ?? '',
    subfolder: input.file.subfolder?.trim() ?? '',
    type: input.file.type?.trim() || 'output',
  };
  const held = { file, fileKey, holdId, traced: input.traced === true };
  const gate = readGateVerdict(gateKeyOf(fileKey), input.sha256);
  // It read as adult and a full check saw nobody in it (its own, or its take's), or two answers
  // about it differ (under any name): that stands.
  if (
    known?.state !== 'withheld' &&
    (sawNobodyIn(known?.reason) ||
      ageUnsettled(gate) ||
      (gate?.state === 'pending' && sawNobodyIn(gate.why)))
  ) {
    if (!input.knownOnly && !hasOwnHold(holdId, false)) hold(held, 'pending', input.sha256);
    return 'pending';
  }
  // (An age question alone doesn't take back that it didn't read as clearly adult.)
  const asked = (skin: boolean) => input.bare === true || skin || ordinaryPass(gate);
  const bare = asked(isClip ? need.bare : need.skin);
  // A clip's frames are asked only the age question.
  const answeredBy = (answer: GateVerdict | null) =>
    stillAnswered(answer, { full: needsGate, bare });
  // Not a clip: a clean read isn't enough for it.
  const asksStill = bare && !isClip;
  // These very bytes, passed as what they were made from: that answer counts.
  const ofSource =
    (needsGate || asksStill) && !answeredBy(gate) && !bareAnswerStands(gate)
      ? sourceAnswer([fileKey, ...(input.copyOf ? [input.copyOf] : [])], input.sha256, bare)
      : null;
  const gateAnswered = answeredBy(gate) || ofSource !== null;
  const open = needsGate || (asksStill && !gateAnswered);
  if (open || known?.state !== 'clear') {
    // The gate answered on these bytes, or was asked a short while ago: it isn't asked again.
    const own = bareAnswerStands(gate) ? fileJobIdsByKey(fileKey) : null;
    const stands =
      own &&
      (bare ||
        gate!.why === NOT_ORDINARY_WHY ||
        sceneMustStayClothed(own) ||
        stillQuestionsFor({ own }).bare);
    const lately = !ofSource && gateAskedLately(gate, now);
    const isBare = stands && gate!.why === GATE_BARE_PENDING_WHY;
    if (isBare && !input.knownOnly && sceneMustStayClothed(own!)) {
      // Its job was recorded for it since: bare skin withholds it now (clothedSceneOf).
      hold(held, 'withheld', input.sha256);
      writeGateVerdict(gateKeyOf(fileKey), input.sha256, 'withheld', [...gate!.asked], gate!.why);
      if (input.keptBy !== undefined) noticeKeptWithheld(input.keptBy);
      return 'withheld';
    }
    if (stands || (!input.requeue && (open || known) && lately)) {
      if (!input.knownOnly) hold(held, 'pending', input.sha256);
      return 'pending';
    }
  }
  // The same picture waits for a person under another name: before any pass, and nothing is asked.
  if (waitsUnderAnotherName(input.sha256, [fileKey, checkKey])) return 'pending';
  if (needsGate || (asksStill && gateAnswered)) {
    // A clean picture read isn't enough: only the gate's own verdict on these bytes.
    if (known?.state === 'withheld') return 'withheld';
    const byGate = !ordinaryPass(gate) && !isCleanReadReason(known?.reason);
    if (gateAnswered) {
      if (known?.state === 'clear') {
        const now = passed(byGate);
        if (now === 'clear' && !input.knownOnly && checkKey === fileKey && !waiting.has(id)) {
          // Passed in full, so a hold of its own that still waits for that comes off. The hold
          // doesn't say what it was asked for: both questions count, or a clip's frames.
          const inFull = (answer: GateVerdict | null) =>
            isClip
              ? gateVerdictCovers(answer, { clip: true, bare: false })
              : gateVerdictCovers(answer, { clip: false, bare: true }) ||
                (!needsGate && ordinaryPass(answer));
          if ((inFull(gate) || inFull(ofSource)) && hasOwnHold(holdId, false))
            liftOwnHold(holdId, input.sha256);
        }
        return now;
      }
      // Its own check had no usable answer (or only waited for the full one), and the full check of
      // its take passed these bytes since, on every question they need: its own hold comes off
      // here, as on its own pass. Any other hold stands, and its own check looks again (below).
      if (
        !waiting.has(id) &&
        (!known || hadNoUsableAnswer(known.reason)) &&
        (ofSource || (gate && (gateCoversFile(gate, fileKey) || answeredBy(gate)))) &&
        passed(byGate) === 'clear'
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
      if (!known && !hasOwnHold(holdId, true)) return passed(byGate);
    }
    // The full check wasn't asked about these bytes yet: it is, without waiting.
    if (known?.state === 'clear') known = null;
  } else if (
    bare &&
    !gateAnswered &&
    known?.state === 'clear' &&
    (asksStill || known.reason === GATE_PASSED_REASON)
  ) {
    // Let go by its picture read, or on the age question alone: the other one is asked now.
    known = null;
  }
  if (known?.state === 'clear') return passed(!isCleanReadReason(known.reason));
  if (known && known.state !== 'pending') return known.state;
  if (input.knownOnly) return 'pending';
  const running = waiting.get(id);
  if (running) {
    if (input.keptBy !== undefined) running.keptBy.add(input.keptBy);
    return 'pending';
  }
  // No model answered: "load one, then try again" doesn't wait the whole retry time.
  const quick = noModelAnswered(known?.reason) && !slowly.getStore();
  const retryAfter = quick ? NO_MODEL_RETRY_MS : UNTRACED_RETRY_AFTER_MS;
  if (known && !input.requeue && now - known.at < retryAfter) return 'pending';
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
    // (Its bytes say whether it is a clip, not its name.)
    ...(asked(input.ofClip ? need.bare : need.skin) ? { bare: true } : {}),
    askedBefore: need.bare || (needsGate && input.bare === true),
    ...(input.traced ? { traced: true } : {}),
    ...(quietly.getStore() ? { quiet: true } : {}),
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
export async function readPictureBytesNow(input: PictureInput): Promise<NudityRead> {
  try {
    if (!(input instanceof Uint8Array) && !testDeps?.classify) {
      const { classifyPictureBytes } = await import('./nudity-classifier-server');
      return await classifyPictureBytes(input);
    }
    const bytes = input instanceof Uint8Array ? input : await readFile(input.path);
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
        // Passed by the full check of its take meanwhile. (Another engine's keeps its own.)
        if (item.checkKey === item.fileKey) {
          endOwnWaitOnFullPass(item.fileKey, item.sha256, item.bare);
        }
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

/** Do these bytes move? (A clip's frames are asked about: here only whether there are any.) */
async function isMoving(bytes: Uint8Array, deps: UntracedCheckDeps): Promise<boolean> {
  const frame = async () => ({ available: false, reply: null });
  return (await deps.askClip(bytes, [], frame)) !== null;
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
  /** The last answer: did a model give one? */
  let model: boolean | null = null;
  const ask: UntracedCheckDeps['ask'] = async (url, clothed, ordinary) => {
    const result = await deps.ask(url, clothed, ordinary, item.quiet);
    model = result.available;
    if (model) noteAdultReply();
    return result;
  };
  // The questions put to the gate: a still's, or a clip's frames'.
  let questions: GateAsked[] = item.bare ? ['age', 'bare'] : ['age'];
  let unsettled = false;
  const picture = async () =>
    `data:${item.mime};base64,${Buffer.from(await fileBytes()).toString('base64')}`;
  // A still that its picture read, or the age question alone, let go before.
  const still = async (read: NudityRead) => {
    const passes = read.flag === 'clean' && !item.needsGate;
    if (isClipRead(read) || (!passes && item.askedBefore)) return null;
    // (No clean read says what it is, or its name says a clip: its bytes tell.)
    const unsure = !passes || isClipName(item.file.filename);
    if (unsure && (await isMoving(await fileBytes(), deps))) return null;
    asked = true;
    const put = async (question: StillQuestion) => {
      const url = await picture();
      return question === 'both'
        ? ask(url, true)
        : question === 'age'
          ? ask(url)
          : ask(url, false, true);
    };
    return askAboutStill({
      ask: put,
      sha256: item.sha256,
      read: read.flag,
      readWhy: nudityReadReason(read),
      adult: item.needsGate === true,
      ...clothedSceneOfFile(item.fileKey),
    });
  };
  let checked = await checkUntracedFile({
    hold: (state, sha256) => {
      if (changed) return;
      if (!hold(item, state, sha256 ?? item.sha256)) stays = true;
    },
    classify: async () => item.read ?? deps.classify(await fileBytes()),
    gate: async frames => {
      asked = true;
      const data = await fileBytes();
      const clip = await deps.askClip(data, frames, imageDataUrl => ask(imageDataUrl));
      if (clip) {
        if (item.bare) questions = ['age', 'frames'];
        return clip;
      }
      const url = await picture();
      if (!item.bare) return ask(url);
      const result = await ask(url, true);
      const judged = await judgeStillResult({
        result,
        bare: true,
        sha256: item.sha256,
        askAge: () => ask(url),
      });
      unsettled = ageUnsettled(judged);
      // No answer about age alone: as if it hadn't run.
      return result.reply?.answer === 'no' && judged.state === 'pending' && !unsettled
        ? { available: false, reply: null, why: 'no answer about age alone' }
        : result;
    },
    passes: deps.passes,
    waits: reply => {
      if (unsettled) return GATE_AGE_UNSETTLED_WHY;
      if (!questions.includes('bare')) return null;
      const { why } = judgeGateResult({ available: true, reply }, { bare: true });
      return why === GATE_BARE_PENDING_WHY ? why : null;
    },
    ...(item.needsGate ? { needsGate: true } : {}),
    ...(item.bare ? { still } : {}),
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
  if (checked.waits && !unsettled && sceneMustStayClothed(fileJobIdsByKey(item.fileKey))) {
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
      const found = verdict.state === 'clear' ? verdict.found : undefined;
      const [put, why] = found ? [found.asked, found.why] : [questions, verdict.reason];
      writeGateVerdict(gateKey, item.sha256, verdict.state, put, why);
    } else if (asked && checked.state === 'pending') {
      // No usable answer, or bare skin: the other checks of this file wait as long as this one.
      writeGateVerdict(gateKey, item.sha256, 'pending', questions, verdict.reason);
    }
  } catch {
    // the hold stands; read again on a later open
  }
  if (model !== null) noteAdultModel(model);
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

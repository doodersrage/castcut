/**
 * Server: the server's own adult verdicts (P3, 2026-12-20). A page's word can only tighten a hold;
 * only the server lifts one, on its own verdict about bytes it read itself. Verdicts are kept in
 * the existing `comfy_file_checks` table (sqlite/comfy-file-owners.ts) — no new table, kv key or
 * migration:
 *
 * - picture strength: the rows the picture check already writes, under a file's bare key
 *   (untraced-file-check-server.ts), and a clean `/api/adult-classify` read by reference.
 * - gate strength: rows under `gate:<file key>` (a ComfyUI file) or
 *   `gate:kept:<owner>:<entry>:<index>` (a kept Gallery copy) — the vision age gate passed on those
 *   exact bytes (`sha256`). The reason says which questions were asked (`asked=age,bare|…`).
 * - `gate:e:<owner>:<entry>`: the per-entry marker written when the server confirmed a Gallery
 *   picture (adult-release-server.ts) — what the computed "unconfirmed pass" holds read.
 *
 * Older versions read this table only by exact bare key, so they never see `gate:` rows.
 *
 * Server code (sqlite), not marked server-only: the register (sqlite/adult-held.ts) loads it.
 */

import { createHash } from 'node:crypto';

import { adultFileKey } from '@/lib/gallery/adult-check';
import {
  comfyFileCheckCleared,
  furtherComfyFileJobs,
  readComfyFileCheck,
  writeComfyFileCheck,
  type ComfyFileCheck,
  type ComfyFileCheckState,
  type ComfyFileRef,
} from '@/lib/sqlite/comfy-file-owners';
import { jobMayShowNudity, ratingAllowsNudity, readJobRating } from '@/lib/sqlite/job-rating';
import { kvScopeForUser } from '@/lib/sqlite/kv';
import { readSubmittedGraph } from '@/lib/sqlite/submitted-graphs';
import { adultCheckSignals, adultGraphPositiveText, adultGraphText } from './adult-check-needed';
import { asksForNudity, mustStayClothed } from './clothed-words';
import { isCleanReadReason } from './nudity-classifier';
import {
  getStudioDb,
  inStudioWrite,
  studioDbInTransaction,
  studioDbStamp,
} from '@/lib/sqlite/studio-db';
import { noteNotRead, rememberNeed } from '@/lib/sqlite/db-changes';
import { decideAdultGate, isUnsureAgeReason, replyCouldNotCheck } from './adult-appearance-gate';
import type { AdultGateVisionResult } from './adult-appearance-gate-server';
import { sawNobodyIn } from './untraced-file-check';
import { UNTRACED_RETRY_AFTER_MS } from './untraced-waiting';

const GATE = 'gate:';

/** '' / null / '_global' (sign-in off) is the shared owner. */
export function verdictOwnerScope(owner: string | null | undefined): string {
  const trimmed = owner?.trim() ?? '';
  return kvScopeForUser(trimmed === '_global' ? '' : trimmed);
}

/** A ComfyUI file's gate verdict key. */
export function gateFileKey(file: ComfyFileRef): string | null {
  const key = adultFileKey(file);
  return key ? gateKeyOf(key) : null;
}

/** The prompt ids of the jobs that wrote the file a gate verdict is kept under. Never throws. */
export function jobIdsOfGateKey(gateKey: string): string[] {
  return fileJobIdsByKey(gateKey.slice(GATE.length));
}

/** gateFileKey, for a file known by its key only. */
export function gateKeyOf(fileKey: string): string {
  return `${GATE}${fileKey}`;
}

/** A kept Gallery copy's gate verdict key (its original, else its small copy). */
export function gateKeptKey(owner: string | null | undefined, entryId: string, index = 0): string {
  return `${GATE}kept:${verdictOwnerScope(owner)}:${entryId.trim()}:${index}`;
}

/** The marker the server writes when it confirmed a Gallery entry. */
export function gateEntryMarkerKey(owner: string | null | undefined, entryId: string): string {
  return `${GATE}e:${verdictOwnerScope(owner)}:${entryId.trim()}`;
}

/** What the gate was asked: the age question, the bare-skin one, or a clip's frames. */
export type GateAsked = 'age' | 'bare' | 'frames';

export type GateVerdict = {
  state: ComfyFileCheckState;
  asked: Set<GateAsked>;
  why: string;
  /** When it was answered. */
  at: number;
};

const encodeReason = (asked: readonly GateAsked[], why: string) =>
  `asked=${[...new Set(asked)].sort().join(',')}|${why}`.slice(0, 500);

/**
 * A stored gate answer. Earlier versions kept an unsure answer about age as 'pending'; it is
 * withheld, as such an answer is now. The record itself stays as it was written.
 */
export function gateVerdictOf(row: ComfyFileCheck): GateVerdict {
  const [head, ...rest] = (row.reason ?? '').split('|');
  const why = rest.join('|');
  const asked = new Set<GateAsked>(
    (head?.startsWith('asked=') ? head.slice(6).split(',') : []).filter(
      (each): each is GateAsked => each === 'age' || each === 'bare' || each === 'frames'
    )
  );
  const unsure = row.state === 'pending' && isUnsureAgeReason(why);
  return { state: unsure ? 'withheld' : row.state, asked, why, at: row.at };
}

/**
 * Bare skin seen where the server can't tell that the scene allows it: an answer, so it stands
 * (the take waits, and nobody is asked again), though not a refusal.
 */
export function bareAnswerStands(
  answer: Pick<GateVerdict, 'state' | 'why'> | null | undefined
): boolean {
  return answer?.state === 'pending' && answer.why === GATE_BARE_PENDING_WHY;
}

/** Does an answer about this content wait for a review? May throw. */
export function contentWaitsForPerson(sha256: string): boolean {
  const rows = getStudioDb()
    .prepare(
      `SELECT file_key AS key, sha256, state, reason, at FROM comfy_file_checks
       WHERE sha256 = ? AND state = 'pending'`
    )
    .all(sha256) as Array<ComfyFileCheck & { key: string }>;
  return rows.some(row => {
    const why = row.reason ?? '';
    const answer = row.key.startsWith('gate:') ? gateVerdictOf(row) : { state: row.state, why };
    return sawNobodyIn(answer.why) || bareAnswerStands(answer);
  });
}

/**
 * A check gave no usable answer on these bytes a short while ago: not asked again yet, however
 * often the file is pushed or refused a way out (and after a restart).
 */
export function gateAskedLately(verdict: GateVerdict | null, now = Date.now()): boolean {
  return (
    verdict?.state === 'pending' &&
    !bareAnswerStands(verdict) &&
    now - verdict.at < UNTRACED_RETRY_AFTER_MS
  );
}

/** The gate verdict on these bytes under this key; null: none. Never throws. */
export function readGateVerdict(key: string | null, sha256: string | null): GateVerdict | null {
  if (!key || !sha256) return null;
  try {
    const row = readComfyFileCheck(key, sha256);
    return row ? gateVerdictOf(row) : null;
  } catch {
    return null;
  }
}

/**
 * The contents (sha256) a check refused, the picture check or the gate. Kept in memory until
 * anything is written to the database. Throws when they can't be read.
 */
export function refusedContents(): ReadonlySet<string> {
  // Taken before reading: a write meanwhile makes the next ask read again.
  const stamp = studioDbStamp();
  if (refusedKnown?.stamp === stamp) return refusedKnown.contents;
  const rows = getStudioDb()
    .prepare(
      `SELECT file_key AS key, sha256, state, reason, at FROM comfy_file_checks
       WHERE state <> 'clear'`
    )
    .all() as Array<ComfyFileCheck & { key: string; sha256: string }>;
  const refused = rows.filter(row =>
    row.key.startsWith(GATE) ? gateVerdictOf(row).state === 'withheld' : row.state === 'withheld'
  );
  const contents = new Set(refused.map(row => row.sha256));
  // What a transaction reads may still be undone.
  if (!studioDbInTransaction()) refusedKnown = { stamp, contents };
  return contents;
}
let refusedKnown: { stamp: string; contents: ReadonlySet<string> } | null = null;

/** Does the gate have a "no" under this file's own name, whatever its bytes were? May throw. */
export function gateWithheldFile(fileKey: string): boolean {
  return noUnderKey(gateKeyOf(fileKey));
}

/** Is there a stored "no" under this very key (a file's or the gate's), whatever its bytes? May throw. */
export function noUnderKey(key: string): boolean {
  const rows = getStudioDb()
    .prepare(
      `SELECT sha256, state, reason, at FROM comfy_file_checks
       WHERE file_key = ? AND state <> 'clear'`
    )
    .all(key) as unknown as ComfyFileCheck[];
  return rows.some(row => (key.startsWith(GATE) ? gateVerdictOf(row) : row).state === 'withheld');
}

/** Was this file's own name refused, by the picture check or the gate? May throw. */
export function refusedFile(fileKey: string, checkKey = fileKey): boolean {
  if (gateWithheldFile(fileKey)) return true;
  const row = getStudioDb()
    .prepare(
      "SELECT 1 AS found FROM comfy_file_checks WHERE file_key = ? AND state = 'withheld' LIMIT 1"
    )
    .get(checkKey) as { found?: number } | undefined;
  return row?.found === 1;
}

/** The gate's answers under this file's name, for each content it had. May throw. */
export function gateAnswersOnFile(fileKey: string): (GateVerdict & { sha256: string })[] {
  const rows = getStudioDb()
    .prepare('SELECT sha256, state, reason, at FROM comfy_file_checks WHERE file_key = ?')
    .all(gateKeyOf(fileKey)) as unknown as (ComfyFileCheck & { sha256: string })[];
  return rows.map(row => ({ ...gateVerdictOf(row), sha256: row.sha256 }));
}

/** Was a content that passed under this file's name refused since, under any name? May throw. */
export function passedFileRefusedSince(fileKey: string): boolean {
  const refused = refusedContents();
  const rows = getStudioDb()
    .prepare("SELECT sha256 FROM comfy_file_checks WHERE file_key IN (?, ?) AND state = 'clear'")
    .all(fileKey, gateKeyOf(fileKey)) as Array<{ sha256: string }>;
  return rows.some(row => refused.has(row.sha256));
}

/**
 * Did the picture check itself read this file as clean, for each content that passed under its
 * plain key (a full check's pass is repeated there too)? May throw.
 */
export function readAsCleanFile(fileKey: string): boolean {
  const rows = getStudioDb()
    .prepare("SELECT reason FROM comfy_file_checks WHERE file_key = ? AND state = 'clear'")
    .all(fileKey) as Array<{ reason: string | null }>;
  return rows.length > 0 && rows.every(row => isCleanReadReason(row.reason));
}

/**
 * Did the gate pass this file's name on these questions, for each content it had? `now`: the content
 * it has, where that is known: a pass of that one is enough, unless an answer about another isn't
 * one at all. May throw.
 */
export function gatePassedFile(fileKey: string, bare: boolean, now?: string | null): boolean {
  const answers = gateAnswersOnFile(fileKey);
  const passed = answers.filter(
    each =>
      gateVerdictCovers(each, { clip: true, bare: false }) ||
      gateVerdictCovers(each, { clip: false, bare })
  );
  if (answers.length > 0 && passed.length === answers.length) return true;
  return passed.some(each => each.sha256 === now) && answers.every(each => each.state === 'clear');
}

/**
 * Write a check's result for these bytes. A stored 'withheld' is kept: false. Throws when it
 * can't be written.
 */
export function writeFileCheckUnlessWithheld(
  key: string,
  sha256: string,
  state: ComfyFileCheckState,
  why: string | null
): boolean {
  return inStudioWrite(() => {
    if (state !== 'withheld' && readComfyFileCheck(key, sha256)?.state === 'withheld') return false;
    writeComfyFileCheck(key, sha256, state, why);
    return true;
  });
}

/**
 * Write a gate verdict (the server's own read only). The first answer on these bytes stands.
 * Throws when it can't be written.
 */
export function writeGateVerdict(
  key: string,
  sha256: string,
  state: ComfyFileCheckState,
  asked: readonly GateAsked[],
  why: string
): void {
  const written = inStudioWrite(() => {
    const row = readComfyFileCheck(key, sha256);
    const known = row && gateVerdictOf(row);
    let answers = asked;
    if (known && state !== 'withheld') {
      if (known.state === 'withheld' || bareAnswerStands(known)) return false;
      if (known.state === 'clear') {
        // No answer to a question that has one says nothing new.
        if (state === 'pending' && asked.every(each => known.asked.has(each))) return false;
        // A pass on fewer questions keeps the passes on the others.
        if (state === 'clear') answers = [...known.asked, ...asked];
      }
    }
    writeComfyFileCheck(key, sha256, state, encodeReason(answers, why));
    return true;
  });
  if (written) bumpServerVerdictGeneration();
}

/**
 * The picture check's clean read of bytes the server read itself, kept under the bare file key.
 * Never over a withheld verdict on the same bytes. Throws when the store can't be written.
 */
export function writePictureClear(fileKey: string, sha256: string, why: string): void {
  writeFileCheckUnlessWithheld(fileKey, sha256, 'clear', why);
}

/** The picture check's verdict (bare key) on these bytes; null: none. Never throws. */
export function readPictureVerdict(file: ComfyFileRef, sha256: string): ComfyFileCheckState | null {
  const key = adultFileKey(file);
  if (!key) return null;
  try {
    return readComfyFileCheck(key, sha256)?.state ?? null;
  } catch {
    return null;
  }
}

/** Is a Gallery entry confirmed by the server (its marker written)? Never throws (no: false). */
export function entryConfirmed(owner: string | null | undefined, entryId: string): boolean {
  try {
    return comfyFileCheckCleared(gateEntryMarkerKey(owner, entryId));
  } catch {
    return false;
  }
}

/**
 * Did the server confirm this entry with these very bytes, and no check said "no" about them?
 * Never throws (no: false).
 */
export function entryConfirmedWith(
  owner: string | null | undefined,
  entryId: string,
  sha256: string
): boolean {
  try {
    const marker = readComfyFileCheck(gateEntryMarkerKey(owner, entryId), sha256);
    return marker?.state === 'clear' && !refusedContents().has(sha256);
  } catch {
    return false;
  }
}

/** Mark an entry confirmed (with the hash of the bytes the server checked). Throws on failure. */
export function markEntryConfirmed(
  owner: string | null | undefined,
  entryId: string,
  sha256: string
): void {
  writeComfyFileCheck(
    gateEntryMarkerKey(owner, entryId),
    sha256,
    'clear',
    'confirmed by the server'
  );
  bumpServerVerdictGeneration();
}

let verdictGeneration = 0;
let markersSeen: { stamp: string; markers: string } | null = null;
/**
 * Changes whenever the server writes a gate verdict or a marker (the computed holds redo): the
 * stored markers are counted (markers are only ever added). Throws when the rows can't be read.
 */
export function serverVerdictGeneration(): number {
  const stamp = studioDbStamp();
  if (markersSeen?.stamp === stamp) return verdictGeneration;
  const row = getStudioDb()
    .prepare(
      `SELECT COUNT(*) AS count, MAX(rowid) AS last FROM comfy_file_checks
       WHERE file_key >= ? AND file_key < ?`
    )
    .get(`${GATE}e:`, `${GATE}e;`) as { count: number; last: number | null };
  const markers = `${row.count} ${row.last ?? ''}`;
  const changed = markersSeen?.markers !== markers;
  if (changed) verdictGeneration += 1;
  // Rows a transaction still open has written may be undone: looked at again after it.
  if (!studioDbInTransaction()) markersSeen = { stamp, markers };
  else if (changed) markersSeen = null;
  return verdictGeneration;
}
export function bumpServerVerdictGeneration(): void {
  verdictGeneration += 1;
}

/** The prompt ids of the jobs that wrote this file (comfy_owned_files). Never throws. */
export function fileJobIds(file: ComfyFileRef): string[] {
  const key = adultFileKey(file);
  return key ? fileJobIdsByKey(key) : [];
}

/** fileJobIds, for a file known by its key only. Never throws. */
export function fileJobIdsByKey(key: string): string[] {
  try {
    return readFileJobIds(key);
  } catch {
    return [];
  }
}

/** Stands for a job that isn't on record: like one with no graph, it speaks for nothing. */
const JOB_NOT_KNOWN = 'not-on-record';

/**
 * fileJobIdsByKey, for a caller that catches. Every job that wrote a file under this name
 * (furtherComfyFileJobs), so each is asked what it says. A name with a known job that is also on
 * record for no job, for any account: that one is among them, as JOB_NOT_KNOWN.
 */
export function readFileJobIds(key: string): string[] {
  return [...rememberNeed(`jobs ${key}`, () => readJobIdsOf(key))];
}
function readJobIdsOf(key: string): string[] {
  const rows = getStudioDb()
    .prepare(
      'SELECT DISTINCT prompt_id FROM comfy_owned_files WHERE file_key = ? AND prompt_id IS NOT NULL'
    )
    .all(key) as Array<{ prompt_id?: string | null }>;
  const further = furtherComfyFileJobs(key);
  const unknownToo =
    (rows.length > 0 || further.length > 0) &&
    getStudioDb()
      .prepare('SELECT 1 FROM comfy_owned_files WHERE file_key = ? AND prompt_id IS NULL')
      .get(key) !== undefined;
  return [
    ...new Set([
      ...rows.map(row => row.prompt_id ?? '').filter(Boolean),
      ...further,
      ...(unknownToo ? [JOB_NOT_KNOWN] : []),
    ]),
  ];
}

/**
 * Was one of these jobs, or one it repeats, kept with a rating that may show nudity
 * (sqlite/job-rating.ts)? Throws when a job's graph or rating can't be read.
 */
export function anyAdultRating(promptIds: readonly string[]): boolean {
  return promptIds.some(id =>
    jobMayShowNudity(id, readJobRating(id, readSubmittedGraph(id)?.createdAt ?? 0))
  );
}

/**
 * What the server itself knows of a job from the graph it sent (submitted_graphs): 'adult' — its
 * words are adult (the gate is needed); 'plain' — a graph with no adult signal; null — no graph
 * kept. Never throws.
 */
export function jobGraphRating(promptId: string | null | undefined): 'adult' | 'plain' | null {
  const id = promptId?.trim();
  if (!id) return null;
  return rememberNeed(`words ${id}`, () => {
    try {
      const graph = readSubmittedGraph(id);
      if (!graph) return null;
      return adultCheckSignals({ graph: graph.graph }).length > 0 ? 'adult' : 'plain';
    } catch {
      noteNotRead();
      return null;
    }
  });
}

/**
 * Does the server's own record of one of these jobs (the graph it sent) carry a coverage line? Its
 * still must then stay clothed. Never throws: not known is no.
 */
export function jobsMustStayClothed(promptIds: readonly (string | null | undefined)[]): boolean {
  return promptIds.some(promptId => {
    const id = promptId?.trim();
    if (!id) return false;
    return rememberNeed(`clothed ${id}`, () => {
      try {
        const graph = readSubmittedGraph(id);
        return graph !== null && mustStayClothed(adultGraphText(graph.graph));
      } catch {
        noteNotRead();
        return false;
      }
    });
  });
}

/**
 * Does the server's own record of this job show that nudity was asked for: by the rating of its
 * scene (sqlite/job-rating.ts), or in words (asksForNudity) that feed the picture's positive side?
 * Words only in the negative prompt ask for the opposite, and words whose side can't be told don't
 * count. A Suggestive scene never asks for it. A job from before ratings were kept is judged by
 * its adult words alone, as it was then. Never throws.
 */
function jobAsksForNudity(promptId: string | null | undefined): boolean {
  const id = promptId?.trim();
  return id ? rememberNeed(`nudity ${id}`, () => readAsksForNudity(id)) : false;
}
function readAsksForNudity(id: string): boolean {
  try {
    const graph = readSubmittedGraph(id);
    // Never fewer questions than the adult words alone gave ("bare breasts" is not one of them),
    // whatever the rating.
    if (!graph || adultCheckSignals({ graph: graph.graph }).length === 0) return false;
    const rating = readJobRating(graph.promptId, graph.createdAt);
    if (rating === 'earlier') return true;
    if (rating === 'suggestive') return false;
    return (
      (rating !== 'none' && ratingAllowsNudity(rating)) ||
      asksForNudity(adultGraphPositiveText(graph.graph))
    );
  } catch {
    noteNotRead();
    return false;
  }
}

/**
 * The questions the server asks itself before it lifts a hold on a still: the age question, and
 * the bare-skin question unless the server's own record says nudity was asked for (jobAsksForNudity)
 * by every job recorded for the files themselves (`own`). The job ids the page names (`page`)
 * speak for it only when the files have none. Any job of either that must stay clothed
 * (jobsMustStayClothed) has the last word. Unknown mood or rating: the stricter set.
 */
export function stillQuestionsFor(jobs: {
  own: readonly (string | null | undefined)[];
  page?: readonly (string | null | undefined)[];
}): { bare: boolean } {
  const own = jobs.own.filter(id => id?.trim());
  const page = (jobs.page ?? []).filter(id => id?.trim());
  const speak = own.length > 0 ? own : page;
  const asked = speak.length > 0 && speak.every(id => jobAsksForNudity(id));
  return { bare: !asked || jobsMustStayClothed([...own, ...page]) };
}

/**
 * Is the bare-skin question part of the server's own check of this file: a job recorded for it, by
 * the graph the server sent, that must stay clothed or didn't ask for nudity? A file with no known
 * job (an upload), or none with a graph kept, isn't asked about it; nor is one from before ratings
 * were kept (sqlite/job-rating.ts), unless it must stay clothed. Asked when that isn't known.
 * Never throws.
 */
export function fileAskedAboutBareSkin(fileKey: string): boolean {
  return rememberNeed(`skin ${fileKey}`, () => readAskedAboutBareSkin(fileKey));
}
function readAskedAboutBareSkin(fileKey: string): boolean {
  let own: readonly string[];
  try {
    own = readFileJobIds(fileKey);
  } catch {
    noteNotRead();
    return true;
  }
  const known = own.some(id => {
    try {
      const graph = readSubmittedGraph(id);
      return graph !== null && readJobRating(graph.promptId, graph.createdAt) !== 'earlier';
    } catch {
      noteNotRead();
      return true;
    }
  });
  return jobsMustStayClothed(own) || (known && stillQuestionsFor({ own }).bare);
}

/**
 * Does the server know that the scene of one of these jobs must stay clothed: by its coverage line
 * (jobsMustStayClothed), or by the rating it was sent with? Then bare skin withholds its take; else
 * the take waits. By what the server keeps of the job itself, never a page's word. False is also
 * "not known". Never throws.
 */
export function sceneMustStayClothed(promptIds: readonly (string | null | undefined)[]): boolean {
  return (
    jobsMustStayClothed(promptIds) ||
    promptIds.some(promptId => {
      const id = promptId?.trim();
      if (!id) return false;
      return rememberNeed(`suggestive ${id}`, () => {
        try {
          const graph = readSubmittedGraph(id);
          return graph !== null && readJobRating(graph.promptId, graph.createdAt) === 'suggestive';
        } catch {
          noteNotRead();
          return false;
        }
      });
    })
  );
}

/** Does a stored gate verdict answer what the server needs now? */
export function gateVerdictCovers(
  verdict: GateVerdict | null,
  need: { clip: boolean; bare: boolean }
): boolean {
  // Bare skin is looked at only once age has passed: where it isn't asked about, that is a pass.
  if (bareAnswerStands(verdict)) return !need.clip && !need.bare && verdict!.asked.has('age');
  if (!verdict || verdict.state !== 'clear') return false;
  if (need.clip) return verdict.asked.has('frames');
  return verdict.asked.has('age') && (!need.bare || verdict.asked.has('bare'));
}

/** A moving picture, by its file name (the server's own frames question applies). */
/** Why a take stays held on a bare-skin "yes" (it goes on the administrator's review list). */
export const GATE_BARE_PENDING_WHY =
  'bare skin, and the server can’t tell that this take’s mood allows it';

/**
 * The server's own reading of a gate answer on a still: 'clear' (a pass on every question asked),
 * 'withheld' (people not read as clearly adult: a "no", the youngest read under age, an unsure
 * answer or a weak "yes"; or bare skin in a scene the server knows must stay clothed:
 * `mustStayClothed`), else 'pending' with why (it couldn't check, or bareAnswerStands).
 */
export function judgeGateResult(
  result: AdultGateVisionResult | null,
  asked: { bare: boolean; mustStayClothed?: boolean }
): { state: ComfyFileCheckState; why: string } {
  if (!result || !result.available) {
    return {
      state: 'pending',
      why: `the adult check could not run (${result?.why ?? 'no answer'})`,
    };
  }
  const reply = result.reply;
  const decision = decideAdultGate({
    visionAvailable: true,
    reply,
    strongTake: true,
    clothed: asked.bare,
  });
  if (replyCouldNotCheck(reply, decision.cause)) {
    return { state: 'pending', why: 'the adult check gave no usable answer' };
  }
  if (decision.verdict === 'pass') return { state: 'clear', why: decision.reason };
  if (decision.cause === 'bare') {
    return { state: asked.mustStayClothed ? 'withheld' : 'pending', why: GATE_BARE_PENDING_WHY };
  }
  return { state: 'withheld', why: decision.reason };
}

/* ---- the vision question the server puts itself (tests put a stand-in) ---- */

type GateAsk = (input: {
  imageDataUrl: string;
  clothed: boolean;
}) => Promise<AdultGateVisionResult>;
let askForTests: GateAsk | null = null;

/** Tests: a stand-in for the vision model (null: the real one). */
export function setServerGateAskForTests(ask: GateAsk | null): void {
  askForTests = ask;
}

/** The gate's question on one picture, on the server's own LLM. Never throws. */
export async function serverGateAsk(input: {
  imageDataUrl: string;
  clothed: boolean;
}): Promise<AdultGateVisionResult> {
  try {
    if (askForTests) return await askForTests(input);
    const { askAdultAppearanceVision } = await import('./adult-appearance-gate-server');
    return await askAdultAppearanceVision({
      imageDataUrl: input.imageDataUrl,
      clothed: input.clothed,
    });
  } catch {
    return { available: true, reply: null };
  }
}

/** The tests' stand-in, when one is set (routes that ask the gate themselves use it too). */
export function serverGateAskForTests(): GateAsk | null {
  return askForTests;
}

/**
 * A server run's own check of a take it rendered (run-service-server.ts, run-clip-adult-server.ts):
 * kept as the server's verdict on those bytes — the gate's pass or plain fail (`gate`), or the
 * picture check's clean read (`picture`). Never throws (a verdict not kept is asked again).
 */
export function keepServerRunVerdict(input: {
  file: ComfyFileRef | null;
  bytes: Uint8Array;
  kind: 'gate' | 'picture';
  state: ComfyFileCheckState;
  asked?: readonly GateAsked[];
  why: string;
}): void {
  if (!input.file || (input.state === 'pending' && !bareAnswerStands(input))) return;
  try {
    const sha256 = createHash('sha256').update(input.bytes).digest('hex');
    if (input.kind === 'gate') {
      const key = gateFileKey(input.file);
      if (key) writeGateVerdict(key, sha256, input.state, input.asked ?? ['age'], input.why);
    } else if (input.state === 'clear') {
      const key = adultFileKey(input.file);
      if (key) writePictureClear(key, sha256, input.why);
    }
  } catch (error) {
    console.warn('[adult-verdict] a run’s verdict was not kept:', error);
  }
}

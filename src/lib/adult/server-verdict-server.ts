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

import { NO_MODEL_RETRY_MS, noModelAnswered } from './adult-check-model-server';
import { createHash } from 'node:crypto';

import { adultFileKey } from '@/lib/gallery/adult-check';
import {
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
import { AGES_READ, askedAboutAgeBefore, isEarlierAgePass } from './age-passes';
import { adultCheckSignals, adultGraphPositiveText, adultGraphText } from './adult-check-needed';
import { asksForNudity, mustStayClothed } from './clothed-words';
import { isCleanReadReason } from './nudity-classifier';
import {
  getStudioDb,
  inStudioWrite,
  studioDbInTransaction,
  studioDbStamp,
} from '@/lib/sqlite/studio-db';
import { otherVersionsOf, pictureVersions, versionsOf } from '../sqlite/picture-versions';
import { noteNotRead, rememberNeed } from '@/lib/sqlite/db-changes';
import { addServerNotice } from '@/lib/sqlite/server-notices';
import {
  ADULT_GATE_MIN_APPARENT_AGE,
  decideAdultGate,
  isUnsureAgeReason,
  replyCouldNotCheck,
  replyShowsNobody,
} from './adult-appearance-gate';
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
  /**
   * A pass on age from an earlier version (without AGES_READ), and what it was asked: no answer to
   * anything. A wait for bare skin with one inside it still waits.
   */
  earlier?: ReadonlySet<GateAsked>;
  /** It waits: such a pass (`earlier`) was asked about again, last at `at`, without a usable answer. */
  tried?: boolean;
};

/** Beside the questions: age, passed before (`earlier`), was asked about again without an answer. */
const TRIED = 'tried';
/** A gate answer as it is stored. One that passed age (also one that waits for skin) says AGES_READ. */
const encodeReason = (
  state: ComfyFileCheckState,
  asked: readonly GateAsked[],
  why: string,
  tried = false
) => {
  const onAge = asked.includes('age') || asked.includes('frames');
  const passedAge = state === 'clear' || (state === 'pending' && why === GATE_BARE_PENDING_WHY);
  const marks = tried ? [TRIED] : onAge && passedAge ? [AGES_READ] : [];
  return `asked=${[...new Set([...asked, ...marks])].sort().join(',')}|${why}`.slice(0, 500);
};

/**
 * A stored gate answer. Earlier versions kept an unsure answer about age as 'pending'; it is
 * withheld, as such an answer is now. The record itself stays as it was written.
 */
export function gateVerdictOf(row: ComfyFileCheck): GateVerdict {
  const [head, ...rest] = (row.reason ?? '').split('|');
  const why = rest.join('|');
  const words = head?.startsWith('asked=') ? head.slice(6).split(',') : [];
  const asked = new Set<GateAsked>(
    words.filter(
      (each): each is GateAsked => each === 'age' || each === 'bare' || each === 'frames'
    )
  );
  const unsure = row.state === 'pending' && isUnsureAgeReason(why);
  const answer: GateVerdict = { state: unsure ? 'withheld' : row.state, asked, why, at: row.at };
  const tried = row.state === 'pending' && words.includes(TRIED) ? { tried: true } : {};
  // The whole pass: without its age question it would read as an ordinary picture's.
  if (isEarlierAgePass(row)) return { ...answer, asked: new Set(), earlier: asked };
  if (row.state === 'pending' && why === GATE_BARE_PENDING_WHY && askedAboutAgeBefore(row.reason))
    return { ...answer, ...tried, earlier: asked };
  return { ...answer, ...tried };
}

/**
 * Bare skin seen where the server can't tell that the scene allows it: an answer, so it stands
 * (the take waits, and nobody is asked again), though not a refusal.
 */
export function bareAnswerStands(
  answer: Pick<GateVerdict, 'state' | 'why'> | null | undefined
): boolean {
  return (
    answer?.state === 'pending' &&
    (answer.why === GATE_BARE_PENDING_WHY || answer.why === NOT_ORDINARY_WHY)
  );
}

/**
 * Passed for what it shows, without a pass on age: an ordinary picture, or one with nobody in it
 * (still-questions.ts). Enough for a still that doesn't need the full check, and for nothing else.
 */
export function ordinaryPass(answer: GateVerdict | null | undefined): boolean {
  return answer?.state === 'clear' && answer.asked.has('bare') && !answer.asked.has('age');
}

/** Does this answer let a still go that needs this? */
export function stillAnswered(
  answer: GateVerdict | null,
  need: { full: boolean; bare: boolean }
): boolean {
  return (
    gateVerdictCovers(answer, { clip: true, bare: false }) ||
    gateVerdictCovers(answer, { clip: false, bare: need.bare }) ||
    (!need.full && ordinaryPass(answer))
  );
}

/**
 * The ordinary pictures that didn't read as clearly adult (ORDINARY_WHY): their contents, and the
 * keys the answers are under. Kept in memory as refusedContents. Throws when they can't be read.
 */
export function ordinaryNotAdult(): { contents: ReadonlySet<string>; keys: ReadonlySet<string> } {
  const stamp = studioDbStamp();
  if (ordinaryKnown?.stamp === stamp) return ordinaryKnown;
  const rows = getStudioDb()
    .prepare(
      `SELECT file_key AS key, sha256 FROM comfy_file_checks WHERE state = 'clear' AND reason = ?`
    )
    .all(encodeReason('clear', ['bare'], ORDINARY_WHY)) as Array<{ key: string; sha256: string }>;
  const found = {
    stamp,
    contents: new Set(rows.map(row => row.sha256)),
    keys: new Set(rows.map(row => row.key)),
  };
  if (!studioDbInTransaction()) ordinaryKnown = found;
  return found;
}
let ordinaryKnown: {
  stamp: string;
  contents: ReadonlySet<string>;
  keys: ReadonlySet<string>;
} | null = null;

/** Does an answer about this content, or another version of the picture, wait for a review? May throw. */
export function contentWaitsForPerson(sha256: string): boolean {
  return anyWaitsForPerson(versionsOf(sha256));
}

/** contentWaitsForPerson, by the answers on these very contents. `but`: not one for this reason. */
export function anyWaitsForPerson(contents: readonly string[], but?: string): boolean {
  if (contents.length === 0) return false;
  const rows = getStudioDb()
    .prepare(
      `SELECT file_key AS key, sha256, state, reason, at FROM comfy_file_checks
       WHERE sha256 IN (SELECT value FROM json_each(?)) AND state = 'pending'`
    )
    .all(JSON.stringify(contents)) as Array<ComfyFileCheck & { key: string }>;
  return rows.some(row => {
    const why = row.reason ?? '';
    const answer = row.key.startsWith('gate:') ? gateVerdictOf(row) : { state: row.state, why };
    if (but !== undefined && answer.why === but) return false;
    return waitStands(answer);
  });
}

/** Is this an answer that waits for a person, not a check that got no answer? */
export function waitStands(answer: Pick<GateVerdict, 'state' | 'why'> | null | undefined): boolean {
  return (
    answer?.state === 'pending' &&
    (sawNobodyIn(answer.why) || bareAnswerStands(answer) || ageUnsettled(answer))
  );
}

/** Did a check see nobody in this very content, under any name? May throw. */
export function nobodySeenIn(sha256: string): boolean {
  return getStudioDb()
    .prepare("SELECT reason FROM comfy_file_checks WHERE sha256 = ? AND state = 'pending'")
    .all(sha256)
    .some(row => sawNobodyIn((row as { reason: string | null }).reason));
}

/**
 * A check gave no usable answer on these bytes a short while ago: not asked again yet, however
 * often the file is pushed or refused a way out (and after a restart).
 */
export function gateAskedLately(verdict: GateVerdict | null, now = Date.now()): boolean {
  return (
    verdict?.state === 'pending' &&
    (!bareAnswerStands(verdict) || verdict.tried === true) &&
    !ageUnsettled(verdict) &&
    now - verdict.at < (noModelAnswered(verdict.why) ? NO_MODEL_RETRY_MS : UNTRACED_RETRY_AFTER_MS)
  );
}

/**
 * The answer two checks of one content add up to when they differ about age: asked about age alone
 * it passed, asked about age and skin it didn't, with nobody read as under age. It waits for good:
 * no pass anywhere, under no name, and no refusal either (its owner still sees it).
 */
export const GATE_AGE_UNSETTLED_WHY =
  'its two answers about age differ: asked alone it passed, asked together with skin it did not';
export function ageUnsettled(
  answer: Pick<GateVerdict, 'state' | 'why'> | null | undefined
): boolean {
  return answer?.state === 'pending' && answer.why === GATE_AGE_UNSETTLED_WHY;
}

/** An answer on this content, with what is known of the content under its other names. */
const withContent = <T extends GateVerdict | null>(answer: T, sha256: string): T | GateVerdict =>
  answer?.state !== 'withheld' && unsettledContents().has(sha256)
    ? {
        state: 'pending',
        asked: new Set<GateAsked>(['age', 'bare']),
        why: GATE_AGE_UNSETTLED_WHY,
        at: answer?.at ?? 0,
      }
    : answer;

/**
 * The gate verdict on these bytes under this key; null: none. One that waits because its answers
 * differ (GATE_AGE_UNSETTLED_WHY) does so under every key. Never throws.
 */
export function readGateVerdict(key: string | null, sha256: string | null): GateVerdict | null {
  if (!key || !sha256) return null;
  try {
    const row = readComfyFileCheck(key, sha256);
    return withContent(row ? gateVerdictOf(row) : null, sha256);
  } catch {
    return null;
  }
}

/**
 * The contents (sha256) a check refused, the picture check or the gate, and the other versions of
 * those pictures (sqlite/picture-versions.ts). Kept in memory until anything is written to the
 * database. Throws when they can't be read.
 */
export function refusedContents(): ReadonlySet<string> {
  return openContents().refused;
}

/**
 * Was this very content refused, not only another version of the picture? What is written down for
 * good goes by this: the other version's answer is looked up each time. Throws as above.
 */
export function refusedItself(sha256: string): boolean {
  return openContents().itself.has(sha256);
}

/** The contents that wait for good (GATE_AGE_UNSETTLED_WHY), under any name. Throws as above. */
export function unsettledContents(): ReadonlySet<string> {
  return openContents().unsettled;
}

/** The contents with an answer that stands though it is no refusal (bareAnswerStands). Throws as above. */
export function waitingContents(): ReadonlySet<string> {
  return openContents().waiting;
}

/**
 * Does an answer on this very content, under another name than these (`own`: check keys), wait for a
 * person? The caller goes by the file's own answers first. `but`: not one for this reason. Throws as
 * above.
 */
export function waitsUnderOtherKeys(sha256: string, own: readonly string[], but?: string): boolean {
  const answers = openContents().standing.get(sha256);
  if (!answers) return false;
  const itself = new Set(own.map(nameOfKey));
  return answers.some(({ name, why }) => why !== but && !itself.has(name));
}

/** What an answer's key is about: a file, a kept copy, an entry; the gate's answers and a file's own alike. */
const nameOfKey = (key: string) => key.replace(/^gate:/, '').replace(/^(kept:.*):\d+$/, '$1');

/** The contents that go no way out, whoever asks: refused, or unsettled. Throws as above. */
export function contentsThatStay(): ReadonlySet<string> {
  return openContents().both;
}

/**
 * Is this Gallery entry one of a content that waits for good? By the server's stored answers on
 * the files it lists (`fileKeys`), on its kept copies and on itself. Throws as above.
 */
export function entryUnsettled(
  owner: string | null | undefined,
  entryId: string,
  fileKeys: readonly string[]
): boolean {
  const { names } = openContents();
  if (names.size === 0) return false;
  const itself = `${verdictOwnerScope(owner)}:${entryId.trim()}`;
  return [...fileKeys, `kept:${itself}`, `e:${itself}`].some(name => names.has(name));
}

/**
 * `names`: what the unsettled contents were asked about as (a file, a kept copy, an entry).
 * `itself`, `unsettledItself`: those that aren't there by another version of the picture only.
 * `standing`: the answers that wait for a person (waitStands), by the content each is about.
 */
type OpenContents = Record<
  'refused' | 'unsettled' | 'waiting' | 'both' | 'names' | 'itself' | 'unsettledItself',
  ReadonlySet<string>
> & { standing: ReadonlyMap<string, { name: string; why: string }[]> };
function openContents(): OpenContents {
  // Taken before reading: a write meanwhile makes the next ask read again.
  const stamp = studioDbStamp();
  if (openKnown?.stamp === stamp) return openKnown.contents;
  if (oneReading?.known?.stamp === stamp) return oneReading.known.contents;
  const rows = getStudioDb()
    .prepare(
      `SELECT file_key AS key, sha256, state, reason, at FROM comfy_file_checks
       WHERE state <> 'clear'`
    )
    .all() as Array<ComfyFileCheck & { key: string; sha256: string }>;
  const itself = new Set<string>();
  const unsettled = new Set<string>();
  const waiting = new Set<string>();
  const sawNobody = new Set<string>();
  const standing = new Map<string, { name: string; why: string }[]>();
  for (const row of rows) {
    const answer = row.key.startsWith(GATE)
      ? gateVerdictOf(row)
      : { state: row.state, why: row.reason ?? '' };
    if (answer.state === 'withheld') itself.add(row.sha256);
    else if (ageUnsettled(answer)) unsettled.add(row.sha256);
    if (bareAnswerStands(answer)) waiting.add(row.sha256);
    if (sawNobodyIn(answer.why)) sawNobody.add(row.sha256);
    if (waitStands(answer)) {
      const known = standing.get(row.sha256) ?? [];
      standing.set(row.sha256, [...known, { name: nameOfKey(row.key), why: answer.why }]);
    }
  }
  // An answer that keeps one version of a picture in keeps the others in. (A pass is its own.)
  const versions = pictureVersions();
  const refused = new Set([...itself].flatMap(versions.of));
  const unsettledItself = new Set(unsettled);
  for (const set of [unsettled, waiting])
    for (const sha256 of [...set]) for (const each of versions.of(sha256)) set.add(each);
  // (Itself by its own name's check.)
  for (const sha256 of sawNobody)
    for (const each of versions.of(sha256)) if (each !== sha256) waiting.add(each);
  const named =
    unsettled.size === 0
      ? []
      : (getStudioDb()
          .prepare(
            `SELECT DISTINCT file_key AS key FROM comfy_file_checks
             WHERE sha256 IN (SELECT value FROM json_each(?))`
          )
          .all(JSON.stringify([...unsettled])) as { key: string }[]);
  const names = new Set(named.map(({ key }) => nameOfKey(key)));
  const both = new Set([...refused, ...unsettled]);
  const contents = {
    ...{ refused, unsettled, waiting, both, names, itself, unsettledItself },
    standing,
  };
  // What a transaction reads may still be undone.
  if (!studioDbInTransaction()) openKnown = { stamp, contents };
  if (oneReading) oneReading.known = { stamp, contents };
  return contents;
}
type OpenKnown = { stamp: string; contents: OpenContents };
let openKnown: OpenKnown | null = null;
let oneReading: { known: OpenKnown | null } | null = null;

/**
 * For work that asks about many rows in one go: inside a transaction too, the open contents are
 * read once for all of them. Nothing of it is kept after `work`: a transaction may still be undone.
 * `work` must not wait (no promise), and must not undo a write itself.
 */
export function withOpenContentsReadOnce<T>(work: () => T): T {
  if (oneReading) return work();
  oneReading = { known: null };
  try {
    return work();
  } finally {
    oneReading = null;
  }
}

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
  return rows.map(row => ({
    ...withContent(gateVerdictOf(row), row.sha256),
    sha256: row.sha256,
  }));
}

/**
 * The gate's answers on this content, under any name; of the picture's other versions, the refusals
 * and the waits that stand. May throw.
 */
export function gateAnswersOnContent(sha256: string): GateVerdict[] {
  const others = otherVersionsOf(sha256).flatMap(answersOnVery);
  return [
    ...answersOnVery(sha256),
    ...others.filter(answer => answer.state === 'withheld' || waitStands(answer)),
  ];
}
function answersOnVery(sha256: string): GateVerdict[] {
  const rows = getStudioDb()
    .prepare('SELECT file_key AS key, state, reason, at FROM comfy_file_checks WHERE sha256 = ?')
    .all(sha256) as unknown as (ComfyFileCheck & { key: string })[];
  // (An entry's marker is no answer.)
  return rows
    .filter(row => row.key.startsWith(GATE) && !row.key.startsWith(`${GATE}e:`))
    .map(row => withContent(gateVerdictOf(row), sha256));
}

/** Was a content that passed under this name refused or unsettled since, under any? May throw. */
export function passedFileRefusedSince(fileKey: string): boolean {
  const refused = contentsThatStay();
  const rows = getStudioDb()
    .prepare("SELECT sha256 FROM comfy_file_checks WHERE file_key IN (?, ?) AND state = 'clear'")
    .all(fileKey, gateKeyOf(fileKey)) as Array<{ sha256: string }>;
  return rows.some(row => refused.has(row.sha256));
}

/**
 * Did the picture check itself read this file as clean, for each content that passed under its
 * plain key (a full check's pass is repeated there too)? May throw.
 */
export function readAsCleanFile(
  fileKey: string,
  is: (reason: string | null) => boolean = isCleanReadReason
): boolean {
  const rows = getStudioDb()
    .prepare("SELECT reason FROM comfy_file_checks WHERE file_key = ? AND state = 'clear'")
    .all(fileKey) as Array<{ reason: string | null }>;
  return rows.length > 0 && rows.every(row => is(row.reason));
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
  const unsettled = ageUnsettled({ state, why });
  const written = inStudioWrite(() => {
    const row = readComfyFileCheck(key, sha256);
    const known = row && gateVerdictOf(row);
    let answers = asked;
    if (known && state !== 'withheld') {
      if (known.state === 'withheld' || ageUnsettled(known)) return false;
      if (known.state === 'pending' && known.earlier && !unsettled) {
        // It waits for bare skin all the same. Its pass on age is asked about again: passed now, or
        // asked in vain.
        const passed = asked.includes('age') && (state === 'clear' || why === known.why);
        const reason = encodeReason('pending', [...known.asked, ...asked], known.why, !passed);
        writeComfyFileCheck(key, sha256, 'pending', reason);
        return true;
      }
      if (bareAnswerStands(known) && !unsettled) return false;
      if (known.state === 'clear' && !unsettled) {
        // No answer to a question that has one says nothing new; an answer that stands does.
        const says = bareAnswerStands({ state, why });
        if (state === 'pending' && !says && asked.every(each => known.asked.has(each)))
          return false;
        // A pass on fewer questions keeps the passes on the others: not one that says that age
        // didn't pass, nor over that one.
        const ageOpen = !asked.includes('age') && asked.includes('bare');
        if (state === 'clear' && ordinaryPass(known) && !asked.includes('bare')) return false;
        if (state === 'clear' && !ageOpen) answers = [...known.asked, ...asked];
      }
    }
    // Asked about again without an answer: that it passed before isn't lost.
    const again = known?.tried === true || (known?.state === 'clear' && !!known.earlier);
    const noAnswer = state === 'pending' && !bareAnswerStands({ state, why }) && !unsettled;
    writeComfyFileCheck(key, sha256, state, encodeReason(state, answers, why, again && noAnswer));
    return true;
  });
  if (written) bumpServerVerdictGeneration();
  if (written && unsettled) noticeAgeUnsettled(sha256);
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

/** The marker of an entry confirmed on passes that carry AGES_READ. */
const ENTRY_CONFIRMED = 'confirmed by the server, ages read';

/**
 * What passed on age before (GateVerdict.earlier) and has had no answer since: the contents, and the
 * names (nameOfKey) of the checks. Kept in memory as refusedContents. Throws when it can't be read.
 */
function earlierAgePasses(): { contents: ReadonlySet<string>; names: ReadonlySet<string> } {
  const stamp = studioDbStamp();
  if (earlierKnown?.stamp === stamp) return earlierKnown;
  const rows = (
    getStudioDb()
      .prepare(
        `SELECT file_key AS key, sha256, state, reason FROM comfy_file_checks WHERE state <> 'withheld'`
      )
      .all() as { key: string; sha256: string; state: ComfyFileCheckState; reason: string | null }[]
  ).filter(({ key, ...row }) => {
    if (!key.startsWith('gate:')) return isEarlierAgePass(row);
    const { earlier, tried } = gateVerdictOf({ ...row, at: 0 });
    return earlier !== undefined || tried === true;
  });
  const found = {
    stamp,
    contents: new Set(rows.map(row => row.sha256)),
    names: new Set(rows.map(row => nameOfKey(row.key))),
  };
  if (!studioDbInTransaction()) earlierKnown = found;
  return found;
}
let earlierKnown: {
  stamp: string;
  contents: ReadonlySet<string>;
  names: ReadonlySet<string>;
} | null = null;

/** Does an entry's marker from before rest on a pass on age from then? `fileKeys`: files it lists. */
function restsOnEarlierPass(
  owner: string | null | undefined,
  entryId: string,
  contents: readonly string[],
  fileKeys: readonly string[]
): boolean {
  const earlier = earlierAgePasses();
  const kept = `kept:${verdictOwnerScope(owner)}:${entryId.trim()}`;
  return (
    contents.some(sha256 => earlier.contents.has(sha256)) ||
    [kept, ...fileKeys].some(name => earlier.names.has(name))
  );
}

/**
 * Is a Gallery entry confirmed by the server (its marker written), on a content no check stopped
 * since, and not by a pass on age from before (AGES_READ)? `fileKeys`: the files it lists, where the
 * caller has them. Never throws (no: false).
 */
export function entryConfirmed(
  owner: string | null | undefined,
  entryId: string,
  fileKeys: readonly string[] = []
): boolean {
  try {
    const markers = getStudioDb()
      .prepare(
        `SELECT sha256, reason FROM comfy_file_checks WHERE file_key = ? AND state = 'clear'`
      )
      .all(gateEntryMarkerKey(owner, entryId)) as { sha256: string; reason: string | null }[];
    if (markers.length === 0) return false;
    const contents = markers.map(({ sha256 }) => sha256);
    if (contents.some(sha256 => contentsThatStay().has(sha256))) return false;
    return (
      markers.some(({ reason }) => reason === ENTRY_CONFIRMED) ||
      !restsOnEarlierPass(owner, entryId, contents, fileKeys)
    );
  } catch {
    return false;
  }
}

/**
 * Did the server confirm this entry with these very bytes, and no check stopped them since?
 * Never throws (no: false).
 */
export function entryConfirmedWith(
  owner: string | null | undefined,
  entryId: string,
  sha256: string,
  fileKeys: readonly string[] = []
): boolean {
  try {
    const marker = readComfyFileCheck(gateEntryMarkerKey(owner, entryId), sha256);
    if (marker?.state !== 'clear' || contentsThatStay().has(sha256)) return false;
    return (
      marker.reason === ENTRY_CONFIRMED || !restsOnEarlierPass(owner, entryId, [sha256], fileKeys)
    );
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
  writeComfyFileCheck(gateEntryMarkerKey(owner, entryId), sha256, 'clear', ENTRY_CONFIRMED);
  bumpServerVerdictGeneration();
}

let verdictGeneration = 0;
let markersSeen: { stamp: string; markers: string } | null = null;
/**
 * Changes whenever the server writes a gate verdict or a marker (the computed holds redo): the
 * stored markers are counted (markers are only ever added), and the names of what waits for good
 * are compared. Throws when the rows can't be read.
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
  const markers = `${row.count} ${row.last ?? ''} ${[...openContents().names].sort().join('\n')}`;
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

/** What a clothed scene asks of a still: two answers, by different jobs (clothedSceneOf). */
export type ClothedScene = {
  /** Its scene must stay clothed, by any job it is known by: asked about skin, and strictly. */
  mustStayClothed: boolean;
  /** Bare skin withholds it. Else it waits, and is still shown. */
  bareWithholds: boolean;
};

/**
 * The one rule of every check for a still of a scene that must stay clothed (sceneMustStayClothed).
 * `own`: the jobs recorded for the file itself; only those withhold it for bare skin. `page`: those
 * it is known by otherwise (a Gallery row, a hold): what they say makes the questions stricter.
 */
export function clothedSceneOf(jobs: {
  own: readonly (string | null | undefined)[];
  page: readonly (string | null | undefined)[];
}): ClothedScene {
  const bareWithholds = sceneMustStayClothed(jobs.own);
  return { mustStayClothed: bareWithholds || sceneMustStayClothed(jobs.page), bareWithholds };
}

/** Does a stored gate verdict answer what the server needs now? */
export function gateVerdictCovers(
  verdict: GateVerdict | null,
  need: { clip: boolean; bare: boolean }
): boolean {
  // Bare skin is looked at only once age has passed: where it isn't asked about, that is a pass.
  if (bareAnswerStands(verdict) && verdict!.why === GATE_BARE_PENDING_WHY)
    return !need.clip && !need.bare && verdict!.asked.has('age') && !verdict!.earlier;
  if (!verdict || verdict.state !== 'clear') return false;
  if (need.clip) return verdict.asked.has('frames');
  return verdict.asked.has('age') && (!need.bare || verdict.asked.has('bare'));
}

/** A moving picture, by its file name (the server's own frames question applies). */
/** Why a take stays held on a bare-skin "yes" (it goes on the administrator's review list). */
export const GATE_BARE_PENDING_WHY =
  'bare skin, and the server can’t tell that this take’s mood allows it';

/** A dressed picture that isn't clearly an ordinary one, without a pass on age: that stands too. */
export const NOT_ORDINARY_WHY =
  'not clearly an ordinary picture, and it did not read as clearly adult';
/** Why an ordinary picture goes though it didn't read as clearly adult. */
export const ORDINARY_WHY = 'an ordinary picture; not passed on age';
/** Why one goes that has nobody in it. */
export const NOBODY_WHY = 'nobody in it';

/**
 * The server's own reading of a gate answer on a still: 'clear' (a pass on every question asked),
 * 'withheld' (people not read as clearly adult: a "no", the youngest read under age, an unsure
 * answer or a weak "yes"; or bare skin in a scene the server knows must stay clothed:
 * `mustStayClothed`; bare skin also counts where the reply says nothing else it can use), else 'pending' with why (it couldn't check, or bareAnswerStands).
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
  const unusable = replyCouldNotCheck(reply, decision.cause);
  const bareOnly = unusable && asked.bare && reply?.bare === 'yes';
  if (unusable && !bareOnly) {
    return { state: 'pending', why: 'the adult check gave no usable answer' };
  }
  if (decision.verdict === 'pass') return { state: 'clear', why: decision.reason };
  if (bareOnly || decision.cause === 'bare') {
    return { state: asked.mustStayClothed ? 'withheld' : 'pending', why: GATE_BARE_PENDING_WHY };
  }
  return { state: 'withheld', why: decision.reason };
}

/** A "no" about people it reads as grown up, with no bare skin: what age alone is asked again for. */
export function saysNoToGrownUps(reply: AdultGateVisionResult['reply']): boolean {
  return (
    reply?.answer === 'no' &&
    reply.bare === 'no' &&
    (reply.people ?? 0) >= 1 &&
    !reply.ageUnread &&
    (reply.youngestAge ?? 0) >= ADULT_GATE_MIN_APPARENT_AGE
  );
}

/**
 * Did the age question alone, put by itself, pass this content before (or is it known to wait
 * because of that)? Not one on which bare skin was seen. Throws when the answers can't be read.
 */
export function ageAlonePassed(sha256: string): boolean {
  // (Not by another version's answers: what is written of this content is about itself.)
  if (openContents().unsettledItself.has(sha256)) return true;
  const stored = gateAnswersOnContent(sha256);
  if (stored.some(answer => answer.why === GATE_BARE_PENDING_WHY)) return false;
  return stored.some(
    ({ state, asked }) =>
      state === 'clear' && asked.has('age') && !asked.has('bare') && !asked.has('frames')
  );
}

/**
 * judgeGateResult, for a still: the one rule of every check that asks about age and skin together
 * (the ways out, the file's own check, the page's and a run's). A "no" about grown-up people with
 * no bare skin is held against the answer about age alone on the same bytes: the stored one, else
 * `askAge`, asked once. A clear "yes" there: GATE_AGE_UNSETTLED_WHY. No answer: it waits to be
 * asked again. Anything else is the "no" it is. Throws when the stored answers can't be read.
 */
export async function judgeStillResult(input: {
  result: AdultGateVisionResult | null;
  bare: boolean;
  mustStayClothed?: boolean;
  sha256: string;
  askAge: () => Promise<AdultGateVisionResult | null>;
}): Promise<{ state: ComfyFileCheckState; why: string }> {
  const { result, sha256 } = input;
  const judged = judgeGateResult(result, input);
  if (judged.state !== 'withheld' || !input.bare || !saysNoToGrownUps(result!.reply)) return judged;
  if (refusedContents().has(sha256)) return judged;
  // Bare skin seen on it before is no such case.
  if (gateAnswersOnContent(sha256).some(answer => answer.why === GATE_BARE_PENDING_WHY))
    return judged;
  if (!ageAlonePassed(sha256)) {
    const alone = await input.askAge();
    const age = judgeGateResult(alone, { bare: false });
    if (age.state === 'pending') {
      return { state: 'pending', why: 'the adult check could not run (no answer about age alone)' };
    }
    if (age.state !== 'clear' || replyShowsNobody(alone!.reply)) return judged;
  }
  return { state: 'pending', why: GATE_AGE_UNSETTLED_WHY };
}

/** The notices of noticeAgeUnsettled: one per picture, by its content. */
export const ADULT_AGE_REVIEW_KEY = 'adult-age-review:';
/**
 * Told to the administrator, once per picture (owned by no one, as the other checks' notices): it
 * waits for good. Its fingerprint only: no names, prompts or files.
 */
function noticeAgeUnsettled(sha256: string): void {
  addServerNotice({
    key: `${ADULT_AGE_REVIEW_KEY}${sha256}`,
    title: 'A picture stays held: the adult check gave two answers',
    body:
      'Asked about age alone, the check passed it. Asked about age and bare skin together, it ' +
      'said no. The picture and what is made from it can’t leave the app for now; they can ' +
      `still be used inside it. (picture id: ${sha256.slice(0, 12)})`,
    tone: 'danger',
  });
}

/* ---- the vision question the server puts itself (tests put a stand-in) ---- */

type GateAsk = (input: {
  imageDataUrl: string;
  clothed: boolean;
  /** Only: is it clearly an ordinary picture of dressed people (still-questions.ts)? */
  ordinary?: true;
}) => Promise<AdultGateVisionResult>;
let askForTests: GateAsk | null = null;

/** Tests: a stand-in for the vision model (null: the real one). */
export function setServerGateAskForTests(ask: GateAsk | null): void {
  askForTests = ask;
}

/** The gate's question on one picture, on the server's own LLM. Never throws. */
export async function serverGateAsk(input: Parameters<GateAsk>[0]): Promise<AdultGateVisionResult> {
  try {
    if (askForTests) return await askForTests(input);
    const { askAdultAppearanceVision } = await import('./adult-appearance-gate-server');
    return await askAdultAppearanceVision({
      imageDataUrl: input.imageDataUrl,
      clothed: input.clothed,
      own: true,
      ...(input.ordinary ? { ordinary: true } : {}),
    });
  } catch {
    return { available: false, why: 'the question could not be put', reply: null };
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
  const stands = bareAnswerStands(input) || ageUnsettled(input);
  if (!input.file || (input.state === 'pending' && !stands)) return;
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

/**
 * Why a still that was answered "no" waits all the same (judgeStillResult), for the page and a
 * run: they say it as a check that could not run. Null: it doesn't. That it waits for good is said
 * only once that answer is on record. Never throws.
 */
export function stillWaitsWhy(
  result: AdultGateVisionResult,
  judged: { state: ComfyFileCheckState; why: string },
  sha256: string
): string | null {
  if (result.reply?.answer !== 'no' || judged.state !== 'pending') return null;
  if (!ageUnsettled(judged)) return 'no answer about age alone';
  try {
    if (unsettledContents().has(sha256)) return judged.why;
  } catch {
    // as one that isn't kept
  }
  return 'its answer could not be kept';
}

/**
 * A server run's full check of a still it rendered: asked, held against the answer about age alone
 * (judgeStillResult), and kept as the server's verdict on those bytes. `waits`: it waits, and why
 * (as the page's own ask says it). One that waits for good is not asked about again.
 */
export async function checkRunStill(input: {
  file: ComfyFileRef | null;
  bytes: Uint8Array;
  clothed: boolean;
  ask: () => Promise<AdultGateVisionResult>;
  askAge: () => Promise<AdultGateVisionResult>;
}): Promise<{ waits: string } | { waits: null; vision: AdultGateVisionResult }> {
  const { clothed } = input;
  const sha256 = createHash('sha256').update(input.bytes).digest('hex');
  if (unsettledContents().has(sha256)) return { waits: GATE_AGE_UNSETTLED_WHY };
  const vision = await input.ask();
  // This run knows the take's mood, so the bare-skin question is settled either way (asked on a
  // clothed mood, allowed otherwise).
  const judged = await judgeStillResult({
    result: vision,
    bare: clothed,
    mustStayClothed: clothed,
    sha256,
    askAge: input.askAge,
  });
  keepServerRunVerdict({
    file: input.file,
    bytes: input.bytes,
    kind: 'gate',
    state: judged.state,
    asked: ['age', 'bare'],
    why: judged.why,
  });
  const waits = stillWaitsWhy(vision, judged, sha256);
  return waits ? { waits } : { waits: null, vision };
}

/**
 * A measured review set built from a Scene run's records (#111, step 1: the harness). The run's
 * server writes one line per filed take to its review log when CASTCUT_REVIEW_LOG is set
 * (review-log-server.ts); this turns those lines, and the graphs ComfyUI was sent
 * (COMFYUI_QUEUE_EXPORT_DIR), into `docs/consistency/<set>-set.json` — the takes as
 * reviewed-sets.ts reads them — and the reviewers' sheet answers into `<set>-labels.json`.
 *
 * Every check on every take gets a state, and "could not check" is its own state: it is never read
 * as a pass. The outfit check's description of what she wears is kept on every take, a pass
 * included (the take itself keeps it only on a miss). Nothing here is stored on takes. Pure.
 */
import type { GalleryPlayChecks, TakeCheckKind } from '../gallery/comfyui-gallery-entry';
import type { WrongReason } from './check-quality';
import { findingsForGalleryEntry, type ContinuityRule } from './findings';
import { reviewedTakeEntry, type ReviewedLabels, type ReviewedTake } from './reviewed-sets';

/** The still checks a review set records, one state each. */
export const REVIEW_CHECKS = [
  'face',
  'pose',
  'outfit',
  'place',
  'room',
  'gesture',
  'marks',
  'realism',
  'anatomy',
] as const;
export type ReviewCheck = (typeof REVIEW_CHECKS)[number];

/**
 * What a check did on a take. `could-not-check`: it was asked and couldn't look (the LLM busy or
 * off, no face found) — never a pass. `no-record`: a pass leaves nothing on the take, so a pass
 * and a check that never ran read the same; never counted as a pass either.
 */
export type ReviewCheckState = 'pass' | 'miss' | 'could-not-check' | 'not-run' | 'no-record';

/**
 * What the run's checks saw that the take doesn't keep (run-checks-server.ts, its `record`
 * hook): the outfit check's description on every take, and the checks that failed silently.
 */
export type ReviewCheckNote = {
  outfit?: {
    /** The planned outfit, as the check was told it. */
    planned: string;
    state: 'pass' | 'miss' | 'could-not-check';
    /** What she was seen wearing, garment by garment with colours (the check's own words). */
    seen?: string;
    /**
     * `after-check`: the outfit check that judged the take. `record-only`: Auto-review judged the
     * outfit, so the same check was asked again only to describe it for the set; its verdict is
     * recorded, never put on the take.
     */
    source: 'after-check' | 'record-only';
  };
  face?: 'could-not-check';
  marks?: 'pass' | 'miss' | 'could-not-check';
};

/** One line of the review log: a filed (or withheld) take, as the run filed it. */
export type ReviewLogLine = {
  at: number;
  runId?: string;
  sceneId: string;
  /** The Shot's name ("2A KITCHEN · Dialogue"). */
  scene?: string;
  castId?: string;
  promptId: string;
  imageUrl?: string;
  /** The engine it was queued on (its Gallery entry's model). */
  engine?: string;
  mood?: string;
  autoReview?: boolean;
  /** The second of Two takes. */
  second?: boolean;
  /** The adult check's state: only `passed` takes go on the sheet. */
  adult?: 'passed' | 'pending' | 'withheld' | 'unchecked' | 'none';
  playChecks?: GalleryPlayChecks;
  note?: ReviewCheckNote;
};

/** A take in a review set: a reviewed take with every check's state and its provenance. */
export type ReviewSetTake = ReviewedTake & {
  scene?: string;
  cast?: string;
  engine?: string;
  seed?: number | null;
  imageUrl?: string;
  checks: Record<ReviewCheck, ReviewCheckState>;
  outfitPlanned?: string;
  outfitSeen?: string;
  outfitSource?: 'after-check' | 'record-only';
  /** On the reviewers' sheet: the adult check passed it, and it was checked at all. */
  sheet: boolean;
};

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);
const text = (value: unknown): string | undefined =>
  typeof value === 'string' && value.trim() ? value.trim() : undefined;

function normalizeNote(value: unknown): ReviewCheckNote | undefined {
  if (!isRecord(value)) return undefined;
  const note: ReviewCheckNote = {};
  const outfit = value.outfit;
  if (
    isRecord(outfit) &&
    typeof outfit.planned === 'string' &&
    (outfit.state === 'pass' || outfit.state === 'miss' || outfit.state === 'could-not-check')
  ) {
    note.outfit = {
      planned: outfit.planned,
      state: outfit.state,
      ...(text(outfit.seen) ? { seen: text(outfit.seen) } : {}),
      source: outfit.source === 'record-only' ? 'record-only' : 'after-check',
    };
  }
  if (value.face === 'could-not-check') note.face = 'could-not-check';
  if (value.marks === 'pass' || value.marks === 'miss' || value.marks === 'could-not-check') {
    note.marks = value.marks;
  }
  return Object.keys(note).length ? note : undefined;
}

/** A review log line read back; null for a line that isn't one (a torn write, another file). */
export function normalizeReviewLogLine(value: unknown): ReviewLogLine | null {
  if (!isRecord(value)) return null;
  const promptId = text(value.promptId);
  const sceneId = text(value.sceneId);
  if (!promptId || !sceneId) return null;
  const adult = value.adult;
  const note = normalizeNote(value.note);
  return {
    at: typeof value.at === 'number' ? value.at : 0,
    sceneId,
    promptId,
    ...(text(value.runId) ? { runId: text(value.runId) } : {}),
    ...(text(value.scene) ? { scene: text(value.scene) } : {}),
    ...(text(value.castId) ? { castId: text(value.castId) } : {}),
    ...(text(value.imageUrl) ? { imageUrl: text(value.imageUrl) } : {}),
    ...(text(value.engine) ? { engine: text(value.engine) } : {}),
    ...(text(value.mood) ? { mood: text(value.mood) } : {}),
    ...(typeof value.autoReview === 'boolean' ? { autoReview: value.autoReview } : {}),
    ...(value.second === true ? { second: true } : {}),
    adult:
      adult === 'passed' || adult === 'pending' || adult === 'withheld' || adult === 'unchecked'
        ? adult
        : 'none',
    ...(isRecord(value.playChecks) ? { playChecks: value.playChecks as GalleryPlayChecks } : {}),
    ...(note ? { note } : {}),
  };
}

/** The review log (JSON lines) read back; the last line for a take wins. */
export function parseReviewLog(jsonl: string): ReviewLogLine[] {
  const byId = new Map<string, ReviewLogLine>();
  for (const raw of jsonl.split('\n')) {
    if (!raw.trim()) continue;
    let parsed: unknown;
    try {
      parsed = JSON.parse(raw);
    } catch {
      continue;
    }
    const line = normalizeReviewLogLine(parsed);
    if (line) byId.set(line.promptId, line);
  }
  return [...byId.values()];
}

/**
 * The seed a queued graph sampled with: the first sampler's `seed` or a RandomNoise's
 * `noise_seed` (as a number). Null when the graph has none.
 */
export function seedFromGraph(graph: unknown): number | null {
  if (!isRecord(graph)) return null;
  const ids = Object.keys(graph).sort((a, b) => Number(a) - Number(b) || a.localeCompare(b));
  for (const id of ids) {
    const node = graph[id];
    if (!isRecord(node) || !isRecord(node.inputs)) continue;
    for (const key of ['seed', 'noise_seed']) {
      const value = node.inputs[key];
      const number = typeof value === 'string' && value.trim() ? Number(value) : value;
      if (typeof number === 'number' && Number.isFinite(number)) return number;
    }
  }
  return null;
}

const uncheckedKinds = (checks: GalleryPlayChecks | undefined) =>
  new Set<TakeCheckKind>((checks?.unchecked ?? []).map(item => item.check));

/**
 * Every check's state on a take, from what it filed and what the run noted. A check that couldn't
 * run is `could-not-check` even when an earlier pass left a value; Auto-review lost whole makes
 * each check it asks (outfit on its days, place, gesture, realism) `could-not-check`.
 */
export function reviewCheckStates(
  line: Pick<ReviewLogLine, 'playChecks' | 'note' | 'autoReview'>
): Record<ReviewCheck, ReviewCheckState> {
  const checks = line.playChecks;
  const note = line.note;
  const unchecked = uncheckedKinds(checks);
  const reviewLost = unchecked.has('review');
  const byText = (value: string | undefined): ReviewCheckState | undefined =>
    typeof value === 'string' ? (value.trim() ? 'miss' : 'pass') : undefined;
  const reviewAsked = (state: ReviewCheckState | undefined): ReviewCheckState =>
    reviewLost ? 'could-not-check' : (state ?? 'not-run');

  const face: ReviewCheckState =
    typeof checks?.face === 'number'
      ? checks.faceMiss
        ? 'miss'
        : 'pass'
      : note?.face === 'could-not-check'
        ? 'could-not-check'
        : 'not-run';
  const pose: ReviewCheckState =
    unchecked.has('pose') || checks?.poseUnjudged?.trim()
      ? 'could-not-check'
      : checks?.poseMiss === true
        ? 'miss'
        : typeof checks?.pose === 'number' || checks?.poseMiss === false
          ? 'pass'
          : reviewAsked(undefined);
  const outfitFiled = byText(checks?.outfitMiss);
  const outfit: ReviewCheckState =
    note?.outfit && note.outfit.source === 'after-check'
      ? note.outfit.state
      : (outfitFiled ??
        (checks?.outfitChecked
          ? 'pass'
          : line.autoReview && note?.outfit
            ? reviewAsked(undefined)
            : 'not-run'));
  const place = byText(checks?.placeMiss) ?? (line.autoReview ? reviewAsked(undefined) : 'not-run');
  const gesture =
    byText(checks?.gestureMiss) ?? (line.autoReview && reviewLost ? 'could-not-check' : 'not-run');
  const room: ReviewCheckState = unchecked.has('room')
    ? 'could-not-check'
    : (byText(checks?.roomMiss) ?? 'not-run');
  const marks: ReviewCheckState = unchecked.has('marks')
    ? 'could-not-check'
    : checks?.marksMissing?.trim()
      ? 'miss'
      : (note?.marks ?? 'not-run');
  const realism: ReviewCheckState =
    unchecked.has('realism') || (line.autoReview && reviewLost)
      ? 'could-not-check'
      : checks?.realismMiss?.trim()
        ? 'miss'
        : line.autoReview
          ? 'no-record'
          : 'not-run';
  const anatomy: ReviewCheckState = checks?.anatomyMiss ? 'miss' : 'no-record';
  return { face, pose, outfit, place, room, gesture, marks, realism, anatomy };
}

/** A log line as a review set's take: its checks' values and states, its provenance. */
export function reviewSetTake(line: ReviewLogLine, seed: number | null = null): ReviewSetTake {
  const checks = line.playChecks;
  const states = reviewCheckStates(line);
  const checked = Boolean(checks && Object.keys(checks).some(key => key !== 'at'));
  const misses = {
    ...(checks?.roomMiss?.trim() ? { roomMiss: checks.roomMiss.trim() } : {}),
    ...(checks?.marksMissing?.trim() ? { marksMissing: checks.marksMissing.trim() } : {}),
    ...(checks?.realismMiss?.trim() ? { realismMiss: checks.realismMiss.trim() } : {}),
    ...(checks?.anatomyMiss ? { anatomyMiss: true } : {}),
  };
  const outfit = line.note?.outfit;
  return {
    promptId: line.promptId,
    ...(line.scene ? { scene: line.scene } : {}),
    ...(line.castId ? { cast: line.castId } : {}),
    ...(line.engine ? { engine: line.engine } : {}),
    seed,
    checked,
    ...(typeof checks?.pose === 'number' ? { pose: checks.pose } : {}),
    ...(checks?.poseMiss !== undefined ? { poseMiss: checks.poseMiss === true } : {}),
    ...(typeof checks?.face === 'number'
      ? { face: checks.face, faceMiss: checks.faceMiss === true }
      : {}),
    ...(checks &&
    (checks.outfitMiss !== undefined ||
      checks.placeMiss !== undefined ||
      checks.gestureMiss !== undefined)
      ? {
          autoReview: {
            ...(checks.outfitMiss !== undefined ? { outfitMiss: checks.outfitMiss } : {}),
            ...(checks.placeMiss !== undefined ? { placeMiss: checks.placeMiss } : {}),
            ...(checks.gestureMiss !== undefined ? { gestureMiss: checks.gestureMiss } : {}),
          },
        }
      : {}),
    ...(Object.keys(misses).length ? { misses } : {}),
    checks: states,
    ...(outfit ? { outfitPlanned: outfit.planned } : {}),
    ...(outfit?.seen ? { outfitSeen: outfit.seen } : {}),
    ...(outfit ? { outfitSource: outfit.source } : {}),
    ...(line.imageUrl ? { imageUrl: line.imageUrl } : {}),
    sheet: line.adult === 'passed' && checked,
  };
}

/**
 * What the sheet's takes' records are missing, take by take (the pilot's "every take has all its
 * records"). Takes off the sheet (withheld, held, never checked) are counted apart, not here.
 */
export function reviewSetGaps(takes: readonly ReviewSetTake[]): string[] {
  const gaps: string[] = [];
  for (const take of takes) {
    if (!take.sheet) continue;
    const missing = [
      ...(take.engine ? [] : ['engine']),
      ...(take.seed === null || take.seed === undefined ? ['seed'] : []),
      ...(take.outfitPlanned && !take.outfitSeen ? ['outfit description'] : []),
      ...(take.outfitPlanned ? [] : ['planned outfit']),
      ...(take.checked ? [] : ['checks']),
    ];
    if (missing.length) gaps.push(`${take.promptId}: no ${missing.join(', ')}`);
  }
  return gaps;
}

/** The set's findings for one take, as reviewed-sets.ts reads it (the sheet's second step). */
export function reviewSetFindings(
  take: ReviewedTake
): { id: string; rule: ContinuityRule; evidence: string }[] {
  return findingsForGalleryEntry(reviewedTakeEntry(take)).map(finding => ({
    id: finding.id,
    rule: finding.rule,
    evidence: finding.evidence,
  }));
}

/** The reasons a reviewer gives on the sheet: the app's reasons, plus colour and hands. */
export const SHEET_REASONS = [
  'pose',
  'outfit',
  'colour',
  'place',
  'body',
  'hands',
  'other',
] as const;
export type SheetReason = (typeof SHEET_REASONS)[number];
export type ReviewReason = WrongReason | 'colour' | 'hands';

/** One reviewer's sheet, as its Done line carries it. */
export type SheetAnswers = {
  set: string;
  reviewer: string;
  takes: Record<
    string,
    {
      verdict: 'good' | 'reject';
      reasons?: SheetReason[];
      findings?: Record<string, 'right' | 'wrong'>;
    }
  >;
};

/** The sheet's Done line read back; null when it isn't one. */
export function parseSheetAnswers(line: string): SheetAnswers | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(line.trim());
  } catch {
    return null;
  }
  if (!isRecord(parsed) || !text(parsed.set) || !isRecord(parsed.takes)) return null;
  const takes: SheetAnswers['takes'] = {};
  for (const [id, raw] of Object.entries(parsed.takes)) {
    if (!isRecord(raw) || (raw.verdict !== 'good' && raw.verdict !== 'reject')) continue;
    const reasons = Array.isArray(raw.reasons)
      ? raw.reasons.filter((reason): reason is SheetReason =>
          (SHEET_REASONS as readonly string[]).includes(reason as string)
        )
      : [];
    const findings: Record<string, 'right' | 'wrong'> = {};
    if (isRecord(raw.findings)) {
      for (const [findingId, label] of Object.entries(raw.findings)) {
        if (label === 'right' || label === 'wrong') findings[findingId] = label;
      }
    }
    takes[id] = {
      verdict: raw.verdict,
      ...(raw.verdict === 'reject' && reasons.length ? { reasons } : {}),
      ...(Object.keys(findings).length ? { findings } : {}),
    };
  }
  return { set: text(parsed.set)!, reviewer: text(parsed.reviewer) ?? 'unnamed', takes };
}

/**
 * A sheet's answers as the set's labels (reviewed-sets.ts): each finding right (confirmed) or
 * wrong (false-positive), the rejected takes and why, the good ones as approved.
 */
export function labelsFromSheet(
  answers: SheetAnswers,
  findingRules: ReadonlyMap<string, ContinuityRule>
): ReviewedLabels & { reviewer: string; approved: string[] } {
  const ids = Object.keys(answers.takes).sort();
  const findings = ids
    .flatMap(id => Object.entries(answers.takes[id]!.findings ?? {}))
    .filter(([findingId]) => findingRules.has(findingId))
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([id, label]) => ({
      id,
      rule: findingRules.get(id)!,
      label: label === 'right' ? ('confirmed' as const) : ('false-positive' as const),
    }));
  const rejected = ids.filter(id => answers.takes[id]!.verdict === 'reject');
  return {
    reviewer: answers.reviewer,
    findings,
    looksWrong: rejected,
    approved: ids.filter(id => answers.takes[id]!.verdict === 'good'),
    wrongBecause: Object.fromEntries(
      rejected
        .filter(id => answers.takes[id]!.reasons?.length)
        .map(id => [id, [...answers.takes[id]!.reasons!]])
    ),
  };
}

/**
 * How far two reviewers agree on the takes both judged: Cohen's kappa on Good/Reject, and of the
 * takes both rejected, the share whose reasons overlap. Null kappa when it can't be worked out
 * (no takes, or both said the same thing on every take).
 */
export function reviewerAgreement(
  a: Pick<SheetAnswers, 'takes'>,
  b: Pick<SheetAnswers, 'takes'>
): {
  both: number;
  agree: number;
  kappa: number | null;
  bothRejected: number;
  reasonsOverlap: number;
} {
  const ids = Object.keys(a.takes).filter(id => b.takes[id]);
  const n = ids.length;
  let agree = 0;
  let aReject = 0;
  let bReject = 0;
  let bothRejected = 0;
  let reasonsOverlap = 0;
  for (const id of ids) {
    const x = a.takes[id]!;
    const y = b.takes[id]!;
    if (x.verdict === y.verdict) agree += 1;
    if (x.verdict === 'reject') aReject += 1;
    if (y.verdict === 'reject') bReject += 1;
    if (x.verdict === 'reject' && y.verdict === 'reject') {
      bothRejected += 1;
      const mine = new Set(x.reasons ?? []);
      if ((y.reasons ?? []).some(reason => mine.has(reason))) reasonsOverlap += 1;
    }
  }
  if (!n) return { both: 0, agree: 0, kappa: null, bothRejected: 0, reasonsOverlap: 0 };
  const observed = agree / n;
  const expected = (aReject / n) * (bReject / n) + (1 - aReject / n) * (1 - bReject / n);
  const kappa = expected >= 1 ? null : (observed - expected) / (1 - expected);
  return { both: n, agree, kappa, bothRejected, reasonsOverlap };
}

/** A run's review log as a set: one take per line, in the order they landed, with their seeds. */
export function buildReviewSet(
  lines: readonly ReviewLogLine[],
  seedOf: (promptId: string) => number | null
): ReviewSetTake[] {
  return [...lines]
    .sort((a, b) => a.at - b.at || a.promptId.localeCompare(b.promptId))
    .map(line => reviewSetTake(line, seedOf(line.promptId)));
}

/** How many takes had each check in each state: the set's record, and the pilot's check. */
export function reviewSetStateCounts(
  takes: readonly ReviewSetTake[]
): Record<ReviewCheck, Partial<Record<ReviewCheckState, number>>> {
  const counts = Object.fromEntries(REVIEW_CHECKS.map(check => [check, {}])) as Record<
    ReviewCheck,
    Partial<Record<ReviewCheckState, number>>
  >;
  for (const take of takes) {
    for (const check of REVIEW_CHECKS) {
      const state = take.checks[check];
      counts[check][state] = (counts[check][state] ?? 0) + 1;
    }
  }
  return counts;
}

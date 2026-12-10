/**
 * A take's play checks merged and said — the page's Gallery (recordGalleryPlayChecks) and the
 * server's runs (run-loop-server.ts) both. Unchecked takes (2026-12-06): a check that couldn't
 * run (the LLM busy, off, no vision model) is recorded with why, never read as one that passed;
 * a later check of that kind that runs clears it. Pure; client and server.
 */

import {
  LLM_FALLBACK_REASON_TEXT,
  llmFailureReason,
  type LlmFallbackReason,
} from '../llm/fallback-tally';
import type {
  GalleryFiledFromRun,
  GalleryPlayChecks,
  TakeCheckKind,
  TakeUncheckedCheck,
} from './comfyui-gallery-entry';

export type { TakeCheckKind, TakeUncheckedCheck } from './comfyui-gallery-entry';

export const TAKE_CHECK_KINDS: readonly TakeCheckKind[] = [
  'room',
  'drift',
  'realism',
  'marks',
  'pose',
  'review',
  'keyframe',
  'shoes',
  'hearing',
];

/** Each kind as said on a take: "the room not checked (…)", "unchecked: room, marks". */
export const TAKE_CHECK_LABEL: Record<TakeCheckKind, { phrase: string; short: string }> = {
  room: { phrase: 'the room', short: 'room' },
  drift: { phrase: 'its clip’s drift', short: 'drift' },
  realism: { phrase: 'how real it looks', short: 'realism' },
  marks: { phrase: 'her marks', short: 'marks' },
  pose: { phrase: 'the pose and gesture', short: 'pose' },
  review: { phrase: 'Auto-review', short: 'review' },
  keyframe: { phrase: 'the keyframes', short: 'keyframes' },
  shoes: { phrase: 'the shoes', short: 'shoes' },
  hearing: { phrase: 'what its clip says', short: 'hearing' },
};

const REASONS = Object.keys(LLM_FALLBACK_REASON_TEXT) as LlmFallbackReason[];

/** What a check gives back when it couldn't look (its reason; detail when the LLM wasn't why). */
export type CheckNotRun = { unchecked: LlmFallbackReason; detail?: string };

export function checkNotRun(value: unknown): value is CheckNotRun {
  return (
    Boolean(value) &&
    typeof value === 'object' &&
    typeof (value as CheckNotRun).unchecked === 'string' &&
    REASONS.includes((value as CheckNotRun).unchecked)
  );
}

/**
 * The LLM switched off in Settings (2026-12-06): a choice, not a failure — a run says once that
 * checks are off ("Checks are off: N takes unchecked") and doesn't send those takes to "To check".
 * Every other reason — busy, timed out, couldn't load, unreachable, and no vision model (the LLM
 * is on but nothing can look at a picture: a setup gap the user may not know of) — is a failure,
 * and the take is listed to check.
 */
export function checksOffByChoice(reason: LlmFallbackReason): boolean {
  return reason === 'off';
}

/** One unchecked entry for a check that didn't run. */
export function uncheckedEntry(
  check: TakeCheckKind,
  reason: LlmFallbackReason,
  detail?: string,
  at = Date.now()
): TakeUncheckedCheck {
  const said = detail?.trim();
  return { check, reason, ...(said ? { detail: said.slice(0, 200) } : {}), at };
}

/**
 * An unchecked entry from a check's "couldn't run" message (the marks check's `unavailable`, a
 * pose call's error): its reason read from the words, and the words kept as the detail only when
 * they say more than a known reason does.
 */
export function uncheckedFromMessage(
  check: TakeCheckKind,
  message: unknown,
  at = Date.now()
): TakeUncheckedCheck {
  const reason = llmFailureReason(message);
  const words =
    message instanceof Error ? message.message : typeof message === 'string' ? message : '';
  return uncheckedEntry(check, reason, reason === 'other' ? words : undefined, at);
}

/**
 * The unchecked entries for a pose vision call's `unchecked` (gesture-vision-client.ts
 * checkStillPoseVision / checkStillRealismAndPlace): the posture or gesture questions as 'pose',
 * the rating as 'realism'. Empty when everything asked was answered.
 */
export function visionUncheckedEntries(
  unchecked: { pose?: LlmFallbackReason; realism?: LlmFallbackReason } | undefined,
  at = Date.now()
): TakeUncheckedCheck[] {
  return [
    ...(unchecked?.pose ? [uncheckedEntry('pose', unchecked.pose, undefined, at)] : []),
    ...(unchecked?.realism ? [uncheckedEntry('realism', unchecked.realism, undefined, at)] : []),
  ];
}

/**
 * As stored: the entries that can be read, one per kind (the last wins); undefined when none.
 * Takes saved before it have none; an unknown reason reads as 'other'.
 */
export function normalizeTakeUnchecked(value: unknown): TakeUncheckedCheck[] | undefined {
  if (!Array.isArray(value)) return undefined;
  const byKind = new Map<TakeCheckKind, TakeUncheckedCheck>();
  for (const raw of value) {
    if (!raw || typeof raw !== 'object') continue;
    const item = raw as Record<string, unknown>;
    const check = item.check as TakeCheckKind;
    if (!TAKE_CHECK_KINDS.includes(check)) continue;
    const reason = REASONS.includes(item.reason as LlmFallbackReason)
      ? (item.reason as LlmFallbackReason)
      : 'other';
    const at = typeof item.at === 'number' && Number.isFinite(item.at) ? item.at : 0;
    byKind.set(
      check,
      uncheckedEntry(check, reason, typeof item.detail === 'string' ? item.detail : undefined, at)
    );
  }
  return byKind.size ? [...byKind.values()] : undefined;
}

/** The kinds a set of checks proves ran (each field is left only by its check running). */
export function takeCheckKindsRan(checks: Partial<GalleryPlayChecks>): TakeCheckKind[] {
  const has = (field: keyof GalleryPlayChecks) => field in checks;
  return [
    has('roomMiss') ? 'room' : null,
    has('marksMissing') ? 'marks' : null,
    has('realismMiss') ? 'realism' : null,
    has('poseMiss') || has('gestureMiss') ? 'pose' : null,
    has('outfitMiss') || has('placeMiss') ? 'review' : null,
    has('keyframeMiss') ? 'keyframe' : null,
    has('clipDrift') ? 'drift' : null,
    // A clip's hearing leaves where Cut ends it, what it said wrong, or whether it talks.
    has('clipTalks') || has('clipLineEnd') || has('clipSpeechMiss') ? 'hearing' : null,
    // 'shoes': its check records nothing yet (a later change gives it its field).
    // Said outright (a re-check after the run, run-recheck-server.ts).
    ...(Array.isArray(checks.ran) ? checks.ran : []),
  ].filter(
    (kind, index, all): kind is TakeCheckKind =>
      kind !== null &&
      TAKE_CHECK_KINDS.includes(kind as TakeCheckKind) &&
      all.indexOf(kind) === index
  );
}

/**
 * The unchecked list after new checks: a kind the new checks ran clears it, then the new
 * unchecked entries replace those of their kind. Undefined when none is left.
 */
export function mergeTakeUnchecked(
  previous: unknown,
  checks: Partial<GalleryPlayChecks>
): TakeUncheckedCheck[] | undefined {
  const ran = new Set(takeCheckKindsRan(checks));
  const incoming = normalizeTakeUnchecked(checks.unchecked) ?? [];
  const replaced = new Set(incoming.map(entry => entry.check));
  const kept = (normalizeTakeUnchecked(previous) ?? []).filter(
    entry => !ran.has(entry.check) && !replaced.has(entry.check)
  );
  const merged = [...kept, ...incoming];
  return merged.length ? merged : undefined;
}

/**
 * A still's checks with new ones merged in. Measured values only — an unmeasured side keeps what
 * was there; a check given as empty ran and passed, and clears an earlier miss (and an earlier
 * "couldn't check" of its kind). Pure.
 */
export function mergeGalleryPlayChecks(
  previous: GalleryPlayChecks | undefined,
  checks: Omit<GalleryPlayChecks, 'at'>,
  now = Date.now()
): GalleryPlayChecks {
  const merged: GalleryPlayChecks = { ...previous, at: now };
  if (typeof checks.pose === 'number') {
    merged.pose = checks.pose;
    merged.poseMiss = checks.poseMiss === true;
  }
  if (typeof checks.face === 'number') {
    merged.face = checks.face;
    merged.faceMiss = checks.faceMiss === true;
  }
  if (typeof checks.partnerFace === 'number') merged.partnerFace = checks.partnerFace;
  if ('clipCutAt' in checks) merged.clipCutAt = checks.clipCutAt;
  if ('clipSilent' in checks) merged.clipSilent = checks.clipSilent;
  if ('clipLineEnd' in checks) merged.clipLineEnd = checks.clipLineEnd;
  if ('clipSpeechMiss' in checks) {
    merged.clipSpeechMiss = checks.clipSpeechMiss?.trim() || undefined;
  }
  if ('clipTalks' in checks) merged.clipTalks = checks.clipTalks;
  if ('clipTalksAt' in checks) merged.clipTalksAt = checks.clipTalksAt;
  if ('marksMissing' in checks) merged.marksMissing = checks.marksMissing?.trim() || undefined;
  // Auto-review's verdicts (M7 T2): a check that ran and passed clears an earlier miss.
  if ('outfitMiss' in checks) {
    merged.outfitMiss = checks.outfitMiss?.trim() || undefined;
    merged.outfitChecked = true;
  }
  if (checks.outfitChecked) merged.outfitChecked = true;
  if ('realismMiss' in checks) merged.realismMiss = checks.realismMiss?.trim() || undefined;
  if ('placeMiss' in checks) merged.placeMiss = checks.placeMiss?.trim() || undefined;
  if ('roomMiss' in checks) merged.roomMiss = checks.roomMiss?.trim() || undefined;
  if ('anatomyMiss' in checks) merged.anatomyMiss = checks.anatomyMiss === true || undefined;
  if ('gestureMiss' in checks) merged.gestureMiss = checks.gestureMiss?.trim() || undefined;
  if ('keyframeMiss' in checks) merged.keyframeMiss = checks.keyframeMiss?.trim() || undefined;
  // Not a check: only a new note replaces it, an empty one never reads as "passed".
  if (checks.referenceMiss?.trim()) merged.referenceMiss = checks.referenceMiss.trim();
  if ('poseUnjudged' in checks) merged.poseUnjudged = checks.poseUnjudged?.trim() || undefined;
  // A still's state read (what it dropped), and its screen side: a server run sends them with its
  // takes (run-checks-server.ts), the page's after-checks write stateDropped — both were dropped
  // here before 2026-12-08. '' (nothing dropped) is kept: it says the check ran.
  if ('stateDropped' in checks) merged.stateDropped = checks.stateDropped?.trim() ?? '';
  if ('faceSide' in checks) {
    if (checks.faceSide === 'left' || checks.faceSide === 'right')
      merged.faceSide = checks.faceSide;
    else delete merged.faceSide;
  }
  if ('crossesLine' in checks) {
    if (checks.crossesLine === true) merged.crossesLine = true;
    else delete merged.crossesLine;
  }
  // '' (held its shot) is kept: it says the drift check ran.
  if ('clipDrift' in checks) merged.clipDrift = checks.clipDrift?.trim() ?? '';
  const unchecked = mergeTakeUnchecked(previous?.unchecked, checks);
  if (unchecked) merged.unchecked = unchecked;
  else delete merged.unchecked;
  return merged;
}

/**
 * The server run's merge of a take's checks (run-loop-server.ts): new fields over the old, as it
 * always spread them, with the unchecked list merged (a plain spread dropped the old entries, or
 * kept one a check that ran has cleared).
 */
export function withPlayChecks(
  previous: GalleryPlayChecks | undefined,
  checks: Partial<GalleryPlayChecks>,
  now = Date.now()
): GalleryPlayChecks {
  const merged: GalleryPlayChecks = { ...(previous ?? { at: now }), ...checks };
  const unchecked = mergeTakeUnchecked(previous?.unchecked, checks);
  if (unchecked) merged.unchecked = unchecked;
  else delete merged.unchecked;
  // Sent, never kept.
  delete merged.ran;
  return merged;
}

/**
 * One check that couldn't run, in words: "the room not checked (the LLM was busy with other
 * requests)". The one formatter for a run's "To check" and a kept take's note — a re-check that
 * clears the kind removes exactly this phrase.
 */
export function uncheckedCheckPhrase(
  entry: Pick<TakeUncheckedCheck, 'check' | 'reason' | 'detail'>
): string {
  const why = entry.detail?.trim() || LLM_FALLBACK_REASON_TEXT[entry.reason];
  return `${TAKE_CHECK_LABEL[entry.check].phrase} not checked (${why})`;
}

/** What a take wasn't checked for, in words (empty: nothing left unchecked). */
export function takeUncheckedPhrases(checks: Partial<GalleryPlayChecks> | undefined): string[] {
  return (normalizeTakeUnchecked(checks?.unchecked) ?? []).map(uncheckedCheckPhrase);
}

/**
 * A clip's {@link GalleryFiledFromRun} as stored, or undefined when it can't be read (no run id).
 * Older versions keep the field as it is and read nothing from it.
 */
export function normalizeGalleryFiledFromRun(value: unknown): GalleryFiledFromRun | undefined {
  if (!value || typeof value !== 'object') return undefined;
  const raw = value as Record<string, unknown>;
  const runId = typeof raw.runId === 'string' ? raw.runId.trim() : '';
  if (!runId) return undefined;
  const at = typeof raw.at === 'number' && Number.isFinite(raw.at) ? raw.at : 0;
  return { runId, at, ...(raw.replaced === true ? { replaced: true as const } : {}) };
}

/** A clip filed later whose take holds another clip now (made again): no take's clip. */
export function galleryClipReplaced(entry: { filedFromRun?: unknown }): boolean {
  return normalizeGalleryFiledFromRun(entry.filedFromRun)?.replaced === true;
}

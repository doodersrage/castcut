/**
 * No silent fallbacks (stage 1, the LLM report): when an LLM step gives up and the rules (or the
 * built-in text, or the script as written) stand in, how many times and why, said where it is
 * seen — the autopilot's panel and notice, the run's What it did. Pure; client and server.
 */

/** Why an LLM call didn't give a usable answer, from its error (or what came back). */
export type LlmFallbackReason =
  | 'off'
  /** The LLM is on, but no vision model is set up to look at a picture. */
  | 'novision'
  | 'busy'
  | 'gpu'
  | 'timeout'
  | 'unreachable'
  | 'unreadable'
  | 'empty'
  /** Nothing to ask it: a scene with no action or lines (the rules plan it). */
  | 'nothing'
  | 'other';

export const LLM_FALLBACK_REASON_TEXT: Record<LlmFallbackReason, string> = {
  off: 'the LLM is off',
  novision: 'no vision model is set up',
  busy: 'the LLM was busy with other requests',
  gpu: 'the LLM could not load (the GPU was full)',
  timeout: 'the LLM timed out',
  unreachable: 'the LLM could not be reached',
  unreadable: 'its reply could not be read',
  empty: 'it gave an empty reply',
  nothing: 'the scene has no action or lines to plan from',
  other: 'the LLM failed',
};

const REASONS = Object.keys(LLM_FALLBACK_REASON_TEXT) as LlmFallbackReason[];

/** The reason behind an LLM step's error message (or the error itself). */
export function llmFailureReason(error: unknown): LlmFallbackReason {
  const text =
    error instanceof Error
      ? `${error.name} ${error.message}`
      : typeof error === 'string'
        ? error
        : '';
  if (!text.trim()) return 'other';
  if (/no action or lines/i.test(text)) return 'nothing';
  // Asked of a picture with the LLM on but no model that can see (readMarksInStill, the slot
  // review): not the LLM off.
  if (
    /no vision model|needs a vision model|vision model (?:found|on the LLM server)|pick a session vision model/i.test(
      text
    )
  )
    return 'novision';
  if (/needs a (?:vision-capable LLM|hosted vision model)/i.test(text)) return 'off';
  if (/needs the LLM|turn it on|LLM is (off|disabled)/i.test(text)) return 'off';
  if (/LlmBusyError|LLM is busy|busy handling/i.test(text)) return 'busy';
  if (
    /failed to load model|allocate|out of memory|CUDA|exited before becoming healthy|GPU/i.test(
      text
    )
  )
    return 'gpu';
  if (/timed? ?out|timeout|AbortError|aborted/i.test(text)) return 'timeout';
  if (/fetch failed|ECONNREFUSED|ENOTFOUND|EHOSTUNREACH|ECONNRESET|unreachable/i.test(text))
    return 'unreachable';
  if (/usable|parse|could not read|unreadable|JSON|did not write/i.test(text)) return 'unreadable';
  if (/empty/i.test(text)) return 'empty';
  return 'other';
}

/** One step's fallbacks: how many of how many, and why. */
export type LlmFallbackTally = {
  /** What the step is called where it is said ("Shot plans", "The read-through"). */
  step: string;
  /** What was done instead ("planned by the rules"). */
  instead: string;
  /** What is counted ("scene", "part"). */
  unit: string;
  fellBack: number;
  of: number;
  reasons: Partial<Record<LlmFallbackReason, number>>;
};

export function newFallbackTally(step: string, instead: string, unit: string): LlmFallbackTally {
  return { step, instead, unit, fellBack: 0, of: 0, reasons: {} };
}

/** One more asked: answered (null) or fell back (its reason). Returns a new tally. */
export function countFallback(
  tally: LlmFallbackTally,
  reason: LlmFallbackReason | null
): LlmFallbackTally {
  if (!reason) return { ...tally, of: tally.of + 1 };
  return {
    ...tally,
    of: tally.of + 1,
    fellBack: tally.fellBack + 1,
    reasons: { ...tally.reasons, [reason]: (tally.reasons[reason] ?? 0) + 1 },
  };
}

/** Two tallies of the same step added (the server's and the page's). */
export function addFallbackTallies(a: LlmFallbackTally, b: LlmFallbackTally): LlmFallbackTally {
  const reasons = { ...a.reasons };
  for (const reason of REASONS) {
    if (b.reasons[reason]) reasons[reason] = (reasons[reason] ?? 0) + b.reasons[reason]!;
  }
  return { ...a, fellBack: a.fellBack + b.fellBack, of: a.of + b.of, reasons };
}

const plural = (n: number, unit: string) => `${n} ${unit}${n === 1 ? '' : 's'}`;

/**
 * Said as one line, or null when nothing fell back: "Shot plans: 37 of 40 scenes planned by the
 * rules, not the LLM — the LLM was busy with other requests (30), the LLM could not load (the
 * GPU was full) (7)." `notTheLlm: false` leaves out "not the LLM" where nothing stood in for it
 * ("Take checks: 2 of 9 takes kept unchecked, to check — the LLM was busy …").
 */
export function fallbackLine(
  tally: LlmFallbackTally,
  options: { notTheLlm?: boolean } = {}
): string | null {
  if (!tally.fellBack) return null;
  const why = REASONS.filter(reason => tally.reasons[reason])
    .sort((a, b) => tally.reasons[b]! - tally.reasons[a]!)
    .map(reason =>
      tally.fellBack === 1
        ? LLM_FALLBACK_REASON_TEXT[reason]
        : `${LLM_FALLBACK_REASON_TEXT[reason]} (${tally.reasons[reason]})`
    )
    .join(', ');
  const count =
    tally.of > 1 ? `${tally.fellBack} of ${plural(tally.of, tally.unit)}` : plural(1, tally.unit);
  return `${tally.step}: ${count} ${tally.instead}${options.notTheLlm === false ? '' : ', not the LLM'} — ${why}.`;
}

/** The lines for every step that fell back. */
export function fallbackLines(tallies: readonly LlmFallbackTally[] | undefined): string[] {
  return (tallies ?? []).flatMap(tally => fallbackLine(tally) ?? []);
}

/**
 * A tally from each item's outcome (its reason, or absent: answered) — where an item can be asked
 * again and only its last outcome counts (a scene planned again on the page).
 */
export function tallyFromOutcomes(
  base: LlmFallbackTally,
  of: number,
  fellBack: Record<string, LlmFallbackReason>
): LlmFallbackTally {
  const reasons: Partial<Record<LlmFallbackReason, number>> = {};
  for (const reason of Object.values(fellBack)) reasons[reason] = (reasons[reason] ?? 0) + 1;
  return { ...base, of, fellBack: Object.keys(fellBack).length, reasons };
}

/** As stored (a job, a run): what can be read of it, else null. */
export function normalizeFallbackTally(value: unknown): LlmFallbackTally | null {
  if (!value || typeof value !== 'object') return null;
  const raw = value as Record<string, unknown>;
  const text = (v: unknown, max: number) => (typeof v === 'string' ? v.slice(0, max) : '');
  const count = (v: unknown) =>
    typeof v === 'number' && Number.isFinite(v) && v >= 0 ? Math.round(v) : 0;
  const step = text(raw.step, 80);
  if (!step) return null;
  const reasons: Partial<Record<LlmFallbackReason, number>> = {};
  const from = (raw.reasons ?? {}) as Record<string, unknown>;
  for (const reason of REASONS) if (count(from[reason])) reasons[reason] = count(from[reason]);
  return {
    step,
    instead: text(raw.instead, 120),
    unit: text(raw.unit, 40) || 'time',
    fellBack: count(raw.fellBack),
    of: count(raw.of),
    reasons,
  };
}

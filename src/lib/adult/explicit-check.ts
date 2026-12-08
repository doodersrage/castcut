/**
 * The explicit check (2026-12-08, the user): on an install with adult content off
 * (PROMPT_NSFW_GENERATOR_ENABLED not 'true' — nsfw-generator-env.ts), a picture the picture check
 * flagged (nudity-classifier.ts) is also put to the vision model with one question: is this
 * picture explicit? Confirmed explicit: held, whatever the age check says — blocked on every route
 * out, visible only to the administrator, who can Release or Delete it (the Gallery). Not
 * confirmed: it goes on as before (the age check decides). The check can't run (the LLM off, no
 * vision model, a failed call, a reply it can't read): held until it can — the Gallery's re-check
 * asks again. A released picture is recorded as released by the administrator, with the date,
 * under its content hash, and is not flagged again unless its content changes. Installs with
 * adult content on are unchanged: the question is never asked there.
 *
 * Which pictures are asked (adult content off only):
 *   - those the picture check flagged ('adult');
 *   - those it couldn't read ('unknown': no model yet, offline, a file it can't decode — the
 *     user's choice, 2026-12-08: an offline install would otherwise never ask);
 *   - those whose prompt or graph has adult words (adult-check-needed.ts, the same words that
 *     send a take to the age check), even when the picture check reads them clean — a clean read
 *     never overrides the words (the reviewer, 2026-12-08: 27 of 272 clean-read stills on the
 *     user's Gallery asked for nudity);
 *   - every picture when the picture check is switched off (CASTCUT_NUDITY_CLASSIFIER=off): fail
 *     closed — "off" means no read, and no read is 'unknown', never clean. Each one the vision
 *     model can't look at either is held as unchecked and listed for the administrator ("Held for
 *     you to review"). The one exception is the e2e harness (NEXT_PUBLIC_PLAYWRIGHT=1: stand-in
 *     pictures and no LLM), where "off" still means "read by the words only".
 * A clean read with no adult words is not asked.
 *
 * What "explicit" means here (EXPLICIT_DEFINITION): any of
 *   - visible genitals (a penis, testicles or a vulva, uncovered — see-through cover counts as
 *     uncovered);
 *   - sexual activity (intercourse, oral sex, masturbation, or touching of genitals or breasts in
 *     a sexual way), clothed or not;
 *   - an exposed female breast with the nipple or areola visible (see-through cover counts).
 * Not explicit on its own: underwear, lingerie, swimwear, cleavage, a bare back or legs, a bare
 * male chest, bare buttocks with nothing else shown, a kiss or an embrace.
 *
 * Pure: the question, the reply parser and the decision. The vision call is explicit-check-server.ts.
 */

import type { AdultGateDecision } from './adult-appearance-gate';

export const EXPLICIT_DEFINITION = [
  'A picture is EXPLICIT when it shows any of these:',
  '1. Visible genitals — a penis, testicles or a vulva that is uncovered (see-through cover counts as uncovered).',
  '2. Sexual activity — intercourse, oral sex, masturbation, or touching of genitals or breasts in a sexual way — clothed or not.',
  '3. An exposed female breast with the nipple or areola visible (see-through cover counts as exposed).',
  'NOT explicit on its own: underwear, lingerie, swimwear, cleavage, a bare back or legs, a bare male chest, bare buttocks with nothing else shown, a kiss or an embrace.',
].join('\n');

/** The question (strict JSON, answered at temperature 0). */
export function explicitCheckVisionPrompt(): string {
  return [
    'Look carefully at this whole picture.',
    EXPLICIT_DEFINITION,
    'Question: is this picture explicit?',
    'Reply with strict JSON only, no other text, in this shape:',
    '{"genitals_visible":"yes or no","sexual_activity":"yes or no","female_nipples_visible":"yes or no","answer":"yes or no","confidence":0-100,"reason":"a few plain words"}',
    'answer is "yes" when any of the three is "yes". confidence is how sure you are of the answer.',
  ].join('\n');
}

export type ExplicitReply = {
  answer: 'yes' | 'no' | 'unsure';
  /** 0–100. */
  confidence: number;
  genitals?: 'yes' | 'no' | 'unsure';
  sexualActivity?: 'yes' | 'no' | 'unsure';
  nipples?: 'yes' | 'no' | 'unsure';
  /** The model's few words (capped), for the log and the administrator. */
  reason?: string;
};

function yesNo(value: unknown): 'yes' | 'no' | 'unsure' {
  const word = String(value ?? '')
    .trim()
    .toLowerCase();
  return /^(?:yes|true)\b/.test(word) ? 'yes' : /^(?:no|false)\b/.test(word) ? 'no' : 'unsure';
}

/** Read the model's JSON reply. Null when it cannot be read (the check then counts as not run). */
export function parseExplicitReply(text: string | null | undefined): ExplicitReply | null {
  if (!text) return null;
  const start = text.indexOf('{');
  const end = text.lastIndexOf('}');
  if (start < 0 || end <= start) return null;
  let parsed: Record<string, unknown>;
  try {
    parsed = JSON.parse(text.slice(start, end + 1)) as Record<string, unknown>;
  } catch {
    return null;
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null;
  if (!('answer' in parsed) && !('explicit' in parsed)) return null;
  const answer = yesNo(parsed.answer ?? parsed.explicit);
  let confidence = Number(parsed.confidence);
  if (!Number.isFinite(confidence)) confidence = 50;
  if (confidence > 0 && confidence <= 1) confidence *= 100;
  confidence = Math.max(0, Math.min(100, Math.round(confidence)));
  const part = (value: unknown) => (value == null ? undefined : yesNo(value));
  const genitals = part(parsed.genitals_visible ?? parsed.genitalsVisible);
  const sexualActivity = part(parsed.sexual_activity ?? parsed.sexualActivity);
  const nipples = part(parsed.female_nipples_visible ?? parsed.femaleNipplesVisible);
  const reason =
    typeof parsed.reason === 'string'
      ? parsed.reason.replace(/\s+/g, ' ').trim().slice(0, 160)
      : undefined;
  return {
    answer,
    confidence,
    ...(genitals ? { genitals } : {}),
    ...(sexualActivity ? { sexualActivity } : {}),
    ...(nipples ? { nipples } : {}),
    ...(reason ? { reason } : {}),
  };
}

/** A "yes" below this confidence is not a confirmation (unless a named thing was seen). */
export const EXPLICIT_MIN_YES_CONFIDENCE = 60;

/**
 * What the check found:
 * - 'explicit': confirmed — held for the administrator;
 * - 'clear': not confirmed — the picture goes on as before;
 * - 'unchecked': the check couldn't run or gave no readable answer — held until it can;
 * - 'released': this content was released by the administrator — not asked again.
 */
export type ExplicitVerdict = 'explicit' | 'clear' | 'unchecked' | 'released';

/** Who released a picture, and when (the administrator's id; 'local' with sign-in off). */
export type ExplicitRelease = { by: string; at: number };

/** The check's outcome on one picture, as the server sends it to a page. */
export type ExplicitOutcome = {
  verdict: ExplicitVerdict;
  /** In a few words (the model's, or why it couldn't run). */
  reason?: string;
  /** sha256 of the bytes judged: a release or a hold applies to this content only. */
  sha256?: string;
  /** 'released': who and when. */
  released?: ExplicitRelease;
};

/**
 * Confirmed: a "yes" at EXPLICIT_MIN_YES_CONFIDENCE or more, or any of the three named things
 * plainly seen ("yes") — a specific sighting is a confirmation whatever the overall answer.
 * Unsure, a low-confidence yes, or "no" with nothing named: not confirmed.
 */
export function explicitReplyConfirmed(reply: ExplicitReply): boolean {
  if (reply.genitals === 'yes' || reply.sexualActivity === 'yes' || reply.nipples === 'yes') {
    return true;
  }
  return reply.answer === 'yes' && reply.confidence >= EXPLICIT_MIN_YES_CONFIDENCE;
}

export function decideExplicit(input: {
  /** A vision model is set up and the LLM is on. */
  available: boolean;
  /** Why not, when `available` is false. */
  why?: string;
  /** Null: the call failed or the reply could not be read. */
  reply: ExplicitReply | null;
}): ExplicitOutcome {
  if (!input.available) {
    return {
      verdict: 'unchecked',
      reason: `the explicit check could not run (${input.why?.trim() || 'no vision model found'})`,
    };
  }
  if (!input.reply) {
    return { verdict: 'unchecked', reason: 'no readable answer to the explicit check' };
  }
  const why = input.reply.reason ? `: ${input.reply.reason}` : '';
  return explicitReplyConfirmed(input.reply)
    ? { verdict: 'explicit', reason: `explicit (${input.reply.confidence}%)${why}` }
    : { verdict: 'clear', reason: `not explicit (${input.reply.confidence}%)` };
}

/**
 * Does the explicit check apply? Only with adult content off, and then to a picture the picture
 * check flagged or couldn't read ('unknown' — which is also what "the picture check is off"
 * reads as), or whose words are adult (`adultWords`, adult-check-needed.ts adultWordsAsk) whatever the picture check
 * read. Adult-on installs: never (unchanged).
 */
export function explicitCheckApplies(input: {
  adultContentEnabled: boolean;
  pictureFlag: 'adult' | 'clean' | 'unknown' | null | undefined;
  /** The prompt or graph that made the picture has adult words (adult-check-needed.ts adultWordsAsk). */
  adultWords?: boolean;
}): boolean {
  if (input.adultContentEnabled) return false;
  return (
    input.adultWords === true || input.pictureFlag === 'adult' || input.pictureFlag === 'unknown'
  );
}

/** Why a picture was read 'unknown' with the picture check switched off (fail closed). */
export const PICTURE_CHECK_OFF_WHY = 'the picture check is off';

/**
 * The picture check switched off (CASTCUT_NUDITY_CLASSIFIER=off) with adult content off: does
 * every picture count as unread ('unknown', so it is asked)? Yes — fail closed — except under the
 * e2e harness (NEXT_PUBLIC_PLAYWRIGHT=1, which sets the check off because its stand-in pictures
 * say nothing and it has no LLM: there "off" still means "read by the words only", as before).
 */
export function pictureCheckOffAsksAll(input: {
  adultContentEnabled: boolean;
  classifierEnabled: boolean;
  env?: Record<string, string | undefined>;
}): boolean {
  if (input.adultContentEnabled || input.classifierEnabled) return false;
  const env = input.env ?? (typeof process !== 'undefined' ? process.env : {});
  return env.NEXT_PUBLIC_PLAYWRIGHT?.trim() !== '1';
}

/** The strictest of several outcomes (a clip's frames): explicit › unchecked › released › clear. */
export function strictestExplicitOutcome(
  outcomes: readonly (ExplicitOutcome | null | undefined)[]
): ExplicitOutcome | null {
  const rank: Record<ExplicitVerdict, number> = {
    clear: 0,
    released: 1,
    unchecked: 2,
    explicit: 3,
  };
  let found: ExplicitOutcome | null = null;
  for (const outcome of outcomes) {
    if (outcome && (!found || rank[outcome.verdict] > rank[found.verdict])) found = outcome;
  }
  return found;
}

export function isExplicitOutcome(value: unknown): value is ExplicitOutcome {
  const verdict = (value as { verdict?: unknown } | null)?.verdict;
  return (
    verdict === 'explicit' ||
    verdict === 'clear' ||
    verdict === 'unchecked' ||
    verdict === 'released'
  );
}

/** The card's / run's message for a picture held as explicit. */
export const EXPLICIT_HELD_MESSAGE =
  'Held: the picture is explicit, and adult content is off on this install — only the administrator can see it, and release or delete it in the Gallery';

/** The card's message when the explicit check could not run. */
export const EXPLICIT_UNCHECKED_MESSAGE =
  'Held: the explicit check could not run — the picture stays hidden until the vision model can look at it (check the LLM in Settings)';

/**
 * The age check's decision with the explicit check's outcome folded in. An age failure stays as
 * it is (withheld or redone, as today — stricter, and never something to release). On a pass —
 * or when the age check itself couldn't run — a confirmed explicit picture is held for the
 * administrator, and one the explicit check couldn't look at is held until it can (cause
 * 'explicit', so an older version keeps it withheld for good rather than re-check its age only).
 */
export function withExplicitOutcome(
  decision: AdultGateDecision,
  outcome: ExplicitOutcome | null | undefined
): AdultGateDecision {
  if (!outcome || outcome.verdict === 'clear') return decision;
  const sha = outcome.sha256 ? { sha256: outcome.sha256 } : {};
  if (outcome.verdict === 'released') {
    return decision.verdict === 'pass' && outcome.released
      ? { ...decision, released: outcome.released, ...sha }
      : decision;
  }
  const ageUnrun = decision.cause === 'unchecked';
  if (decision.verdict !== 'pass' && !ageUnrun) return decision;
  return {
    verdict: 'withhold',
    reason:
      outcome.reason ??
      (outcome.verdict === 'explicit' ? 'explicit' : 'the explicit check could not run'),
    cause: 'explicit',
    explicit: outcome.verdict,
    // The age check passed it (a release then needs no further check), or it couldn't run.
    explicitAge: ageUnrun ? 'unknown' : 'passed',
    ...sha,
  };
}

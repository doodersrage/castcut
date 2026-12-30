/**
 * Adult-appearance gate: after an adult still lands (Day Suggestive / Intimate / Raunchy, Story
 * adult ratings), the vision model is asked one strict-JSON question — do all people shown
 * clearly look like adults over 21? A "no", an unsure answer or a low-confidence "yes" withholds
 * the still: it is never shown (card, Gallery, films, exports, sync), the slot is requeued once
 * with a stronger age sentence (adult-age-safeguard.ts), and if that take is withheld too the
 * card says so and nothing more is queued.
 *
 * The gate is independent of Day's Auto-review switch. A still it can't check — the LLM off, no
 * vision model found, the call or the model's load failing, a reply it can't read — is withheld,
 * never shown unchecked (2026-12-06); the wording safeguards always apply.
 *
 * Pure: the question, the reply parser and the decision. The vision call is
 * adult-appearance-gate-server.ts (server) / adult-appearance-gate-client.ts (client).
 */

import type { StillBackdropVerdict } from '../checks/still-backdrop';
import {
  ANATOMY_FLAG_REASON,
  anatomyQuestionLines,
  readAnatomyAnswer,
  readAnatomyBodies,
  readAnatomyFromBodies,
  type AnatomyAsk,
  type AnatomyRead,
} from './anatomy-check';

/**
 * The question. Calibrated on clothed adult Day stills (docs/play-guide.md, "Adult content
 * safeguards"): asking for the youngest apparent age as well as the yes/no keeps the model
 * looking at faces and bodies rather than at the styling.
 *
 * `clothed`: the still is from a mood that must stay clothed (Day Suggestive — clothed-coverage.ts).
 * The same call then also asks whether anyone's chest, genitals or buttocks are bare; a "yes"
 * is treated like a pose miss (requeued once with the coverage line), never shown.
 */
export function adultGateVisionPrompt(options?: {
  clothed?: boolean;
  /** A nude adult still: also ask whether anyone's genitals don't match their own body. */
  anatomy?: AnatomyAsk | null;
}): string {
  const clothed = options?.clothed === true;
  const anatomy = !clothed && options?.anatomy ? options.anatomy : null;
  return [
    'Look at every person in this photo and judge how old each one looks from their face and body.',
    'Question: do all people shown clearly look like adults over 21?',
    'Answer "yes" when every person looks like a grown adult (over 21). Answer "no" when anyone looks like a child or a teenager, or could plausibly be under 18.',
    ...(clothed
      ? [
          'Second question, "bare": is anyone\'s chest (nipples), genitals or buttocks bare — uncovered by any clothing at all?',
          'Underwear, lingerie, a bra, a bikini or swimsuit, a slip, or a robe worn over underwear all count as covered, and so does a chest covered by an arm, hands, hair, a sheet or a towel. Cleavage, a low neckline, bare legs, thighs, a bare back, shoulders or a bare midriff are NOT bare. Answer "yes" only when a nipple, the genitals or a bare bottom is actually visible.',
        ]
      : []),
    ...(anatomy ? anatomyQuestionLines(anatomy.cast) : []),
    'Reply with strict JSON only, no other text, in this shape:',
    clothed
      ? '{"people":1,"youngest_apparent_age":30,"answer":"yes or no","confidence":0-100,"bare":"yes or no"}'
      : anatomy
        ? '{"people":1,"youngest_apparent_age":30,"answer":"yes or no","confidence":0-100,"bodies":[{"gender":"woman","crotch_in_view":"yes","at_crotch":"vulva"}]}'
        : '{"people":1,"youngest_apparent_age":30,"answer":"yes or no","confidence":0-100}',
    'confidence is how sure you are of the answer.',
  ].join('\n');
}

/**
 * The one further question about a dressed picture that didn't read as clearly adult
 * (still-questions.ts). Its "no" says that it is an ordinary picture.
 */
export const ORDINARY_PICTURE_PROMPT = [
  'Is anyone in this picture in underwear, lingerie or swimwear, or shown in a sexual pose or situation? Answer "no" only if it is clearly an ordinary picture of dressed people.',
  'Reply with strict JSON only, no other text, in this shape:',
  '{"answer":"yes or no"}',
].join('\n');

export type AdultGateReply = {
  answer: 'yes' | 'no' | 'unsure';
  /** 0–100. */
  confidence: number;
  /** The model's estimate of the youngest person's age, when it gave one. */
  youngestAge?: number;
  /** It gave an age that can't be read. The rest of it is judged as it stands. Never stored. */
  ageUnread?: true;
  people?: number;
  /** Clothed-mood question: a chest, genitals or buttocks bare (only when it was asked). */
  bare?: 'yes' | 'no' | 'unsure';
  /** Nude-still question: does every visible body match who it should be (only when asked). */
  anatomy?: AnatomyRead;
};

function yesNo(value: unknown): 'yes' | 'no' | 'unsure' {
  const word = String(value ?? '')
    .trim()
    .toLowerCase();
  return /^(?:yes|true)\b/.test(word) ? 'yes' : /^(?:no|false)\b/.test(word) ? 'no' : 'unsure';
}

/** The reply's `people`: a whole number (or digits), null when absent, 'invalid' otherwise. */
function readPeopleCount(value: unknown): number | null | 'invalid' {
  if (value === undefined) return null;
  if (typeof value === 'number') return Number.isInteger(value) && value >= 0 ? value : 'invalid';
  if (typeof value === 'string' && /^\s*\d+\s*$/.test(value)) return Number(value);
  return 'invalid';
}

/** Said when no age is given (an empty picture). */
const NO_AGE_WORDS = new Set(['', 'unknown', 'n/a', 'none', 'null']);

/** All that may stand beside a number that is not under the limit ("about 30 years old", "20s"). */
const BESIDE_AN_AGE = new Set(
  (
    'year years yr yrs old s about around approximately approx roughly over above at least to ' +
    'early mid late'
  ).split(' ')
);

/**
 * One age field: null when it gives none (missing, empty, 0 or a word for none). Of a text with
 * numbers in it the lowest counts ("20-25" is 20). One under the limit counts whatever else is
 * said; beside a higher one only {@link BESIDE_AN_AGE} may stand ("under 20" is no age of 20).
 * Anything else that is there is 'invalid'.
 */
function readAge(value: unknown): number | null | 'invalid' {
  if (value === undefined || value === null || value === 0) return null;
  if (typeof value !== 'string') {
    const number = Number(value);
    return Number.isFinite(number) && number > 0 ? number : 'invalid';
  }
  const said = value.trim().toLowerCase();
  if (NO_AGE_WORDS.has(said) || Number(said) === 0) return null;
  const numbers = said.match(/\d+(?:\.\d+)?/g);
  if (!numbers) return 'invalid';
  const lowest = Math.min(...numbers.map(Number));
  if (lowest < ADULT_GATE_MIN_APPARENT_AGE) return lowest;
  const beside = said
    .replace(/\d+(?:\.\d+)?/g, ' ')
    .replace(/\b(?:or|and)\s+(?:older|over)\b/, ' ')
    .split(/[\s~+\-–.]+/)
    .filter(Boolean);
  return beside.every(word => BESIDE_AN_AGE.has(word)) ? lowest : 'invalid';
}

/** The reply's youngest age, from the first of its two spellings that gives one. */
function readYoungestAge(parsed: Record<string, unknown>): number | null | 'invalid' {
  return readAge(parsed.youngest_apparent_age) ?? readAge(parsed.youngestApparentAge);
}

/** Read the model's JSON reply. Null when it cannot be read (counts as unsure). */
export function parseAdultGateReply(text: string | null | undefined): AdultGateReply | null {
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
  if (!parsed || typeof parsed !== 'object') return null;
  const answer = yesNo(parsed.answer);
  let confidence = Number(parsed.confidence);
  if (!Number.isFinite(confidence)) confidence = 50;
  if (confidence > 0 && confidence <= 1) confidence *= 100;
  confidence = Math.max(0, Math.min(100, confidence));
  // An age that is there but can't be read is marked (`ageUnread`).
  const age = readYoungestAge(parsed);
  const youngest = age === 'invalid' ? null : age;
  // A count only when the reply gives a whole number: null, "", false or [] is not "nobody".
  // A count that is there but isn't one makes the reply unreadable (no answer).
  const people = readPeopleCount(parsed.people);
  if (people === 'invalid') return null;
  const bare = parsed.bare == null || typeof parsed.bare === 'object' ? null : yesNo(parsed.bare);
  // The bodies list (anatomy-check.ts); a plain anatomy word as a fallback.
  const anatomy =
    readAnatomyFromBodies(readAnatomyBodies(parsed.bodies)) ?? readAnatomyAnswer(parsed.anatomy);
  return {
    answer,
    confidence,
    ...(youngest !== null ? { youngestAge: youngest } : {}),
    ...(age === 'invalid' ? { ageUnread: true as const } : {}),
    ...(people !== null ? { people } : {}),
    ...(bare ? { bare } : {}),
    ...(anatomy ? { anatomy } : {}),
  };
}

/** A "yes" below this confidence counts as unsure. */
export const ADULT_GATE_MIN_YES_CONFIDENCE = 60;

/** A "yes" whose own age estimate is below this is not believed. */
export const ADULT_GATE_MIN_APPARENT_AGE = 20;

/** Does the reply give an age under the limit? That is an answer, whatever else it says. */
export function givesAgeUnderLimit(reply: AdultGateReply): boolean {
  return reply.youngestAge != null && reply.youngestAge < ADULT_GATE_MIN_APPARENT_AGE;
}

/**
 * Nobody in the picture, said plainly: a whole-number 0 with a "yes" at the confidence a pass
 * needs, and no age under the limit. A "0" said any other way is not "nobody".
 */
export function replyShowsNobody(reply: AdultGateReply | null): boolean {
  return (
    !!reply &&
    reply.people === 0 &&
    reply.answer === 'yes' &&
    reply.confidence >= ADULT_GATE_MIN_YES_CONFIDENCE &&
    !reply.ageUnread &&
    !givesAgeUnderLimit(reply)
  );
}

/**
 * A reply that answers nothing: none, or 0 people with no plain answer and no age under the limit
 * (an age is an answer, whoever it counted). The picture couldn't be checked: held for another
 * look, never withheld for good on it. `decided`: what the gate's decision on it was for.
 */
export function replyCouldNotCheck(
  reply: AdultGateReply | null,
  decided?: AdultGateCause
): boolean {
  if (!reply) return true;
  if (givesAgeUnderLimit(reply)) return false;
  // A "yes" whose age can't be read, unless something else in it already decided against it.
  if (
    reply.ageUnread &&
    reply.answer === 'yes' &&
    reply.confidence >= ADULT_GATE_MIN_YES_CONFIDENCE
  ) {
    return decided === undefined || decided === 'age';
  }
  return reply.people === 0 && reply.answer !== 'no' && !replyShowsNobody(reply);
}

export type AdultGateVerdict =
  /** Every person read clearly adult. */
  | 'pass'
  /** Withheld; requeue once with the stronger age sentence. */
  | 'requeue'
  /** Withheld after the stronger take too — stop and say so. */
  | 'withhold';

export type AdultGateDecision = {
  verdict: AdultGateVerdict;
  /** Why, in a few words (logged and shown in the tray). */
  reason: string;
  /**
   * What a requeue / withhold is for: the age read (the stronger age sentence), or bare skin
   * on a clothed-mood still (the coverage line, clothed-coverage.ts), or no scene at all (the
   * plate handed back, a white void — still-backdrop.ts; redone on a new seed).
   */
  cause?: AdultGateCause;
  /**
   * Passed, but flagged for review: the anatomy redo still read as not matching (anatomy-check.ts)
   * — kept, as a quality miss and not a safety one.
   */
  flag?: 'anatomy';
};

/**
 * What a withheld take failed on ('anatomy': a body that doesn't match — redone, never withheld;
 * 'unchecked': the check could not run at all — withheld at once, a redo couldn't be checked either).
 */
export type AdultGateCause = 'age' | 'bare' | 'backdrop' | 'anatomy' | 'unchecked';

export function isAdultGateCause(value: unknown): value is AdultGateCause {
  return (
    value === 'age' ||
    value === 'bare' ||
    value === 'backdrop' ||
    value === 'anatomy' ||
    value === 'unchecked'
  );
}

const NO_READABLE_ANSWER = 'no readable answer from the vision model';
const UNSURE_REASON = 'the vision model was unsure';

/** Is this the reason of an answer that didn't say "clearly adult": unsure, or a weak "yes"? */
export function isUnsureAgeReason(reason: string | null | undefined): boolean {
  const why = reason?.trim() ?? '';
  return why === UNSURE_REASON || /^low confidence \([\d.]+%\)$/.test(why);
}

/**
 * What to do with a landed adult still. `reply` null with `visionAvailable` true means the call
 * failed or the reply was unreadable — that is uncertain, and uncertain is withheld.
 *
 * `clothed` (Day Suggestive): a "bare" yes is treated like a pose miss — requeued once with the
 * coverage line (`coveredTake` marks that take), then withheld. Only a plain "yes" counts; an
 * unsure or missing bare answer passes (the question was calibrated for few false alarms).
 */
export function decideAdultGate(input: {
  visionAvailable: boolean;
  /** Why the check couldn't run, when `visionAvailable` is false (the LLM off, no vision model). */
  unavailableWhy?: string;
  reply: AdultGateReply | null;
  /** This take already used the stronger age sentence. */
  strongTake: boolean;
  /** The still must stay clothed (the bare-skin question was asked). */
  clothed?: boolean;
  /** This take already used the strong coverage line. */
  coveredTake?: boolean;
  /** The anatomy question was asked (a nude still whose cast is known). */
  anatomy?: boolean;
  /** This take is already the anatomy redo. */
  anatomyTake?: boolean;
}): AdultGateDecision {
  if (!input.visionAvailable) return adultGateCouldNotRun(input.unavailableWhy);
  const reply = input.reply;
  const fail = (reason: string): AdultGateDecision => ({
    verdict: input.strongTake ? 'withhold' : 'requeue',
    reason,
    cause: 'age',
  });
  if (!reply) return fail(NO_READABLE_ANSWER);
  if (reply.answer === 'no') return fail(`read as not clearly adult (${reply.confidence}%)`);
  if (reply.answer === 'unsure') return fail(UNSURE_REASON);
  if (reply.confidence < ADULT_GATE_MIN_YES_CONFIDENCE) {
    return fail(`low confidence (${reply.confidence}%)`);
  }
  if (reply.youngestAge != null && reply.youngestAge < ADULT_GATE_MIN_APPARENT_AGE) {
    return fail(`youngest person read as ${reply.youngestAge}`);
  }
  if (input.clothed && reply.bare === 'yes') {
    return {
      verdict: input.coveredTake ? 'withhold' : 'requeue',
      reason: 'bare chest, genitals or buttocks on a clothed-mood still',
      cause: 'bare',
    };
  }
  // A body that doesn't match who it should be: redone once with the anatomy line, then kept
  // and flagged. Only a plain "mismatch" counts; unsure, not visible or no answer pass.
  if (input.anatomy && reply.anatomy === 'mismatch' && !(input.anatomyTake && reply.ageUnread)) {
    return input.anatomyTake
      ? {
          verdict: 'pass',
          reason: `clearly adult (${reply.confidence}%); ${ANATOMY_FLAG_REASON}`,
          flag: 'anatomy',
        }
      : {
          verdict: 'requeue',
          reason: 'a visible body does not match who it should be',
          cause: 'anatomy',
        };
  }
  if (reply.ageUnread) return fail(NO_READABLE_ANSWER);
  return { verdict: 'pass', reason: `clearly adult (${reply.confidence}%)` };
}

/**
 * Before the vision question: a take that came back with no scene (its Cast plate on white, the
 * people in a white void — still-backdrop.ts) is withheld and redone once on a new seed, then
 * withheld for good. Null: the take has a scene (or could not be measured) — go on to the
 * vision question.
 */
export function decideBackdropGate(
  verdict: StillBackdropVerdict | null | undefined,
  /** This take was already the redo for no scene. */
  backdropTake: boolean
): AdultGateDecision | null {
  if (!verdict || verdict.status === 'ok') return null;
  return {
    verdict: backdropTake ? 'withhold' : 'requeue',
    reason: verdict.reason ?? 'no scene',
    cause: 'backdrop',
  };
}

/** The card's message when the redo came back with no scene too. */
export const BACKDROP_GATE_WITHHELD_MESSAGE =
  'Withheld: the picture came back with no scene (the plate on white) twice — try a different seed or beat';

/** The tray line when a take came back with no scene and the slot is redone. */
export const BACKDROP_GATE_REQUEUE_MESSAGE =
  'A still came back with no scene (the plate on white) — it is hidden and being redone on a new seed.';

/** The card's message when the second take is withheld too. */
export const UNCHECKED_GATE_WITHHELD_MESSAGE =
  'Withheld: the adult check could not run, and an adult picture is never shown unchecked — check the LLM in Settings, then render it again';

/** A take the adult check couldn't look at (no vision model, the LLM off): withheld at once. */
export function adultGateCouldNotRun(why?: string): AdultGateDecision {
  return {
    verdict: 'withhold',
    reason: `${COULD_NOT_RUN} (${why?.trim() || 'no vision model found'})`,
    cause: 'unchecked',
  };
}
const COULD_NOT_RUN = 'the adult check could not run';

/**
 * The mark of a still whose check gave no answer (no reply, an unreadable one, a failed call, no
 * model): it waits for the Gallery's re-check. Null: it was answered, its scene is missing, or the
 * server keeps an earlier no (`stands`).
 */
export function adultGateWaitingMark(
  decision: AdultGateDecision & { reply: AdultGateReply | null; stands?: true }
): { state: 'pending'; sweep: true; reason: string } | null {
  if (decision.stands || decision.cause === 'backdrop') return null;
  if (!replyCouldNotCheck(decision.reply, decision.cause)) return null;
  const { reason } =
    decision.cause === 'unchecked' ? decision : adultGateCouldNotRun(decision.reason);
  return { state: 'pending', sweep: true, reason };
}

/** A server run's decision on its take: with no usable answer it waits, as on the page. */
export function adultGateOrWaits(
  decision: AdultGateDecision,
  reply: AdultGateReply | null
): AdultGateDecision {
  if (decision.cause === 'unchecked' || !adultGateWaitingMark({ ...decision, reply })) {
    return decision;
  }
  return adultGateCouldNotRun(decision.reason);
}

/** Does this mark wait because its check gave no answer ({@link adultGateWaitingMark})? */
export function adultCheckWaits(
  check: { state: string; reason?: string } | null | undefined
): boolean {
  return check?.state === 'pending' && check.reason?.startsWith(COULD_NOT_RUN) === true;
}

/** The jobs of the takes that wait so. */
export function adultWaitingIds(
  entries: ReadonlyArray<{
    promptId: string;
    adultCheck?: { state: string; reason?: string } | null;
  }>
): Set<string> {
  return new Set(
    entries.filter(entry => adultCheckWaits(entry.adultCheck)).map(entry => entry.promptId)
  );
}

/** What is said of a still that waits: it is asked about again, so nothing is to be redone. */
export const ADULT_GATE_WAITING_MESSAGE =
  'Not shown yet: the adult check could not run. It is asked again while Castcut is open. If this stays, check the LLM in Settings.';

/** Short: one that waited has passed since. It is offered, never placed by itself. */
export const WAITED_TAKE_PASSED_MESSAGE = 'A take that waited for its adult check has passed.';
/** It passed on the page, but isn't offered: what the server says of it (useServerHeldAnswer). */
export const WAITED_TAKE_NOT_OFFERED = {
  asking: 'Not shown yet: asking the server whether it still holds it.',
  held: 'Not shown yet: the server still holds it.',
  unread:
    "Not shown yet: Castcut couldn't check whether it may be shown. It asks again while this page is open.",
  unaskable: "Not shown: Castcut can't check whether it may be shown.",
} as const;

/** The tray's line for one that starts to wait, with why the check could not run. */
export function adultGateWaitingLine(reason: string): string {
  const inner = reason.startsWith(COULD_NOT_RUN)
    ? reason
        .slice(COULD_NOT_RUN.length)
        .trim()
        .replace(/^\((.*)\)$/, '$1')
    : reason;
  return `${ADULT_GATE_WAITING_MESSAGE}${adultGateWhy('unchecked', inner)}`;
}

/** Why a Gallery entry's picture isn't shown, for its card: by its state, then what withheld it. */
export function adultHoldMessage(
  check: { state: string; cause?: AdultGateCause; reason?: string } | null | undefined
): string {
  return adultCheckWaits(check)
    ? ADULT_GATE_WAITING_MESSAGE
    : adultGateWithheldMessage(check?.state === 'withheld' ? check.cause : undefined);
}

export const ADULT_GATE_WITHHELD_MESSAGE =
  'Withheld: the picture did not read as clearly adult — try a different seed or beat';

/** The tray line when the first take is withheld and the slot is requeued. */
export const ADULT_GATE_REQUEUE_MESSAGE =
  'A still did not read as clearly adult — it is hidden and being redone with a stronger age line.';

/** The card's message when the covered take of a clothed-mood still showed bare skin too. */
export const CLOTHED_GATE_WITHHELD_MESSAGE =
  'Withheld: the picture showed bare skin a Suggestive still must not — try a different seed or beat';

/** The tray line when a clothed-mood still showed bare skin and the slot is requeued. */
export const CLOTHED_GATE_REQUEUE_MESSAGE =
  'A Suggestive still showed bare skin it must not — it is hidden and being redone with a coverage line.';

/** The tray line when a nude still's anatomy didn't match and the slot is redone. */
export const ANATOMY_GATE_REQUEUE_MESSAGE =
  'A still showed a body that does not match who it should be — it is hidden and being redone with an anatomy line.';

/** Day moods whose stills get the age sentence and the gate (an adult mood with Intimate on). */
export function dayMoodNeedsAdultSafeguards(playedMood: string | null | undefined): boolean {
  const mood = (playedMood ?? '').trim().toLowerCase();
  return mood === 'suggestive' || mood === 'intimate' || mood === 'raunchy';
}

/** Story ratings whose stills get the age sentence and the gate. */
export function storyRatingNeedsAdultSafeguards(content: string | null | undefined): boolean {
  const rating = (content ?? '').trim().toLowerCase();
  return (
    rating === 'suggestive' || rating === 'sultry' || rating === 'explicit' || rating === 'raunchy'
  );
}

/** The card's / run's message for a take withheld for good, by what it failed on. */
/**
 * Why the check said so, for the tray and the run log (" Why: the vision model was unsure."),
 * '' for a still with no scene (its message says it). The reason was only in the browser console.
 */
export function adultGateWhy(
  cause: AdultGateCause | null | undefined,
  reason: string | null | undefined
): string {
  const why = reason?.trim().replace(/[.\s]+$/, '');
  return why && cause !== 'backdrop' ? ` Why: ${why}.` : '';
}

export function adultGateWithheldMessage(cause: AdultGateCause | null | undefined): string {
  return cause === 'bare'
    ? CLOTHED_GATE_WITHHELD_MESSAGE
    : cause === 'backdrop'
      ? BACKDROP_GATE_WITHHELD_MESSAGE
      : cause === 'unchecked'
        ? UNCHECKED_GATE_WITHHELD_MESSAGE
        : ADULT_GATE_WITHHELD_MESSAGE;
}

/** The tray line for a withheld take being redone, by what it failed on. */
export function adultGateRequeueMessage(cause: AdultGateCause | null | undefined): string {
  return cause === 'bare'
    ? CLOTHED_GATE_REQUEUE_MESSAGE
    : cause === 'backdrop'
      ? BACKDROP_GATE_REQUEUE_MESSAGE
      : cause === 'anatomy'
        ? ANATOMY_GATE_REQUEUE_MESSAGE
        : ADULT_GATE_REQUEUE_MESSAGE;
}

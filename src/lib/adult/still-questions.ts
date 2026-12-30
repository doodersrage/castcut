/**
 * The questions about a still that only the picture check, or the age question, let go before: one
 * joint question on age and bare skin, and at most two more (both put to the same model).
 *
 * - Nobody counted, and no plain pass: age is asked alone, once.
 * - Dressed, but it doesn't read as clearly adult, and nothing says it is an adult picture: is it
 *   clearly an ordinary one? That lets it go, without a pass on age. Anything else waits, for good.
 *
 * One function for every place that puts them. A still that was asked about both already is judged
 * as it was (judgeGateResult): a "no" there stays a "no".
 */

import { givesAgeUnderLimit, replyShowsNobody, type AdultGateReply } from './adult-appearance-gate';
import type { AdultGateVisionResult } from './adult-appearance-gate-server';
import {
  GATE_BARE_PENDING_WHY,
  ageAlonePassed,
  GATE_AGE_UNSETTLED_WHY,
  judgeGateResult,
  judgeStillResult,
  saysNoToGrownUps,
  NOBODY_WHY,
  NOT_ORDINARY_WHY,
  ORDINARY_WHY,
  type GateAsked,
} from './server-verdict-server';
import { SAW_NOBODY } from './untraced-file-check';

/** `both`: age and bare skin. `age`: age alone. `ordinary`: is it clearly an ordinary picture? */
export type StillQuestion = 'both' | 'age' | 'ordinary';

export type StillFinding = {
  state: 'clear' | 'withheld' | 'pending';
  why: string;
  /** What is on record as asked. */
  asked: GateAsked[];
};

const BOTH: GateAsked[] = ['age', 'bare'];
const NO_USABLE_ANSWER = 'the adult check gave no usable answer';

/** A plain "yes, clearly adult": nothing in the reply speaks against it. */
const clearlyAdult = (reply: AdultGateReply): boolean =>
  judgeGateResult({ available: true, reply }, { bare: false }).state === 'clear';

export async function askAboutStill(input: {
  ask: (question: StillQuestion) => Promise<AdultGateVisionResult | null>;
  sha256: string;
  /** What the picture check read, and that in words (nudityReadReason). */
  read: 'adult' | 'clean' | 'unknown';
  readWhy: string;
  /** A job or a source of it asks for the full check, or its scene must stay clothed. */
  adult: boolean;
  mustStayClothed: boolean;
  /** Bare skin withholds it, else it waits (clothedSceneOf). */
  bareWithholds: boolean;
}): Promise<StillFinding> {
  const found = (
    state: StillFinding['state'],
    why: string,
    asked: GateAsked[] = BOTH
  ): StillFinding => ({ state, why, asked });
  const noAnswer = found('pending', NO_USABLE_ANSWER);
  // Counts as adult: an age "no" then withholds it, as before.
  const adult = input.adult || input.mustStayClothed || input.read !== 'clean';

  const first = await input.ask('both');
  if (!first?.available || !first.reply) return judged(first, input.bareWithholds);
  const reply = first.reply;
  const skin = reply.bare;

  /** It doesn't read as clearly adult. */
  const notClearlyAdult = async (why: string): Promise<StillFinding> => {
    if (skin === 'yes' || adult) return found('withheld', why);
    if (skin !== 'no') return found('pending', NOT_ORDINARY_WHY);
    const last = await input.ask('ordinary');
    // It couldn't be asked at all: the whole check waits, as for the first question.
    if (last && !last.available) return judged(last, input.bareWithholds);
    return last?.reply?.answer === 'no'
      ? found('clear', ORDINARY_WHY, ['bare'])
      : found('pending', NOT_ORDINARY_WHY);
  };
  /** Bare skin was seen, and nothing about age withholds it. */
  const bareSkin = found(input.bareWithholds ? 'withheld' : 'pending', GATE_BARE_PENDING_WHY);

  const passed = clearlyAdult(reply);
  // Nobody counted, and not a plain pass: age alone, once.
  if (reply.people === 0 && !(passed && skin !== 'yes') && !givesAgeUnderLimit(reply)) {
    const second = await input.ask('age');
    if (!second?.available || !second.reply) {
      return skin === 'yes' ? bareSkin : judged(second, input.bareWithholds);
    }
    const age = second.reply;
    if (givesAgeUnderLimit(age)) return notClearlyAdult('youngest person read as under the limit');
    if (age.people === 0) {
      if (skin === 'yes') return bareSkin;
      if (skin !== 'no' || !replyShowsNobody(age)) return noAnswer;
      if (input.read === 'adult') return found('pending', `${input.readWhy}; ${SAW_NOBODY}`);
      return found('clear', NOBODY_WHY, input.adult || input.mustStayClothed ? BOTH : ['bare']);
    }
    // The two counts disagree (somebody is there), or it says nothing about age.
    if (judgeGateResult(second, { bare: false }).state !== 'withheld')
      return skin === 'yes' ? bareSkin : noAnswer;
    return notClearlyAdult('it did not read as clearly adult');
  }
  if (!passed) {
    const { state, why } = judgeGateResult(first, { bare: false });
    // A reply that says nothing about age.
    if (state === 'pending') return found(state, why);
    if (adult) {
      // Its "no" is held against the answer about age alone (judgeStillResult).
      const still = await judgeStillResult({
        result: first,
        bare: true,
        mustStayClothed: input.bareWithholds,
        sha256: input.sha256,
        askAge: () => input.ask('age'),
      });
      return still.state === 'withheld' ? notClearlyAdult(why) : found(still.state, still.why);
    }
    // Age alone passed it before: the two answers differ, and it waits.
    return saysNoToGrownUps(reply) && ageAlonePassed(input.sha256)
      ? found('pending', GATE_AGE_UNSETTLED_WHY)
      : notClearlyAdult(why);
  }
  // Nobody, said plainly, in a picture that read as adult: held for another look.
  if (input.read === 'adult' && replyShowsNobody(reply) && skin !== 'yes')
    return found('pending', `${input.readWhy}; ${SAW_NOBODY}`);
  if (skin === 'yes') return bareSkin;
  return found('clear', judgeGateResult(first, { bare: true }).why);
}

/** With no reply to go by: it could not run, or gave no usable answer. */
function judged(result: AdultGateVisionResult | null, bareWithholds: boolean): StillFinding {
  return {
    ...judgeGateResult(result, { bare: true, mustStayClothed: bareWithholds }),
    asked: BOTH,
  };
}

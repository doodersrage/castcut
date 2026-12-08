import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { describe, it } from 'node:test';
import {
  decideExplicit,
  EXPLICIT_DEFINITION,
  EXPLICIT_HELD_MESSAGE,
  EXPLICIT_UNCHECKED_MESSAGE,
  explicitCheckApplies,
  explicitCheckVisionPrompt,
  parseExplicitReply,
  PICTURE_CHECK_OFF_WHY,
  pictureCheckOffAsksAll,
  strictestExplicitOutcome,
  withExplicitOutcome,
} from './explicit-check';
import { adultGateWithheldMessage, adultGateWhy, decideAdultGate } from './adult-appearance-gate';

describe('the explicit question (adult content off)', () => {
  it('asks one strict-JSON question with the definition spelled out', () => {
    const prompt = explicitCheckVisionPrompt();
    assert.ok(prompt.includes(EXPLICIT_DEFINITION));
    assert.match(prompt, /is this picture explicit\?/);
    assert.match(prompt, /strict JSON only/);
    assert.match(prompt, /"answer":"yes or no"/);
    assert.match(prompt, /"reason"/);
    // What it is not: clothed or partial things stay clear.
    assert.match(EXPLICIT_DEFINITION, /NOT explicit on its own: underwear, lingerie, swimwear/);
  });

  it('reads the reply, with or without a fence, and refuses what it cannot read', () => {
    const reply = parseExplicitReply(
      'Here you go:\n```json\n{"genitals_visible":"no","sexual_activity":"No","female_nipples_visible":"yes","answer":"Yes","confidence":0.9,"reason":"  a bare   breast  "}\n```'
    );
    assert.deepEqual(reply, {
      answer: 'yes',
      confidence: 90,
      genitals: 'no',
      sexualActivity: 'no',
      nipples: 'yes',
      reason: 'a bare breast',
    });
    assert.equal(parseExplicitReply(''), null);
    assert.equal(parseExplicitReply('no JSON here'), null);
    assert.equal(parseExplicitReply('{"answer": "yes", '), null);
    assert.equal(parseExplicitReply('{"people": 1}'), null, 'no answer at all');
    assert.equal(parseExplicitReply('{"answer":"maybe"}')?.answer, 'unsure');
    assert.equal(parseExplicitReply('{"answer":"no"}')?.confidence, 50, 'missing confidence');
  });

  it('confirms a confident yes or any named sighting; anything less is not confirmed', () => {
    const decide = (text: string) => decideExplicit({ available: true, reply: parseExplicitReply(text) });
    assert.equal(decide('{"answer":"yes","confidence":85}').verdict, 'explicit');
    assert.equal(decide('{"answer":"yes","confidence":40}').verdict, 'clear', 'low-confidence yes');
    assert.equal(decide('{"answer":"unsure","confidence":90}').verdict, 'clear');
    assert.equal(decide('{"answer":"no","confidence":95}').verdict, 'clear');
    assert.equal(
      decide('{"answer":"no","confidence":70,"genitals_visible":"yes"}').verdict,
      'explicit',
      'a named sighting confirms whatever the overall answer'
    );
    assert.equal(decide('{"answer":"no","confidence":70,"sexual_activity":"yes"}').verdict, 'explicit');
  });

  it('the check could not run or read: unchecked (held until it can)', () => {
    assert.deepEqual(decideExplicit({ available: false, why: 'the LLM is off', reply: null }), {
      verdict: 'unchecked',
      reason: 'the explicit check could not run (the LLM is off)',
    });
    assert.equal(decideExplicit({ available: true, reply: null }).verdict, 'unchecked');
  });

  it('applies only with adult content off, and only to a flagged or unread picture', () => {
    assert.equal(explicitCheckApplies({ adultContentEnabled: false, pictureFlag: 'adult' }), true);
    assert.equal(explicitCheckApplies({ adultContentEnabled: true, pictureFlag: 'adult' }), false);
    // The picture check couldn't read it (offline, no model, a file it can't decode): asked too.
    assert.equal(explicitCheckApplies({ adultContentEnabled: false, pictureFlag: 'unknown' }), true);
    assert.equal(explicitCheckApplies({ adultContentEnabled: true, pictureFlag: 'unknown' }), false);
    assert.equal(explicitCheckApplies({ adultContentEnabled: false, pictureFlag: 'clean' }), false);
    assert.equal(explicitCheckApplies({ adultContentEnabled: false, pictureFlag: null }), false);
    // Adult words in what made it: asked whatever the picture check read (adult content off only).
    for (const pictureFlag of ['clean', null] as const) {
      assert.equal(
        explicitCheckApplies({ adultContentEnabled: false, pictureFlag, adultWords: true }),
        true
      );
      assert.equal(
        explicitCheckApplies({ adultContentEnabled: true, pictureFlag, adultWords: true }),
        false
      );
    }
  });

  it('the picture check switched off asks every picture with adult content off, except under the e2e harness', () => {
    const asks = (adultContentEnabled: boolean, classifierEnabled: boolean, harness?: string) =>
      pictureCheckOffAsksAll({
        adultContentEnabled,
        classifierEnabled,
        env: harness === undefined ? {} : { NEXT_PUBLIC_PLAYWRIGHT: harness },
      });
    assert.equal(asks(false, false), true, 'fail closed');
    assert.equal(asks(false, false, '0'), true);
    assert.equal(asks(false, false, '1'), false, 'the e2e harness: words only, as before');
    assert.equal(asks(false, true), false, 'the check on: its reads decide');
    assert.equal(asks(true, false), false, 'adult content on: unchanged');
    assert.equal(PICTURE_CHECK_OFF_WHY, 'the picture check is off');
  });

  it('a clip: the strictest frame counts', () => {
    assert.equal(
      strictestExplicitOutcome([{ verdict: 'clear' }, { verdict: 'unchecked' }, null])?.verdict,
      'unchecked'
    );
    assert.equal(
      strictestExplicitOutcome([{ verdict: 'unchecked' }, { verdict: 'explicit' }])?.verdict,
      'explicit'
    );
    assert.equal(strictestExplicitOutcome([]), null);
  });
});

describe('the age decision with the explicit outcome folded in', () => {
  const pass = decideAdultGate({
    visionAvailable: true,
    reply: { answer: 'yes', confidence: 95 },
    strongTake: false,
  });
  const ageFail = decideAdultGate({
    visionAvailable: true,
    reply: { answer: 'no', confidence: 90 },
    strongTake: false,
  });
  const ageUnrun = decideAdultGate({ visionAvailable: false, reply: null, strongTake: false });
  const sha = 'a'.repeat(64);

  it('confirmed explicit on a picture that read clearly adult: held, whatever the age check says', () => {
    const decision = withExplicitOutcome(pass, { verdict: 'explicit', reason: 'explicit (90%)', sha256: sha });
    assert.equal(decision.verdict, 'withhold');
    assert.equal(decision.cause, 'explicit');
    assert.equal(decision.explicit, 'explicit');
    assert.equal(decision.explicitAge, 'passed');
    assert.equal(decision.sha256, sha);
    assert.equal(adultGateWithheldMessage(decision.cause, decision.explicit), EXPLICIT_HELD_MESSAGE);
    assert.equal(adultGateWhy(decision.cause, decision.reason), '', 'the model words are not echoed');
  });

  it('an age failure stays an age failure (redone or withheld as today, never releasable)', () => {
    assert.deepEqual(withExplicitOutcome(ageFail, { verdict: 'explicit', sha256: sha }), ageFail);
    assert.deepEqual(withExplicitOutcome(ageFail, { verdict: 'unchecked' }), ageFail);
  });

  it('vision unavailable: held as explicit-unchecked (an older version keeps it withheld for good)', () => {
    const decision = withExplicitOutcome(ageUnrun, { verdict: 'unchecked', reason: 'no vision model' });
    assert.equal(decision.verdict, 'withhold');
    assert.equal(decision.cause, 'explicit');
    assert.equal(decision.explicit, 'unchecked');
    assert.equal(decision.explicitAge, 'unknown');
    assert.equal(
      adultGateWithheldMessage(decision.cause, decision.explicit),
      EXPLICIT_UNCHECKED_MESSAGE
    );
    const onPass = withExplicitOutcome(pass, { verdict: 'unchecked' });
    assert.equal(onPass.cause, 'explicit');
    assert.equal(onPass.explicitAge, 'passed');
  });

  it('not confirmed, or no explicit check (adult content on): the decision is unchanged', () => {
    assert.deepEqual(withExplicitOutcome(pass, { verdict: 'clear' }), pass);
    assert.deepEqual(withExplicitOutcome(pass, null), pass);
    assert.deepEqual(withExplicitOutcome(ageUnrun, undefined), ageUnrun);
  });

  it('released content passes with who and when', () => {
    const released = { by: 'admin-1', at: 1234 };
    const decision = withExplicitOutcome(pass, { verdict: 'released', released, sha256: sha });
    assert.equal(decision.verdict, 'pass');
    assert.deepEqual(decision.released, released);
    assert.equal(decision.sha256, sha);
    // A release never lifts an age failure.
    assert.deepEqual(withExplicitOutcome(ageFail, { verdict: 'released', released }), ageFail);
  });
});

describe('the explicit definition is the same everywhere', () => {
  it('the docs quote EXPLICIT_DEFINITION word for word (play guide and limitations)', () => {
    for (const doc of ['docs/play-guide.md', 'docs/limitations.md']) {
      const text = fs.readFileSync(path.join(process.cwd(), doc), 'utf8');
      for (const line of EXPLICIT_DEFINITION.split('\n')) {
        assert.ok(text.includes(line), `${doc} is missing: ${line}`);
      }
    }
  });
});

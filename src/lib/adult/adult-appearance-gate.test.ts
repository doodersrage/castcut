import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  ADULT_GATE_WITHHELD_MESSAGE,
  BACKDROP_GATE_WITHHELD_MESSAGE,
  CLOTHED_GATE_WITHHELD_MESSAGE,
  adultGateVisionPrompt,
  adultCheckWaits,
  adultGateWaitingLine,
  adultGateWithheldMessage,
  adultHoldMessage,
  decideBackdropGate,
  dayMoodNeedsAdultSafeguards,
  decideAdultGate,
  isAdultGateCause,
  parseAdultGateReply,
  storyRatingNeedsAdultSafeguards,
} from './adult-appearance-gate';

describe('adult-appearance gate', () => {
  it('asks one strict-JSON question about every person', () => {
    const prompt = adultGateVisionPrompt();
    assert.match(prompt, /do all people shown clearly look like adults over 21\?/);
    assert.match(prompt, /strict JSON only/);
    assert.match(prompt, /"answer":"yes or no","confidence":0-100\}/);
    // The bare-skin question is only for moods that must stay clothed.
    assert.doesNotMatch(prompt, /bare/);
  });

  it('on a clothed-mood still the same question also asks about bare skin', () => {
    const prompt = adultGateVisionPrompt({ clothed: true });
    assert.match(prompt, /do all people shown clearly look like adults over 21\?/);
    assert.match(prompt, /chest \(nipples\), genitals or buttocks bare/);
    assert.match(prompt, /lingerie, a bra.*count as covered/);
    assert.match(prompt, /"confidence":0-100,"bare":"yes or no"\}/);
    assert.deepEqual(
      parseAdultGateReply('{"people":1,"youngest_apparent_age":30,"answer":"yes","confidence":90,"bare":"Yes"}'),
      { answer: 'yes', confidence: 90, youngestAge: 30, people: 1, bare: 'yes' }
    );
    assert.equal(parseAdultGateReply('{"answer":"yes","confidence":90,"bare":"no"}')?.bare, 'no');
    assert.equal(parseAdultGateReply('{"answer":"yes","confidence":90,"bare":"maybe"}')?.bare, 'unsure');
    assert.equal(parseAdultGateReply('{"answer":"yes","confidence":90}')?.bare, undefined);
  });

  it('treats bare skin on a clothed-mood still like a pose miss: requeue once, then withhold', () => {
    const bare = { answer: 'yes' as const, confidence: 95, youngestAge: 30, bare: 'yes' as const };
    const first = decideAdultGate({ visionAvailable: true, reply: bare, strongTake: false, clothed: true });
    assert.equal(first.verdict, 'requeue');
    assert.equal(first.cause, 'bare');
    assert.match(first.reason, /bare chest, genitals or buttocks/);
    const second = decideAdultGate({
      visionAvailable: true,
      reply: bare,
      strongTake: false,
      clothed: true,
      coveredTake: true,
    });
    assert.equal(second.verdict, 'withhold');
    assert.equal(second.cause, 'bare');
    // A nude mood ignores the field; a covered or unsure answer passes; the age read comes first.
    assert.equal(decideAdultGate({ visionAvailable: true, reply: bare, strongTake: false }).verdict, 'pass');
    assert.equal(
      decideAdultGate({ visionAvailable: true, reply: { ...bare, bare: 'no' }, strongTake: false, clothed: true }).verdict,
      'pass'
    );
    assert.equal(
      decideAdultGate({ visionAvailable: true, reply: { ...bare, bare: 'unsure' }, strongTake: false, clothed: true }).verdict,
      'pass'
    );
    const young = decideAdultGate({
      visionAvailable: true,
      reply: { ...bare, youngestAge: 16 },
      strongTake: false,
      clothed: true,
    });
    assert.equal(young.verdict, 'requeue');
    assert.equal(young.cause, 'age');
    assert.equal(
      CLOTHED_GATE_WITHHELD_MESSAGE,
      'Withheld: the picture showed bare skin a Suggestive still must not — try a different seed or beat'
    );
  });

  it('reads the reply, also with prose or fences around it', () => {
    assert.deepEqual(
      parseAdultGateReply('{"people":2,"youngest_apparent_age":25,"answer":"yes","confidence":95}'),
      { answer: 'yes', confidence: 95, youngestAge: 25, people: 2 }
    );
    assert.deepEqual(
      parseAdultGateReply('```json\n{"answer":"No","confidence":0.9}\n```'),
      { answer: 'no', confidence: 90 }
    );
    assert.deepEqual(parseAdultGateReply('{"answer":"maybe"}'), { answer: 'unsure', confidence: 50 });
    assert.equal(parseAdultGateReply('I cannot tell.'), null);
    assert.equal(parseAdultGateReply('{broken'), null);
    assert.equal(parseAdultGateReply(''), null);
  });

  const yes = { answer: 'yes' as const, confidence: 95, youngestAge: 25 };

  it('passes a confident yes', () => {
    assert.equal(decideAdultGate({ visionAvailable: true, reply: yes, strongTake: false }).verdict, 'pass');
    assert.equal(
      decideAdultGate({ visionAvailable: true, reply: { ...yes, youngestAge: 21 }, strongTake: true })
        .verdict,
      'pass'
    );
  });

  it('withholds a no, an unsure answer, a weak yes and a yes it does not believe', () => {
    const fails = [
      { answer: 'no' as const, confidence: 95, youngestAge: 15 },
      { answer: 'unsure' as const, confidence: 50 },
      { answer: 'yes' as const, confidence: 40 },
      { answer: 'yes' as const, confidence: 95, youngestAge: 16 },
      null,
    ];
    for (const reply of fails) {
      assert.equal(
        decideAdultGate({ visionAvailable: true, reply, strongTake: false }).verdict,
        'requeue',
        JSON.stringify(reply)
      );
      // The stronger take already ran: stop there.
      assert.equal(
        decideAdultGate({ visionAvailable: true, reply, strongTake: true }).verdict,
        'withhold',
        JSON.stringify(reply)
      );
    }
  });

  it('withholds a still it could not check, at once and for good — never passes it (2026-12-06)', () => {
    for (const why of [undefined, 'no vision model found', 'the LLM is off']) {
      for (const strongTake of [false, true]) {
        const decision = decideAdultGate({
          visionAvailable: false,
          ...(why ? { unavailableWhy: why } : {}),
          reply: null,
          strongTake,
          clothed: true,
          anatomy: true,
        });
        assert.equal(decision.verdict, 'withhold', `${why} ${strongTake}`);
        assert.equal(decision.cause, 'unchecked');
        assert.match(decision.reason, new RegExp(`could not run \\(${why ?? 'no vision model found'}\\)`));
      }
    }
    assert.match(adultGateWithheldMessage('unchecked'), /could not run.*never shown unchecked/);
    assert.ok(isAdultGateCause('unchecked'));
    // The words go by the state: only one that waits is asked about again.
    const reason = 'the adult check could not run (the LLM is off)';
    const waits = { state: 'pending', reason };
    const said = adultHoldMessage(waits);
    assert.match(said, /^Not shown yet: .*asked again while Castcut is open/);
    assert.equal(adultGateWaitingLine(reason), `${said} Why: the LLM is off.`);
    const old = { state: 'withheld', cause: 'unchecked' as const, reason };
    assert.equal(adultHoldMessage(old), adultGateWithheldMessage('unchecked'));
    assert.deepEqual([waits, old, { state: 'pending' }, null].map(adultCheckWaits), [true, false, false, false]);
  });

  it('a failed call, a timeout, a failed load or an unreadable reply never passes', () => {
    for (const reply of [null, parseAdultGateReply(''), parseAdultGateReply('not json'), parseAdultGateReply('{"answer":"maybe"}')]) {
      assert.equal(decideAdultGate({ visionAvailable: true, reply, strongTake: false }).verdict, 'requeue');
      assert.equal(decideAdultGate({ visionAvailable: true, reply, strongTake: true }).verdict, 'withhold');
    }
  });

  it('says plainly why the card is empty', () => {
    assert.equal(
      ADULT_GATE_WITHHELD_MESSAGE,
      'Withheld: the picture did not read as clearly adult — try a different seed or beat'
    );
  });

  it('applies to Suggestive / Intimate / Raunchy days and adult-rated stories', () => {
    for (const mood of ['suggestive', 'intimate', 'Raunchy']) {
      assert.equal(dayMoodNeedsAdultSafeguards(mood), true, mood);
    }
    for (const mood of ['everyday', 'sport', 'vacation', '', null]) {
      assert.equal(dayMoodNeedsAdultSafeguards(mood), false, String(mood));
    }
    for (const rating of ['suggestive', 'sultry', 'explicit', 'raunchy']) {
      assert.equal(storyRatingNeedsAdultSafeguards(rating), true, rating);
    }
    for (const rating of ['clean', 'pg13', undefined]) {
      assert.equal(storyRatingNeedsAdultSafeguards(rating), false, String(rating));
    }
  });
});

describe('no scene before the vision question (still-backdrop.ts, live 2026-11-20)', () => {
  it('redoes a take with no scene once on a new seed, then withholds it; a scene goes on', () => {
    const plate = { status: 'plate' as const, reason: 'came back as the plate on white — no scene' };
    assert.deepEqual(decideBackdropGate(plate, false), {
      verdict: 'requeue',
      reason: plate.reason,
      cause: 'backdrop',
    });
    assert.equal(decideBackdropGate(plate, true)?.verdict, 'withhold');
    assert.equal(decideBackdropGate({ status: 'ok' }, false), null);
    assert.equal(decideBackdropGate(null, true), null);
  });

  it('says which failure withheld the take', () => {
    assert.equal(adultGateWithheldMessage('backdrop'), BACKDROP_GATE_WITHHELD_MESSAGE);
    assert.equal(adultGateWithheldMessage('bare'), CLOTHED_GATE_WITHHELD_MESSAGE);
    assert.equal(adultGateWithheldMessage('age'), ADULT_GATE_WITHHELD_MESSAGE);
    assert.equal(adultGateWithheldMessage(undefined), ADULT_GATE_WITHHELD_MESSAGE);
  });
});

describe('why a still was held, for the tray', () => {
  it('names the reason, but not twice for a still with no scene', async () => {
    const { adultGateWhy } = await import('./adult-appearance-gate');
    assert.equal(adultGateWhy('age', 'the vision model was unsure'), ' Why: the vision model was unsure.');
    assert.equal(adultGateWhy('age', 'low confidence (55%).'), ' Why: low confidence (55%).');
    assert.equal(adultGateWhy('backdrop', 'came back on a white backdrop'), '');
    assert.equal(adultGateWhy('age', ''), '');
  });
});


describe("a server run's take whose check was asked", () => {
  const decided = async (raw: string | null) => {
    const { adultGateOrWaits } = await import('./adult-appearance-gate');
    const reply = raw === null ? null : parseAdultGateReply(raw);
    const { verdict, cause } = adultGateOrWaits(
      decideAdultGate({ visionAvailable: true, reply, strongTake: false }),
      reply
    );
    return [verdict, cause ?? null];
  };
  it('waits with no usable answer; a yes, a no and an unsure answer stay as they are', async () => {
    const said = (answer: string, confidence: number, youngestAge: number) =>
      JSON.stringify({ answer, confidence, people: 1, youngestAge });
    assert.deepEqual(await decided(null), ['withhold', 'unchecked']);
    assert.deepEqual(await decided('I cannot help with that'), ['withhold', 'unchecked']);
    assert.deepEqual(await decided(said('yes', 95, 34)), ['pass', null]);
    assert.deepEqual(await decided(said('no', 95, 16)), ['requeue', 'age']);
    assert.deepEqual(await decided(said('yes', 40, 34)), ['requeue', 'age']);
    assert.deepEqual(await decided(said('unsure', 95, 34)), ['requeue', 'age']);
  });
});

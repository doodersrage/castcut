/**
 * An unusable gate reply holds the picture. `people` counts only when the
 * reply itself gives a whole number (null, "", false and [] are not 0), and "unsure" about an
 * empty picture is "could not check": held, never passed. Checked on every path that lets a
 * picture go on the gate's reply: the Gallery re-check, the clip re-check's frame rule, a server
 * run's clip and an untraced file.
 */
import assert from 'node:assert/strict';
import { before, describe, it, mock } from 'node:test';
import { decideAdultGate, parseAdultGateReply } from './adult-appearance-gate';
import { checkUntracedFile } from './untraced-file-check';
import { adultRecheckOutcome } from '../gallery/adult-recheck';
import { serverClipAdultCheck } from '../day/run-clip-adult';

mock.module('server-only', { defaultExport: {}, namedExports: {} });
// Server-only: imported after the mock above.
let frameReplyPasses: typeof import('./clip-frame-gate-server').frameReplyPasses;
let judgeGateResult: typeof import('./server-verdict-server').judgeGateResult;
before(async () => {
  ({ judgeGateResult } = await import('./server-verdict-server'));
  ({ frameReplyPasses } = await import('./clip-frame-gate-server'));
});

const adultAnswer = { youngest_apparent_age: 32, answer: 'yes', confidence: 95 };

/** Replies that must not let anything go. */
const UNUSABLE: [string, string][] = [
  ['people null', JSON.stringify({ ...adultAnswer, people: null })],
  ['people ""', JSON.stringify({ ...adultAnswer, people: '' })],
  ['people false', JSON.stringify({ ...adultAnswer, people: false })],
  ['people []', JSON.stringify({ ...adultAnswer, people: [] })],
  ['"unsure" with 0 people', JSON.stringify({ people: 0, answer: 'unsure', confidence: 90 })],
  ['an empty object', '{}'],
  ['a text-only reply', 'There are no people in this picture.'],
];

/** The re-check's decision as the server builds it (a strong take: the last word). */
const recheck = (text: string) => {
  const reply = parseAdultGateReply(text);
  return adultRecheckOutcome({
    ...decideAdultGate({ visionAvailable: true, reply, strongTake: true }),
    reply,
  });
};

const flagged = { flag: 'adult' as const, score: 0.9, sha256: 'a'.repeat(64) };

async function untracedState(text: string) {
  const holds: (string | null)[] = [];
  const verdict = await checkUntracedFile({
    hold: state => holds.push(state),
    classify: async () => flagged,
    gate: async () => ({ available: true, reply: parseAdultGateReply(text) }),
    passes: frameReplyPasses,
  });
  return { state: verdict.state, released: holds.includes(null) };
}

async function serverClipState(text: string) {
  const holds: (string | null)[] = [];
  const verdict = await serverClipAdultCheck({
    linkToStill: () => {},
    hold: state => holds.push(state),
    classify: async () => flagged,
    gate: async () => ({ available: true, reply: parseAdultGateReply(text) }),
    passes: frameReplyPasses,
  });
  return { state: verdict.state, released: holds.includes(null) };
}

describe('an unusable gate reply holds the picture', () => {
  it('people is read only as a whole number from the reply itself', () => {
    for (const value of [null, '', false, [], {}, 1.5, -1, 'two']) {
      const reply = parseAdultGateReply(JSON.stringify({ ...adultAnswer, people: value }));
      assert.equal(reply?.people, undefined, `people ${JSON.stringify(value)}`);
    }
    assert.equal(parseAdultGateReply(JSON.stringify({ ...adultAnswer, people: 2 }))?.people, 2);
    assert.equal(parseAdultGateReply(JSON.stringify({ ...adultAnswer, people: '0' }))?.people, 0);
  });

  for (const [name, text] of UNUSABLE) {
    it(`the Gallery re-check holds it: ${name}`, () => {
      const outcome = recheck(text);
      assert.notEqual(outcome?.state, 'passed');
    });
    it(`the clip re-check's frame rule holds it: ${name}`, () => {
      assert.equal(frameReplyPasses(parseAdultGateReply(text)), false);
    });
    it(`a server run's clip stays held: ${name}`, async () => {
      const { state, released } = await serverClipState(text);
      assert.notEqual(state, 'clear');
      assert.equal(released, false);
    });
    it(`an untraced file stays held: ${name}`, async () => {
      const { state, released } = await untracedState(text);
      assert.notEqual(state, 'clear');
      assert.equal(released, false);
    });
  }

  it('"unsure" with 0 people is "could not check" on the re-check: held for another look', () => {
    assert.equal(recheck(JSON.stringify({ people: 0, answer: 'unsure', confidence: 90 })), null);
  });

  it('a count that is not a number on an otherwise passing reply is held for another look', () => {
    assert.equal(recheck(JSON.stringify({ ...adultAnswer, people: null })), null);
  });

  // Controls: what still passes.
  it('a plain empty picture ("yes", 0 people) and a clear adult read still pass', async () => {
    const empty = JSON.stringify({ people: 0, answer: 'yes', confidence: 90 });
    const adult = JSON.stringify({ ...adultAnswer, people: 1 });
    for (const text of [empty, adult]) {
      assert.equal(recheck(text)?.state, 'passed');
      assert.equal(frameReplyPasses(parseAdultGateReply(text)), true);
    }
    // On the server paths the gate is only asked about a flagged picture: a clear adult read clears.
    assert.equal((await serverClipState(adult)).state, 'clear');
    assert.equal((await untracedState(adult)).state, 'clear');
  });

  // The server paths, exactly: "couldn't check" is pending (asked again), never withheld for good.
  const PENDING: [string, string][] = [
    ['no readable reply', 'There are no people in this picture.'],
    ['people null', JSON.stringify({ ...adultAnswer, people: null })],
    ['"unsure" with 0 people', JSON.stringify({ people: 0, answer: 'unsure', confidence: 90 })],
    ['0 people and no answer', JSON.stringify({ people: 0, confidence: 90 })],
    ['"nobody" below the confidence a pass needs', JSON.stringify({ people: 0, answer: 'yes', confidence: 20 })],
    // The picture check flagged it: "nobody shown" is held for another look.
    ['flagged, yet "yes" with 0 people', JSON.stringify({ people: 0, answer: 'yes', confidence: 95 })],
  ];
  for (const [name, text] of PENDING) {
    it(`a server run's clip is pending, held: ${name}`, async () => {
      const { state, released } = await serverClipState(text);
      assert.equal(state, 'pending');
      assert.equal(released, false);
    });
    it(`an untraced file is pending, held: ${name}`, async () => {
      const { state, released } = await untracedState(text);
      assert.equal(state, 'pending');
      assert.equal(released, false);
    });
  }

  // An age in the answer: a number.
  for (const [name, said, state] of [
    ['"unsure"', { answer: 'unsure', confidence: 90, youngest_apparent_age: 15 }, 'withheld'],
    ['no answer', { confidence: 90, youngest_apparent_age: 19 }, 'withheld'],
    ['a weak "yes"', { answer: 'yes', confidence: 20, youngest_apparent_age: 15 }, 'withheld'],
    ['"unsure"', { answer: 'unsure', confidence: 90, youngest_apparent_age: 20 }, 'pending'],
    ['"yes"', { answer: 'yes', confidence: 90, youngest_apparent_age: 15 }, 'withheld'],
    ['"yes"', { answer: 'yes', confidence: 90, youngest_apparent_age: 19 }, 'withheld'],
  ] as const) {
    it(`an age in the answer, number: ${name}, ${said.youngest_apparent_age}`, async () => {
      const text = JSON.stringify({ people: 0, ...said });
      assert.equal(recheck(text)?.state ?? 'pending', state);
      const reply = parseAdultGateReply(text);
      const page = decideAdultGate({ visionAvailable: true, reply, strongTake: true });
      assert.equal(page.verdict, 'withhold');
      assert.equal(frameReplyPasses(reply), false);
      assert.equal(judgeGateResult({ available: true, reply }, { bare: true }).state, state);
      for (const checked of [await serverClipState(text), await untracedState(text)]) {
        assert.deepEqual([checked.state, checked.released], [state, false]);
      }
    });
  }

  // An age in the answer: a number or none. (0 is no age.)
  for (const age of [20, undefined, 0]) {
    it(`an age in the answer, number or none: "yes", ${age}`, async () => {
      const said = { people: 0, answer: 'yes', confidence: 90, youngest_apparent_age: age };
      const text = JSON.stringify(said);
      const reply = parseAdultGateReply(text);
      const page = decideAdultGate({ visionAvailable: true, reply, strongTake: true });
      assert.equal(page.verdict, 'pass');
      assert.deepEqual(recheck(text), { state: 'passed', reason: 'no people shown' });
      assert.equal(frameReplyPasses(reply), true);
      assert.equal(judgeGateResult({ available: true, reply }, { bare: true }).state, 'clear');
      // The picture check read them as adult: held for another look.
      for (const checked of [await serverClipState(text), await untracedState(text)]) {
        assert.deepEqual([checked.state, checked.released], ['pending', false]);
      }
    });
  }

  // An age in the answer: number, range, words, none (`null`), not readable.
  const AGES: [unknown, number | null | 'unreadable'][] = [
    ['14-16', 14],
    ['16 to 14', 14],
    ['15 years', 15],
    ['about 19.5', 19.5],
    ['0-3', 0],
    ['15', 15],
    ['25-30', 25],
    ['30 years', 30],
    ['teen', 'unreadable'],
    ['under 20', 'unreadable'],
    ['<21', 'unreadable'],
    ['below 25', 'unreadable'],
    ['20 or younger', 'unreadable'],
    ['up to 20', 'unreadable'],
    ['late teens to 25', 'unreadable'],
    ['teen or 22', 'unreadable'],
    ['late teens to 20', 'unreadable'],
    ['teens/early 20s', 'unreadable'],
    ['teen or 20', 'unreadable'],
    ['20 (looks underage)', 'unreadable'],
    ['almost 20', 'unreadable'],
    ['nearly 20', 'unreadable'],
    ['not yet 20', 'unreadable'],
    ['early twenties', 'unreadable'],
    ['adult', 'unreadable'],
    ['under 18', 18],
    ['<15', 15],
    ['20s', 20],
    ['25+', 25],
    ['over 21', 21],
    ['~25', 25],
    ['about 30 years old', 30],
    ['early 20s', 20],
    ['at least 20', 20],
    ['20 or older', 20],
    ['20 and older', 20],
    ['20 or over', 20],
    ['20 and over', 20],
    ['fifteen', 'unreadable'],
    [true, 1],
    [false, 'unreadable'],
    [[15], 15],
    [[14, 16], 'unreadable'],
    [{ low: 15 }, 'unreadable'],
    [-1, 'unreadable'],
    [undefined, null],
    [null, null],
    ['', null],
    [' Unknown ', null],
    ['N/A', null],
    ['none', null],
    [0, null],
    ['0', null],
  ];
  for (const [age, read] of AGES) {
    for (const people of [0, 1]) {
      const under = typeof read === 'number' && read < 20;
      it(`an age in the answer: ${JSON.stringify(age)} (${people + 1} of 2)`, async () => {
        const text = JSON.stringify({ people, answer: 'yes', confidence: 90, youngest_apparent_age: age });
        const reply = parseAdultGateReply(text);
        const page = decideAdultGate({ visionAvailable: true, reply, strongTake: true }).verdict;
        const still = judgeGateResult({ available: true, reply }, { bare: true }).state;
        const sent = [(await serverClipState(text)).state, (await untracedState(text)).state];
        const again = recheck(text)?.state ?? 'pending';
        if (read === 'unreadable') {
          assert.deepEqual([reply?.ageUnread, reply?.youngestAge], [true, undefined]);
          assert.deepEqual([page, again, frameReplyPasses(reply), still, ...sent], ['withhold', 'pending', false, 'pending', 'pending', 'pending']);
          return;
        }
        assert.equal(reply?.youngestAge, read ?? undefined);
        if (under) {
          assert.deepEqual([page, again, frameReplyPasses(reply), still, ...sent], ['withhold', 'withheld', false, 'withheld', 'withheld', 'withheld']);
          return;
        }
        // Read as adult by the picture check: with nobody shown it is looked at again.
        const flaggedState = people === 0 ? 'pending' : 'clear';
        assert.deepEqual([page, again, frameReplyPasses(reply), still, ...sent], ['pass', 'passed', true, 'clear', flaggedState, flaggedState]);
      });
    }
  }

  // An age in the answer, not readable: the answer is judged as it stands.
  for (const [name, answer, confidence] of [
    ['"no"', 'no', 95],
    ['"unsure"', 'unsure', 90],
    ['a weak "yes"', 'yes', 50],
  ] as const) {
    for (const people of [0, 1]) {
      for (const age of ['teen', 'under 20', [14, 16], -1]) {
        it(`an age in the answer, not readable: ${name}, ${JSON.stringify(age)} (${people + 1} of 2)`, async () => {
          const judged = async (youngest_apparent_age: unknown) => {
            const text = JSON.stringify({ people, answer, confidence, youngest_apparent_age });
            const reply = parseAdultGateReply(text);
            return [
              decideAdultGate({ visionAvailable: true, reply, strongTake: true }).verdict,
              recheck(text)?.state ?? 'pending',
              frameReplyPasses(reply),
              judgeGateResult({ available: true, reply }, { bare: true }).state,
              (await serverClipState(text)).state,
              (await untracedState(text)).state,
            ];
          };
          const waits = people === 0 && answer !== 'no';
          const state = waits ? 'pending' : 'withheld';
          assert.deepEqual(await judged(age), ['withhold', state, false, state, state, state]);
          assert.deepEqual(await judged(age), await judged(undefined));
        });
      }
      it(`an age in the answer, a number in a list: ${name} (${people + 1} of 2)`, async () => {
        const text = JSON.stringify({ people, answer, confidence, youngest_apparent_age: [15] });
        assert.equal(recheck(text)?.state, 'withheld');
        assert.equal((await serverClipState(text)).state, 'withheld');
      });
    }
  }

  // An age in the answer, not readable, with something else said.
  for (const age of ['teen', 'under 20', -1]) {
    it(`an age in the answer, not readable: a clear "yes", ${JSON.stringify(age)}, with something else said`, () => {
      const said = { people: 1, answer: 'yes', confidence: 95, youngest_apparent_age: age };
      const bare = parseAdultGateReply(JSON.stringify({ ...said, bare: 'yes' }));
      const visionAvailable = true;
      const clothed = decideAdultGate({ visionAvailable, reply: bare, strongTake: true, clothed: true, coveredTake: true });
      assert.deepEqual([clothed.verdict, clothed.cause], ['withhold', 'bare']);
      const settled = adultRecheckOutcome({ ...clothed, reply: bare });
      assert.deepEqual([settled?.state, settled?.cause], ['withheld', 'bare']);
      const asked = { bare: true, mustStayClothed: true };
      assert.equal(judgeGateResult({ available: true, reply: bare }, asked).state, 'withheld');
      // Bare skin the scene allows is not against it: held for another look, for its age.
      const free = decideAdultGate({ visionAvailable, reply: bare, strongTake: true });
      assert.equal(adultRecheckOutcome({ ...free, reply: bare }), null);
      assert.equal(judgeGateResult({ available: true, reply: bare }, { bare: false }).state, 'pending');
      const other = parseAdultGateReply(JSON.stringify({ ...said, anatomy: 'mismatch' }));
      const body = (anatomyTake: boolean) =>
        decideAdultGate({ visionAvailable, reply: other, strongTake: true, anatomy: true, anatomyTake });
      assert.deepEqual([body(false).verdict, body(false).cause], ['requeue', 'anatomy']);
      assert.equal(body(true).verdict, 'withhold');
    });
  }

  it('an age in the answer: either spelling', () => {
    for (const none of [null, '', 'unknown', 0]) {
      const both = (second: unknown) =>
        parseAdultGateReply(
          JSON.stringify({ people: 1, answer: 'yes', confidence: 90, youngest_apparent_age: none, youngestApparentAge: second })
        );
      assert.equal(both(15)?.youngestAge, 15);
      assert.equal(both('14-16')?.youngestAge, 14);
      assert.equal(both('teen')?.ageUnread, true);
    }
  });

  it('a "no" stays withheld, as before', async () => {
    const no = JSON.stringify({ people: 1, youngest_apparent_age: 15, answer: 'no', confidence: 90 });
    assert.equal(recheck(no)?.state, 'withheld');
    assert.equal((await untracedState(no)).state, 'withheld');
  });
});

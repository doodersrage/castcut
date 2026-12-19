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
before(async () => {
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

  it('a "no" stays withheld, as before', async () => {
    const no = JSON.stringify({ people: 1, youngest_apparent_age: 15, answer: 'no', confidence: 90 });
    assert.equal(recheck(no)?.state, 'withheld');
    assert.equal((await untracedState(no)).state, 'withheld');
  });
});

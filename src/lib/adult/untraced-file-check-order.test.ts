/**
 * The order of the checks on a file no Gallery row names. Made-up answers and pictures: no model is
 * asked.
 */

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { AdultGateReply } from './adult-appearance-gate';
import {
  EVERYWHERE,
  MODES,
  pictureCheckAnswers,
  setUpExits,
  TAKE,
  userOf,
  view,
  waysOut,
  type Who,
} from './copies-of-held-harness';

setUpExits();

const YES: AdultGateReply = {
  answer: 'yes',
  confidence: 95,
  people: 1,
  youngestAge: 30,
  bare: 'no',
};
const NO: AdultGateReply = { ...YES, answer: 'no', youngestAge: 15 };
const FILE = { filename: TAKE, subfolder: '', type: 'output' };

/** The page asks about the picture by its address. */
async function pageAsks(who: Who, reply: AdultGateReply, clothed: boolean): Promise<void> {
  const verdicts = await import('./server-verdict-server');
  const { POST } = await import('../../app/api/adult-check/route');
  verdicts.setServerGateAskForTests(async () => ({ available: true, reply }));
  try {
    const answer = await POST(
      new Request('http://castcut.test/api/adult-check', {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          ...(who.cookie ? { cookie: who.cookie } : {}),
        },
        body: JSON.stringify({ pictureUrl: view(TAKE), ...(clothed ? { clothed: true } : {}) }),
      })
    );
    assert.equal(answer.status, 200);
  } finally {
    verdicts.setServerGateAskForTests(null);
  }
}
const leaves = (who: Who) =>
  waysOut(who, { url: view(TAKE), image: FILE, promptId: 'job-of-the-take' });
async function takesHeld(who: Who): Promise<string[]> {
  const held = await import('../sqlite/adult-held');
  held.resetAdultHeldRegisterCache();
  return Object.keys(held.readAdultHeldRegister(who.userId).entries);
}

describe('the order of the checks on a file no Gallery row names', () => {
  for (const mode of MODES) {
    for (const clothed of [false, true]) {
      const asked = clothed ? 'age and bare skin asked' : 'age asked';
      it(`${mode}, ${asked}: both checks, "no"`, async () => {
        const who = userOf(mode);
        await pictureCheckAnswers();
        assert.deepEqual(await leaves(who), EVERYWHERE);
        await pageAsks(who, NO, clothed);
        assert.deepEqual(await takesHeld(who), [], 'nothing else holds it');
        assert.deepEqual(await leaves(who), []);
      });
      it(`${mode}, ${asked}: one check, "no"`, async () => {
        const who = userOf(mode);
        await pictureCheckAnswers();
        await pageAsks(who, NO, clothed);
        assert.deepEqual(await leaves(who), []);
      });
      it(`${mode}, ${asked}: both checks, "yes"`, async () => {
        const who = userOf(mode);
        await pictureCheckAnswers();
        await leaves(who);
        await pageAsks(who, YES, clothed);
        assert.deepEqual(await leaves(who), EVERYWHERE);
      });
    }
  }
});

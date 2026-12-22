/**
 * The Gallery's own adult check (adult-recheck.ts): a legacy 'unchecked' mark, or a pending mark
 * no page gate owns, is looked at when the LLM is free — passed → shown, anything else → withheld
 * with the reason, no answer → still held (2026-12-06).
 */
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { ComfyGalleryEntry } from './comfyui-gallery-entry';
import type { GalleryAdultCheck } from './adult-check';
import {
  adultRecheckOutcome,
  isAdultRecheckClip,
  isAdultRecheckable,
  runAdultRecheckOnce,
  type AdultRecheckSteps,
} from './adult-recheck';

const entry = (
  id: string,
  adultCheck?: GalleryAdultCheck,
  extra?: Partial<ComfyGalleryEntry>
): ComfyGalleryEntry => ({
  id,
  promptId: `p-${id}`,
  prompt: 'x',
  comfyUrl: '',
  status: 'completed',
  queuedAt: 1,
  images: [{ filename: `${id}.png`, subfolder: '', type: 'output' }],
  ...(adultCheck ? { adultCheck } : {}),
  ...extra,
});

const yes = { answer: 'yes' as const, confidence: 95, youngestAge: 30, people: 1 };

function steps(
  entries: ComfyGalleryEntry[],
  decision: Awaited<ReturnType<AdultRecheckSteps['check']>> | Error,
  llmFree = true
) {
  const marks: Array<[string, Omit<GalleryAdultCheck, 'at'>]> = [];
  const persisted: string[] = [];
  const asked: string[] = [];
  const value: AdultRecheckSteps = {
    llmFree: async () => llmFree,
    entries: () => entries,
    imageUrl: item => `/view/${item.id}.png`,
    check: async url => {
      asked.push(url);
      if (decision instanceof Error) throw decision;
      return decision;
    },
    setMark: (promptId, check) => void marks.push([promptId, check]),
    persist: item => void persisted.push(item.id),
  };
  return { value, marks, persisted, asked };
}

describe('the Gallery re-check of held pictures', () => {
  const legacy = entry('old', { state: 'unchecked', reason: 'no vision model configured', at: 1 });
  const swept = entry('gen', { state: 'pending', sweep: true, at: 1 });
  const dayOwned = entry('day', { state: 'pending', at: 1 });

  it('looks only at legacy unchecked and gallery-owned pending takes that have finished', () => {
    assert.equal(isAdultRecheckable(legacy), true);
    assert.equal(isAdultRecheckable(swept), true);
    assert.equal(isAdultRecheckable(dayOwned), false, 'the Short page gate owns it');
    assert.equal(isAdultRecheckable(entry('ok', { state: 'passed', at: 1 })), false);
    assert.equal(isAdultRecheckable({ ...swept, status: 'running' }), false);
    const clip = entry('clip', { state: 'unchecked', at: 1 }, {
      images: [{ filename: 'clip.mp4', subfolder: '', type: 'output' }],
    });
    // A clip is asked about on its frames (2026-12-07; before, it stayed held for good).
    assert.equal(isAdultRecheckable(clip), true);
    assert.equal(isAdultRecheckClip(clip), true);
    assert.equal(isAdultRecheckClip(legacy), false);
    // Held only while the picture check reads it: not the re-check's yet.
    assert.equal(
      isAdultRecheckable(entry('read', { state: 'pending', classify: true, at: 1 })),
      false
    );
  });

  it('legacy unchecked re-checked and passed: shown, its copies kept', async () => {
    const run = steps([legacy], { verdict: 'pass', reason: 'clearly adult (95%)', reply: yes });
    const result = await runAdultRecheckOnce(run.value, new Set());
    assert.equal(result.status, 'passed');
    assert.deepEqual(run.marks, [['p-old', { state: 'passed', reason: 'clearly adult (95%)' }]]);
    assert.deepEqual(run.persisted, ['old']);
  });

  it('legacy unchecked re-checked and not clearly adult: withheld with the reason', async () => {
    const run = steps([legacy], {
      verdict: 'withhold',
      reason: 'youngest person read as 17',
      cause: 'age',
      reply: { ...yes, youngestAge: 17 },
    });
    const result = await runAdultRecheckOnce(run.value, new Set());
    assert.equal(result.status, 'withheld');
    assert.deepEqual(run.marks, [
      ['p-old', { state: 'withheld', reason: 'youngest person read as 17', cause: 'age' }],
    ]);
    assert.deepEqual(run.persisted, []);
  });

  for (const [name, decision] of [
    [
      'the check could not run (no vision model, the LLM off)',
      { verdict: 'withhold', reason: 'the adult check could not run (the LLM is off)', cause: 'unchecked', reply: null },
    ],
    ['no answer (the LLM busy, a failed call)', { verdict: 'withhold', reason: 'no readable answer', cause: 'age', reply: null }],
    ['the call threw', new Error('fetch failed')],
  ] as const) {
    it(`${name}: still held, nothing set — looked at again later`, async () => {
      const run = steps([swept], decision as never);
      const tried = new Set<string>();
      const result = await runAdultRecheckOnce(run.value, tried);
      assert.equal(result.status, 'held');
      assert.deepEqual(run.marks, []);
      assert.ok(tried.has('gen'));
      // Everything tried this round: the next round starts over.
      assert.equal((await runAdultRecheckOnce(run.value, tried)).status, 'none');
    });
  }

  describe('a take withheld only because the check could not run (#97, cause unchecked)', () => {
    const couldNot = entry('w', {
      state: 'withheld',
      cause: 'unchecked',
      reason: 'the adult check could not run (the LLM is off)',
      at: 1,
    });

    it('is re-checked; a take withheld on its read (age, bare) is not', () => {
      assert.equal(isAdultRecheckable(couldNot), true);
      for (const cause of ['age', 'bare', 'backdrop'] as const) {
        assert.equal(isAdultRecheckable(entry('x', { state: 'withheld', cause, at: 1 })), false, cause);
      }
    });

    it('passed: released and shown', async () => {
      const run = steps([couldNot], { verdict: 'pass', reason: 'clearly adult (93%)', reply: yes });
      assert.equal((await runAdultRecheckOnce(run.value, new Set())).status, 'passed');
      assert.deepEqual(run.marks, [['p-w', { state: 'passed', reason: 'clearly adult (93%)' }]]);
    });

    it('adult-looking-but-unsure: stays withheld, now with the read as the reason', async () => {
      const run = steps([couldNot], {
        verdict: 'withhold',
        reason: 'the vision model was unsure',
        cause: 'age',
        reply: { answer: 'unsure', confidence: 50, people: 1 },
      });
      assert.equal((await runAdultRecheckOnce(run.value, new Set())).status, 'withheld');
      assert.deepEqual(run.marks, [
        ['p-w', { state: 'withheld', reason: 'the vision model was unsure', cause: 'age' }],
      ]);
      // Settled on its read: not looked at again.
      assert.equal(
        isAdultRecheckable({ ...couldNot, adultCheck: { state: 'withheld', cause: 'age', at: 2 } }),
        false
      );
    });

    it('no answer: stays withheld as it was, looked at again later', async () => {
      const run = steps([couldNot], {
        verdict: 'withhold',
        reason: 'the adult check could not run (no vision model found)',
        cause: 'unchecked',
        reply: null,
      });
      assert.equal((await runAdultRecheckOnce(run.value, new Set())).status, 'held');
      assert.deepEqual(run.marks, []);
    });
  });

  it('asks only while the LLM is free', async () => {
    const run = steps([legacy], { verdict: 'pass', reason: 'ok', reply: yes }, false);
    assert.equal((await runAdultRecheckOnce(run.value, new Set())).status, 'busy');
    assert.deepEqual(run.asked, []);
  });

  it('a picture with nobody in it passes (an imported landscape)', () => {
    assert.deepEqual(
      adultRecheckOutcome({
        verdict: 'withhold',
        reason: 'the vision model was unsure',
        cause: 'age',
        reply: { answer: 'yes', confidence: 90, people: 0 },
      }),
      { state: 'passed', reason: 'no people shown' }
    );
  });

  it('a "nobody" said without the confidence a pass needs is held for another look', () => {
    assert.equal(
      adultRecheckOutcome({
        verdict: 'withhold',
        reason: 'the vision model was unsure',
        cause: 'age',
        reply: { answer: 'yes', confidence: 40, people: 0 },
      }),
      null
    );
  });

  it('"unsure" about a picture with nobody in it is "could not check": held for another look', () => {
    assert.equal(
      adultRecheckOutcome({
        verdict: 'withhold',
        reason: 'the vision model was unsure',
        cause: 'age',
        reply: { answer: 'unsure', confidence: 40, people: 0 },
      }),
      null
    );
  });
});

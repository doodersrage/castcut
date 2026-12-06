/**
 * Auto-review's shared core (still-review.ts): the page and the server's runs call it with their
 * own checks. Fakes stand in for ComfyUI and the vision model.
 */
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { reviewStill, stillReviewRedo, type StillReviewChecks, type StillReviewInput } from './still-review';
import { FACE_MISMATCH_NUDGE } from '../play/slot-quality';
import { RAPID_DUO_RECIPE_MARK } from '../prompt/recipe-mark';

const good = { faceIntegrity: 5, outfitMatch: 5, anatomy: 5, flags: [], note: '' };

function fakes(over: Partial<StillReviewChecks> = {}) {
  const calls: string[] = [];
  const checks: StillReviewChecks = {
    detectPose: async () => {
      calls.push('pose');
      return { available: false, reason: 'no DWPose' };
    },
    askGesture: async () => {
      calls.push('gesture');
      return { answers: null, realism: 5, place: { match: true, seen: 'a kitchen' } };
    },
    faceMatch: async () => {
      calls.push('face');
      return { available: true, similarity: 0.82, distance: 0.18, metric: 'cosine' };
    },
    facePair: async () => {
      calls.push('pair');
      return 'data:image/jpeg;base64,PAIR';
    },
    slotReview: async input => {
      calls.push(`review:${input.imageUrl.startsWith('data:') ? 'pair' : 'still'}`);
      return good;
    },
    ...over,
  };
  return { checks, calls };
}

const input = (over: Partial<StillReviewInput> = {}): StillReviewInput => ({
  imageUrl: '/api/comfyui/view?filename=a.png',
  checkUrl: '/api/comfyui/view?filename=a.png',
  stillPrompt: 'a woman stirring a pot',
  beat: 'stirring a pot',
  setting: 'small kitchen',
  companionsPossible: false,
  adultMood: false,
  referenceUrl: '/api/comfyui/view?filename=plate.png',
  faceReferenceUrl: '/api/comfyui/view?filename=plate.png',
  poseMissRedo: false,
  rerollsUsed: 0,
  realismRedone: false,
  lead: 'woman',
  shared: {},
  ...over,
});

describe('Auto-review (shared by the page and server runs)', () => {
  it('a good still: kept, its face and the review on its checks; the pair shown to the reviewer', async () => {
    const { checks, calls } = fakes();
    const review = await reviewStill(input(), checks);
    assert.equal(review.decision.action, 'keep');
    assert.equal(review.faceMatch, 0.82);
    assert.equal(review.checks.face, 0.82);
    assert.equal(review.checks.faceMiss, false);
    assert.deepEqual(calls, ['pair', 'face', 'gesture', 'review:pair']);
    assert.equal(stillReviewRedo(review, input()).nudge, '');
  });

  it('a face that drifted: redone, told to keep the face, on a new layout', async () => {
    const { checks } = fakes({
      faceMatch: async () => ({ available: true, similarity: 0.1, distance: 0.9, metric: 'cosine' }),
    });
    const review = await reviewStill(input(), checks);
    assert.equal(review.decision.action, 'reroll');
    assert.equal(review.checks.faceMiss, true);
    const redo = stillReviewRedo(review, input());
    assert.ok(redo.nudge.includes(FACE_MISMATCH_NUDGE));
    assert.equal(redo.newLayout, true);
  });

  it('realism and place unanswered (the LLM busy): unchecked with why on its checks, never a pass', async () => {
    const { checks } = fakes({
      askGesture: async () => ({
        answers: null,
        realism: null,
        place: null,
        unchecked: { realism: 'busy', place: 'busy' },
      }),
    });
    const review = await reviewStill(input(), checks);
    assert.equal(review.checks.placeMiss, undefined, 'no place verdict: not read as the right place');
    assert.deepEqual(
      review.checks.unchecked?.map(entry => [entry.check, entry.reason]),
      [
        ['realism', 'busy'],
        ['review', 'busy'],
      ]
    );
    // The vision call throwing (the LLM unreachable): the same, with that reason.
    const down = await reviewStill(
      input(),
      fakes({
        askGesture: async () => {
          throw new TypeError('fetch failed');
        },
      }).checks
    );
    assert.deepEqual(
      down.checks.unchecked?.map(entry => [entry.check, entry.reason]),
      [
        ['realism', 'unreachable'],
        ['review', 'unreachable'],
      ]
    );
    // Answered: nothing unchecked.
    assert.equal((await reviewStill(input(), fakes().checks)).checks.unchecked, undefined);
  });

  it('out of redos: flagged, not redone', async () => {
    const { checks } = fakes({
      faceMatch: async () => ({ available: true, similarity: 0.1, distance: 0.9, metric: 'cosine' }),
    });
    const review = await reviewStill(input({ rerollsUsed: 5 }), checks);
    assert.equal(review.decision.action, 'flag');
  });

  it('a companion possible: no face check and no pair; any number of people', async () => {
    const { checks, calls } = fakes();
    let expected: unknown;
    const review = await reviewStill(
      input({ companionsPossible: true, referenceUrl: '', faceReferenceUrl: null }),
      {
        ...checks,
        slotReview: async payload => {
          expected = payload.context.expectedPeople;
          return good;
        },
      }
    );
    assert.equal(review.faceMatch, null);
    assert.ok(!calls.includes('face') && !calls.includes('pair'));
    assert.equal(expected, 'any');
  });

  it('a missing node pack turns that check off (said, not a miss); a two-person intimate still has no pose check', async () => {
    const expectation = {
      keypoints: [],
      aspect: 0.75,
      style: 'openpose' as never,
      poseKey: 'stand-1',
    };
    const { checks, calls } = fakes();
    const off = await reviewStill(input({ expectation }), checks);
    assert.equal(off.poseCheckOff, 'no DWPose');
    assert.equal(off.decision.action, 'keep');
    calls.length = 0;
    await reviewStill(input({ expectation, stillPrompt: `${RAPID_DUO_RECIPE_MARK} two people` }), checks);
    assert.ok(!calls.includes('pose'), 'no pose check on a two-person intimate still');
  });

  it('the reviewer’s failure is the caller’s to handle (the page pauses, the server skips)', async () => {
    const { checks } = fakes({
      slotReview: async () => {
        throw new Error('no vision model');
      },
    });
    await assert.rejects(reviewStill(input(), checks), /no vision model/);
  });
});

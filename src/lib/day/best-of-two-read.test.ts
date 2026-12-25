import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { readBestOfTwoTake } from './best-of-two-read';
import type { StillPoseExpectation } from './still-review';

const body = Array.from({ length: 18 }, (_, index) => ({
  x: 0.3 + (index % 4) * 0.1,
  y: 0.1 + index * 0.04,
}));
const expectation = {
  keypoints: [body],
  aspect: 0.75,
  style: 'openpose',
  poseKey: 'lie_side:1',
} as unknown as StillPoseExpectation;
const detected = { canvas: { width: 750, height: 1000 }, people: [body] };

type Tools = Parameters<typeof readBestOfTwoTake>[0]['tools'];
const read = (tools: Partial<Tools>) =>
  readBestOfTwoTake({
    imageUrl: '/take.png',
    checkUrl: 'http://comfy/view?filename=take.png',
    expectation,
    lead: 'woman' as never,
    tools: {
      detectPose: async () => ({ available: true, pose: detected }) as never,
      poseVision: async input => ({ match: input.match, gesture: null, realism: null }),
      ...tools,
    },
  });

describe('Best of two’s pose read (page and runs, settings-parity B4)', () => {
  it('scores a take from its pose and its look', async () => {
    const scored = await read({});
    assert.equal(scored.kind, 'scored');
    assert.ok(scored.kind === 'scored' && scored.score > 0.5, JSON.stringify(scored));
    const drawn = await read({
      poseVision: async input => ({
        match: input.match,
        gesture: null,
        realism: { rating: 2, computerMade: true } as never,
      }),
    });
    // A computer-made take ranks below any take that isn't.
    assert.ok(drawn.kind === 'scored' && scored.kind === 'scored' && drawn.score < scored.score);
  });

  it('a read that couldn’t run is never a score', async () => {
    assert.deepEqual(
      await read({ detectPose: async () => ({ available: false, reason: 'DWPose is not installed' }) as never }),
      { kind: 'off', reason: 'DWPose is not installed' }
    );
    const thrown = await read({
      detectPose: async () => {
        throw new Error('pose read failed');
      },
    });
    assert.equal(thrown.kind, 'unchecked');
    const busy = await read({
      poseVision: async input => ({
        match: input.match,
        gesture: null,
        realism: null,
        unchecked: { pose: 'busy' },
      }),
    });
    assert.deepEqual(busy, { kind: 'unchecked', reason: 'busy' });
    const noRealism = await read({
      poseVision: async input => ({
        match: input.match,
        gesture: null,
        realism: null,
        unchecked: { realism: 'novision' },
      }),
    });
    assert.deepEqual(noRealism, { kind: 'unchecked', reason: 'novision' });
    const visionThrew = await read({
      poseVision: async () => {
        throw new Error('LLM busy: all slots taken');
      },
    });
    assert.equal(visionThrew.kind, 'unchecked');
  });
});

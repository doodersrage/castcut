/**
 * The picture check's pure parts (nudity-classifier.ts): where a clip is read, the threshold, how
 * frames and files combine.
 */
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  CLIP_MAX_FRAMES,
  NUDITY_THRESHOLD,
  animatedSamplePages,
  clipReadFromFrames,
  clipSampleTimes,
  nsfwScoreFromLogits,
  nudityClassifierEnabled,
  nudityFlagFromScore,
  nudityReadReason,
  strictestNudityRead,
  topFrameTimes,
} from './nudity-classifier';

describe('clip sampling: about one frame a second, at least 8, first and last included', () => {
  for (const [duration, count] of [
    [1, 8],
    [8, 8],
    [30, 30],
  ] as const) {
    it(`${duration} s → ${count} frames`, () => {
      const times = clipSampleTimes(duration);
      assert.equal(times.length, count);
      assert.equal(times[0], 0, 'the first frame');
      const last = times.at(-1)!;
      assert.ok(last > duration - 0.2 && last < duration, `the last frame (${last})`);
      for (let index = 1; index < times.length; index += 1) {
        assert.ok(times[index]! > times[index - 1]!, 'in order, each once');
      }
    });
  }

  it('a long clip is capped; an unknown length gives nothing to read', () => {
    assert.equal(clipSampleTimes(3600).length, CLIP_MAX_FRAMES);
    assert.deepEqual(clipSampleTimes(0), []);
    assert.deepEqual(clipSampleTimes(Number.NaN), []);
  });

  it("an animated WebP / GIF: the page shown at each time, first and last page included", () => {
    // 3 pages of 500 ms: 1.5 s → 8 sample times, mapped onto 3 pages.
    assert.deepEqual(
      animatedSamplePages(3, [500, 500, 500]).map(sample => sample.page),
      [0, 1, 2]
    );
    // 50 pages at 100 ms (5 s): 8 frames, the first and last pages among them.
    const pages = animatedSamplePages(50, []).map(sample => sample.page);
    assert.equal(pages.length, 8);
    assert.equal(pages[0], 0);
    assert.equal(pages.at(-1), 49);
    assert.deepEqual(animatedSamplePages(0), []);
  });
});

describe('the threshold (0.1, the user’s choice)', () => {
  it('at or over 0.1 flags; under it is clean; no score is unknown', () => {
    assert.equal(NUDITY_THRESHOLD, 0.1);
    assert.equal(nudityFlagFromScore(0.1), 'adult');
    assert.equal(nudityFlagFromScore(0.97), 'adult');
    assert.equal(nudityFlagFromScore(0.0999), 'clean');
    assert.equal(nudityFlagFromScore(0), 'clean');
    assert.equal(nudityFlagFromScore(undefined), 'unknown');
    assert.equal(nudityFlagFromScore(Number.NaN), 'unknown');
  });

  it('the nsfw score is the softmax of [normal, nsfw]', () => {
    assert.ok(Math.abs(nsfwScoreFromLogits([0, 0])! - 0.5) < 1e-9);
    assert.ok(nsfwScoreFromLogits([4.2, -4.3])! < 0.001);
    assert.ok(nsfwScoreFromLogits([-3, 3])! > 0.99);
    assert.equal(nsfwScoreFromLogits([Number.NaN, 1]), null);
  });
});

describe('frames and files', () => {
  it('a clip: the highest frame decides, its top frames kept for the gate', () => {
    const read = clipReadFromFrames([
      { at: 0, score: 0.01 },
      { at: 4, score: 0.4 },
      { at: 2, score: 0.2 },
      { at: 6, score: 0.02 },
    ]);
    assert.equal(read.flag, 'adult');
    assert.equal(read.score, 0.4);
    assert.deepEqual(read.top, [4, 2]);
    assert.deepEqual(
      read.frames?.map(frame => frame.at),
      [0, 2, 4, 6]
    );
    assert.equal(clipReadFromFrames([{ at: 0, score: 0.05 }]).flag, 'clean');
    assert.equal(clipReadFromFrames([]).flag, 'unknown');
    assert.deepEqual(topFrameTimes([{ at: 1, score: 0.3 }], 2), [1]);
  });

  it('several files of one take: any flag flags it, any unknown asks for the gate', () => {
    assert.equal(
      strictestNudityRead([{ flag: 'clean', score: 0.01 }, { flag: 'adult', score: 0.3 }]).flag,
      'adult'
    );
    assert.equal(strictestNudityRead([{ flag: 'clean' }, { flag: 'unknown' }]).flag, 'unknown');
    assert.equal(strictestNudityRead([{ flag: 'clean' }, { flag: 'clean' }]).flag, 'clean');
    assert.equal(strictestNudityRead([]).flag, 'unknown');
  });

  it('the reason a held take carries', () => {
    assert.match(nudityReadReason({ flag: 'adult', score: 0.42 }), /read as adult \(nudity score 0\.42\)/);
    assert.match(nudityReadReason({ flag: 'unknown', why: 'fetch failed' }), /could not run \(fetch failed\)/);
  });

  it('CASTCUT_NUDITY_CLASSIFIER=off switches it off; anything else keeps it on', () => {
    assert.equal(nudityClassifierEnabled({}), true);
    assert.equal(nudityClassifierEnabled({ CASTCUT_NUDITY_CLASSIFIER: 'off' }), false);
    assert.equal(nudityClassifierEnabled({ CASTCUT_NUDITY_CLASSIFIER: 'on' }), true);
  });
});

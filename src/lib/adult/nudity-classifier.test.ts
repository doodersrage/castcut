/**
 * The picture check's pure parts (nudity-classifier.ts): where a clip is read, the threshold, how
 * frames and files combine.
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { describe, it } from 'node:test';
import {
  CLIP_MAX_FRAMES,
  NUDITY_THRESHOLD,
  animatedSamplePages,
  clipReadFromFrames,
  clipSampleTimes,
  nsfwScoreFromLogits,
  PICTURE_CHECK_E2E_WORDS_ONLY_ENV,
  nudityClassifierEnabled,
  nudityFlagFromScore,
  nudityModelSwitchedOff,
  pictureCheckWordsOnly,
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

  it('CASTCUT_NUDITY_CLASSIFIER=off switches the model off, never the check (fail closed)', () => {
    for (const build of [false, true]) {
      assert.equal(nudityClassifierEnabled({}, build), true);
      assert.equal(nudityClassifierEnabled({ CASTCUT_NUDITY_CLASSIFIER: 'off' }, build), true);
      assert.equal(nudityClassifierEnabled({ CASTCUT_NUDITY_CLASSIFIER: 'on' }, build), true);
    }
    assert.equal(nudityModelSwitchedOff({ CASTCUT_NUDITY_CLASSIFIER: 'off' }), true);
    assert.equal(nudityModelSwitchedOff({ CASTCUT_NUDITY_CLASSIFIER: ' OFF ' }), true);
    assert.equal(nudityModelSwitchedOff({}), false);
  });

  it('the e2e words-only switch works only in a Playwright build — refused anywhere else', () => {
    const e2e = { [PICTURE_CHECK_E2E_WORDS_ONLY_ENV]: '1', CASTCUT_NUDITY_CLASSIFIER: 'off' };
    assert.equal(PICTURE_CHECK_E2E_WORDS_ONLY_ENV, 'CASTCUT_E2E_PICTURE_CHECK_WORDS_ONLY');
    assert.equal(pictureCheckWordsOnly(e2e, true), true);
    assert.equal(nudityClassifierEnabled(e2e, true), false);
    // A release build (not built with NEXT_PUBLIC_PLAYWRIGHT=1): refused, the check stays on.
    assert.equal(pictureCheckWordsOnly(e2e, false), false);
    assert.equal(nudityClassifierEnabled(e2e, false), true);
    // Setting NEXT_PUBLIC_PLAYWRIGHT at runtime is not a Playwright build: only the build's own
    // value counts (the env object is never read for it).
    assert.equal(pictureCheckWordsOnly({ ...e2e, NEXT_PUBLIC_PLAYWRIGHT: '1' }, false), false);
    // Anything but '1' is not the switch.
    for (const value of ['', '0', 'true', 'yes']) {
      assert.equal(pictureCheckWordsOnly({ [PICTURE_CHECK_E2E_WORDS_ONLY_ENV]: value }, true), false);
    }
  });

  it('next.config always defines NEXT_PUBLIC_PLAYWRIGHT, so every build inlines its build-time value (server bundle too)', () => {
    const require = createRequire(path.join(process.cwd(), 'package.json'));
    const configPath = path.join(process.cwd(), 'next.config.base.cjs');
    const saved = process.env.NEXT_PUBLIC_PLAYWRIGHT;
    try {
      for (const build of [undefined, '1']) {
        if (build === undefined) delete process.env.NEXT_PUBLIC_PLAYWRIGHT;
        else process.env.NEXT_PUBLIC_PLAYWRIGHT = build;
        delete require.cache[require.resolve(configPath)];
        const env = (require(configPath) as { env?: Record<string, string> }).env;
        assert.ok(env && 'NEXT_PUBLIC_PLAYWRIGHT' in env, 'defined in next.config env');
        assert.equal(env.NEXT_PUBLIC_PLAYWRIGHT, build ?? '', 'the build-time value, never left out');
      }
    } finally {
      if (saved === undefined) delete process.env.NEXT_PUBLIC_PLAYWRIGHT;
      else process.env.NEXT_PUBLIC_PLAYWRIGHT = saved;
      delete require.cache[require.resolve(configPath)];
    }
  });

  it('no release build sets NEXT_PUBLIC_PLAYWRIGHT (the Docker image, the release workflow, package.json scripts)', () => {
    const root = process.cwd();
    const files = ['Dockerfile', '.github/workflows/release.yml', 'package.json'];
    for (const file of files) {
      const full = path.join(root, file);
      assert.ok(fs.existsSync(full), `${file} is where the release build is defined`);
      const lines = fs
        .readFileSync(full, 'utf8')
        .split('\n')
        .filter(line => line.includes('NEXT_PUBLIC_PLAYWRIGHT'));
      assert.deepEqual(lines, [], `${file} sets NEXT_PUBLIC_PLAYWRIGHT`);
    }
  });
});

/**
 * #491: what the Cut monitor and Preview the mix say about clips' sound tracks. Notice A — a
 * clip whose sound couldn't be checked, only where that moves the timing; Notice B — a clip with
 * sound the mix couldn't play here.
 */
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  mixLeftOutNote,
  mixUncheckedSoundNote,
  mixUnplayedSoundNote,
  monitorUncheckedSoundNotice,
  uncheckedSoundShots,
} from './clip-sound-notice';
import { planMix, unplayedSoundShots } from './mix-preview';

const clip = (title: string, extra: Record<string, unknown> = {}) => ({
  title,
  url: `/${title}.mp4`,
  kind: 'clip' as const,
  ...extra,
});
const still = (title: string) => ({ title, url: `/${title}.png`, kind: 'still' as const, holdSec: 2 });
const base = { crossfadeSec: 0, titleCard: false };

describe('f. Notice A: a clip whose sound couldn’t be checked, where it moves the timing', () => {
  it('next to a clip with sound at a straight cut: named', () => {
    assert.deepEqual(
      uncheckedSoundShots({ ...base, shots: [clip('a'), clip('b')], clipSecs: [2, 2], voiced: [true, null] }),
      [1]
    );
  });

  it('next to a still, or a clip known to have no sound: not named', () => {
    assert.deepEqual(
      uncheckedSoundShots({ ...base, shots: [still('a'), clip('b')], clipSecs: [null, 2], voiced: [null, null] }),
      []
    );
    assert.deepEqual(
      uncheckedSoundShots({ ...base, shots: [clip('a'), clip('b')], clipSecs: [2, 2], voiced: [false, null] }),
      []
    );
  });

  it('at a crossfade transition: not named', () => {
    assert.deepEqual(
      uncheckedSoundShots({
        ...base,
        crossfadeSec: 0.5,
        shots: [clip('a'), clip('b')],
        clipSecs: [2, 2],
        voiced: [true, null],
      }),
      []
    );
  });

  it('two unknown clips side by side (a failed request): both named', () => {
    assert.deepEqual(
      uncheckedSoundShots({ ...base, shots: [clip('a'), clip('b'), still('c')], clipSecs: [2, 2, null] }),
      [0, 1]
    );
  });

  it('the wording, one shot and several', () => {
    assert.equal(
      monitorUncheckedSoundNotice([3]),
      "Shot 3's sound couldn't be checked, so the monitor keeps all its frames at its cuts. The film may be up to 4 frames shorter at each of those cuts. Reload the page to check again."
    );
    assert.equal(
      monitorUncheckedSoundNotice([5, 3, 7]),
      "Shot 3 and 2 more couldn't have their sound checked, so the monitor keeps all their frames at their cuts. The film may be up to 4 frames shorter at each of those cuts. Reload the page to check again."
    );
    assert.equal(monitorUncheckedSoundNotice([]), null);
    assert.equal(
      mixUncheckedSoundNote([3]),
      "Shot 3's sound couldn't be checked, so this preview may run a few frames long against the film from there."
    );
    assert.equal(
      mixUncheckedSoundNote([3, 4, 9]),
      "Shot 3 and 2 more couldn't have their sound checked, so this preview may run a few frames long against the film from there."
    );
  });
});

describe('g. Notice B: a clip with sound the mix couldn’t play here', () => {
  it('a clip known to have sound that failed: named; unknown that failed: not; muted: not', () => {
    const shots = [clip('a'), clip('b'), clip('c', { volume: 0 }), clip('d')];
    const voiced = [true, null, true, true];
    const plan = planMix({ ...base, shots, clipSecs: [2, 2, 2, 2], voiced });
    // The muted clip has no line at all; a, b and d are fetched — a and b fail.
    assert.deepEqual(
      plan.lines.map(line => line.shot),
      [0, 1, 3]
    );
    assert.deepEqual(unplayedSoundShots({ lines: plan.lines, played: [false, false, true], voiced }), [1]);
  });

  it('the wording, one shot and several', () => {
    assert.equal(
      mixUnplayedSoundNote([3]),
      "Shot 3's sound couldn't play here, so the mix leaves it out; the film still has it."
    );
    assert.equal(
      mixUnplayedSoundNote([3, 8, 4]),
      "Shot 3 and 2 more couldn't play their sound here, so the mix leaves them out; the film still has them."
    );
    assert.equal(mixUnplayedSoundNote([]), null);
  });
});

describe('h. Notice C: what the film has that the mix never plays (#509 review)', () => {
  const effect = (id: string, more: object = {}) => ({ id, url: `/${id}.wav`, atSec: 1, ...more });

  it('names only what the cut has', () => {
    assert.equal(mixLeftOutNote({ narrated: false }), null);
    assert.equal(mixLeftOutNote({ narrated: true }), 'Not in this preview: narration');
    assert.equal(
      mixLeftOutNote({
        narrated: true,
        sound: { ambienceUrl: '/rain.wav', effects: [effect('door'), effect('cue', { duck: true })] },
      }),
      'Not in this preview: narration, ambience, effects, music by scene'
    );
  });

  it('leaves out what is muted: the film has none of it either', () => {
    assert.equal(
      mixLeftOutNote({
        narrated: true,
        sound: {
          ambienceUrl: '/rain.wav',
          effects: [effect('door')],
          mutedTracks: ['narration', 'ambience', 'effects'],
        },
      }),
      null
    );
    assert.equal(
      mixLeftOutNote({ narrated: false, sound: { effects: [effect('door', { muted: true })] } }),
      null
    );
  });
});

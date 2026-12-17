import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { joinFadeTimes, planMix } from './mix-preview';
import { joinCrossfadeFilters, JOIN_CROSSFADE_SEC } from '../video/join-crossfade';

describe('mix preview plan', () => {
  it('puts each clip line where the cut plays it, trimmed', () => {
    const plan = planMix({
      shots: [
        { title: 'A', url: '/a.png', kind: 'still', holdSec: 3 },
        { title: 'B', url: '/b.mp4', kind: 'clip', trimStartSec: 1, trimEndSec: 4 },
        { title: 'C', url: '/c.png', kind: 'still', holdSec: 2 },
      ],
      clipSecs: [null, 6, null],
      crossfadeSec: 0,
      titleCard: false,
    });
    assert.deepEqual(plan.lines, [
      { shot: 1, startSec: 3, fromSec: 1, durSec: 3, sourceSec: 3, rate: 1, gain: 1 },
    ]);
    assert.equal(plan.totalSec, 8);
  });

  it('counts the title card and crossfades like the encode', () => {
    const plan = planMix({
      shots: [{ title: 'B', url: '/b.mp4', kind: 'clip' }],
      clipSecs: [5],
      crossfadeSec: 0.5,
      titleCard: true,
    });
    assert.equal(plan.lines[0]!.startSec, 1.9);
    assert.equal(plan.lines[0]!.durSec, 5);
  });
});

// #491: the mix follows the Cut preview's timeline — the export's own join plan.
describe('mix preview plan follows the export (#491)', () => {
  // A 2 s, B 3 s, C 2 s clips at 24 fps, straight cuts, all with sound: the export cuts each
  // clip–clip join 2 frames on each side (46 / 68 / 46 frames of picture) and plays each clip's
  // sound on through those frames — so each line is its whole planned piece, starting 2 frames
  // before its picture, crossfaded over JOIN_CROSSFADE_SEC centred on the cut.
  const clips = [
    { title: 'A', url: '/a.mp4', kind: 'clip' as const },
    { title: 'B', url: '/b.mp4', kind: 'clip' as const },
    { title: 'C', url: '/c.mp4', kind: 'clip' as const },
  ];
  const base = { clipSecs: [2, 3, 2], crossfadeSec: 0, titleCard: false };

  it('a. the 3-clip Cut: each line where the export plays its sound', () => {
    const plan = planMix({ ...base, shots: clips, voiced: [true, true, true] });
    const frames = (sec: number) => Math.round(sec * 24);
    assert.deepEqual(
      plan.lines.map(line => [line.shot, frames(line.startSec), frames(line.fromSec), frames(line.durSec)]),
      [
        [0, 0, 0, 48],
        [1, 44, 0, 72],
        [2, 112, 0, 48],
      ]
    );
    assert.deepEqual(
      plan.lines.map(line => [line.startSec, line.fromSec, line.durSec]),
      [
        [0, 0, 2],
        [1.834, 0, 3],
        [4.668, 0, 2],
      ]
    );
    assert.equal(Math.round(plan.totalSec * 24), 160);
    // The fades sit on the cuts: B fades in and out, A out, C in.
    assert.deepEqual(
      plan.lines.map(line => [line.fadeIn?.startSec ?? null, line.fadeOut?.startSec ?? null]),
      [
        [null, 1.867],
        [0.033, 2.867],
        [0.033, null],
      ]
    );
  });

  it('b. a muted clip plays no line, and its neighbours’ joins keep every frame', () => {
    const plan = planMix({
      ...base,
      shots: [clips[0]!, { ...clips[1]!, volume: 0 }, clips[2]!],
      voiced: [true, true, true],
    });
    assert.deepEqual(
      plan.lines.map(line => [line.shot, line.startSec, line.durSec]),
      [
        [0, 0, 2],
        [2, 5, 2],
      ]
    );
    assert.ok(plan.lines.every(line => !line.fadeIn && !line.fadeOut));
  });

  it('c. a clip at 2×: its line fills its slot with twice the file, at rate 2', () => {
    const plan = planMix({
      ...base,
      clipSecs: [2, 4, 2],
      shots: [clips[0]!, { ...clips[1]!, speed: 2 }, clips[2]!],
      voiced: [true, true, true],
    });
    const b = plan.lines.find(line => line.shot === 1)!;
    assert.equal(b.durSec, 2);
    assert.equal(b.sourceSec, 4);
    assert.equal(b.rate, 2);
    assert.equal(b.startSec, 2);
  });

  it('d. a clip’s own level: the line plays at the Lines level × its level', () => {
    const plan = planMix({
      ...base,
      shots: [clips[0]!, { ...clips[1]!, volume: 0.5 }, clips[2]!],
      voiced: [true, true, true],
      voiceLevel: 0.8,
    });
    assert.deepEqual(
      plan.lines.map(line => line.gain),
      [0.8, 0.4, 0.8]
    );
  });

  it('a clip known to have no sound plays no line (it isn’t fetched)', () => {
    const plan = planMix({ ...base, shots: clips, voiced: [true, false, null] });
    assert.deepEqual(
      plan.lines.map(line => line.shot),
      [0, 2]
    );
  });

  it('e. the fades start and last as the export’s joinCrossfadeFilters', () => {
    for (const [lead, tail, pieceSec] of [
      [0.083, 0.083, 3],
      [0.083, 0, 2],
      [0, 0.083, 2],
    ] as const) {
      const times = joinFadeTimes({ pieceSec, lead, tail, fadeIn: lead > 0, fadeOut: tail > 0 });
      const filters = joinCrossfadeFilters({ pieceSec, lead, tail, fadeIn: lead > 0, fadeOut: tail > 0 });
      const parse = (filter: string) => {
        const match = /st=([\d.]+):d=([\d.]+)/.exec(filter);
        return match ? { startSec: Number(match[1]), durSec: Number(match[2]) } : undefined;
      };
      assert.deepEqual(times.in, parse(filters.in));
      assert.deepEqual(times.out, parse(filters.out));
      if (times.in) assert.equal(times.in.durSec, JOIN_CROSSFADE_SEC);
    }
  });
});

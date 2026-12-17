import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  CREDITS_SHOT,
  formatCutTimecode,
  plannedClipPiece,
  previewFrameAt,
  previewTimeline,
} from './cut-preview';
import { cutJoins } from '../video/cut-timeline';
import { planJoinCrossfades } from '../video/join-crossfade';
import { creditsDurationSec, creditsRollTop, normalizeFilmCredits } from '../video/polish';

const shots = [
  { title: 'Morning', url: '/m.png', kind: 'still' as const, holdSec: 3 },
  { title: 'Noon', url: '/n.mp4', kind: 'clip' as const, trimStartSec: 1, trimEndSec: 3 },
  { title: 'Night', url: '/x.png', kind: 'still' as const, holdSec: 2 },
];

describe('cut preview timeline', () => {
  it('lays shots end to end with trims and the title card', () => {
    const timeline = previewTimeline({
      shots,
      clipSecs: [null, 6, null],
      crossfadeSec: 0,
      titleCard: true,
      captions: true,
    });
    assert.deepEqual(
      timeline.items.map(item => [item.kind, item.startSec, item.durSec, item.fromSec]),
      [
        ['title', 0, 2.4, 0],
        ['still', 2.4, 3, 0],
        ['clip', 5.4, 2, 1],
        ['still', 7.4, 2, 0],
      ]
    );
    assert.equal(timeline.totalSec, 9.4);
    assert.equal(timeline.items[1]!.caption, 'Morning');
    // Zoom direction follows the server graph's position (title and clips count).
    assert.deepEqual(
      timeline.items.filter(item => item.kind === 'still').map(item => item.stillIndex),
      [1, 3]
    );
  });

  it('overlaps shots by the crossfade and fades the next one in', () => {
    const timeline = previewTimeline({
      shots,
      clipSecs: [null, 6, null],
      crossfadeSec: 0.5,
      titleCard: false,
      captions: false,
    });
    assert.deepEqual(
      timeline.items.map(item => item.startSec),
      [0, 2.5, 4]
    );
    assert.equal(timeline.totalSec, 6);
    const fading = previewFrameAt(timeline, 2.75);
    assert.equal(fading.length, 2);
    assert.equal(fading[0]!.item.kind, 'still');
    assert.equal(fading[1]!.alpha, 0.5);
    assert.equal(previewFrameAt(timeline, 1)[0]!.local, 1);
    // Past the end: the last frame stays.
    assert.equal(previewFrameAt(timeline, 99)[0]!.item.shot, 2);
  });
});

describe('preview timeline with clip speed', () => {
  it('a clip at 2× holds half as long and plays its file at 2×', async () => {
    const { previewTimeline } = await import('./cut-preview');
    const timeline = previewTimeline({
      shots: [{ title: 'c', url: '/c.mp4', kind: 'clip', speed: 2 }],
      clipSecs: [6],
      crossfadeSec: 0,
      titleCard: false,
      captions: false,
    });
    assert.equal(timeline.items[0]?.durSec, 3);
    assert.equal(timeline.items[0]?.speed, 2);
  });
});

describe('formatCutTimecode', () => {
  it('reads hours:minutes:seconds:frames at the film rate (24 fps)', () => {
    assert.equal(formatCutTimecode(0), '00:00:00:00');
    assert.equal(formatCutTimecode(1), '00:00:01:00');
    assert.equal(formatCutTimecode(83.4), '00:01:23:10');
    assert.equal(formatCutTimecode(3725.5), '01:02:05:12');
    assert.equal(formatCutTimecode(1 / 24), '00:00:00:01');
    assert.equal(formatCutTimecode(-2), '00:00:00:00');
  });
});

describe('end credits', () => {
  it('reads the lines, times the roll and puts it last on the timeline', () => {
    const lines = normalizeFilmCredits('\n Starring \nRae\n\nMade with Castcut\n\n');
    assert.deepEqual(lines, ['Starring', 'Rae', '', 'Made with Castcut']);
    assert.equal(creditsDurationSec([]), 0);
    assert.equal(creditsDurationSec(lines), 5.8);
    assert.equal(creditsDurationSec(Array(60).fill('x')), 30);
    assert.equal(creditsRollTop(0, 6, 720, 200), 720);
    assert.equal(creditsRollTop(6, 6, 720, 200), -200);
    const timeline = previewTimeline({
      shots,
      clipSecs: [null, 4, null],
      crossfadeSec: 0,
      titleCard: false,
      captions: false,
      creditsSec: 6,
    });
    const last = timeline.items[timeline.items.length - 1]!;
    assert.equal(last.shot, CREDITS_SHOT);
    assert.equal(last.kind, 'title');
    assert.equal(last.durSec, 6);
    assert.equal(timeline.totalSec, last.startSec + 6);
  });
});

describe('the export\'s join plan (#477): a hard cut between two clips with sound', () => {
  // A 2 s, B 3 s, C 2 s clips at 24 fps (48 / 72 / 48 frames), straight cuts.
  const clips = [
    { title: 'A', url: '/a.mp4', kind: 'clip' as const },
    { title: 'B', url: '/b.mp4', kind: 'clip' as const },
    { title: 'C', url: '/c.mp4', kind: 'clip' as const },
  ];
  const base = { clipSecs: [2, 3, 2], crossfadeSec: 0, titleCard: false, captions: false };
  const frames = (timeline: ReturnType<typeof previewTimeline>) =>
    timeline.items.map(item => Math.round(item.durSec * 24));
  const startFrames = (timeline: ReturnType<typeof previewTimeline>) =>
    timeline.items.map(item => Math.round(item.startSec * 24));

  it('with sound: 2 frames off each side of each cut, as the export cuts it (160 frames, not 168)', () => {
    const timeline = previewTimeline({ ...base, shots: clips, voiced: [true, true, true] });
    assert.deepEqual(frames(timeline), [46, 68, 46]);
    assert.deepEqual(startFrames(timeline), [0, 46, 114]);
    assert.equal(Math.round(timeline.totalSec * 24), 160);
    // B and C play from 2 frames in; the frames cut are kept apart from the planned piece.
    assert.equal(Math.round(timeline.items[1]!.fromSec * 24), 2);
    assert.deepEqual(
      timeline.items.map(item => [item.shaveInSec ?? 0, item.shaveOutSec ?? 0].map(s => Math.round(s * 24))),
      [[0, 2], [2, 2], [2, 0]]
    );
    assert.deepEqual(
      timeline.items.map(plannedClipPiece).map(p => [p.fromSec, p.durSec]),
      [[0, 2], [0, 3], [0, 2]]
    );
  });

  it('the same numbers as the export\'s own plan (planJoinCrossfades, as server-encode.ts calls it)', () => {
    const plan = planJoinCrossfades({
      kinds: ['clip', 'clip', 'clip'],
      holdSecs: [2, 3, 2],
      trimStarts: [null, null, null],
      soundLeads: [0, 0, 0],
      soundTails: [0, 0, 0],
      voiced: [true, true, true],
      overlaps: cutJoins({ count: 3, crossfadeSec: 0 }).overlaps,
      fps: 24,
    });
    const timeline = previewTimeline({ ...base, shots: clips, voiced: [true, true, true] });
    assert.deepEqual(timeline.items.map(item => item.durSec), plan.holdSecs);
    assert.deepEqual(
      timeline.items.map(item => item.fromSec),
      plan.trimStarts.map(start => start ?? 0)
    );
  });

  it('every frame kept: no sound, sound unknown, a muted clip, a J cut set by hand, a crossfade', () => {
    const whole = [48, 72, 48];
    assert.deepEqual(frames(previewTimeline({ ...base, shots: clips })), whole);
    assert.deepEqual(frames(previewTimeline({ ...base, shots: clips, voiced: [false, false, false] })), whole);
    assert.deepEqual(frames(previewTimeline({ ...base, shots: clips, voiced: [null, null, null] })), whole);
    // B muted: neither of its cuts is sound-to-sound.
    assert.deepEqual(
      frames(
        previewTimeline({
          ...base,
          shots: [clips[0]!, { ...clips[1]!, volume: 0 }, clips[2]!],
          voiced: [true, true, true],
        })
      ),
      whole
    );
    // A J cut into C (its sound starts 0.5 s early; the file has 1 s before its in point).
    const jCut = previewTimeline({
      ...base,
      clipSecs: [2, 3, 3],
      shots: [clips[0]!, clips[1]!, { ...clips[2]!, trimStartSec: 1, soundLeadSec: 0.5 }],
      voiced: [true, true, true],
    });
    assert.deepEqual(frames(jCut), [46, 70, 48]);
    // A crossfade join isn't a hard cut.
    assert.deepEqual(
      frames(previewTimeline({ ...base, crossfadeSec: 0.5, shots: clips, voiced: [true, true, true] })),
      whole
    );
  });

  it('a clip between two stills, or next to a still, keeps its frames', () => {
    const mixed = [clips[0]!, { title: 'S', url: '/s.png', kind: 'still' as const, holdSec: 2 }, clips[2]!];
    assert.deepEqual(
      frames(previewTimeline({ ...base, shots: mixed, voiced: [true, null, true] })),
      [48, 48, 48]
    );
  });
});

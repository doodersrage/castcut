/**
 * A Cut film with a shot whose file is missing (cut-missing-export.ts): "Use the still" and "Cut
 * anyway" render its planned frames from its still, black without one; "Leave out" drops it. The
 * notes are the reviewer's wording (2026-12-16).
 */
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { KeyedShot } from './cut-plan';
import {
  BLACK_STILL_URL,
  isMissingFileReason,
  leftOutLossSec,
  missingShotForExport,
  missingShotNotes,
  plannedShotSec,
  withMissingShotsAsStills,
} from './cut-missing-export';

const A: KeyedShot = { key: 'a', title: 'A', url: '/a.mp4', kind: 'clip', spoken: 'Hello there.' };
const B: KeyedShot = {
  key: 'b',
  title: 'B',
  url: '/gone.mp4',
  kind: 'clip',
  thumbUrl: '/b.png',
  spoken: 'Middle line.',
  narrationUrl: '/vo.wav',
};
const C: KeyedShot = { key: 'c', title: 'C', url: '/c.mp4', kind: 'clip', spoken: 'Goodbye now.' };

describe('a missing shot in the film (cut-missing-export)', () => {
  it('a missing clip renders its planned 4 s from its still; its own line is not said', () => {
    const made = missingShotForExport(B);
    assert.equal(made.black, false);
    assert.equal(made.plannedSec, 4);
    assert.equal(made.shot.kind, 'still');
    assert.equal(made.shot.url, '/b.png');
    assert.equal(made.shot.holdSec, 4);
    assert.equal(made.shot.holdFixed, true);
    assert.equal(made.shot.key, 'b');
    assert.equal(made.shot.spoken, undefined);
    // A voice-over over the slot still plays.
    assert.equal(made.shot.narrationUrl, '/vo.wav');
  });

  it('no still: black for its planned length; a trimmed clip plans its trim', () => {
    const made = missingShotForExport({ ...B, thumbUrl: undefined, trimStartSec: 1, trimEndSec: 3.5 });
    assert.equal(made.black, true);
    assert.equal(made.shot.url, BLACK_STILL_URL);
    assert.equal(made.shot.holdSec, 2.5);
    const still = missingShotForExport({ key: 's', title: 'S', url: '/s.png', kind: 'still', holdSec: 3 });
    assert.equal(still.black, true);
    assert.equal(still.shot.holdSec, 3);
    assert.equal(plannedShotSec({ key: 's', title: 'S', url: '/s.png', kind: 'still' }), 2.5);
  });

  it('the 3-shot Cut: only the missing one changes, numbered as the shot list counts', () => {
    const out = withMissingShotsAsStills([A, B, C], new Set(['b']), key =>
      ['a', 'b', 'c'].indexOf(key) + 1
    );
    assert.equal(out.shots[0], A);
    assert.equal(out.shots[2], C);
    assert.equal(out.shots[1]!.kind, 'still');
    assert.deepEqual(out.stills, [{ number: 2, sec: 4 }]);
    assert.deepEqual(out.black, []);
  });

  it('the notes, each only when it applies', () => {
    assert.deepEqual(missingShotNotes({}), []);
    assert.deepEqual(missingShotNotes({ stills: [{ number: 12, sec: 4 }] }), [
      'Shot 12 had no clip file, so its still plays for its planned 4 s.',
    ]);
    assert.deepEqual(
      missingShotNotes({
        stills: [
          { number: 15, sec: 4 },
          { number: 12, sec: 2 },
        ],
      }),
      ['Shots 12 and 15 had no clip files, so their stills play for their planned length.']
    );
    assert.deepEqual(missingShotNotes({ black: [{ number: 12, sec: 4 }] }), [
      'Shot 12 had no clip file or still, so its planned 4 s are black.',
    ]);
    assert.deepEqual(missingShotNotes({ leftOut: [{ number: 12, sec: 4 }] }), [
      'Shot 12 was left out, as you chose: the film is 4 s shorter, and the shots after it start earlier.',
    ]);
  });

  it('a missing file is the delivery check’s own reason', () => {
    assert.equal(isMissingFileReason('the file is missing (not found)'), true);
    assert.equal(isMissingFileReason("doesn't look like the Cast"), false);
  });
});

describe('Leave out: the film is shorter by the export\'s own join plan (leftOutLossSec)', () => {
  // A 2 s, B 3 s, C 2 s clips, 24 fps; A and C have sound tracks.
  const a: KeyedShot = { key: 'a', title: 'A', url: '/a.mp4', kind: 'clip' };
  const b: KeyedShot = { key: 'b', title: 'B', url: '/gone.mp4', kind: 'clip', holdSec: 3, thumbUrl: '/b.png' };
  const c: KeyedShot = { key: 'c', title: 'C', url: '/c.mp4', kind: 'clip' };
  const facts = new Map([
    ['a', { durationSec: 2, hasAudio: true }],
    ['c', { durationSec: 2, hasAudio: true }],
  ]);
  const frames = (sec: number) => Math.round(sec * 24);

  it('a missing B left out: B\'s 72 frames plus the 4 the new A–C hard cut loses', () => {
    const sec = leftOutLossSec({
      shots: [a, b, c],
      leftKeys: new Set(['b']),
      missingKeys: new Set(['b']),
      facts,
      crossfadeSec: 0,
    }).sec;
    assert.equal(frames(sec), 72 + 4);
    assert.deepEqual(missingShotNotes({ leftOut: [{ number: 2, sec: 3 }], leftOutSec: sec }), [
      'Shot 2 was left out, as you chose: the film is 3.2 s shorter, and the shots after it start earlier.',
    ]);
  });

  it('silent clips: no join loses frames, so just B\'s 72', () => {
    const silent = new Map([
      ['a', { durationSec: 2, hasAudio: false }],
      ['c', { durationSec: 2, hasAudio: false }],
    ]);
    const sec = leftOutLossSec({
      shots: [a, b, c],
      leftKeys: new Set(['b']),
      missingKeys: new Set(['b']),
      facts: silent,
      crossfadeSec: 0,
    }).sec;
    assert.equal(frames(sec), 72);
  });

  it('a present B with sound: its own planned 68 frames (its two joins already cut 2 each)', () => {
    const withB = new Map([...facts, ['b', { durationSec: 3, hasAudio: true }]]);
    const sec = leftOutLossSec({
      shots: [a, { ...b, url: '/b.mp4' }, c],
      leftKeys: new Set(['b']),
      missingKeys: new Set(),
      facts: withB,
      crossfadeSec: 0,
    }).sec;
    assert.equal(frames(sec), 68);
  });

  it('a shot whose sound could not be read: "about" B\'s own frames, and which shot', () => {
    const unknown = new Map([
      ['a', { durationSec: 2 }],
      ['c', { durationSec: 2, hasAudio: true }],
    ]);
    const loss = leftOutLossSec({
      shots: [a, b, c],
      leftKeys: new Set(['b']),
      missingKeys: new Set(['b']),
      facts: unknown,
      crossfadeSec: 0,
    });
    assert.equal(frames(loss.sec), 72);
    assert.deepEqual(loss.unsureKeys, ['a']);
    assert.deepEqual(
      missingShotNotes({ leftOut: [{ number: 2, sec: 3 }], leftOutSec: loss.sec, leftOutUnsure: [1] }),
      [
        'Shot 2 was left out, as you chose: the film is about 72 frames shorter (could not check the sound of shot 1), and the shots after it start earlier.',
      ]
    );
  });

  it('unknown sound that cannot change the answer (crossfaded joins): the exact length', () => {
    const loss = leftOutLossSec({
      shots: [a, b, c],
      leftKeys: new Set(['b']),
      missingKeys: new Set(['b']),
      facts: new Map([['a', { durationSec: 2 }], ['c', { durationSec: 2 }]]),
      crossfadeSec: 0.5,
    });
    assert.deepEqual(loss.unsureKeys, []);
    assert.equal(frames(loss.sec), 72 - 12);
  });

  it('crossfaded joins: B\'s length less one crossfade (two overlaps become one)', () => {
    const sec = leftOutLossSec({
      shots: [a, b, c],
      leftKeys: new Set(['b']),
      missingKeys: new Set(['b']),
      facts,
      crossfadeSec: 0.5,
    }).sec;
    assert.equal(frames(sec), 72 - 12);
  });
});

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

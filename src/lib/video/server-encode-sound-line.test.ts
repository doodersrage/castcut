/**
 * A long film's sound-only raises (sound-line-raise.ts) are planned once over the whole film —
 * the spoken reference is the film's — and each piece is given its own shots' share of them,
 * never planning its own from its 30 shots. The planner is a stand-in that records each call; a
 * piece's call stops the encode there (nothing is rendered).
 */
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { after, describe, it, mock } from 'node:test';
import type { SoundLineRaise } from '../clip/sound-line-raise';

mock.module('server-only', { defaultExport: {}, namedExports: {} });

type Call = { shots: number; given?: ReadonlyArray<SoundLineRaise | null> };
const calls: Call[] = [];
const STOP = 'stop here: a piece asked for its raises';
const raiseAt = (i: number): SoundLineRaise | null =>
  i % 5 === 0
    ? { raised: true, gainDb: 1 + i / 10, limitDbtp: null, capped: false, targetLufs: -15 }
    : null;

mock.module('../clip/sound-line-raise-server', {
  namedExports: {
    fetchedShotFiles: () => async () => null,
    filmSoundLineRaises: async (input: {
      shots: ReadonlyArray<unknown>;
      given?: ReadonlyArray<SoundLineRaise | null>;
    }) => {
      calls.push({ shots: input.shots.length, ...(input.given ? { given: input.given } : {}) });
      if (input.given) throw new Error(STOP);
      return { raises: input.shots.map((_, i) => raiseAt(i)), note: null };
    },
  },
});

const hasFfmpeg = (() => {
  try {
    execFileSync('ffmpeg', ['-version'], { stdio: 'ignore' });
    return true;
  } catch {
    return false;
  }
})();

describe('a long film’s sound-only raises', { skip: !hasFfmpeg && 'no ffmpeg' }, () => {
  it('are planned once over the whole film, and each piece is given its share', async () => {
    const { encodeFilmLongFormServer } = await import('./server-encode');
    const root = mkdtempSync(path.join(tmpdir(), 'castcut-long-raise-'));
    after(() => rmSync(root, { recursive: true, force: true }));
    const file = path.join(root, 'clip.mp4');
    execFileSync('ffmpeg', [
      '-v', 'error', '-y',
      '-f', 'lavfi', '-i', 'testsrc2=size=160x90:rate=24:duration=1',
      '-f', 'lavfi', '-i', 'sine=frequency=220:duration=1',
      '-c:v', 'libx264', '-preset', 'ultrafast', '-c:a', 'aac', '-shortest', file,
    ]);
    const clip = `data:video/mp4;base64,${readFileSync(file).toString('base64')}`;
    const shots = Array.from({ length: 34 }, (_, i) => ({
      url: clip,
      title: `Shot ${i + 1}`,
      kind: 'clip' as const,
      spoken: i % 5 === 0 ? 'Haaah...' : 'Where were you?',
    }));
    await assert.rejects(encodeFilmLongFormServer(shots, { resolution: '720p' }), {
      message: new RegExp(STOP),
    });
    assert.equal(calls[0]?.shots, 34, 'the whole film planned first');
    assert.equal(calls[0]?.given, undefined);
    // The first piece (shots 0–29) is given the whole film's raises for those shots.
    assert.equal(calls[1]?.shots, 30);
    assert.deepEqual(
      calls[1]?.given,
      shots.slice(0, 30).map((_, i) => raiseAt(i))
    );
  });
});

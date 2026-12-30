import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { describe, it } from 'node:test';
import { hasPictureTrack, pictureTrackInBytes } from './picture-track-server';

const hasFfmpeg = (() => {
  try {
    execFileSync('ffmpeg', ['-version'], { stdio: 'ignore' });
    return true;
  } catch {
    return false;
  }
})();
if (!hasFfmpeg && process.env.CASTCUT_REQUIRE_FFMPEG === '1') {
  throw new Error('ffmpeg must be on the PATH (CASTCUT_REQUIRE_FFMPEG=1).');
}

/** A made-up file: noise, with or without a grey picture. */
function made(ending: string, codecs: string[], pictures: boolean, seconds = 2): Buffer {
  const dir = mkdtempSync(path.join(tmpdir(), 'castcut-track-test-'));
  const out = path.join(dir, `made.${ending}`);
  try {
    const noise = ['-f', 'lavfi', '-i', `anoisesrc=seed=7:duration=${seconds}`];
    const grey = ['-f', 'lavfi', '-i', `color=size=64x64:rate=8:duration=${seconds}`];
    execFileSync(
      'ffmpeg',
      ['-v', 'error', ...noise, ...(pictures ? grey : []), ...codecs, out],
      { stdio: 'ignore' }
    );
    return readFileSync(out);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

describe('a picture track in a file', { skip: hasFfmpeg ? false : 'no ffmpeg' }, () => {
  const CLIPS: [string, string[]][] = [
    ['mp4', ['-c:v', 'mpeg4']],
    ['mov', ['-c:v', 'mpeg4']],
    ['webm', ['-c:v', 'libvpx']],
    ['mkv', ['-c:v', 'mpeg4']],
    ['avi', ['-c:v', 'mpeg4']],
    ['ts', ['-c:v', 'mpeg2video']],
  ];
  for (const [ending, codecs] of CLIPS) {
    it(`${ending}: seen, by ffmpeg and by its bytes`, async () => {
      const file = made(ending, codecs, true);
      assert.equal(await hasPictureTrack(file), true);
      assert.equal(pictureTrackInBytes(file), true);
    });
  }
  for (const [ending, seconds] of [
    ...(['wav', 'mp3', 'flac', 'ogg', 'm4a', 'aac', 'aiff', 'webm'] as const).map(e => [e, 2] as const),
    ['webm', 60] as const,
  ]) {
    it(`${ending} with sound only, ${seconds} s: none, by ffmpeg and by its bytes`, async () => {
      const file = made(ending, ending === 'webm' ? ['-c:a', 'libopus'] : [], false, seconds);
      // The sound data has the start of a picture codec's name in it by chance.
      if (seconds === 60) assert.equal(file.includes('V_'), true);
      assert.equal(await hasPictureTrack(file), false);
      assert.equal(pictureTrackInBytes(file), false);
    });
  }
  it('a file that can’t be read counts as having one', async () => {
    for (const bytes of [Buffer.alloc(0), Buffer.from('made up, no media file')]) {
      assert.equal(await hasPictureTrack(bytes), true);
      assert.equal(pictureTrackInBytes(bytes), true);
    }
  });
});

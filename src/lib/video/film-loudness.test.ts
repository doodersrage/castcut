/**
 * A finished film lands on its loudness target (the v4.7.0 review, 2026-12-05: −15.2 LUFS for
 * −14, its true peak −0.6 dBTP for −1): within LOUDNESS_TOLERANCE_LU, the true peak at or under
 * the ceiling, measured by ffmpeg's ebur128 (not the encoder's own measure) on the file as
 * delivered — and the limiter leaves the sound where it was against the picture.
 */
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { after, describe, it, mock } from 'node:test';
import { LOUDNESS_TOLERANCE_LU } from './film-finish';

mock.module('server-only', { defaultExport: {}, namedExports: {} });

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

const root = mkdtempSync(path.join(tmpdir(), 'castcut-loudness-'));
after(() => rmSync(root, { recursive: true, force: true }));

/**
 * A 24 s clip: a test picture over a bed of noise that swaps every 4 s between `quiet` and `loud`
 * (dialogue against a busy scene), with a 10 ms click every 2 s from 1 s. Wide like this, the old
 * pass's loudnorm left linear mode for its dynamic one, and the AAC encode put the true peak over.
 */
function clip(name: string, quiet: number, loud: number, clickLevel: number): string {
  const file = path.join(root, `${name}.mp4`);
  execFileSync('ffmpeg', [
    '-hide_banner', '-v', 'error', '-y',
    '-f', 'lavfi', '-i', 'testsrc2=size=320x180:rate=24:duration=24',
    '-f', 'lavfi', '-i', `anoisesrc=d=24:c=pink:a=1:seed=7,volume='if(lt(mod(t\\,8)\\,4)\\,${quiet}\\,${loud})':eval=frame`,
    '-f', 'lavfi', '-i', `sine=f=1000:d=24,volume='if(between(mod(t-1\\,2)\\,0\\,0.01)*gte(t\\,1)\\,${clickLevel}\\,0)':eval=frame`,
    '-filter_complex', '[1][2]amix=inputs=2:normalize=0,aformat=channel_layouts=stereo:sample_rates=48000[a]',
    '-map', '0:v', '-map', '[a]',
    '-c:v', 'libx264', '-preset', 'ultrafast', '-c:a', 'aac', '-b:a', '192k', '-shortest', file,
  ]);
  return `data:video/mp4;base64,${readFileSync(file).toString('base64')}`;
}

/** Integrated loudness and true peak, as ebur128 reads the delivered file. */
function loudnessOf(file: string): { lufs: number; truePeak: number } {
  const stderr = spawnSync(
    'ffmpeg',
    ['-hide_banner', '-nostats', '-i', file, '-vn', '-af', 'ebur128=peak=true', '-f', 'null', '-'],
    { encoding: 'utf8' }
  ).stderr;
  const summary = stderr.slice(stderr.lastIndexOf('Summary:'));
  const lufs = Number(/I:\s+(-?[0-9.]+) LUFS/.exec(summary)?.[1]);
  const truePeak = Number(/Peak:\s+(-?[0-9.]+) dBFS/.exec(summary)?.[1]);
  return { lufs, truePeak };
}

/** A file's sound, mono at 48 kHz. */
function samplesOf(file: string): Float32Array {
  const pcm = execFileSync(
    'ffmpeg',
    ['-v', 'error', '-i', file, '-vn', '-ac', '1', '-ar', '48000', '-f', 'f32le', '-'],
    { maxBuffer: 64 * 1024 * 1024 }
  );
  return new Float32Array(pcm.buffer.slice(pcm.byteOffset, pcm.byteOffset + pcm.length));
}

/** How far the film's sound sits from the clip's (seconds; + later): the best match within 50 ms. */
function soundOffsetSec(film: string, source: string): number {
  const a = samplesOf(source);
  const b = samplesOf(film);
  const from = 48_000; // a second in, past any fade
  const span = 48_000;
  let best = { lag: 0, score: -Infinity };
  for (let lag = -2400; lag <= 2400; lag += 1) {
    let score = 0;
    for (let k = from; k < from + span; k += 1) score += a[k]! * (b[k + lag] ?? 0);
    if (score > best.score) best = { lag, score };
  }
  return best.lag / 48_000;
}

describe('a finished film’s loudness', { skip: !hasFfmpeg && 'no ffmpeg' }, () => {
  it('lands within half a LU of the target, its true peak at or under the ceiling, in step', async () => {
    const { encodeFilmPlaylistServer } = await import('./server-encode');
    const cases = [
      // Quiet, with sharp peaks: the gain the target needs takes them far over — the limiter's.
      { name: 'quiet with sharp peaks', file: 'quiet', url: clip('quiet', 0.006, 0.12, 0.9), lufs: -14, peakDbtp: -1, master: false },
      // Loud: brought down; no limiting needed.
      { name: 'loud', file: 'loud', url: clip('loud', 0.2, 0.6, 0.9), lufs: -23, peakDbtp: -2, master: false },
      // A master (ProRes, 24-bit PCM sound), with the web target.
      { name: 'a master', file: 'master', url: clip('master', 0.006, 0.12, 0.9), lufs: -14, peakDbtp: -1, master: true },
    ];
    const failures: string[] = [];
    for (const film of cases) {
      const result = await encodeFilmPlaylistServer(
        [{ url: film.url, title: film.name, kind: 'clip' }],
        {
          resolution: '720p',
          crossfadeSec: 0,
          master: film.master,
          loudness: { lufs: film.lufs, peakDbtp: film.peakDbtp },
        }
      );
      const file = path.join(root, `${film.name.replace(/\W+/g, '-')}.${film.master ? 'mov' : 'mp4'}`);
      writeFileSync(file, result.buffer);
      const { lufs, truePeak } = loudnessOf(file);
      if (!(Math.abs(lufs - film.lufs) <= LOUDNESS_TOLERANCE_LU)) {
        failures.push(`${film.name}: ${lufs} LUFS for ${film.lufs}`);
      }
      if (!(truePeak <= film.peakDbtp)) {
        failures.push(`${film.name}: true peak ${truePeak} dBTP over ${film.peakDbtp}`);
      }
      // The limiter's lookahead is compensated: the sound is where it was.
      const offset = soundOffsetSec(file, path.join(root, `${film.file}.mp4`));
      if (Math.abs(offset) > 0.001) failures.push(`${film.name}: the sound moved ${offset} s`);
    }
    assert.deepEqual(failures, []);
  });
});

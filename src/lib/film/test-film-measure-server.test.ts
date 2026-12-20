import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, describe, it } from 'node:test';
import {
  measureColour,
  measureLoudness,
  measureSeconds,
  type MeasureRun,
} from './test-film-measure-server';

const stub =
  (result: Partial<ReturnType<MeasureRun>>): MeasureRun =>
  () => ({ status: 0, stdout: '', stderr: '', ...result });

describe('the measures read ffmpeg’s filter output from stderr', () => {
  it('colour and loudness come from stderr on success; stdout is empty with -f null', () => {
    assert.deepEqual(
      measureColour(
        'a.png',
        stub({ stderr: 'x lavfi.signalstats.YAVG=81\nlavfi.signalstats.UAVG=90\nlavfi.signalstats.VAVG=240' })
      ),
      { value: { y: 81, u: 90, v: 240 } }
    );
    assert.deepEqual(
      measureLoudness(
        'f.mp4',
        stub({ stderr: 'Summary:\n    I:         -21.8 LUFS\n  True peak:\n    Peak:      -18.1 dBFS' })
      ),
      { value: { lufs: -21.8, truePeak: -18.1 } }
    );
    assert.deepEqual(measureSeconds('f.mp4', stub({ stdout: '5.040000\n' })), { value: 5.04 });
  });

  it('says why a measure is missing: not installed, a failure, nothing to read', () => {
    const missing = Object.assign(new Error('spawn ffmpeg ENOENT'), { code: 'ENOENT' });
    assert.deepEqual(measureColour('a.png', stub({ status: null, error: missing })), {
      missing: 'colour: ffmpeg is not installed',
    });
    assert.deepEqual(measureColour('a.png', stub({ status: 1, stderr: 'a.png: No such file' })), {
      missing: 'colour: ffmpeg exited 1: a.png: No such file',
    });
    assert.deepEqual(measureLoudness('f.mp4', stub({ stderr: 'no audio' })), {
      missing: 'loudness: no sound to measure',
    });
    assert.deepEqual(measureSeconds('f.mp4', stub({ stdout: 'N/A' })), {
      missing: 'length: ffprobe gave no duration',
    });
  });
});

// The real tools, when this machine has them (CI's unit job may not): a generated still and tone.
const hasFfmpeg = !spawnSync('ffmpeg', ['-version']).error;
describe('on real ffmpeg', { skip: !hasFfmpeg && 'ffmpeg is not installed' }, () => {
  const dir = mkdtempSync(join(tmpdir(), 'testfilm-measure-'));
  after(() => rmSync(dir, { recursive: true, force: true }));

  it('measures a red still and a 2 s tone', () => {
    const still = join(dir, 'red.png');
    const tone = join(dir, 'tone.wav');
    spawnSync('ffmpeg', ['-loglevel', 'error', '-y', '-f', 'lavfi', '-i', 'color=c=red:s=16x16', '-frames:v', '1', still]);
    spawnSync('ffmpeg', ['-loglevel', 'error', '-y', '-f', 'lavfi', '-i', 'sine=frequency=440:duration=2', tone]);
    const colour = measureColour(still);
    assert.ok('value' in colour, JSON.stringify(colour));
    // Rec.601 red: Y 81, U 90, V 240 (±2 for the encoder's rounding).
    assert.ok(Math.abs(colour.value.y - 81) <= 2 && Math.abs(colour.value.v - 240) <= 2);
    const loudness = measureLoudness(tone);
    assert.ok('value' in loudness, JSON.stringify(loudness));
    assert.ok(Math.abs(loudness.value.lufs - -21.8) <= 1, String(loudness.value.lufs));
    const seconds = measureSeconds(tone);
    assert.ok('value' in seconds && Math.abs(seconds.value - 2) < 0.05, JSON.stringify(seconds));
  });
});

/**
 * The delivery check says whether each clip has a sound track at all (not only a talking clip's):
 * the Cut's "Leave out" note counts a new clip–clip join from it (cut-missing-export.ts
 * leftOutLossSec). Made-up clips, real ffmpeg.
 */
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { after, describe, it, mock } from 'node:test';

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

const root = mkdtempSync(path.join(tmpdir(), 'castcut-check-sound-'));
process.env.PROMPT_DATA_DIR = path.join(root, 'data');
after(() => rmSync(root, { recursive: true, force: true }));

function clip(name: string, sound: boolean): string {
  const file = path.join(root, `${name}.mp4`);
  execFileSync('ffmpeg', [
    '-hide_banner', '-v', 'error', '-y',
    '-f', 'lavfi', '-i', 'color=c=0x808080:size=320x180:rate=24',
    ...(sound ? ['-f', 'lavfi', '-i', 'sine=frequency=440:sample_rate=48000'] : []),
    '-frames:v', '24', '-t', '1', '-c:v', 'libx264', '-pix_fmt', 'yuv420p',
    ...(sound ? ['-c:a', 'aac'] : []),
    file,
  ]);
  return `data:video/mp4;base64,${readFileSync(file).toString('base64')}`;
}

describe('the delivery check reads every clip’s sound track', { skip: !hasFfmpeg && 'no ffmpeg' }, () => {
  it('a clip with sound: hasAudio true; without: false; unreadable: unknown', async () => {
    const { probeDeliveryShots } = await import('./delivery-check-server');
    const { results } = await probeDeliveryShots(
      [
        { key: 'with', url: clip('with', true), kind: 'clip' },
        { key: 'without', url: clip('without', false), kind: 'clip' },
        // Not a video at all: its streams can't be read, so its sound is unknown (unset), not "none".
        { key: 'unreadable', url: `data:video/mp4;base64,${Buffer.from('not a video file').toString('base64')}`, kind: 'clip' },
      ],
      {}
    );
    const by = new Map(results.map(result => [result.key, result]));
    assert.equal(by.get('with')?.hasAudio, true);
    assert.equal(by.get('without')?.hasAudio, false);
    assert.equal(by.get('unreadable')?.hasAudio, undefined);
    assert.ok(Math.abs((by.get('with')?.durationSec ?? 0) - 1) < 0.1);
  });
});

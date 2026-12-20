/**
 * #505: the server answers `null` ("no speech") only for a clip it read — no sound track, or
 * nothing above the quiet. A clip it couldn't fetch or decode is left out of the answer, so the
 * page keeps nothing for it. Made-up clips, real ffmpeg; the fetch is a stand-in.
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

const root = mkdtempSync(path.join(tmpdir(), 'castcut-speech-spans-'));
after(() => rmSync(root, { recursive: true, force: true }));

function clip(name: string, sound: 'none' | 'silent'): Buffer {
  const file = path.join(root, `${name}.mp4`);
  execFileSync('ffmpeg', [
    '-hide_banner', '-v', 'error', '-y',
    '-f', 'lavfi', '-i', 'color=c=0x808080:size=160x90:rate=24',
    ...(sound === 'silent' ? ['-f', 'lavfi', '-i', 'anullsrc=r=48000:cl=mono'] : []),
    '-frames:v', '24', '-t', '1', '-c:v', 'libx264', '-pix_fmt', 'yuv420p',
    ...(sound === 'silent' ? ['-c:a', 'aac'] : []),
    file,
  ]);
  return readFileSync(file);
}

function twoBurstClip(name: string): Buffer {
  const file = path.join(root, `${name}.mp4`);
  // Two 0.35 s tone bursts separated by 0.6 s of silence so speechPauses finds > 1 pause.
  execFileSync('ffmpeg', [
    '-hide_banner',
    '-v',
    'error',
    '-y',
    '-f',
    'lavfi',
    '-i',
    'color=c=0x808080:size=160x90:rate=24:d=2',
    '-f',
    'lavfi',
    '-i',
    "aevalsrc='0.5*sin(2*PI*440*t)*(between(t,0.1,0.45)+between(t,1.1,1.45))':s=48000:d=2",
    '-t',
    '2',
    '-c:v',
    'libx264',
    '-pix_fmt',
    'yuv420p',
    '-c:a',
    'aac',
    file,
  ]);
  return readFileSync(file);
}

const files = new Map<string, { buffer: Buffer; contentType?: string }>();
mock.module('../comfyui/comfy-utility-graph-server', {
  namedExports: {
    COMFY_TRANSCRIBE_NODE: 'CastcutTranscribe',
    comfyBaseUrl: () => 'http://127.0.0.1:8188',
    resolveComfyNode: async () => null,
    transcribeInComfy: async () => null,
  },
});
mock.module('../video/shot-fetch', {
  namedExports: {
    fetchFilmShotBytes: async ({ url }: { url: string }) => {
      const file = files.get(url);
      if (!file) throw new Error('Could not fetch shot (404).');
      return file;
    },
  },
});

describe('speech spans: "no speech" only for a clip that was read', { skip: !hasFfmpeg && 'no ffmpeg' }, () => {
  it('no sound track or a quiet one: null; gone or unreadable: left out', async () => {
    files.set('/no-track.mp4', { buffer: clip('no-track', 'none'), contentType: 'video/mp4' });
    files.set('/quiet.mp4', { buffer: clip('quiet', 'silent'), contentType: 'video/mp4' });
    files.set('/broken.mp4', { buffer: Buffer.from('not a video file'), contentType: 'video/mp4' });
    files.set('/moving.webp', { buffer: Buffer.from('RIFF....WEBP'), contentType: 'image/webp' });
    const { speechSpans } = await import('./speech-spans-server');
    const spans = await speechSpans(
      [
        { key: 'no-track', url: '/no-track.mp4' },
        { key: 'quiet', url: '/quiet.mp4' },
        { key: 'gone', url: '/gone.mp4' },
        { key: 'broken', url: '/broken.mp4' },
        { key: 'picture', url: '/moving.webp' },
      ],
      {},
      { ffmpeg: 'ffmpeg' }
    );
    assert.deepEqual(spans, { 'no-track': null, quiet: null, picture: null });
    assert.ok(!('gone' in spans), 'a clip that could not be fetched has no answer');
    assert.ok(!('broken' in spans), 'a clip ffmpeg could not read has no answer');
  });

  it('a talking clip with multiple pauses is left out when transcription cannot run (#508)', async () => {
    files.set('/two-burst.mp4', { buffer: twoBurstClip('two-burst'), contentType: 'video/mp4' });
    const { speechSpans } = await import('./speech-spans-server');
    const spans = await speechSpans(
      [{ key: 'two-burst', url: '/two-burst.mp4', spoken: 'hello there' }],
      {},
      { ffmpeg: 'ffmpeg' }
    );
    assert.ok(!('two-burst' in spans), 'unheard multi-pause clip must not be stored as final');
  });
});

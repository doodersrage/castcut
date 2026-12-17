/**
 * The clip-sound read (#477 security review): a refused file (the owner rule, the picture
 * verdict) or a read that fails partway is unknown (null), never "no sound"; a probe past its
 * limit is unknown; a probe that finds no sound track is false. Stand-in reads and a stand-in
 * ffmpeg — no media of anyone's.
 */
import assert from 'node:assert/strict';
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { after, describe, it, mock } from 'node:test';

mock.module('server-only', { defaultExport: {}, namedExports: {} });

const root = mkdtempSync(path.join(tmpdir(), 'castcut-clip-sound-'));
process.env.PROMPT_DATA_DIR = path.join(root, 'data');
after(() => rmSync(root, { recursive: true, force: true }));

const bytes = Buffer.from('a made-up clip');
let reads = 0;
let atOnce = 0;
let mostAtOnce = 0;
mock.module('../video/shot-fetch', {
  namedExports: {
    fetchFilmShotBytes: async ({ url }: { url: string }) => {
      reads += 1;
      atOnce += 1;
      mostAtOnce = Math.max(mostAtOnce, atOnce);
      try {
        await new Promise(resolve => setTimeout(resolve, 20));
        const { ComfyFileRefused } = await import('../comfyui/file-read-server');
        if (url.includes('adult')) throw new ComfyFileRefused('adult');
        if (url.includes('owner')) throw new ComfyFileRefused('owner');
        if (url.includes('partway')) throw new Error('socket hang up');
        return { buffer: bytes, contentType: 'video/mp4' };
      } finally {
        atOnce -= 1;
      }
    },
  },
});

/** A stand-in ffmpeg: a shell script. */
function fakeFfmpeg(name: string, body: string): string {
  const file = path.join(root, name);
  writeFileSync(file, `#!/bin/sh\n${body}\n`);
  chmodSync(file, 0o755);
  return file;
}
const withSound = fakeFfmpeg(
  'with-sound',
  'echo "  Duration: 00:00:02.00, start: 0.000000, bitrate: 1 kb/s" >&2; exit 0'
);
const noSound = fakeFfmpeg(
  'no-sound',
  `echo "Stream map '0:a:0' matches no streams." >&2; exit 1`
);
const slow = fakeFfmpeg('slow', 'exec sleep 5');

describe('clip-sound reads', { skip: process.platform === 'win32' && 'stand-in ffmpeg is a shell script' }, () => {
  it('refused (adult, owner) or failed partway: unknown, not "no sound"', async () => {
    const { readClipSoundTracks } = await import('./clip-sound-server');
    const sound = await readClipSoundTracks(
      [
        { key: 'adult', url: '/api/comfyui/view?filename=adult.mp4' },
        { key: 'owner', url: '/api/comfyui/view?filename=owner.mp4' },
        { key: 'partway', url: '/api/comfyui/view?filename=partway.mp4' },
        { key: 'fine', url: '/api/comfyui/view?filename=fine.mp4' },
      ],
      {},
      { ffmpeg: withSound }
    );
    assert.deepEqual(sound, { adult: null, owner: null, partway: null, fine: true });
  });

  it('a probe past its limit: unknown; one that finds no sound track at once: false', async () => {
    const { readClipSoundTracks } = await import('./clip-sound-server');
    const started = Date.now();
    const late = await readClipSoundTracks(
      [{ key: 'a', url: '/api/comfyui/view?filename=a.mp4' }],
      {},
      { ffmpeg: slow, probeMs: 300 }
    );
    assert.deepEqual(late, { a: null });
    assert.ok(Date.now() - started < 3000, 'the slow probe was stopped at its limit');
    const none = await readClipSoundTracks(
      [{ key: 'b', url: '/api/comfyui/view?filename=b.mp4' }],
      {},
      { ffmpeg: noSound, probeMs: 5000 }
    );
    assert.deepEqual(none, { b: false });
  });

  it('three reads at a time across every request; the rest wait', async () => {
    const { readClipSoundTracks, CLIP_SOUND_CONCURRENCY } = await import('./clip-sound-server');
    reads = 0;
    mostAtOnce = 0;
    const many = (prefix: string) =>
      Array.from({ length: 5 }, (_, i) => ({
        key: `${prefix}${i}`,
        url: `/api/comfyui/view?filename=${prefix}${i}.mp4`,
      }));
    const [one, two] = await Promise.all([
      readClipSoundTracks(many('x'), {}, { ffmpeg: withSound }),
      readClipSoundTracks(many('y'), {}, { ffmpeg: withSound }),
    ]);
    assert.equal(reads, 10);
    assert.equal(CLIP_SOUND_CONCURRENCY, 3);
    assert.ok(mostAtOnce <= 3, `at most 3 at once (saw ${mostAtOnce})`);
    assert.ok(Object.values({ ...one, ...two }).every(value => value === true));
  });
});

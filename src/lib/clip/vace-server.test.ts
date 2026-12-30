/** Issue #756: a tracking copy whose ffmpeg stopped fails the job, not just the tracking. */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, afterEach, beforeEach, describe, it, mock } from 'node:test';
import {
  ENCODE_LIMITS,
  ENCODE_STUCK_MESSAGE,
  EncodeEndedError,
} from '../server/encode-run-server';
import { CLIP_TRACK_MODEL } from './vace';
import type { ChunkedClipInput, ChunkedRerender, ChunkedRerenderContext } from './realism-server';

mock.module('server-only', { defaultExport: {}, namedExports: {} });
mock.module('../comfyui/comfy-input-upload-server', {
  namedExports: { uploadComfyInputContent: async () => ({ name: 'mask.png' }) },
});

const work = fs.mkdtempSync(path.join(os.tmpdir(), 'castcut-vace-track-'));
const ffmpeg = path.join(work, 'ffmpeg');
const ready = path.join(work, 'ready');
// Ignores a normal stop and reports nothing, as a hung ffmpeg; or fails at once.
fs.writeFileSync(
  ffmpeg,
  `#!${process.execPath}
if (process.env.FAKE_FFMPEG_FAILS) process.exit(1);
process.on('SIGTERM', () => {});
require('node:fs').writeFileSync(${JSON.stringify(ready)}, 'x');
setInterval(() => {}, 1000);
`,
  { mode: 0o755 }
);
// Only what comes before the chunks: the mask followed through the clip.
mock.module('./realism-server', {
  namedExports: {
    rerenderClipInChunks: async (input: ChunkedClipInput, how: ChunkedRerender) =>
      JSON.stringify(
        await how.prepare!({
          baseUrl: 'http://comfy.test',
          source: path.join(work, 'clip.bin'),
          ffmpeg,
          dir: work,
          size: { width: 64, height: 64 },
          fps: 24,
          signal: input.job?.signal,
          clipSource: { sources: undefined as never },
          cut: async () => undefined,
        } satisfies ChunkedRerenderContext)
      ),
  },
});

const usual = { ...ENCODE_LIMITS };
let fetchMock: { mock: { restore(): void } };
let logMock: { mock: { restore(): void } };
beforeEach(() => {
  Object.assign(ENCODE_LIMITS, { quietMs: 60_000, killAfterMs: 50, checkMs: 20 });
  fetchMock = mock.method(globalThis, 'fetch', async () => Response.json([CLIP_TRACK_MODEL]));
  logMock = mock.method(console, 'error', () => undefined);
});
afterEach(() => {
  Object.assign(ENCODE_LIMITS, usual);
  fetchMock.mock.restore();
  logMock.mock.restore();
  delete process.env.FAKE_FFMPEG_FAILS;
  fs.rmSync(ready, { force: true });
});
after(() => fs.rmSync(work, { recursive: true, force: true }));

const remove = async (signal = new AbortController().signal) => {
  const { removeFromClip } = await import('./vace-server');
  return removeFromClip({
    clipUrl: '/clip.mp4',
    mask: new Uint8Array(1),
    job: { signal, progress: () => undefined },
  });
};

describe('the clip copy made for tracking', () => {
  it('stuck: the job fails and says why, not the untracked mask', async () => {
    ENCODE_LIMITS.quietMs = 300;
    await assert.rejects(remove(), { message: ENCODE_STUCK_MESSAGE });
  });

  it('cancelled: the job ends', async () => {
    const cancel = new AbortController();
    const made = remove(cancel.signal);
    while (!fs.existsSync(ready)) await new Promise(resolve => setTimeout(resolve, 5));
    cancel.abort();
    await assert.rejects(made, EncodeEndedError);
  });

  it('failed: the painted mask is used on every frame, as before', async () => {
    process.env.FAKE_FFMPEG_FAILS = '1';
    assert.equal((JSON.parse(await remove()) as { mask: string }).mask, 'mask.png');
  });
});

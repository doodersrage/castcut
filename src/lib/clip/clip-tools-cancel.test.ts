/**
 * Issue #756: Cancel on Lip-sync, Dance to music and Copy moves ends their ffmpeg, and one that is
 * stuck fails the job with the reason. A stand-in ffmpeg plays the hung one; no real encode runs.
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, afterEach, before, beforeEach, describe, it, mock } from 'node:test';
import sharp from 'sharp';
import { ENCODE_LIMITS, ENCODE_STUCK_MESSAGE } from '../server/encode-run-server';
import type { ClipJobTool } from './clip-jobs';
import {
  cancelClipJob,
  describeClipJobError,
  getClipJob,
  resetClipJobsForTest,
  startClipJob,
  type ClipJobContext,
} from './clip-jobs-server';

mock.module('server-only', { defaultExport: {}, namedExports: {} });

const work = fs.mkdtempSync(path.join(os.tmpdir(), 'castcut-clip-cancel-'));
const pids = path.join(work, 'pids');
const fake = path.join(work, 'ffmpeg');
// Hangs, ignoring a normal stop, on the run whose arguments hold FAKE_FFMPEG_HANG_IF.
fs.writeFileSync(
  fake,
  `#!${process.execPath}
if (process.argv.join(' ').includes(process.env.FAKE_FFMPEG_HANG_IF)) {
  process.on('SIGTERM', () => {});
  require('node:fs').appendFileSync(${JSON.stringify(pids)}, process.pid + '\\n');
  setInterval(() => {}, 1000);
} else process.stderr.write('Duration: 00:00:05.00, start: 0');
`,
  { mode: 0o755 }
);
process.env.FFMPEG_PATH = fake;
process.env.PROMPT_DATA_DIR = path.join(work, 'data');
process.env.TMPDIR = work; // the tools' work folders go in here
const filmWork = path.join(work, 'prompt-studio-film');

const hungPids = (): number[] =>
  fs.existsSync(pids) ? fs.readFileSync(pids, 'utf8').split('\n').filter(Boolean).map(Number) : [];
const alive = (pid: number): boolean => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};
async function until(what: string, done: () => boolean): Promise<void> {
  const from = Date.now();
  while (!done()) {
    if (Date.now() - from > 8000) throw new Error(`not within 8 s: ${what}`);
    await new Promise(resolve => setTimeout(resolve, 10));
  }
}

const usual = { ...ENCODE_LIMITS };
let log: { mock: { restore(): void } };
beforeEach(() => {
  Object.assign(ENCODE_LIMITS, { quietMs: 60_000, killAfterMs: 50, checkMs: 20 });
  log = mock.method(console, 'error', () => undefined);
});
afterEach(() => {
  Object.assign(ENCODE_LIMITS, usual);
  log.mock.restore();
  delete process.env.FAKE_FFMPEG_HANG_IF;
  for (const pid of hungPids()) if (alive(pid)) process.kill(pid, 'SIGKILL');
  fs.rmSync(pids, { force: true });
  resetClipJobsForTest();
});
after(() => fs.rmSync(work, { recursive: true, force: true }));

let stillUrl = '';
before(async () => {
  const png = await sharp({ create: { width: 64, height: 64, channels: 3, background: '#555' } })
    .png()
    .toBuffer();
  stillUrl = `data:image/png;base64,${png.toString('base64')}`;
});
const media = new Uint8Array(8);

const tools: {
  tool: ClipJobTool;
  /** The runs to hang: each one that writes a file, then the reads after it. */
  runs: string[];
  start: (job: ClipJobContext) => Promise<string | { url: string }>;
}[] = [
  {
    tool: 'lip-sync',
    runs: [
      'voice.bin',
      'voice.wav -f null',
      'voice-2.bin',
      'voice-2.wav -f null',
      'still.bin -f null',
    ],
    start: async job =>
      (await import('../audio/lip-sync-server')).lipSyncStill({
        audio: media,
        secondAudio: media,
        stillUrl,
        prompt: 'a woman talking',
        job,
      }),
  },
  {
    tool: 'dance',
    runs: ['music.bin', 'music.wav -f null', 'still.bin -f null'],
    start: async job =>
      (await import('../audio/music-dance-server')).danceToMusic({
        music: media,
        stillUrl,
        style: 'street',
        amplitude: 'medium',
        job,
      }),
  },
  {
    tool: 'moves',
    runs: ['drive.bin', 'drive.mp4 -f null'],
    start: async job =>
      (await import('../video/motion-transfer-server')).transferMotion({
        video: media,
        stillUrl,
        look: 'a woman in a coat',
        job,
      }),
  },
];

for (const { tool, runs, start } of tools) {
  const begin = async (hangIf: string) => {
    process.env.FAKE_FFMPEG_HANG_IF = hangIf;
    const job = startClipJob(tool, start, { describeError: describeClipJobError });
    assert.ok(job);
    await until(`ffmpeg run with ${hangIf}`, () => hungPids().length > 0);
    return { id: job.id, pid: hungPids()[0]! };
  };

  describe(tool, () => {
    for (const hangIf of runs) {
      it(`Cancel ends a hung ffmpeg and keeps nothing (${hangIf})`, async () => {
        const { id, pid } = await begin(hangIf);
        cancelClipJob(id);
        await until('ffmpeg gone', () => !alive(pid));
        await until('work files gone', () => fs.readdirSync(filmWork).length === 0);
        assert.equal(getClipJob(id)?.status, 'cancelled');
      });

      it(`stuck: the job fails and says why (${hangIf})`, async () => {
        // The healthy runs before the hung one get this long too, on a busy machine as well.
        ENCODE_LIMITS.quietMs = 2_000;
        const { id, pid } = await begin(hangIf);
        await until('the job over', () => getClipJob(id)?.status !== 'running');
        const { status, error } = getClipJob(id)!;
        assert.deepEqual({ status, error }, { status: 'error', error: ENCODE_STUCK_MESSAGE });
        assert.equal(alive(pid), false);
        assert.deepEqual(fs.readdirSync(filmWork), []);
      });
    }
  });
}

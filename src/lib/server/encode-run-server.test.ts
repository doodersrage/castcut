/**
 * Issue #756: a hung ffmpeg ignores a normal stop, and reports on while nothing moves. A stand-in
 * ffmpeg plays it (its last argument says how it behaves), so no real encode runs here.
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, afterEach, beforeEach, describe, it, mock } from 'node:test';
import sharp from 'sharp';
import { describeClipJobError } from '../clip/clip-jobs-server';
import {
  captureEncode,
  ENCODE_LIMITS,
  ENCODE_STUCK_MESSAGE,
  EncodeEndedError,
  runEncode,
} from './encode-run-server';

mock.module('server-only', { defaultExport: {}, namedExports: {} });

const work = fs.mkdtempSync(path.join(os.tmpdir(), 'castcut-encode-run-'));
const calls = path.join(work, 'calls.jsonl');
const fake = path.join(work, 'ffmpeg');
fs.writeFileSync(
  fake,
  `#!${process.execPath}
const fs = require('node:fs');
const args = process.argv.slice(2);
const last = args[args.length - 1];
const hangIf = process.env.FAKE_FFMPEG_HANG_IF;
const how = hangIf && args.join(' ').includes(hangIf) ? 'hang' : last;
// What this run is told by a normal stop.
process.on('SIGTERM', () => {
  fs.appendFileSync(${JSON.stringify(calls)}, JSON.stringify({ pid: process.pid, term: true }) + '\\n');
  if (how === 'polite') { process.stderr.write('stopped early'); process.exit(0); }
});
// Written once the handler is in place: a test waits for it before it stops the run.
fs.appendFileSync(${JSON.stringify(calls)}, JSON.stringify({ pid: process.pid, args }) + '\\n');
let clock = 0;
const report = (frame, time) => {
  clock += 1;
  process.stdout.write('frame=' + frame + '\\nfps=' + clock + '\\nout_time=' + time +
    '\\ntotal_size=48\\nspeed=' + clock / 7 + 'x\\nprogress=continue\\n');
};
if (how === 'hang' || how === 'polite') setInterval(() => report(34, 1333333), 10);
else if (how === 'silent') setInterval(() => {}, 1000);
else if (how === 'slow') {
  let step = 0;
  setInterval(() => {
    report(0, (step += 1));
    if (step >= 12) process.exit(0);
  }, 100);
} else if (how === 'fail') { process.stderr.write('No such filter'); process.exitCode = 1; }
else { process.stderr.write('frame=  12 done'); process.exitCode = 0; }
`,
  { mode: 0o755 }
);
process.env.FFMPEG_PATH = fake;
process.env.PROMPT_DATA_DIR = path.join(work, 'data');

type Call = { pid: number; args?: string[]; term?: boolean };
const readCalls = (): Call[] =>
  fs.existsSync(calls)
    ? fs
        .readFileSync(calls, 'utf8')
        .split('\n')
        .filter(Boolean)
        .map(line => JSON.parse(line) as Call)
    : [];

async function started(text: string): Promise<number> {
  const from = Date.now();
  for (;;) {
    const call = readCalls().find(entry => entry.args?.join(' ').includes(text));
    if (call) return call.pid;
    if (Date.now() - from > 10_000) throw new Error(`ffmpeg was never run with ${text}`);
    await new Promise(resolve => setTimeout(resolve, 10));
  }
}

const alive = (pid: number): boolean => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};

/** Rejects within a few seconds, or the test says what never ended (not the whole suite's limit). */
function soon<T>(promise: Promise<T>): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  return Promise.race([
    promise,
    new Promise<T>((_, reject) => {
      timer = setTimeout(() => reject(new Error('still running after 8 s')), 8000);
    }),
  ]).finally(() => clearTimeout(timer));
}

const usual = { ...ENCODE_LIMITS };
let quietLog: { mock: { restore(): void } } | undefined;
beforeEach(() => {
  // A run is looked at often; only the tests about standing still shorten how long it may.
  Object.assign(ENCODE_LIMITS, { quietMs: 60_000, killAfterMs: 150, checkMs: 20 });
  quietLog = mock.method(console, 'error', () => undefined);
});
afterEach(() => {
  Object.assign(ENCODE_LIMITS, usual);
  quietLog?.mock.restore();
  delete process.env.FAKE_FFMPEG_HANG_IF;
  for (const { pid } of readCalls()) if (alive(pid)) process.kill(pid, 'SIGKILL');
  fs.rmSync(calls, { force: true });
});
after(() => fs.rmSync(work, { recursive: true, force: true }));

describe('an ffmpeg run that can be ended (#756)', () => {
  it('Cancel asks first, then kills one that ignores it, and answers once it is gone', async () => {
    const cancel = new AbortController();
    const run = runEncode(fake, ['hang'], cancel.signal);
    const pid = await started('hang');
    cancel.abort();
    await assert.rejects(soon(run), EncodeEndedError);
    assert.equal(alive(pid), false);
    assert.equal(readCalls().filter(call => call.term).length, 1, 'a normal stop came first');
  });

  it('a stopped run is never taken as finished, even when it exits 0', async () => {
    const cancel = new AbortController();
    const run = runEncode(fake, ['polite'], cancel.signal);
    await started('polite');
    cancel.abort();
    await assert.rejects(soon(run), EncodeEndedError);
  });

  it('one whose reports stand still is ended, though its fps and speed change', async () => {
    ENCODE_LIMITS.quietMs = 400;
    const run = runEncode(fake, ['hang']);
    await assert.rejects(soon(run), { message: ENCODE_STUCK_MESSAGE });
    assert.equal(alive(await started('hang')), false);
  });

  it('one that stops reporting is ended too', async () => {
    ENCODE_LIMITS.quietMs = 400;
    await assert.rejects(soon(runEncode(fake, ['silent'])), { message: ENCODE_STUCK_MESSAGE });
  });

  it('a slow one that moves is left alone for longer than the limit', async () => {
    ENCODE_LIMITS.quietMs = 700; // twelve steps, 100 ms apart
    const from = performance.now();
    assert.equal((await soon(runEncode(fake, ['slow']))).code, 0);
    assert.ok(performance.now() - from > 1000);
    assert.equal(readCalls().filter(call => call.term).length, 0);
  });

  it('leaves no timer or listener behind, and stops nothing that has exited', async () => {
    const cancel = new AbortController();
    const add = mock.method(cancel.signal, 'addEventListener');
    const remove = mock.method(cancel.signal, 'removeEventListener');
    const timers = () => process.getActiveResourcesInfo().filter(name => name === 'Timeout').length;
    const before = timers();
    assert.deepEqual(await runEncode(fake, ['done'], cancel.signal), {
      code: 0,
      stderr: 'frame=  12 done',
    });
    assert.equal(timers(), before);
    assert.equal(add.mock.callCount(), 1);
    assert.equal(remove.mock.calls[0]?.arguments[1], add.mock.calls[0]?.arguments[1]);
    cancel.abort();
    assert.equal(readCalls().filter(call => call.term).length, 0);
  });

  it('a run that fails, or can’t start, says so as before', async () => {
    await assert.rejects(captureEncode(fake, ['fail']), { message: 'No such filter' });
    await assert.rejects(runEncode(path.join(work, 'none'), ['done']), { code: 'ENOENT' });
    await assert.rejects(runEncode(fake, ['done'], AbortSignal.abort()), EncodeEndedError);
    assert.equal(readCalls().filter(call => call.args?.includes('done')).length, 0);
  });

  it('a clip job shows the reason as it is written', () => {
    assert.deepEqual(describeClipJobError(new EncodeEndedError(ENCODE_STUCK_MESSAGE)), {
      error: ENCODE_STUCK_MESSAGE,
    });
  });
});

describe('where it is used', () => {
  it('cancelling Make a sound ends its ffmpeg', async () => {
    process.env.FAKE_FFMPEG_HANG_IF = '-c:v';
    const { makeSoundEffect } = await import('../clip/sound-effect-server');
    const cancel = new AbortController();
    const made = makeSoundEffect({
      words: 'rain',
      seconds: 1,
      job: { signal: cancel.signal, progress: () => undefined },
    });
    const pid = await started('grey.mp4');
    cancel.abort();
    await assert.rejects(soon(made));
    assert.equal(alive(pid), false);
  });

  it('a film encode that stands still fails, says why, and leaves no work files', async () => {
    process.env.FAKE_FFMPEG_HANG_IF = '-c:v';
    ENCODE_LIMITS.quietMs = 400;
    const { encodeFilmPlaylistServer } = await import('../video/server-encode');
    const png = await sharp({ create: { width: 64, height: 36, channels: 3, background: '#555' } })
      .png()
      .toBuffer();
    const url = `data:image/png;base64,${png.toString('base64')}`;
    await assert.rejects(
      soon(encodeFilmPlaylistServer([{ url, title: 'One', kind: 'still' }], { resolution: '720p' })),
      { message: ENCODE_STUCK_MESSAGE }
    );
    assert.equal(alive(await started('libx264')), false);
    assert.deepEqual(fs.readdirSync(path.join(work, 'data', 'film-work')), []);
  });

  // Each of these reads goes on without an answer when it fails; ended as stuck, it must not.
  for (const [what, hangIf] of [
    ['clip sound', '-map 0:a:0 -f null'],
    ['shot colour', '.stats.png'],
    ['speech span', 'silencedetect'],
  ] as const) {
    it(`a film whose ${what} read stands still fails instead of going on without it`, async () => {
      process.env.FAKE_FFMPEG_HANG_IF = hangIf;
      ENCODE_LIMITS.quietMs = 400;
      const { encodeFilmPlaylistServer } = await import('../video/server-encode');
      const url = `data:video/mp4;base64,${Buffer.from('not really a clip').toString('base64')}`;
      const shot = { url, title: 'One', kind: 'clip' as const, holdSec: 2, spoken: 'Hello there.' };
      await assert.rejects(
        soon(
          encodeFilmPlaylistServer([shot], {
            resolution: '720p',
            matchShots: true,
            subtitleTrack: true,
          })
        ),
        { message: ENCODE_STUCK_MESSAGE }
      );
      assert.equal(alive(await started(hangIf)), false);
    });
  }
});

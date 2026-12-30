import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, afterEach, before, describe, it, mock } from 'node:test';
import { detachedFromPage, stopsWithPage } from './request-abort-server';

mock.module('server-only', { defaultExport: {}, namedExports: {} });

type ExportRoute = typeof import('@/app/api/film/export/route');
let exportGet: ExportRoute['GET'];
let exportPost: ExportRoute['POST'];
let loudnessPost: (typeof import('@/app/api/film/loudness/route'))['POST'];
let measureFilmLoudness: (typeof import('@/lib/film/loudness-server'))['measureFilmLoudness'];
let sceneLineSound: (typeof import('@/lib/audio/scene-line-sound'))['sceneLineSound'];

before(async () => {
  ({ GET: exportGet, POST: exportPost } = await import('@/app/api/film/export/route'));
  ({ POST: loudnessPost } = await import('@/app/api/film/loudness/route'));
  ({ measureFilmLoudness } = await import('@/lib/film/loudness-server'));
  ({ sceneLineSound } = await import('@/lib/audio/scene-line-sound'));
  // The clip sent with the request gets its picture check first: a stand-in reads it as clean.
  const { setUntracedCheckDepsForTests } = await import('@/lib/adult/untraced-file-check-server');
  const { setPictureCheckReadyForTests } = await import('@/lib/adult/picture-check-ready-server');
  setPictureCheckReadyForTests(true);
  setUntracedCheckDepsForTests({ classify: async () => ({ flag: 'clean', score: 0 }) });
});

/**
 * Issue #142, part 3: an ffmpeg run a route makes while its page waits stops when the page goes
 * away — the child is killed and its temp files removed, the answer an empty 499 — while a finished
 * run keeps what it made and a server job (`detachedFromPage`) runs on untouched.
 *
 * A stand-in ffmpeg (FFMPEG_PATH) logs each call (pid, args) and answers like ffmpeg; a call whose
 * args hold FAKE_FFMPEG_HOLD_IF waits FAKE_FFMPEG_HOLD_MS first (a long encode). Before the fix the
 * routes waited out the whole hold for a page that had gone, and left their temp files until then.
 */

// Far longer than any wait below: a child that stops inside a wait stopped because of the abort.
const HOLD_MS = 60_000;
const ANSWER_WAIT_MS = 10_000;

const work = fs.mkdtempSync(path.join(os.tmpdir(), 'castcut-page-child-'));
const calls = path.join(work, 'calls.jsonl');
const fake = path.join(work, 'ffmpeg');
const STDERR = `  Duration: 00:00:02.00, start: 0.000000, bitrate: 128 kb/s
  Stream #0:0: Audio: aac, 48000 Hz, stereo
[Parsed_ebur128_0 @ 0x1] Summary:

  Integrated loudness:
    I:         -21.7 LUFS
    Threshold: -31.7 LUFS

  Loudness range:
    LRA:         0.0 LU
    Threshold:   0.0 LUFS
    LRA low:     0.0 LUFS
    LRA high:    0.0 LUFS

  True peak:
    Peak:      -14.5 dBFS
`;
fs.writeFileSync(
  fake,
  `#!${process.execPath}
const fs = require('node:fs');
const args = process.argv.slice(2);
fs.appendFileSync(${JSON.stringify(calls)}, JSON.stringify({ pid: process.pid, args }) + '\\n');
const finish = () => {
  const out = args[args.length - 1];
  if (out && out !== '-' && /\\.(mp4|png|m4a)$/.test(out)) fs.writeFileSync(out, 'made');
  process.stderr.write(${JSON.stringify(STDERR)});
  process.exit(0);
};
const holdIf = process.env.FAKE_FFMPEG_HOLD_IF || '';
if (holdIf && args.join(' ').includes(holdIf)) {
  setTimeout(finish, Number(process.env.FAKE_FFMPEG_HOLD_MS || ${HOLD_MS}));
} else finish();
`,
  { mode: 0o755 }
);
process.env.FFMPEG_PATH = fake;
// The adult register film/export reads: a throwaway data folder, never the checkout's.
process.env.PROMPT_DATA_DIR = path.join(work, 'data');

const SOUND = `data:audio/mpeg;base64,${Buffer.from('not really sound').toString('base64')}`;
const CLIP = `data:video/mp4;base64,${Buffer.from('not really a clip').toString('base64')}`;

type Call = { pid: number; args: string[] };

function readCalls(): Call[] {
  if (!fs.existsSync(calls)) return [];
  return fs
    .readFileSync(calls, 'utf8')
    .split('\n')
    .filter(Boolean)
    .map(line => JSON.parse(line) as Call);
}

async function callWith(text: string, ms = 5000): Promise<Call> {
  const start = Date.now();
  for (;;) {
    const call = readCalls().find(entry => entry.args.join(' ').includes(text));
    if (call) return call;
    if (Date.now() - start > ms) throw new Error(`ffmpeg was never run with ${text}`);
    await new Promise(resolve => setTimeout(resolve, 20));
  }
}

function alive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

function within<T>(promise: Promise<T>, ms: number, what: string): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  return Promise.race([
    promise,
    new Promise<T>((_, reject) => {
      timer = setTimeout(() => reject(new Error(`${what} took over ${ms} ms`)), ms);
    }),
  ]).finally(() => clearTimeout(timer));
}

function post(url: string, body: unknown, signal?: AbortSignal): Request {
  return new Request(url, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
    signal,
  });
}

afterEach(() => {
  delete process.env.FAKE_FFMPEG_HOLD_IF;
  delete process.env.FAKE_FFMPEG_HOLD_MS;
  // A child a failing test left holding.
  for (const call of readCalls()) if (alive(call.pid)) process.kill(call.pid, 'SIGKILL');
  fs.rmSync(calls, { force: true });
});

after(() => fs.rmSync(work, { recursive: true, force: true }));

describe('ffmpeg runs stop when the page goes away (issue #142)', () => {
  it('a film loudness read: the child is killed, its temp file removed, the answer an empty 499', async () => {
    process.env.FAKE_FFMPEG_HOLD_IF = 'ebur128';
    const page = new AbortController();
    const answer = loudnessPost(
      post('http://castcut.test/api/film/loudness', { url: SOUND }, page.signal)
    );
    const call = await callWith('ebur128');
    const temp = call.args[call.args.indexOf('-i') + 1]!;
    assert.ok(fs.existsSync(temp), 'the film is written to a temp file for ffmpeg');
    assert.ok(alive(call.pid));

    page.abort();
    const response = await within(answer, ANSWER_WAIT_MS, 'the answer after the page went');
    assert.equal(response.status, 499);
    assert.equal(await response.text(), '');
    assert.equal(alive(call.pid), false, 'the ffmpeg child is killed');
    assert.equal(fs.existsSync(temp), false, 'its temp file is removed');
  });

  it('an editor package: the encode is killed and the whole package folder removed', async () => {
    process.env.FAKE_FFMPEG_HOLD_IF = 'libx264';
    const page = new AbortController();
    const answer = exportPost(
      post(
        'http://castcut.test/api/film/export',
        { recipe: { version: 1, shots: [{ kind: 'clip', url: CLIP, title: 'One' }] }, name: 'A' },
        page.signal
      )
    );
    const call = await callWith('libx264');
    const out = call.args[call.args.length - 1]!;
    // <package>/media/01-one.mp4
    const folder = path.dirname(path.dirname(out));
    assert.match(path.basename(folder), /^nle-/);
    assert.ok(fs.existsSync(folder));

    page.abort();
    const response = await within(answer, ANSWER_WAIT_MS, 'the answer after the page went');
    assert.equal(response.status, 499);
    assert.equal(await response.text(), '');
    assert.equal(alive(call.pid), false, 'the encode is killed');
    assert.equal(fs.existsSync(folder), false, 'the package folder is removed');
  });

  it('a narration line said in a scene (film/narration): its shaping is killed, its folder removed', async () => {
    process.env.FAKE_FFMPEG_HOLD_IF = 'aecho';
    const page = new AbortController();
    const route = stopsWithPage(async (_request: Request) => {
      await sceneLineSound(new Uint8Array(Buffer.from('not really a wav')));
      return new Response('{}');
    });
    const answer = route(post('http://castcut.test/api/film/narration', {}, page.signal));
    const call = await callWith('aecho');
    const folder = path.dirname(call.args[call.args.indexOf('-i') + 1]!);
    assert.match(path.basename(folder), /^line-/);
    assert.ok(fs.existsSync(folder));

    page.abort();
    const response = await within(answer, ANSWER_WAIT_MS, 'the answer after the page went');
    assert.equal(response.status, 499);
    assert.equal(alive(call.pid), false, 'the shaping ffmpeg is killed');
    assert.equal(fs.existsSync(folder), false, 'its folder is removed');
  });

  it('a finished run keeps its output: the package is made, downloadable, and left in place', async () => {
    const response = await exportPost(
      post('http://castcut.test/api/film/export', {
        recipe: { version: 1, shots: [{ kind: 'clip', url: CLIP, title: 'One' }] },
        name: 'A',
      })
    );
    assert.equal(response.status, 200);
    const { url } = (await response.json()) as { url: string };
    const encode = readCalls().find(entry => entry.args.join(' ').includes('libx264'))!;
    const folder = path.dirname(path.dirname(encode.args[encode.args.length - 1]!));
    assert.ok(fs.existsSync(folder), 'the package folder stays for its download');
    const zip = await exportGet(new Request(`http://castcut.test${url}`));
    assert.equal(zip.status, 200);
    assert.ok((await zip.arrayBuffer()).byteLength > 0);
  });

  it('a server job started from a page request (detachedFromPage) runs on after the page goes', async () => {
    process.env.FAKE_FFMPEG_HOLD_IF = 'ebur128';
    process.env.FAKE_FFMPEG_HOLD_MS = '1500';
    const page = new AbortController();
    let job: ReturnType<typeof measureFilmLoudness> | undefined;
    const route = stopsWithPage(async (_request: Request) => {
      job = detachedFromPage(() => measureFilmLoudness({ url: SOUND }));
      await callWith('ebur128');
      return new Response('{}');
    });
    const answer = route(post('http://castcut.test/api/job', {}, page.signal));
    const call = await callWith('ebur128');
    page.abort();
    await answer;
    // Well past the moment the page went: the job's child is still running...
    await new Promise(resolve => setTimeout(resolve, 300));
    assert.equal(alive(call.pid), true, 'the job’s ffmpeg is not killed with the page');
    // ...and finishes with its answer.
    const result = await within(job!, ANSWER_WAIT_MS, 'the job');
    assert.equal(result.ok, true);
    assert.equal(result.ok && result.loudness.integratedLufs, -21.7);
  });

  it('a run inside the page request (no job) is the one that stops', async () => {
    // The control for the test above: the same work, not detached, is killed with the page.
    process.env.FAKE_FFMPEG_HOLD_IF = 'ebur128';
    const page = new AbortController();
    const route = stopsWithPage(async (_request: Request) => {
      const result = await measureFilmLoudness({ url: SOUND });
      return Response.json(result);
    });
    const answer = route(post('http://castcut.test/api/inline', {}, page.signal));
    const call = await callWith('ebur128');
    page.abort();
    const response = await within(answer, ANSWER_WAIT_MS, 'the answer after the page went');
    assert.equal(response.status, 499);
    assert.equal(alive(call.pid), false);
  });
});

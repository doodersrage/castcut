/**
 * A join on a frame neither repeats nor skips time (2026-12-05): where a clip was made from a
 * frame of the clip before — a continuous take, a Cut bridge (its start and its end), a Continue,
 * Make longer's parts — the film plays the clip before up to that frame and the next clip from the
 * frame after it, the picture and the sound together.
 *
 * Every frame is its own grey: the clip before's frame n is 30 + 2n, and a clip made from its
 * frame 42 goes on from there (its frame k is 30 + 2(42 + k)), so the film's greys must climb by
 * one step a frame across each join (each film frame is matched to the nearest of a reference
 * clip's greys, decoded the same way: the film's colour conversion moves them). Each clip after a join talks (a tone) with a click at its
 * frame 12: the click must sound when that frame shows.
 */
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { after, describe, it, mock } from 'node:test';
import type { SavedScene } from '../day/scenes';
import type { KeyedShot } from '../film/cut-plan';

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

const root = mkdtempSync(path.join(tmpdir(), 'castcut-join-frame-'));
after(() => rmSync(root, { recursive: true, force: true }));

const run = (args: string[]) =>
  execFileSync('ffmpeg', ['-hide_banner', '-v', 'error', '-y', ...args], { stdio: 'pipe' });

/** The frame the next clips are made from. (42 + 1)/24 s rounds up to the millisecond. */
const JOIN = 42;

/**
 * A 24 fps clip whose frame k is grey `from + 2k`, `frames` long, talking (a quiet tone) with a
 * click at frame 12 when `click`. Lossless, so the greys read back as written.
 */
function greyClip(name: string, from: number, frames: number, click: boolean): string {
  const file = path.join(root, `${name}.mp4`);
  const sec = frames / 24;
  const sound = `aevalsrc='0.08*sin(2*PI*220*t)${click ? '+0.9*sin(2*PI*1000*t)*between(t,0.5,0.505)' : ''}':s=48000:c=stereo:d=${sec}`;
  run([
    '-f', 'lavfi', '-i', `nullsrc=size=320x180:rate=24:duration=${sec},geq=lum='${from}+2*N':cb=128:cr=128`,
    '-f', 'lavfi', '-i', sound,
    '-c:v', 'libx264', '-preset', 'ultrafast', '-qp', '0', '-pix_fmt', 'yuv420p',
    '-c:a', 'aac', '-b:a', '192k', '-shortest', file,
  ]);
  return file;
}

const dataUrl = (file: string) => `data:video/mp4;base64,${readFileSync(file).toString('base64')}`;

/** Each frame's grey and time, and when each click sounds. */
function read(file: string) {
  const greys = [
    ...execFileSync('ffmpeg', [
      '-v', 'error', '-i', file, '-fps_mode', 'passthrough', '-vf', 'scale=1:1,format=gray', '-f', 'rawvideo', '-',
    ]),
  ];
  const times = execFileSync(
    'ffprobe',
    ['-v', 'error', '-select_streams', 'v:0', '-show_entries', 'frame=pts_time', '-of', 'csv=p=0', file],
    { encoding: 'utf8' }
  )
    .trim()
    .split('\n')
    .map(Number);
  const pcm = execFileSync(
    'ffmpeg',
    ['-v', 'error', '-i', file, '-vn', '-ac', '1', '-ar', '48000', '-f', 'f32le', '-'],
    { maxBuffer: 64 * 1024 * 1024 }
  );
  const samples = new Float32Array(pcm.buffer.slice(pcm.byteOffset, pcm.byteOffset + pcm.length));
  const clicks: number[] = [];
  for (let k = 0; k < samples.length; k += 1) {
    if (Math.abs(samples[k]!) > 0.5 && (clicks.length === 0 || k / 48_000 - clicks.at(-1)! > 0.1)) {
      clicks.push(k / 48_000);
    }
  }
  return { greys, times, clicks };
}

/**
 * What is wrong with a film's joins: frames that repeat (the grey stands) or skip (it jumps 4 or
 * more), and clicks that don't sound with their frame. `clickGreys`: each talking clip's frame 12.
 */
function joinFaults(file: string, clickSource: number[], reference: number[]): string[] {
  const { greys, times, clicks } = read(file);
  // Which step each film frame is: the nearest of the reference's greys (step i is 30 + 2i).
  const stepOf = (grey: number) =>
    reference.reduce(
      (best, value, index) => (Math.abs(value - grey) < Math.abs(reference[best]! - grey) ? index : best),
      0
    );
  const steps = greys.map(stepOf);
  const faults: string[] = [];
  for (let n = 1; n < steps.length; n += 1) {
    const moved = steps[n]! - steps[n - 1]!;
    if (moved !== 1) {
      faults.push(`frame ${n}: step ${steps[n - 1]} → ${steps[n]} (${moved < 1 ? 'repeats' : 'skips'})`);
    }
  }
  for (const source of clickSource) {
    const at = steps.indexOf((source - 30) / 2);
    const click = at < 0 ? undefined : clicks.find(time => Math.abs(time - times[at]!) < 0.1);
    if (at < 0 || click === undefined) faults.push(`no frame or click for step ${(source - 30) / 2}`);
    else if (Math.abs(click - times[at]!) > 0.006) {
      faults.push(
        `step ${(source - 30) / 2} shows at ${times[at]!.toFixed(4)} s, its click at ${click.toFixed(4)} s`
      );
    }
  }
  return faults;
}

const scene = (id: string, url: string, extra: Partial<SavedScene> = {}): SavedScene =>
  ({
    id,
    castId: 'cast',
    name: id,
    slot: {},
    takes: [{ id: `${id}-take`, imageUrl: '/still.png', clipUrl: url, at: 1 }],
    keptTakeId: `${id}-take`,
    createdAt: Number(id.replace(/\D/g, '')) || 1,
    updatedAt: 1,
    ...extra,
  }) as SavedScene;

describe('a join on a frame', { skip: !hasFfmpeg && 'no ffmpeg' }, () => {
  it('neither repeats nor skips time, picture and sound, on every path', async () => {
    const { encodeFilmPlaylistServer } = await import('./server-encode');
    const { sceneCutShots } = await import('../day/scenes');
    const { applyCutShotEdits } = await import('../film/cut-plan');
    const { cutExtraShots } = await import('../film/cut-room');
    const before = greyClip('before', 30, 48, false);
    // Made from `before`'s frame 42: frame k is 30 + 2(42 + k).
    const after = greyClip('after', 30 + 2 * JOIN, 30, true);
    // A bridge from it, 24 frames, made to end on `next`'s first frame.
    const bridge = greyClip('bridge', 30 + 2 * JOIN, 24, true);
    const next = greyClip('next', 30 + 2 * (JOIN + 23), 30, true);
    // The greys of steps 0–95 as the film's frames decode.
    const reference = read(greyClip('reference', 30, 96, false)).greys;
    const urls = { before: dataUrl(before), after: dataUrl(after), bridge: dataUrl(bridge), next: dataUrl(next) };
    const film = async (name: string, shots: KeyedShot[]) => {
      const result = await encodeFilmPlaylistServer(shots, { resolution: '720p', crossfadeSec: 0 });
      const file = path.join(root, `${name}.mp4`);
      writeFileSync(file, result.buffer);
      return file;
    };
    const failures: string[] = [];
    const check = (name: string, file: string, clickGreys: number[]) =>
      failures.push(...joinFaults(file, clickGreys, reference).map(fault => `${name}: ${fault}`));

    // A continuous take, its chain saved with the frame's index.
    const a = scene('s1', urls.before);
    const take = { id: 's2-take', imageUrl: '/f.png', clipUrl: urls.after, at: 1 };
    const chained = scene('s2', urls.after, {
      continuousTake: true,
      takes: [{ ...take, chainFrom: { sceneId: 's1', clipUrl: urls.before, atSec: JOIN / 24, frame: JOIN, fps: 24 } }],
    });
    check('a continuous take', await film('chain', sceneCutShots([a, chained], 'cast')), [30 + 2 * (JOIN + 12)]);

    // A Continue: the new scene's take starts on the frame.
    const continued = scene('s3', urls.after, {
      takes: [{ id: 'continue-1', imageUrl: '/f.png', clipUrl: urls.after, at: 1 }],
      keptTakeId: 'continue-1',
      continuesFrom: { sceneId: 's1', takeId: 's1-take', clipUrl: urls.before, frame: JOIN, fps: 24, startTakeId: 'continue-1' },
    });
    check('a Continue', await film('continue', sceneCutShots([a, continued], 'cast')), [30 + 2 * (JOIN + 12)]);

    // A bridge between two shots in Cut: its start (from `before`'s frame 42) and its end (into
    // `next`'s first frame).
    const [bridged] = cutExtraShots(
      [{ key: 'x:bridge', kind: 'bridge', from: 'a', to: 'b', status: 'ready', url: urls.bridge, fromFrame: JOIN, fromFps: 24 }],
      [],
      () => ''
    );
    const cut = applyCutShotEdits(
      [
        { key: 'a', title: 'Before', url: urls.before, kind: 'clip' },
        bridged!,
        { key: 'b', title: 'Next', url: urls.next, kind: 'clip' },
      ],
      { order: ['a', 'x:bridge', 'b'] }
    );
    check('a bridge', await film('bridge', cut), [30 + 2 * (JOIN + 12), 30 + 2 * (JOIN + 23 + 12)]);

    // Make longer: a part made from the part before's frame 42, stitched as extend-server does.
    const { normalizePiece } = await import('../clip/clip-pieces-server');
    const { extendStitchFilter, WAN_EXTEND_BLEND_FRAMES } = await import('../clip/extend');
    const size = { width: 320, height: 180 };
    const p0 = path.join(root, 'piece0.mp4');
    const p1 = path.join(root, 'piece1.mp4');
    const piece0 = await normalizePiece('ffmpeg', before, p0, size, 0, undefined, JOIN + 1);
    const piece1 = await normalizePiece('ffmpeg', after, p1, size, 1);
    const longer = path.join(root, 'longer.mp4');
    run([
      '-i', p0, '-i', p1,
      '-filter_complex', extendStitchFilter([piece0.frames, piece1.frames], [WAN_EXTEND_BLEND_FRAMES]),
      '-map', '[v1]', '-map', '[a1]', '-c:v', 'libx264', '-qp', '0', '-c:a', 'aac', longer,
    ]);
    check('Make longer', longer, [30 + 2 * (JOIN + 12)]);

    assert.deepEqual(failures, []);
  });

  it('joins a continuous take saved before the index as it always did (its frame twice)', async () => {
    const { encodeFilmPlaylistServer } = await import('./server-encode');
    const { sceneCutShots } = await import('../day/scenes');
    const before = dataUrl(path.join(root, 'before.mp4'));
    const after = dataUrl(path.join(root, 'after.mp4'));
    const old = scene('s2', after, {
      continuousTake: true,
      takes: [{ id: 's2-take', imageUrl: '/f.png', clipUrl: after, at: 1, chainFrom: { sceneId: 's1', clipUrl: before, atSec: Math.round((JOIN / 24) * 1000) / 1000 } }],
    });
    const result = await encodeFilmPlaylistServer(sceneCutShots([scene('s1', before), old], 'cast'), {
      resolution: '720p',
      crossfadeSec: 0,
    });
    const file = path.join(root, 'old-chain.mp4');
    writeFileSync(file, result.buffer);
    const { greys } = read(file);
    // Frames 0–42 of the clip before, then the next clip from its first frame (42's copy).
    const step = (greys[40]! - greys[0]!) / 40;
    assert.ok(Math.abs(greys[JOIN]! - greys[JOIN - 1]! - step) < step * 0.45, 'frame 42 is the clip before’s');
    assert.ok(Math.abs(greys[JOIN + 1]! - greys[JOIN]!) < step * 0.45, `frame ${JOIN + 1}: ${greys[JOIN + 1]}`);
  });
});

/**
 * A long film's joins hold no frame (the v4.7.0 review, 2026-12-05): every moving still came out
 * a frame short (zoompan's frames carry no duration; the fps filter after it dropped the last), so
 * a piece of 25 stills ended a second before its sound and the join held its last frame for that
 * second. Rendered with ffmpeg, from nothing and again from the piece cache: the picture is as
 * long as the sound, frame for frame, and nothing stands still.
 */
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { after, before, describe, it, mock } from 'node:test';
import { FILM_FPS } from './film-fps';
import { filmPieceCacheStats } from './film-piece-cache';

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

const root = mkdtempSync(path.join(tmpdir(), 'castcut-piece-joins-'));
after(() => rmSync(root, { recursive: true, force: true }));

const run = (args: string[]) =>
  execFileSync('ffmpeg', ['-hide_banner', '-v', 'error', '-y', ...args], { stdio: 'pipe' });

/** A detailed test picture (so a slow zoom changes every frame), as a data URL. */
const still = (index: number): string => {
  const file = path.join(root, `still-${index}.png`);
  run([
    '-f', 'lavfi', '-i', `testsrc2=size=960x540:rate=1:duration=1,hue=h=${index * 50}`,
    '-frames:v', '1', file,
  ]);
  return `data:image/png;base64,${readFileSync(file).toString('base64')}`;
};

/** A one-second talking clip: a moving test picture and a tone. */
const clip = (index: number): string => {
  const file = path.join(root, `clip-${index}.mp4`);
  run([
    '-f', 'lavfi', '-i', `testsrc2=size=320x180:rate=24:duration=1,hue=h=${index * 40}`,
    '-f', 'lavfi', '-i', `sine=frequency=${220 + index * 55}:duration=1`,
    '-c:v', 'libx264', '-preset', 'ultrafast', '-c:a', 'aac', '-shortest', file,
  ]);
  return `data:video/mp4;base64,${readFileSync(file).toString('base64')}`;
};

/** The film's picture in frames, its sound in seconds, and every stretch of 0.2 s or more that stands still. */
function measure(bytes: Buffer, name: string) {
  const file = path.join(root, `${name}.mp4`);
  writeFileSync(file, bytes);
  const probe = (args: string[]) =>
    execFileSync('ffprobe', ['-v', 'error', ...args, file], { encoding: 'utf8' }).trim();
  const frames = Number(
    probe(['-count_frames', '-select_streams', 'v:0', '-show_entries', 'stream=nb_read_frames', '-of', 'csv=p=0'])
  );
  const soundSec = Number(
    probe(['-select_streams', 'a:0', '-show_entries', 'stream=duration', '-of', 'csv=p=0'])
  );
  // freezedetect reports on stderr.
  const stderr = spawnSync(
    'ffmpeg',
    ['-hide_banner', '-i', file, '-vf', 'freezedetect=n=0.0005:d=0.2', '-an', '-f', 'null', '-'],
    { encoding: 'utf8' }
  ).stderr;
  const holds = [...stderr.matchAll(/freeze_start: ([0-9.]+)/g)].map(match => Number(match[1]));
  // Where the picture cuts, by frame number (not timestamp: the picture starts a little after
  // the sound): a frame far from the one before, against the film's usual frame-to-frame change.
  const size = 32 * 18;
  const grey = execFileSync(
    'ffmpeg',
    ['-v', 'error', '-i', file, '-fps_mode', 'passthrough', '-vf', 'scale=32:18,format=gray', '-f', 'rawvideo', '-'],
    { maxBuffer: 64 * 1024 * 1024 }
  );
  const steps: number[] = [];
  for (let n = 1; n * size < grey.length; n += 1) {
    let sum = 0;
    for (let k = 0; k < size; k += 1) sum += Math.abs(grey[n * size + k]! - grey[(n - 1) * size + k]!);
    steps.push(sum / size);
  }
  const usual = [...steps].sort((x, y) => x - y)[Math.floor(steps.length / 2)]!;
  const cuts = steps.flatMap((step, k) => (step > Math.max(8, usual * 6) ? [(k + 1) / FILM_FPS] : []));
  // Where sound starts after silence (the clips' tones; the stills are silent): 5 ms windows.
  const pcm = execFileSync(
    'ffmpeg',
    ['-v', 'error', '-i', file, '-vn', '-ac', '1', '-ar', '48000', '-f', 'f32le', '-'],
    { maxBuffer: 64 * 1024 * 1024 }
  );
  const samples = new Float32Array(pcm.buffer.slice(pcm.byteOffset, pcm.byteOffset + pcm.length));
  const onsets: number[] = [];
  let quiet = 0;
  for (let at = 0; at + 240 <= samples.length; at += 240) {
    let sum = 0;
    for (let k = at; k < at + 240; k += 1) sum += samples[k]! * samples[k]!;
    const loud = Math.sqrt(sum / 240) > 0.02;
    if (loud && quiet >= 20) onsets.push(at / 48_000);
    quiet = loud ? 0 : quiet + 1;
  }
  return { frames, soundSec, holds, cuts, onsets };
}

describe('a long film’s joins', { skip: !hasFfmpeg && 'no ffmpeg' }, () => {
  const saved = { data: process.env.PROMPT_DATA_DIR, gb: process.env.CASTCUT_FILM_CACHE_GB };
  before(() => {
    process.env.PROMPT_DATA_DIR = path.join(root, 'data');
  });
  after(() => {
    for (const [key, value] of [
      ['PROMPT_DATA_DIR', saved.data],
      ['CASTCUT_FILM_CACHE_GB', saved.gb],
    ] as const) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  });

  it('hold no frame: the picture is as long as the sound, from nothing and from the cache', async () => {
    const { encodeFilmLongFormServer, wholeFrameHoldSec } = await import('./server-encode');
    const stills = Array.from({ length: 4 }, (_, i) => still(i));
    const clips = Array.from({ length: 2 }, (_, i) => clip(i));
    // 34 shots, two pieces (30 + 4), hard cuts: moving stills, with a talking clip every fifth
    // shot (the first piece: 24 stills, as the reviewed film's had 25).
    const shots = Array.from({ length: 34 }, (_, i) =>
      i % 5 === 4
        ? { url: clips[i % 2]!, title: `Shot ${i + 1}`, kind: 'clip' as const, spoken: 'Out.' }
        : { url: stills[i % 4]!, title: `Shot ${i + 1}`, kind: 'still' as const, holdSec: 1.37 }
    );
    const options = { resolution: '720p' as const, crossfadeSec: 0, stillMotion: true };
    const render = async (cacheGb: string) => {
      process.env.CASTCUT_FILM_CACHE_GB = cacheGb;
      const before = { ...filmPieceCacheStats };
      const result = await encodeFilmLongFormServer(shots, options);
      return {
        bytes: result.buffer,
        hits: filmPieceCacheStats.hits - before.hits,
      };
    };

    // The planned starts: as the encoder lays the sound (a clip holds for its sound).
    const clipSec = Number(
      execFileSync(
        'ffprobe',
        ['-v', 'error', '-select_streams', 'a:0', '-show_entries', 'stream=duration', '-of', 'csv=p=0', path.join(root, 'clip-0.mp4')],
        { encoding: 'utf8' }
      ).trim()
    );
    const planned: number[] = [];
    const plannedSec = shots.reduce((at, shot) => {
      planned.push(at);
      // A still's 1.37 s is kept as 1.4 s, and laid as its nearest whole frames (34).
      return at + wholeFrameHoldSec(shot.kind === 'clip' ? clipSec : 1.4);
    }, 0);
    const fresh = await render('0');
    const kept = await render('1');
    const cached = await render('1');
    assert.equal(kept.hits, 0);
    assert.equal(cached.hits, 2, 'the second render took both pieces from the cache');
    for (const [name, film] of [
      ['from nothing', fresh],
      ['from the cache', cached],
    ] as const) {
      const { frames, soundSec, holds, cuts, onsets } = measure(film.bytes, name.replace(/ /g, '-'));
      // The sound is laid as planned (28 stills of 34 frames, 6 clips of about a second); the
      // picture must match it to within a frame (the sound's last AAC packet rounds up).
      assert.ok(Math.abs(soundSec - plannedSec) < 0.05, `${name}: the sound runs ${soundSec} s, planned ${plannedSec}`);
      assert.ok(
        Math.abs(frames - soundSec * FILM_FPS) <= 1,
        `${name}: ${frames} frames of picture (${(frames / FILM_FPS).toFixed(3)} s) for ${soundSec} s of sound`
      );
      assert.deepEqual(holds, [], `${name}: the picture stands still at ${holds.join(', ')} s`);
      // Each shot starts where the plan puts it — the subtitles, chapters, markers, music cues
      // and an editor's export are all timed from these starts.
      const late = planned
        .slice(1)
        .filter(start => !cuts.some(cut => Math.abs(cut - start) < 0.5 / FILM_FPS));
      assert.equal(cuts.length, planned.length - 1, `${name}: cuts at ${cuts.join(', ')}`);
      // …and each clip's sound starts with its picture (within a frame: its 8 ms edge fade).
      const clipStarts = planned.filter((_, i) => shots[i]!.kind === 'clip');
      const adrift = clipStarts.filter(
        start => !onsets.some(onset => Math.abs(onset - start) < 1 / FILM_FPS)
      );
      assert.deepEqual(adrift, [], `${name}: no sound starting at ${adrift.join(', ')} s (sound starts at ${onsets.join(', ')})`);
      assert.deepEqual(late, [], `${name}: no cut at the planned ${late.join(', ')} s (cuts at ${cuts.join(', ')})`);
    }
  });
});

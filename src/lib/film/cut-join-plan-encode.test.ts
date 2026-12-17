/**
 * #477: the Cut preview lays a hard cut between two clips with sound out as the export cuts it
 * (join-crossfade.ts: 2 frames off each side). The real film build on a made-up 3-clip Cut, each
 * clip one colour with a (silent) sound track, under a steady music bed:
 * 1. An existing cut is exported as before: the same frames, its chapters and its music level
 *    points at the film times they were saved at (no migration; these numbers are main's).
 * 2. A marker and a music level point added now, at the frame the preview shows, land on that
 *    same frame in the export.
 */
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { after, describe, it, mock } from 'node:test';
import type { FilmPlaylistShot } from '../media/kind';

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

const root = mkdtempSync(path.join(tmpdir(), 'castcut-join-plan-'));
process.env.PROMPT_DATA_DIR = path.join(root, 'data');
after(() => rmSync(root, { recursive: true, force: true }));
const FPS = 24;
const run = (args: string[]) =>
  execFileSync('ffmpeg', ['-hide_banner', '-v', 'error', '-y', ...args], { stdio: 'pipe' });
const dataUrl = (file: string, mime: string) =>
  `data:${mime};base64,${readFileSync(file).toString('base64')}`;
const RED: [number, number, number] = [255, 0, 0];
const GREEN: [number, number, number] = [0, 255, 0];
const BLUE: [number, number, number] = [0, 0, 255];

/** A clip of exactly `frames` frames, one colour, with a silent sound track (it has sound). */
function clip(name: string, colour: string, frames: number): string {
  const file = path.join(root, `${name}.mp4`);
  run([
    '-f', 'lavfi', '-i', `color=c=${colour}:size=640x360:rate=${FPS}`,
    '-f', 'lavfi', '-i', 'anullsrc=r=48000:cl=stereo',
    '-frames:v', String(frames), '-t', String(frames / FPS),
    '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-c:a', 'aac', file,
  ]);
  return dataUrl(file, 'video/mp4');
}

/** The film's frames, each as the nearest of the given colours (index). */
function frameColours(file: string, colours: Array<[number, number, number]>): number[] {
  const raw = execFileSync('ffmpeg', ['-v', 'error', '-i', file, '-vf', 'scale=4:4', '-f', 'rawvideo', '-pix_fmt', 'rgb24', '-']);
  const per = 48;
  const out: number[] = [];
  for (let f = 0; (f + 1) * per <= raw.length; f++) {
    const mean = [0, 1, 2].map(c => {
      let sum = 0;
      for (let p = 0; p < 16; p++) sum += raw[f * per + p * 3 + c]!;
      return sum / 16;
    });
    let best = 0;
    let bestD = Infinity;
    colours.forEach((colour, i) => {
      const d = colour.reduce((s, v, c) => s + (v - mean[c]!) ** 2, 0);
      if (d < bestD) {
        bestD = d;
        best = i;
      }
    });
    out.push(best);
  }
  return out;
}

/** The film's sound level (RMS) between two film times. */
function rmsBetween(file: string, fromSec: number, toSec: number): number {
  const raw = execFileSync('ffmpeg', ['-v', 'error', '-i', file, '-map', '0:a:0', '-ac', '1', '-ar', '8000', '-f', 'f32le', '-']);
  const samples = new Float32Array(raw.buffer, raw.byteOffset, Math.floor(raw.byteLength / 4));
  const a = Math.floor(fromSec * 8000);
  const b = Math.min(samples.length, Math.floor(toSec * 8000));
  let sum = 0;
  for (let i = a; i < b; i++) sum += samples[i]! ** 2;
  return Math.sqrt(sum / Math.max(1, b - a));
}

function chapterStarts(file: string): number[] {
  const json = JSON.parse(
    execFileSync('ffprobe', ['-v', 'error', '-show_chapters', '-of', 'json', file], { encoding: 'utf8' })
  ) as { chapters?: Array<{ start_time: string }> };
  return (json.chapters ?? []).map(chapter => Number(chapter.start_time));
}

describe('#477: the preview cuts a sound-to-sound join as the export does', { skip: !hasFfmpeg && 'no ffmpeg' }, () => {
  it('an existing cut exports as before; a marker and a music point added now land on the frame shown', async () => {
    const { encodeFilmPlaylistServer } = await import('../video/server-encode');
    const { previewTimeline } = await import('./cut-preview');
    const { cutMarkerChapters } = await import('./cut-markers');
    const { readClipSoundTracks } = await import('./clip-sound-server');
    const bedFile = path.join(root, 'bed.wav');
    run(['-f', 'lavfi', '-i', 'sine=frequency=220:sample_rate=48000', '-t', '10', bedFile]);
    const shots: FilmPlaylistShot[] = [
      { title: 'A', url: clip('a', '0xff0000', 48), kind: 'clip' },
      { title: 'B', url: clip('b', '0x00ff00', 72), kind: 'clip' },
      { title: 'C', url: clip('c', '0x0000ff', 48), kind: 'clip' },
    ];
    // The preview's sound read (POST /api/film/clip-sound): every clip has a sound track.
    const sound = await readClipSoundTracks(
      shots.map((shot, i) => ({ key: String(i), url: shot.url })),
      {}
    );
    assert.deepEqual(sound, { 0: true, 1: true, 2: true });
    const options = (markers: unknown, musicKeys: Array<{ atSec: number; level: number }>) => ({
      resolution: '720p' as const,
      crossfadeSec: 0,
      audioBedUrl: dataUrl(bedFile, 'audio/wav'),
      clipSound: true,
      chapters: cutMarkerChapters(markers),
      sound: { musicKeys },
    });

    // 1. A cut saved before the fix: a chapter at 5.5 s and the music down to nothing from 5.5 s
    //    to 5.7 s (level points sit at least 0.1 s apart), both after the two clip–clip cuts.
    //    Exported as main exports it: 160 frames (A 46, B 68, C 46), the chapter at 5.5 s in the
    //    file, the music loud before 5.5 s and gone after 5.7 s.
    const saved = await encodeFilmPlaylistServer(
      shots,
      options(
        [{ id: 'm1', timeSec: 5.5, note: 'The end', chapter: true }],
        [
          { atSec: 5.5, level: 1 },
          { atSec: 5.7, level: 0 },
        ]
      )
    );
    const savedFile = path.join(root, 'saved.mp4');
    writeFileSync(savedFile, saved.buffer);
    const savedFrames = frameColours(savedFile, [RED, GREEN, BLUE]);
    assert.equal(savedFrames.length, 160);
    assert.deepEqual([0, 1, 2].map(c => savedFrames.indexOf(c)), [0, 46, 114]);
    assert.deepEqual(chapterStarts(savedFile), [0, 5.5]);
    assert.ok(rmsBetween(savedFile, 4.9, 5.45) > 0.05, 'the music plays before the saved point');
    assert.ok(rmsBetween(savedFile, 5.72, 6.5) < 0.005, 'and is gone after it, at the saved time');

    // 2. The preview now lays the cut out as the export did: C's first frame at 114 (4.75 s).
    //    A marker and a music point put there land on C's first frame in the export.
    const preview = previewTimeline({
      shots,
      clipSecs: [2, 3, 2],
      crossfadeSec: 0,
      titleCard: false,
      captions: false,
      voiced: [sound[0], sound[1], sound[2]],
    });
    assert.equal(Math.round(preview.totalSec * FPS), savedFrames.length, 'the preview is the export’s length');
    const shownAt = preview.items[2]!.startSec;
    assert.equal(Math.round(shownAt * FPS), 114);
    const added = await encodeFilmPlaylistServer(
      shots,
      options(
        [{ id: 'm2', timeSec: shownAt, note: 'C', chapter: true }],
        [
          { atSec: shownAt - 0.2, level: 1 },
          { atSec: shownAt, level: 0 },
        ]
      )
    );
    const addedFile = path.join(root, 'added.mp4');
    writeFileSync(addedFile, added.buffer);
    const addedFrames = frameColours(addedFile, [RED, GREEN, BLUE]);
    const chapter = chapterStarts(addedFile)[1]!;
    const chapterFrame = Math.round(chapter * FPS);
    assert.equal(addedFrames[chapterFrame], 2, 'the chapter is on C');
    assert.equal(addedFrames[chapterFrame - 1], 1, 'on C’s first frame');
    assert.ok(rmsBetween(addedFile, shownAt - 0.6, shownAt - 0.25) > 0.05);
    assert.ok(rmsBetween(addedFile, shownAt + 0.02, shownAt + 0.5) < 0.005, 'the music is down from C’s first frame');
  });
});

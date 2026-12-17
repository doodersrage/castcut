/**
 * The real film build on a made-up 3-shot Cut whose middle clip is missing (2026-12-16 report:
 * "Cut anyway" failed the export, "Leave out" shifted everything after it). With "Use the still"
 * the missing shot's planned 4 s (96 frames) are its still, the next shot starts at the plan's
 * frame, its subtitle with it, and the sound runs the film's length; without a still the slot is
 * black; left out, the film is shorter by exactly what the note says (new joins counted).
 */
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { after, describe, it, mock } from 'node:test';
import type { KeyedShot } from './cut-plan';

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

const root = mkdtempSync(path.join(tmpdir(), 'castcut-missing-export-'));
after(() => rmSync(root, { recursive: true, force: true }));
const FPS = 24;
const run = (args: string[]) =>
  execFileSync('ffmpeg', ['-hide_banner', '-v', 'error', '-y', ...args], { stdio: 'pipe' });
const dataUrl = (file: string, mime: string) =>
  `data:${mime};base64,${readFileSync(file).toString('base64')}`;
const RED: [number, number, number] = [255, 0, 0];
const GREEN: [number, number, number] = [0, 255, 0];
const BLUE: [number, number, number] = [0, 0, 255];
const BLACK: [number, number, number] = [0, 0, 0];

function clip(name: string, colour: string): string {
  const file = path.join(root, `${name}.mp4`);
  run([
    '-f', 'lavfi', '-i', `color=c=${colour}:size=640x360:rate=${FPS}`,
    '-f', 'lavfi', '-i', 'sine=frequency=440:sample_rate=48000',
    '-frames:v', '48', '-t', '2', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-c:a', 'aac', file,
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

const audioSec = (file: string) =>
  Number(
    execFileSync('ffprobe', ['-v', 'error', '-select_streams', 'a:0', '-show_entries', 'stream=duration', '-of', 'csv=p=0', file], { encoding: 'utf8' }).trim()
  );

describe('a missing clip in the film build', { skip: !hasFfmpeg && 'no ffmpeg' }, () => {
  it('Use the still: 96 frames of its still, C at the plan’s frame; no still: black; left out: shorter', async () => {
    const { encodeFilmPlaylistServer } = await import('../video/server-encode');
    const { previewTimeline } = await import('./cut-preview');
    const { withMissingShotsAsStills, missingShotNotes, leftOutLossSec, missingStillsThatFail } =
      await import('./cut-missing-export');
    const stillFile = path.join(root, 'green.png');
    run(['-f', 'lavfi', '-i', 'color=c=0x00ff00:size=640x360', '-frames:v', '1', stillFile]);
    const bedFile = path.join(root, 'bed.wav');
    run(['-f', 'lavfi', '-i', 'sine=frequency=220:sample_rate=48000', '-t', '12', bedFile]);
    const A: KeyedShot = { key: 'a', title: 'A', url: clip('a', '0xff0000'), kind: 'clip', spoken: 'Hello there.' };
    const B: KeyedShot = {
      key: 'b',
      title: 'B',
      url: 'https://example.invalid/gone.mp4',
      kind: 'clip',
      thumbUrl: dataUrl(stillFile, 'image/png'),
      spoken: 'Middle line.',
    };
    const C: KeyedShot = { key: 'c', title: 'C', url: clip('c', '0x0000ff'), kind: 'clip', spoken: 'Goodbye now.' };
    const options = {
      resolution: '720p' as const,
      crossfadeSec: 0,
      subtitles: true,
      audioBedUrl: dataUrl(bedFile, 'audio/wav'),
      clipSound: true,
    };
    // The plan: A 0–48, B its planned 4 s (96 frames), C from frame 144; 192 frames.
    const plan = previewTimeline({
      shots: [A, B, C],
      clipSecs: [2, null, 2],
      crossfadeSec: 0,
      titleCard: false,
      captions: false,
    });
    assert.deepEqual(
      plan.items.map(item => Math.round(item.startSec * FPS)),
      [0, 48, 144]
    );
    assert.equal(Math.round(plan.totalSec * FPS), 192);
    const number = (key: string) => ['a', 'b', 'c'].indexOf(key) + 1;

    // Use the still (and Cut anyway): B is its still for 96 frames.
    const swapped = withMissingShotsAsStills([A, B, C], new Set(['b']), number);
    const film = await encodeFilmPlaylistServer(swapped.shots, options);
    const filmFile = path.join(root, 'still.mp4');
    writeFileSync(filmFile, film.buffer);
    const frames = frameColours(filmFile, [RED, GREEN, BLUE]);
    assert.equal(frames.length, 192);
    assert.equal(frames.filter(c => c === 1).length, 96, 'B is its still for its planned 96 frames');
    assert.equal(frames.indexOf(2), 144, 'C starts at the plan’s frame');
    assert.match(film.subtitlesSrt ?? '', /00:00:06,000 --> [^\n]*\nGoodbye now\./);
    assert.doesNotMatch(film.subtitlesSrt ?? '', /Middle line/);
    // The sound's length within 0.25 s: on a busy machine the encode's sound can end up to
    // 0.2 s short (issue #497, main's encode); the frame counts above stay exact.
    const soundSec = audioSec(filmFile);
    assert.ok(Math.abs(soundSec - 8) <= 0.25, `the sound runs the film’s length (${soundSec} s)`);
    assert.deepEqual(missingShotNotes({ stills: swapped.stills }), [
      // B's own line ("Middle line.") was only in its clip.
      "Shot 2 had no clip file, so its still plays for its planned 4 s. Its line isn't heard.",
    ]);

    // No still: the slot is black for the same 96 frames.
    const dark = withMissingShotsAsStills(
      [A, { ...B, thumbUrl: undefined }, C],
      new Set(['b']),
      number
    );
    const darkFile = path.join(root, 'black.mp4');
    writeFileSync(darkFile, (await encodeFilmPlaylistServer(dark.shots, options)).buffer);
    const darkFrames = frameColours(darkFile, [RED, BLACK, BLUE]);
    assert.equal(darkFrames.length, 192);
    assert.equal(darkFrames.filter(c => c === 1).length, 96);
    assert.equal(darkFrames.indexOf(2), 144);
    assert.deepEqual(missingShotNotes({ black: dark.black }), [
      "Shot 2 had no clip file or still, so its planned 4 s are black. Its line isn't heard.",
    ]);

    // The clip and its still both gone (#504 review): checked first, black for its 96 frames —
    // the film is made, not failed on the still's fetch.
    const bothGone = [A, { ...B, thumbUrl: 'https://example.invalid/gone.png' }, C];
    const stillFails = await missingStillsThatFail(bothGone, new Set(['b']), async () => false);
    const gone = withMissingShotsAsStills(bothGone, new Set(['b']), number, stillFails);
    const goneFile = path.join(root, 'both-gone.mp4');
    writeFileSync(goneFile, (await encodeFilmPlaylistServer(gone.shots, options)).buffer);
    const goneFrames = frameColours(goneFile, [RED, BLACK, BLUE]);
    assert.equal(goneFrames.length, 192);
    assert.equal(goneFrames.filter(c => c === 1).length, 96);
    assert.equal(goneFrames.indexOf(2), 144);
    assert.deepEqual(missingShotNotes({ black: gone.black }), [
      "Shot 2 had no clip file or still, so its planned 4 s are black. Its line isn't heard.",
    ]);

    // Left out, as chosen: the note's loss is the export's own join plan — B's 96 frames plus
    // the 4 the new A–C hard cut loses (both clips have sound) — and the film is exactly that.
    const outFile = path.join(root, 'left-out.mp4');
    const left = await encodeFilmPlaylistServer([A, C], options);
    writeFileSync(outFile, left.buffer);
    const leftFrames = frameColours(outFile, [RED, GREEN, BLUE]);
    const lossSec = leftOutLossSec({
      shots: [A, B, C],
      leftKeys: new Set(['b']),
      missingKeys: new Set(['b']),
      facts: new Map([
        ['a', { durationSec: 2, hasAudio: true }],
        ['c', { durationSec: 2, hasAudio: true }],
      ]),
      crossfadeSec: 0,
    }).sec;
    assert.equal(Math.round(lossSec * FPS), 96 + 4);
    assert.equal(leftFrames.length, 192 - Math.round(lossSec * FPS), 'left out: the film is the note’s length shorter');
    assert.deepEqual(missingShotNotes({ leftOut: [{ number: 2, sec: 4 }], leftOutSec: lossSec }), [
      'Shot 2 was left out, as you chose: the film is 4.2 s shorter, and the shots after it start earlier.',
    ]);
  });
});

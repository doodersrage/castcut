/**
 * The film's sound runs the picture's length, on a busy machine too (#497). Made-up media: two
 * 2 s clips with sound around a still held 4 s, under a 12 s music bed — 192 frames, 8 s. The
 * music ducked under the lines (sidechaincompress) ended the moment the music did, and the music
 * (a WAV) often got there before the lines (decoded clips): run six at once, most films' sound
 * stopped 0.02–0.23 s early. Six encodes run here at once; each one's sound must be within one
 * AAC frame (1024 samples) of the picture.
 */
import assert from 'node:assert/strict';
import { execFile, execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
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

const root = mkdtempSync(path.join(tmpdir(), 'castcut-sound-length-'));
after(() => rmSync(root, { recursive: true, force: true }));
// The encode's work folder, in the throwaway folder.
process.env.PROMPT_DATA_DIR = path.join(root, 'data');
const FPS = 24;
const FRAMES = 192;
const COPIES = 6;
const AAC_FRAME_SEC = 1024 / 48000;

const run = (args: string[]) =>
  execFileSync('ffmpeg', ['-hide_banner', '-v', 'error', '-y', ...args], { stdio: 'pipe' });
const dataUrl = (file: string, mime: string) =>
  `data:${mime};base64,${readFileSync(file).toString('base64')}`;
const probe = (file: string, stream: string, entry: string, extra: string[] = []) =>
  execFileSync(
    'ffprobe',
    ['-v', 'error', ...extra, '-select_streams', stream, '-show_entries', `stream=${entry}`, '-of', 'csv=p=0', file],
    { encoding: 'utf8' }
  ).trim();

function clip(name: string, colour: string): string {
  const file = path.join(root, `${name}.mp4`);
  run([
    '-f', 'lavfi', '-i', `color=c=${colour}:size=640x360:rate=${FPS}`,
    '-f', 'lavfi', '-i', 'sine=frequency=440:sample_rate=48000',
    '-frames:v', '48', '-t', '2', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-c:a', 'aac', file,
  ]);
  return dataUrl(file, 'video/mp4');
}

describe('the music ducked under the lines', { skip: !hasFfmpeg && 'no ffmpeg' }, () => {
  // The lines arriving late (read at real speed), the music at once: the old single
  // sidechaincompress ended when the music did and came out up to 0.4 s short.
  it('runs to the end of both inputs when one arrives late', async () => {
    const { duckUnderLinesFilter } = await import('./cut-sound');
    const tone = (name: string, frequency: number) => {
      const file = path.join(root, `${name}.wav`);
      run(['-f', 'lavfi', '-i', `sine=frequency=${frequency}:sample_rate=48000:duration=3`, '-ac', '2', file]);
      return file;
    };
    const bed = tone('duck-bed', 220);
    const side = tone('duck-side', 440);
    const stereo = 'aformat=sample_fmts=fltp:channel_layouts=stereo';
    const args = [
      '-hide_banner', '-v', 'error', '-i', bed, '-readrate', '1', '-i', side,
      '-filter_complex', `[0:a]${stereo}[bed];[1:a]${stereo}[side];${duckUnderLinesFilter('bed', 'side', 'out')}`,
      '-map', '[out]', '-f', 's16le', '-ac', '2', '-',
    ];
    // Four at once (each takes the side's 3 s): how far the music gets ahead varies run to run.
    const samples = await Promise.all(
      Array.from(
        { length: 4 },
        () =>
          new Promise<number>((resolve, reject) =>
            execFile('ffmpeg', args, { encoding: 'buffer', maxBuffer: 1 << 26 }, (error, out) =>
              error ? reject(error) : resolve(out.length / 4)
            )
          )
      )
    );
    assert.deepEqual(samples, [144000, 144000, 144000, 144000], 'every sample of the 3 s, none dropped');
  });
});

describe('the film’s sound length', { skip: !hasFfmpeg && 'no ffmpeg' }, () => {
  it('runs the picture’s length with music under the lines, six encodes at once', async () => {
    const { encodeFilmPlaylistServer } = await import('./server-encode');
    const still = path.join(root, 'still.png');
    run(['-f', 'lavfi', '-i', 'color=c=0x00ff00:size=640x360', '-frames:v', '1', still]);
    const bed = path.join(root, 'bed.wav');
    run(['-f', 'lavfi', '-i', 'sine=frequency=220:sample_rate=48000', '-t', '12', bed]);
    const shots = [
      { title: 'A', url: clip('a', '0xff0000'), kind: 'clip' as const, spoken: 'Hello there.' },
      { title: 'B', url: dataUrl(still, 'image/png'), kind: 'still' as const, holdSec: 4 },
      { title: 'C', url: clip('c', '0x0000ff'), kind: 'clip' as const, spoken: 'Goodbye now.' },
    ];
    const options = {
      resolution: '720p' as const,
      crossfadeSec: 0,
      subtitles: true,
      audioBedUrl: dataUrl(bed, 'audio/wav'),
      clipSound: true,
    };
    const films = await Promise.all(
      Array.from({ length: COPIES }, () => encodeFilmPlaylistServer(shots, options))
    );
    const lengths = films.map((film, index) => {
      const file = path.join(root, `film-${index}.mp4`);
      writeFileSync(file, film.buffer);
      const frames = Number(probe(file, 'v:0', 'nb_read_frames', ['-count_frames']));
      assert.equal(frames, FRAMES, `film ${index + 1}: the picture is ${FRAMES} frames`);
      return Number(probe(file, 'a:0', 'duration'));
    });
    for (const [index, soundSec] of lengths.entries()) {
      assert.ok(
        Math.abs(soundSec - FRAMES / FPS) <= AAC_FRAME_SEC,
        `film ${index + 1}: the sound runs the picture’s ${FRAMES / FPS} s (all: ${lengths.join(', ')})`
      );
    }
  });

  it('the long-film path (pieces, music laid over the whole film) runs the picture’s length', async () => {
    const { encodeFilmLongFormServer } = await import('./server-encode');
    const still = path.join(root, 'still-long.png');
    run(['-f', 'lavfi', '-i', 'color=c=0x808080:size=640x360', '-frames:v', '1', still]);
    const bed = path.join(root, 'bed-long.wav');
    run(['-f', 'lavfi', '-i', 'sine=frequency=220:sample_rate=48000', '-t', '40', bed]);
    const talking = clip('long-clip', '0xff00ff');
    // 33 shots: two pieces (30 + 3), a talking clip every fifth shot, the rest stills of 12 frames.
    const shots = Array.from({ length: 33 }, (_, i) =>
      i % 5 === 4
        ? { title: `Shot ${i + 1}`, url: talking, kind: 'clip' as const, spoken: 'Out.' }
        : { title: `Shot ${i + 1}`, url: dataUrl(still, 'image/png'), kind: 'still' as const, holdSec: 0.5 }
    );
    const film = await encodeFilmLongFormServer(shots, {
      resolution: '720p',
      crossfadeSec: 0,
      audioBedUrl: dataUrl(bed, 'audio/wav'),
      clipSound: true,
    });
    const file = path.join(root, 'film-long.mp4');
    writeFileSync(file, film.buffer);
    const frames = Number(probe(file, 'v:0', 'nb_read_frames', ['-count_frames']));
    const soundSec = Number(probe(file, 'a:0', 'duration'));
    assert.ok(frames > 0);
    assert.ok(
      Math.abs(soundSec - frames / FPS) <= AAC_FRAME_SEC,
      `the sound (${soundSec} s) runs the picture’s ${frames} frames (${frames / FPS} s)`
    );
  });
});

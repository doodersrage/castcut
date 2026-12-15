/**
 * Server: what a film's sound-only clips are raised by (sound-line-raise.ts) — each clip's
 * loudness (ffmpeg's ebur128, true peak on) and, for a sound-only line, its level as the heard
 * check reads it (sound-line.ts soundLevel, mono 16 kHz). The film build (server-encode.ts) and
 * Cut's monitor (api/film/sound-line-raises) both plan through here.
 *
 * Each clip's reading is kept by its bytes' hash: a film rebuilt, or the monitor asking again
 * after an edit, reads only the clips it hasn't read before.
 */

import 'server-only';

import { spawn } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { parseEbur128Summary } from '../video/output-probe';
import { soundLevel } from './sound-line';
import {
  planSoundLineRaises,
  sharedSoundSplit,
  soundLineRaisable,
  soundLineRaiseNote,
  soundLineRole,
  type ClipLoudness,
  type SharedSoundReading,
  type SoundLinePlan,
  type SoundLineRaise,
  type SoundLineReading,
  type SoundLineShot,
  type SoundLineWindow,
} from './sound-line-raise';
import { stopIfPageGone } from '../server/page-child-server';

const LEVEL_RATE = 16000;
const READ_TIMEOUT_MS = 60_000;
/** Clips read at once. */
const READ_AT_ONCE = 4;
/** Readings kept (a few hundred bytes each). */
const READINGS_KEPT = 4000;

// Not ended with the page (endsWithPage): a reading is kept for later requests, and one cut short
// would be remembered for every page (page-child-server.ts). Only whole readings are kept.
function runFfmpeg(
  bin: string,
  args: string[],
  wantStdout: boolean
): Promise<{ code: number | null; stdout: Buffer; stderr: string }> {
  return new Promise(resolve => {
    const child = spawn(bin, args, { stdio: ['ignore', wantStdout ? 'pipe' : 'ignore', 'pipe'] });
    const chunks: Buffer[] = [];
    let stderr = '';
    const timer = setTimeout(() => child.kill('SIGKILL'), READ_TIMEOUT_MS);
    child.stdout?.on('data', chunk => chunks.push(chunk as Buffer));
    child.stderr?.on('data', chunk => {
      stderr += String(chunk);
      if (stderr.length > 256_000) stderr = stderr.slice(-128_000);
    });
    const done = (code: number | null) => {
      clearTimeout(timer);
      resolve({ code, stdout: Buffer.concat(chunks), stderr });
    };
    child.on('error', () => done(-1));
    child.on('close', done);
  });
}

const readings = new Map<string, SoundLineReading>();

function keep(key: string, reading: SoundLineReading): void {
  readings.delete(key);
  readings.set(key, reading);
  while (readings.size > READINGS_KEPT) readings.delete(readings.keys().next().value!);
}

/** How many clips were read, and how many came from the kept readings (for the cost check). */
export const soundLineReadStats = { read: 0, kept: 0 };

/** ebur128's loudness and true peak over a clip's sound, or a part of it; null: unreadable. */
async function readLoudness(
  ffmpeg: string,
  file: string,
  window?: SoundLineWindow
): Promise<ClipLoudness | null> {
  const trim = window
    ? `atrim=start=${window.startSec}${window.endSec === null ? '' : `:end=${window.endSec}`},`
    : '';
  const loud = await runFfmpeg(
    ffmpeg,
    [
      '-hide_banner',
      '-nostats',
      '-i',
      file,
      '-map',
      '0:a:0?',
      '-filter:a',
      `${trim}ebur128=peak=true`,
      '-f',
      'null',
      '-',
    ],
    false
  );
  const summary = loud.code === 0 ? parseEbur128Summary(loud.stderr) : null;
  return summary && summary.truePeakDbtp !== undefined
    ? { lufs: summary.integratedLufs, truePeakDbtp: summary.truePeakDbtp }
    : null;
}

/**
 * A shared clip's sound part (#307): where it is (sharedSoundSplit, from the clip's mono 16 kHz
 * sound), then its loudness and level read on that part alone, and the spoken part's loudness on
 * its own (the sound's target never goes over it, #328); null when it can't be split.
 */
async function readSharedSound(
  ffmpeg: string,
  file: string,
  samples: Int16Array,
  spoken: string
): Promise<SharedSoundReading | null> {
  const split = sharedSoundSplit(
    Float32Array.from(samples, value => value / 32768),
    LEVEL_RATE,
    spoken
  );
  if (!split) return null;
  const window = split.sound;
  const from = Math.round(window.startSec * LEVEL_RATE);
  const to = window.endSec === null ? samples.length : Math.round(window.endSec * LEVEL_RATE);
  const part = samples.subarray(from, to);
  const level =
    part.length >= LEVEL_RATE / 10 ? soundLevel(Int16Array.from(part), LEVEL_RATE) : null;
  const [loudness, spokenLoudness] = await Promise.all([
    readLoudness(ffmpeg, file, window),
    readLoudness(ffmpeg, file, split.spoken),
  ]);
  return { window, loudness, level, spoken: spokenLoudness };
}

/**
 * A clip file's loudness and level; parts it couldn't read are null. Kept by its hash. `shared`:
 * a line and its reply, one only a sound (soundLineRole 'shared') — that part is read on its own
 * too (sharedSoundWindow, which reads the text).
 */
export async function readSoundLineClip(
  ffmpeg: string,
  file: string,
  shared?: string | null
): Promise<SoundLineReading> {
  const bytes = await fs.readFile(/* turbopackIgnore: true */ file).catch(() => null);
  if (!bytes?.length) return { loudness: null, level: null };
  const hash = createHash('sha256').update(bytes);
  if (shared) hash.update(`\0${shared}`);
  const key = hash.digest('hex');
  const known = readings.get(key);
  if (known) {
    soundLineReadStats.kept += 1;
    keep(key, known);
    return known;
  }
  soundLineReadStats.read += 1;
  const [loudness, pcm] = await Promise.all([
    readLoudness(ffmpeg, file),
    runFfmpeg(
      ffmpeg,
      ['-v', 'error', '-i', file, '-vn', '-ac', '1', '-ar', String(LEVEL_RATE), '-f', 's16le', '-'],
      true
    ),
  ]);
  let level = null;
  let samples: Int16Array | null = null;
  if (pcm.code === 0 && pcm.stdout.length >= LEVEL_RATE / 10) {
    samples = Int16Array.from(
      new Int16Array(pcm.stdout.buffer, pcm.stdout.byteOffset, Math.floor(pcm.stdout.length / 2))
    );
    level = soundLevel(samples, LEVEL_RATE);
  }
  const reading: SoundLineReading = { loudness, level };
  // Samples not read: `shared` left unset (unreadable), not null (couldn't be split).
  if (shared && samples) reading.shared = await readSharedSound(ffmpeg, file, samples, shared);
  // Kept only when whole: a shared part that splits but can't be read is asked again next time.
  const sharedWhole =
    !shared ||
    reading.shared === null ||
    Boolean(reading.shared?.loudness && reading.shared.level && reading.shared.spoken);
  if (loudness && level && samples && sharedWhole) keep(key, reading);
  return reading;
}

/**
 * A film's raises: each shot with a part in them (a sound-only clip, a spoken clip) read from
 * its file (`fileOf`, null when it couldn't be had), then planned over the whole film.
 * `stopWithPage`: a route's loop stops when its page goes away.
 */
export async function planFilmSoundLineRaises(input: {
  ffmpeg: string;
  shots: ReadonlyArray<SoundLineShot>;
  fileOf: (index: number) => Promise<string | null>;
  stopWithPage?: boolean;
}): Promise<SoundLinePlan> {
  const wanted = input.shots.flatMap((shot, index) => (soundLineRole(shot) ? [index] : []));
  const read: Array<SoundLineReading | null> = input.shots.map(() => null);
  // Only a film with a sound-only line (alone, or sharing its clip) needs anything read.
  if (wanted.some(index => soundLineRaisable(input.shots[index]!))) {
    let next = 0;
    const worker = async () => {
      while (next < wanted.length) {
        const index = wanted[next++]!;
        if (input.stopWithPage) stopIfPageGone();
        const file = await input.fileOf(index).catch(() => null);
        const shot = input.shots[index]!;
        const shared = soundLineRole(shot) === 'shared' ? (shot.spoken?.trim() ?? null) : null;
        read[index] = file
          ? await readSoundLineClip(input.ffmpeg, file, shared).catch(() => null)
          : null;
      }
    };
    await Promise.all(Array.from({ length: READ_AT_ONCE }, worker));
  }
  return planSoundLineRaises(input.shots, read);
}

/**
 * A fileOf that fetches each shot (as the encode fetches it) into `dir`; the caller removes `dir`.
 */
export function fetchedShotFiles(input: {
  shots: ReadonlyArray<{ url: string; entryId?: string }>;
  dir: string;
  requestOrigin?: string;
  userId?: string | null;
}): (index: number) => Promise<string | null> {
  return async index => {
    const shot = input.shots[index];
    if (!shot?.url?.trim()) return null;
    const { fetchFilmShotBytes } = await import('../video/shot-fetch');
    const fetched = await fetchFilmShotBytes({
      url: shot.url,
      ...(shot.entryId ? { entryId: shot.entryId } : {}),
      requestOrigin: input.requestOrigin,
      userId: input.userId,
    });
    const file = path.join(/* turbopackIgnore: true */ input.dir, `sound-${index}-${randomUUID()}`);
    await fs.writeFile(/* turbopackIgnore: true */ file, fetched.buffer);
    return file;
  };
}

/**
 * The film build's raises (server-encode.ts): the whole film's when given (a long film's piece:
 * planned once over the film, so a piece's reference is the film's), none when the clips' own
 * sound is left out, else planned here — with the note for the render, said once per film.
 */
export async function filmSoundLineRaises(input: {
  ffmpeg: string;
  shots: ReadonlyArray<SoundLineShot>;
  given?: ReadonlyArray<SoundLineRaise | null>;
  clipSound: boolean;
  fileOf: (index: number) => Promise<string | null>;
  onProgress?: (ratio: number, label: string) => void;
}): Promise<{ raises: Array<SoundLineRaise | null>; note: string | null }> {
  if (input.given) {
    return { raises: input.shots.map((_, i) => input.given![i] ?? null), note: null };
  }
  if (!input.clipSound || !input.shots.some(soundLineRaisable)) {
    return { raises: input.shots.map(() => null), note: null };
  }
  input.onProgress?.(0.41, 'Reading the sound-only lines’ level…');
  const plan = await planFilmSoundLineRaises({
    ffmpeg: input.ffmpeg,
    shots: input.shots,
    fileOf: input.fileOf,
  });
  return { raises: plan.raises, note: soundLineRaiseNote(plan.counts) };
}

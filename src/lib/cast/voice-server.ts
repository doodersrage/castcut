/**
 * Cut a Cast voice sample out of a talking clip (server, ffmpeg): the clip's first ~5 s of sound,
 * mono WAV — what LTXVReferenceAudio wants. Live (2026-10-09, same still / line / seeds): the
 * whole 5 s held the voice best (similarity 0.81 / 0.78 vs 0.74 / 0.69 with no sample; pitch
 * 213–222 Hz vs 232–267 Hz, sample 213 Hz); trimming the lead-in silence left 2.9 s and varied
 * more (0.83 / 0.72).
 */

import { promises as fs } from 'node:fs';
import { randomUUID } from 'node:crypto';
import path from 'node:path';
import { spawn } from 'node:child_process';
import type { ToolOutputSource } from '../adult/tool-output-server';
import { CAST_VOICE_SAMPLE_SEC } from './voice';
import { filmTempOsDir, resolveFfmpegBinary } from '../video/server-encode';
import { endsWithPage } from '../server/page-child-server';

/** ffmpeg args: the first sample-length of sound, mono 24 kHz WAV. */
export function voiceSampleArgs(input: string, output: string): string[] {
  return [
    '-y',
    '-v',
    'error',
    '-i',
    input,
    '-vn',
    '-t',
    String(CAST_VOICE_SAMPLE_SEC),
    '-ac',
    '1',
    '-ar',
    '24000',
    output,
  ];
}

function run(bin: string, args: string[]): Promise<void> {
  return new Promise((resolve, reject) => {
    const child = spawn(bin, args, { stdio: ['ignore', 'ignore', 'pipe'] });
    endsWithPage(child);
    let stderr = '';
    child.stderr.on('data', chunk => {
      stderr += String(chunk);
    });
    child.on('error', reject);
    child.on('close', code =>
      code === 0 ? resolve() : reject(new Error(stderr.trim() || `ffmpeg exited ${code}`))
    );
  });
}

/** A voice sample (WAV) and what it was cut from: held while that is (cast-voice/route.ts). */
export type VoiceSample = { bytes: Uint8Array; madeFrom: ToolOutputSource };

/** The clip's voice as WAV bytes; throws when the clip has no sound. */
export async function extractVoiceSample(input: {
  clipUrl: string;
  requestOrigin?: string;
  userId?: string | null;
}): Promise<VoiceSample> {
  const ffmpeg = await resolveFfmpegBinary();
  if (!ffmpeg) throw new Error('ffmpeg is not available on this server.');
  const { fetchFilmShotBytes } = await import('../video/shot-fetch');
  const fetched = await fetchFilmShotBytes({
    url: input.clipUrl,
    requestOrigin: input.requestOrigin,
    userId: input.userId,
  });
  const dir = path.join(/* turbopackIgnore: true */ filmTempOsDir(), `voice-${randomUUID()}`);
  await fs.mkdir(/* turbopackIgnore: true */ dir, { recursive: true });
  try {
    const clip = path.join(/* turbopackIgnore: true */ dir, 'clip.mp4');
    const wav = path.join(/* turbopackIgnore: true */ dir, 'voice.wav');
    await fs.writeFile(/* turbopackIgnore: true */ clip, fetched.buffer);
    try {
      await run(ffmpeg, voiceSampleArgs(clip, wav));
    } catch {
      throw new Error('That clip has no sound to take a voice from.');
    }
    const bytes = await fs.readFile(/* turbopackIgnore: true */ wav);
    // Under a second of sound (24 kHz mono 16-bit) is not a voice to go on.
    if (bytes.byteLength < 48000) throw new Error('That clip has no speech to take a voice from.');
    return {
      bytes: new Uint8Array(bytes),
      madeFrom: { url: input.clipUrl, bytes: fetched.buffer, readFrom: fetched.readFrom },
    };
  } finally {
    await fs
      .rm(/* turbopackIgnore: true */ dir, { recursive: true, force: true })
      .catch(() => undefined);
  }
}

/** Biggest recording accepted for "Use my own recording" (a few minutes of phone audio). */
export const VOICE_UPLOAD_MAX_BYTES = 40 * 1024 * 1024;

/**
 * ffmpeg args for a player's own recording: skip the silence before the first word, level it,
 * then keep the first sample-length of speech, mono 24 kHz WAV. (A clip's sample keeps its
 * lead-in — the clip is only ~5 s, and trimming left too little voice; a recording is longer.)
 */
export function voiceUploadArgs(input: string, output: string): string[] {
  return [
    '-y',
    '-v',
    'error',
    '-i',
    input,
    '-vn',
    '-af',
    'silenceremove=start_periods=1:start_threshold=-40dB:start_silence=0.1,loudnorm=I=-20:TP=-2',
    '-t',
    String(CAST_VOICE_SAMPLE_SEC),
    '-ac',
    '1',
    '-ar',
    '24000',
    output,
  ];
}

/** A player's own recording (audio or video file) as a voice sample, WAV bytes. */
export async function voiceSampleFromUpload(bytes: Uint8Array): Promise<Uint8Array> {
  const ffmpeg = await resolveFfmpegBinary();
  if (!ffmpeg) throw new Error('ffmpeg is not available on this server.');
  const dir = path.join(/* turbopackIgnore: true */ filmTempOsDir(), `voice-${randomUUID()}`);
  await fs.mkdir(/* turbopackIgnore: true */ dir, { recursive: true });
  try {
    const source = path.join(/* turbopackIgnore: true */ dir, 'upload');
    const wav = path.join(/* turbopackIgnore: true */ dir, 'voice.wav');
    await fs.writeFile(/* turbopackIgnore: true */ source, bytes);
    try {
      await run(ffmpeg, voiceUploadArgs(source, wav));
    } catch {
      throw new Error('That file has no sound ffmpeg can read — try a WAV, MP3, M4A or video.');
    }
    const out = await fs.readFile(/* turbopackIgnore: true */ wav);
    // 24 kHz mono 16-bit: under ~3 s of speech is too little to carry a voice.
    if (out.byteLength < 3 * 48000) {
      throw new Error('That recording has under 3 seconds of speech — record about 5 seconds.');
    }
    return new Uint8Array(out);
  } finally {
    await fs
      .rm(/* turbopackIgnore: true */ dir, { recursive: true, force: true })
      .catch(() => undefined);
  }
}

/** About two semitones: enough to hear, small enough to stay the same person. */
export const VOICE_SHIFT = { deeper: 0.89, higher: 1.12 } as const;

/** ffmpeg args: the sample pitched down / up at the same speed, mono 24 kHz WAV. */
export function voiceShiftArgs(
  input: string,
  output: string,
  direction: keyof typeof VOICE_SHIFT
): string[] {
  const ratio = VOICE_SHIFT[direction];
  return [
    '-y',
    '-v',
    'error',
    '-i',
    input,
    '-af',
    `asetrate=24000*${ratio},aresample=24000,atempo=${(1 / ratio).toFixed(4)}`,
    '-ac',
    '1',
    '-ar',
    '24000',
    output,
  ];
}

/** A kept voice sample (ComfyUI input) pitched deeper / higher, as WAV bytes. */
export async function shiftVoiceSample(input: {
  baseUrl: string;
  sample: string;
  direction: keyof typeof VOICE_SHIFT;
}): Promise<VoiceSample> {
  const ffmpeg = await resolveFfmpegBinary();
  if (!ffmpeg) throw new Error('ffmpeg is not available on this server.');
  const params = new URLSearchParams({ filename: input.sample, type: 'input' });
  const response = await fetch(`${input.baseUrl}/view?${params.toString()}`);
  if (!response.ok) throw new Error('That voice sample is gone from ComfyUI — keep a voice again.');
  const kept = new Uint8Array(await response.arrayBuffer());
  const dir = path.join(/* turbopackIgnore: true */ filmTempOsDir(), `voice-${randomUUID()}`);
  await fs.mkdir(/* turbopackIgnore: true */ dir, { recursive: true });
  try {
    const source = path.join(/* turbopackIgnore: true */ dir, 'in.wav');
    const shifted = path.join(/* turbopackIgnore: true */ dir, 'out.wav');
    await fs.writeFile(/* turbopackIgnore: true */ source, kept);
    await run(ffmpeg, voiceShiftArgs(source, shifted, input.direction));
    return {
      bytes: new Uint8Array(await fs.readFile(/* turbopackIgnore: true */ shifted)),
      madeFrom: { url: `/api/comfyui/view?${params.toString()}`, bytes: kept, readFrom: null },
    };
  } finally {
    await fs
      .rm(/* turbopackIgnore: true */ dir, { recursive: true, force: true })
      .catch(() => undefined);
  }
}

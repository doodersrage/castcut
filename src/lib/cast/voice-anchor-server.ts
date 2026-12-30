/**
 * A Cast member's voice for MiniMax-H3 (M11 T16): ~1.6 s of them speaking — picture and sound — cut
 * from a talking clip where it speaks most, at 512 px, in ComfyUI's input. H3's reference model
 * takes it as <Video 1> / <Audio 1> (engine/h3-renderer.ts withH3VoiceAnchor): parts of a longer
 * clip, and new clips, then speak in that voice.
 */
import { promises as fs } from 'node:fs';
import { spawn } from 'node:child_process';
import {
  uploadComfyInputContent,
  type UploadedFile,
  type UploadMadeFrom,
} from '../comfyui/comfy-input-upload-server';
import { keepComfyInputCopy } from '../comfyui/input-store-server';
import { transcribeInComfy } from '../comfyui/comfy-utility-graph-server';
import { CLIP_AUDIO_FORMAT_ARGS } from '../clip/audio-args';
import { voiceAnchorWindow, VOICE_ANCHOR_MIN_DB } from '../clip/extend';
import { H3_VOICE_CLIP_FRAMES } from '../engine/h3-renderer';
import { randomUUID } from 'node:crypto';
import path from 'node:path';
import { filmTempOsDir, resolveFfmpegBinary } from '../video/server-encode';
import { VOICE_SHIFT } from './voice-server';
import { isRepeatedWordAnswer, VOICE_CLIP_NOT_RECORDED } from './voice-words';
import { linkToolOutput, type ToolOutputSource } from '../adult/tool-output-server';
import { endsWithPage } from '../server/page-child-server';

/** AAC bitrate of the clip (one encode, transparent at 256 kb/s). */
const AUDIO_BITRATE = '256k';
/** A click-free start and end to the clip's sound (s). */
const ANCHOR_FADE_SEC = 0.02;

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

/** A kept voice clip: its ComfyUI input name, and what it says (Whisper) when that could be heard. */
export type VoiceAnchor = { clip: string; words?: string };

/**
 * What a voice clip in ComfyUI's input folder says. H3's reference model now and then says the
 * clip's own words after the line (live 2026-11-03: 1 of 12 added the audition's "This is what I
 * sound like"); told the words, it did not (the same seed, and 3 more). Undefined when it can't
 * be heard.
 */
export async function voiceAnchorWords(baseUrl: string, clip: string): Promise<string | undefined> {
  const words = await transcribeInComfy(baseUrl, clip);
  // Whisper's broken answer (#376, one word over and over) is not what the clip says: unknown, so
  // it's never kept and is asked again once Whisper works (voice-words.ts).
  if (words === null || isRepeatedWordAnswer(words)) return undefined;
  return words.trim();
}

/** A voice clip whose source couldn't be recorded: it isn't kept, and the step says so. */
export class VoiceClipNotRecordedError extends Error {
  constructor(options?: ErrorOptions) {
    super(VOICE_CLIP_NOT_RECORDED, options);
    this.name = 'VoiceClipNotRecordedError';
  }
}

/** A voice clip or sample recorded as made from its source (VoiceClipNotRecordedError if not). */
export function linkVoiceToSource(
  userId: string | null,
  madeFrom: ToolOutputSource | readonly ToolOutputSource[]
): UploadMadeFrom {
  return {
    link: (file: UploadedFile) => {
      try {
        linkToolOutput(userId, madeFrom, [file]);
      } catch (error) {
        console.error('[cast-voice] a voice was not linked to its source:', error);
        throw new VoiceClipNotRecordedError({ cause: error });
      }
    },
  };
}

/**
 * A voice clip put in ComfyUI's input folder and held while what it was made from is
 * (adult/tool-output-server.ts); the app's own copy is kept only once that is recorded.
 */
async function keepVoiceClip(input: {
  baseUrl: string;
  userId: string | null;
  bytes: Uint8Array;
  madeFrom: ToolOutputSource | readonly ToolOutputSource[];
}): Promise<string> {
  const uploaded = await uploadComfyInputContent({
    baseUrl: input.baseUrl,
    bytes: input.bytes,
    filename: 'castcut-voice-anchor.mp4',
    mimeType: 'video/mp4',
    // Before it is sent: one that can't be recorded never reaches ComfyUI.
    madeFrom: linkVoiceToSource(input.userId, input.madeFrom),
  });
  const file = { filename: uploaded.name, subfolder: uploaded.subfolder, type: uploaded.type };
  keepComfyInputCopy(file, input.bytes);
  return uploaded.name;
}

/** ffmpeg's arguments cutting the voice clip out of `clip`, from `startSec`. */
export function voiceAnchorCutArgs(clip: string, startSec: number, out: string): string[] {
  const seconds = H3_VOICE_CLIP_FRAMES / 24;
  return [
    '-y',
    '-v',
    'error',
    '-ss',
    startSec.toFixed(3),
    '-i',
    clip,
    '-frames:v',
    String(H3_VOICE_CLIP_FRAMES),
    '-vf',
    'scale=-2:512',
    '-af',
    `afade=t=in:d=${ANCHOR_FADE_SEC},afade=t=out:st=${(seconds - ANCHOR_FADE_SEC).toFixed(3)}:d=${ANCHOR_FADE_SEC}`,
    '-c:v',
    'libx264',
    '-crf',
    '12',
    '-c:a',
    'aac',
    '-b:a',
    AUDIO_BITRATE,
    ...CLIP_AUDIO_FORMAT_ARGS,
    out,
  ];
}

/** The voice clip of `clip` (a local file) uploaded to ComfyUI; null when it barely speaks. */
export async function voiceAnchorClip(input: {
  ffmpeg: string;
  baseUrl: string;
  clip: string;
  /** Where to write the cut (a temp file the caller cleans up). */
  out: string;
  /** Whose it is (null: sign-in off). */
  userId: string | null;
  /** What `clip` is, or was made from. */
  madeFrom: ToolOutputSource | readonly ToolOutputSource[];
}): Promise<VoiceAnchor | null> {
  const rate = 16000;
  const pcm = await new Promise<Buffer>(resolve => {
    const child = spawn(
      input.ffmpeg,
      ['-v', 'error', '-i', input.clip, '-vn', '-ac', '1', '-ar', String(rate), '-f', 's16le', '-'],
      { stdio: ['ignore', 'pipe', 'ignore'] }
    );
    endsWithPage(child);
    const chunks: Buffer[] = [];
    child.stdout.on('data', chunk => chunks.push(chunk as Buffer));
    child.on('error', () => resolve(Buffer.alloc(0)));
    child.on('close', () => resolve(Buffer.concat(chunks)));
  });
  if (pcm.length < rate) return null;
  const samples = new Int16Array(pcm.buffer, pcm.byteOffset, Math.floor(pcm.length / 2));
  // Between words at both ends: H3 copies the clip's opening sound into the new clip's start.
  const seconds = H3_VOICE_CLIP_FRAMES / 24;
  const loudest = voiceAnchorWindow(samples, rate, seconds);
  if (loudest.db < VOICE_ANCHOR_MIN_DB) return null;
  await run(input.ffmpeg, voiceAnchorCutArgs(input.clip, loudest.start, input.out));
  const kept = await keepVoiceClip({
    baseUrl: input.baseUrl,
    userId: input.userId,
    bytes: new Uint8Array(await fs.readFile(/* turbopackIgnore: true */ input.out)),
    madeFrom: input.madeFrom,
  });
  const words = await voiceAnchorWords(input.baseUrl, kept);
  return { clip: kept, ...(words !== undefined ? { words } : {}) };
}

async function inTempDir<T>(fn: (at: (name: string) => string) => Promise<T>): Promise<T> {
  const dir = path.join(
    /* turbopackIgnore: true */ filmTempOsDir(),
    `voice-anchor-${randomUUID()}`
  );
  await fs.mkdir(/* turbopackIgnore: true */ dir, { recursive: true });
  try {
    return await fn(name => path.join(/* turbopackIgnore: true */ dir, name));
  } finally {
    await fs
      .rm(/* turbopackIgnore: true */ dir, { recursive: true, force: true })
      .catch(() => undefined);
  }
}

/** "Use this voice" from a talking clip (or an audition): its voice clip as well as its sample. */
export async function voiceAnchorFromClipUrl(input: {
  clipUrl: string;
  baseUrl: string;
  requestOrigin?: string;
  userId?: string | null;
}): Promise<VoiceAnchor | null> {
  const ffmpeg = await resolveFfmpegBinary();
  if (!ffmpeg) return null;
  const { fetchFilmShotBytes } = await import('../video/shot-fetch');
  const fetched = await fetchFilmShotBytes({
    url: input.clipUrl,
    requestOrigin: input.requestOrigin,
    userId: input.userId,
  });
  return inTempDir(async at => {
    await fs.writeFile(/* turbopackIgnore: true */ at('clip.mp4'), fetched.buffer);
    return voiceAnchorClip({
      ffmpeg,
      baseUrl: input.baseUrl,
      clip: at('clip.mp4'),
      out: at('voice.mp4'),
      userId: input.userId ?? null,
      madeFrom: { url: input.clipUrl, bytes: fetched.buffer, readFrom: fetched.readFrom },
    });
  });
}

/**
 * A kept voice clip with its sound pitched as its sample was (deeper / higher); same picture, and
 * held while the kept one is.
 */
export async function shiftVoiceAnchor(input: {
  baseUrl: string;
  clip: string;
  /** Whose it is (null: sign-in off). */
  userId: string | null;
  direction: keyof typeof VOICE_SHIFT;
}): Promise<string> {
  const ffmpeg = await resolveFfmpegBinary();
  if (!ffmpeg) throw new Error('ffmpeg is not available on this server.');
  const params = new URLSearchParams({ filename: input.clip, type: 'input' });
  const response = await fetch(`${input.baseUrl}/view?${params.toString()}`);
  if (!response.ok) throw new Error('That voice clip is gone from ComfyUI — keep a voice again.');
  const kept = new Uint8Array(await response.arrayBuffer());
  const ratio = VOICE_SHIFT[input.direction];
  return inTempDir(async at => {
    await fs.writeFile(/* turbopackIgnore: true */ at('in.mp4'), kept);
    await run(ffmpeg, voiceAnchorPitchArgs(at('in.mp4'), ratio, at('out.mp4')));
    return keepVoiceClip({
      baseUrl: input.baseUrl,
      userId: input.userId,
      bytes: new Uint8Array(await fs.readFile(/* turbopackIgnore: true */ at('out.mp4'))),
      madeFrom: { url: `/api/comfyui/view?${params.toString()}`, bytes: kept, readFrom: null },
    });
  });
}

/** ffmpeg args shifting a kept voice clip's pitch (`voice-anchor-server.ts`, #756). */
export function voiceAnchorPitchArgs(input: string, ratio: number, out: string): string[] {
  return [
    '-y',
    '-v',
    'error',
    '-i',
    input,
    '-af',
    `aresample=48000,asetrate=48000*${ratio},aresample=48000,atempo=${(1 / ratio).toFixed(4)}`,
    '-c:v',
    'copy',
    '-c:a',
    'aac',
    '-b:a',
    AUDIO_BITRATE,
    ...CLIP_AUDIO_FORMAT_ARGS,
    out,
  ];
}

/**
 * Hear a finished clip (Whisper, CastcutTranscribe on ComfyUI): did a talking clip say its line,
 * and only it — and does a clip with no line keep quiet? Make longer has heard its parts this way
 * since 2026-10-30 (9e92e97a, bbbd8d60); single Animate clips never were, and the flagship film's
 * talking shots kept MiniMax-H3's made-up words (2026-11-16).
 */

import 'server-only';

import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { uploadComfyInputContent } from '../comfyui/comfy-input-upload-server';
import {
  COMFY_TRANSCRIBE_NODE,
  checkComfyNode,
  comfyBaseUrl,
  transcribeInComfy,
  transcribeNodeWhy,
} from '../comfyui/comfy-utility-graph-server';
import { fetchFilmShotBytes } from '../video/shot-fetch';
import { readyFilmTempOsDir, resolveFfmpegBinary } from '../video/server-encode';
import {
  loudestWindow,
  saysPartAgain,
  talkingClipHeardWrong,
  WORDLESS_SPEECH_DB,
  wordlessSpeaks,
} from './extend';
import {
  hearSoundLine,
  lineSounds,
  soundLevel,
  soundLevelText,
  soundNotSaidText,
  type SoundLevel,
} from './sound-line';
import { singleLineSaidTwice, speechBursts } from '../audio/line-fit';
import { endsWithPage, stopIfPageGone } from '../server/page-child-server';
import type { ToolOutputSource } from '@/lib/adult/tool-output-server';

/** The loudest 50 ms of a file's sound (dBFS); null without sound. */
export async function loudestDb(ffmpeg: string, file: string): Promise<number | null> {
  const rate = 16000;
  const pcm = await new Promise<Buffer>(resolve => {
    const child = spawn(
      ffmpeg,
      ['-v', 'error', '-i', file, '-vn', '-ac', '1', '-ar', String(rate), '-f', 's16le', '-'],
      { stdio: ['ignore', 'pipe', 'ignore'] }
    );
    endsWithPage(child);
    const chunks: Buffer[] = [];
    child.stdout.on('data', chunk => chunks.push(chunk as Buffer));
    child.on('error', () => resolve(Buffer.alloc(0)));
    child.on('close', () => resolve(Buffer.concat(chunks)));
  });
  if (pcm.length < rate / 10) return null;
  const samples = new Int16Array(pcm.buffer, pcm.byteOffset, Math.floor(pcm.length / 2));
  return loudestWindow(samples, rate, 0.05, 0.05).db;
}

const HEAR_RATE = 16000;

/**
 * A file's sound level for a sound-only line (soundLevel: its second-loudest 50 ms window and its
 * floor, mono 16 kHz as loudestDb reads it); null when its sound can't be read.
 */
export async function fileSoundLevel(ffmpeg: string, file: string): Promise<SoundLevel | null> {
  const pcm = await new Promise<Buffer>(resolve => {
    const child = spawn(
      ffmpeg,
      ['-v', 'error', '-i', file, '-vn', '-ac', '1', '-ar', String(HEAR_RATE), '-f', 's16le', '-'],
      { stdio: ['ignore', 'pipe', 'ignore'] }
    );
    endsWithPage(child);
    const chunks: Buffer[] = [];
    child.stdout.on('data', chunk => chunks.push(chunk as Buffer));
    child.on('error', () => resolve(Buffer.alloc(0)));
    child.on('close', () => resolve(Buffer.concat(chunks)));
  });
  if (pcm.length < HEAR_RATE / 10) return null;
  const samples = new Int16Array(pcm.buffer, pcm.byteOffset, Math.floor(pcm.length / 2));
  return soundLevel(samples, HEAR_RATE);
}

/** A file's sound as mono samples (−1…1); null without sound. */
async function monoSamples(ffmpeg: string, file: string): Promise<Float32Array | null> {
  const pcm = await new Promise<Buffer>(resolve => {
    const child = spawn(
      ffmpeg,
      ['-v', 'error', '-i', file, '-vn', '-ac', '1', '-ar', String(HEAR_RATE), '-f', 's16le', '-'],
      { stdio: ['ignore', 'pipe', 'ignore'] }
    );
    endsWithPage(child);
    const chunks: Buffer[] = [];
    child.stdout.on('data', chunk => chunks.push(chunk as Buffer));
    child.on('error', () => resolve(Buffer.alloc(0)));
    child.on('close', () => resolve(Buffer.concat(chunks)));
  });
  if (pcm.length < HEAR_RATE / 10) return null;
  const ints = new Int16Array(pcm.buffer, pcm.byteOffset, Math.floor(pcm.length / 2));
  return Float32Array.from(ints, value => value / 32768);
}

export type ClipHearing = {
  /** False when it couldn't be heard (no Whisper node, no ffmpeg, the fetch failed). */
  heard: boolean;
  /** Why it couldn't be heard, said on the take ("not heard — …"); set with heard false. */
  why?: string;
  /** What Whisper heard ('' quiet; absent when a quiet clip needed no hearing). */
  transcript?: string;
  /** A line not said as written (something else, or more), or words where none belong. */
  wrong: boolean;
  /** A one-sentence line said twice: where its first saying ends (seconds in). */
  lineEndSec?: number;
  /** A clip meant to say nothing that talks: where its talking starts (seconds in). */
  talksAtSec?: number;
  /**
   * A sound-only line's level in words ("sound −34.2 dB, 32.4 dB over its floor"), for the run
   * log. Live answer only: never stored on the take.
   */
  soundLevel?: string;
  /**
   * A sound-only line not said, and why ("too quiet", "only room tone", soundNotSaidText): the
   * run's flag says it. Live answer only.
   */
  notSaid?: string;
};

export async function hearClip(input: {
  url: string;
  entryId?: string;
  /** The line it should say; empty: it should say nothing. */
  line: string;
  /** The line is the partner's (a two-shot where only the partner speaks): heard a bit leniently. */
  partner?: boolean;
  comfyUrl?: string;
  userId?: string | null;
  requestOrigin?: string;
}): Promise<ClipHearing> {
  const baseUrl = comfyBaseUrl(input.comfyUrl);
  const transcriber = await checkComfyNode(baseUrl, [COMFY_TRANSCRIBE_NODE]);
  if (transcriber.state !== 'found') {
    // Unknown (ComfyUI slow or down) is "couldn't be heard" too — never a pass (#294).
    return { heard: false, wrong: false, why: transcribeNodeWhy(transcriber) };
  }
  const fetched = await fetchFilmShotBytes({
    url: input.url,
    entryId: input.entryId,
    userId: input.userId,
    requestOrigin: input.requestOrigin,
  }).catch(() => null);
  if (!fetched?.buffer.byteLength) {
    return { heard: false, wrong: false, why: 'its clip couldn’t be fetched' };
  }
  const line = input.line.trim();
  // A line that is only a sound ("Mmm...", "(laughs)") comes in bursts: not a line said twice.
  const soundOnly = lineSounds(line) !== null;
  const source = {
    url: input.url,
    entryId: input.entryId,
    bytes: fetched.buffer,
    readFrom: fetched.readFrom,
  };
  if (soundOnly) return hearSoundOnlyClip(baseUrl, source, line);
  let loudest: number | null = null;
  let saidTwice = false;
  let lineEndSec: number | undefined;
  let lineBursts: Array<{ startSec: number; endSec: number }> = [];
  let talksAtSec: number | undefined;
  if (line && !soundOnly) {
    // A one-sentence line said twice can be heard as once by Whisper: its sound says so.
    const ffmpeg = await resolveFfmpegBinary();
    if (ffmpeg) {
      const file = path.join(await readyFilmTempOsDir(), `castcut-hear-${randomUUID()}.mp4`);
      try {
        await fs.writeFile(/* turbopackIgnore: true */ file, fetched.buffer);
        const samples = await monoSamples(ffmpeg, file);
        lineBursts = samples ? speechBursts(samples, HEAR_RATE) : [];
        saidTwice = singleLineSaidTwice(lineBursts, line);
        if (saidTwice) lineEndSec = lineBursts[0]!.endSec;
      } finally {
        await fs.rm(/* turbopackIgnore: true */ file, { force: true }).catch(() => undefined);
      }
    }
  }
  if (!line) {
    // Loudness first: a quiet clip holds no voice and needs no ComfyUI call.
    const ffmpeg = await resolveFfmpegBinary();
    if (!ffmpeg)
      return { heard: false, wrong: false, why: 'ffmpeg isn’t available on this server' };
    const file = path.join(await readyFilmTempOsDir(), `castcut-hear-${randomUUID()}.mp4`);
    try {
      await fs.writeFile(/* turbopackIgnore: true */ file, fetched.buffer);
      loudest = await loudestDb(ffmpeg, file);
      // Where any voice starts: a clip that talks can be ended before it (Cut, clipTalksAt).
      const samples = await monoSamples(ffmpeg, file);
      const first = samples ? speechBursts(samples, HEAR_RATE)[0] : undefined;
      if (first) talksAtSec = first.startSec;
    } finally {
      await fs.rm(/* turbopackIgnore: true */ file, { force: true }).catch(() => undefined);
    }
    if (loudest === null || !(loudest > WORDLESS_SPEECH_DB)) return { heard: true, wrong: false };
  }
  // The page went away while its sound was read: no Whisper run on ComfyUI for nobody.
  stopIfPageGone();
  const uploaded = await uploadComfyInputContent({
    baseUrl,
    bytes: new Uint8Array(fetched.buffer),
    filename: 'castcut-clip-hear.mp4',
    mimeType: 'video/mp4',
    madeFrom: { sources: source },
  }).catch(() => null);
  if (!uploaded) return { heard: false, wrong: false, why: 'its clip couldn’t be sent to ComfyUI' };
  const transcript = await transcribeInComfy(baseUrl, uploaded.name);
  if (transcript === null) {
    return { heard: false, wrong: false, why: 'Whisper gave nothing usable back' };
  }
  return {
    heard: true,
    transcript,
    wrong: line
      ? talkingClipHeardWrong(transcript, line, {
          soundSaysTwice: saidTwice,
          partner: input.partner === true,
        })
      : wordlessSpeaks(transcript, loudest ?? 0),
    ...(lineEndSec !== undefined ? { lineEndSec } : {}),
    // Part of it said again (7C): the line ends with the burst before the last.
    ...(lineEndSec === undefined &&
    line &&
    !soundOnly &&
    saysPartAgain(transcript, line) &&
    lineBursts.length >= 2
      ? { lineEndSec: lineBursts[lineBursts.length - 2]!.endSec }
      : {}),
    ...(!line && talksAtSec !== undefined ? { talksAtSec } : {}),
  };
}

/**
 * A clip whose line is only a sound (owner 2026-12-12, "B", hearSoundLine): its level first —
 * unreadable is "couldn’t be heard", listed to check and never passed; too quiet or only room
 * tone is not said — then Whisper: words or babble fail, no words or the line's sound pass.
 */
async function hearSoundOnlyClip(
  baseUrl: string,
  source: ToolOutputSource,
  line: string
): Promise<ClipHearing> {
  const ffmpeg = await resolveFfmpegBinary();
  let level: SoundLevel | null = null;
  if (ffmpeg) {
    const file = path.join(await readyFilmTempOsDir(), `castcut-hear-${randomUUID()}.mp4`);
    try {
      await fs.writeFile(/* turbopackIgnore: true */ file, source.bytes);
      level = await fileSoundLevel(ffmpeg, file);
    } finally {
      await fs.rm(/* turbopackIgnore: true */ file, { force: true }).catch(() => undefined);
    }
  }
  const hearing = await hearSoundLine({
    line,
    level,
    unreadable: ffmpeg ? 'its sound couldn’t be read' : 'ffmpeg isn’t available on this server',
    transcribe: async () => {
      // The page went away while its sound was read: no Whisper run on ComfyUI for nobody.
      stopIfPageGone();
      const uploaded = await uploadComfyInputContent({
        baseUrl,
        bytes: new Uint8Array(source.bytes),
        filename: 'castcut-clip-hear.mp4',
        mimeType: 'video/mp4',
        madeFrom: { sources: source },
      }).catch(() => null);
      if (!uploaded) return { unheard: 'its clip couldn’t be sent to ComfyUI' };
      const transcript = await transcribeInComfy(baseUrl, uploaded.name);
      return transcript === null
        ? { unheard: 'Whisper gave nothing usable back' }
        : { heard: transcript };
    },
  });
  return soundLineClipHearing(hearing);
}

/** A sound-only line's hearing as hearClip answers it (the route's JSON, the server's run). */
export function soundLineClipHearing(
  hearing: Awaited<ReturnType<typeof hearSoundLine>>
): ClipHearing {
  const levelSaid = hearing.level ? { soundLevel: soundLevelText(hearing.level) } : {};
  if ('unheard' in hearing)
    return { heard: false, wrong: false, why: hearing.unheard, ...levelSaid };
  if ('notSaid' in hearing) {
    // Nothing heard (Gallery: "may not say its line"); why goes with the level, for the run log.
    return {
      heard: true,
      wrong: true,
      transcript: '',
      notSaid: soundNotSaidText(hearing.notSaid),
      ...levelSaid,
    };
  }
  return { heard: true, wrong: hearing.wrong, transcript: hearing.heard, ...levelSaid };
}

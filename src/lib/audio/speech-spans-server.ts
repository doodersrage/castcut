/**
 * Where each talking clip's line starts and ends, for Cut: its first speech, and the first pause by
 * which the whole line has been heard (Whisper, CastcutTranscribe on ComfyUI) — not the clip's last
 * sound, which can be H3 talking on after its line (the flagship's 1C, 2026-11-18).
 */

import 'server-only';

import { randomUUID } from 'node:crypto';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { CLIP_AUDIO_FORMAT_ARGS } from '../clip/audio-args';
import { uploadComfyInputContent } from '../comfyui/comfy-input-upload-server';
import {
  COMFY_TRANSCRIBE_NODE,
  comfyBaseUrl,
  resolveComfyNode,
  transcribeInComfy,
} from '../comfyui/comfy-utility-graph-server';
import {
  heardWholeLine,
  speechBursts,
  speechPauses,
  speechResumesAt,
  type LineSpan,
} from './line-fit';
import { fetchFilmShotBytes } from '../video/shot-fetch';
import { readyFilmTempOsDir, resolveFfmpegBinary } from '../video/server-encode';
import { endsWithPage, stopIfPageGone } from '../server/page-child-server';
import type { ToolOutputSource } from '@/lib/adult/tool-output-server';

const RATE = 16000;

/**
 * A clip's sound as mono samples; `'no-sound'` when it has no sound track (or under a tenth of a
 * second of it) — a real answer: no line can be found; `'failed'` when ffmpeg couldn't read it or
 * was stopped (the page went away) — no answer at all (#505: that used to be kept as "no speech").
 */
export function monoFromBytes(
  ffmpeg: string,
  bytes: Uint8Array
): Promise<Float32Array | 'no-sound' | 'failed'> {
  return new Promise(resolve => {
    const child = spawn(
      ffmpeg,
      ['-v', 'error', '-i', 'pipe:0', '-vn', '-ac', '1', '-ar', String(RATE), '-f', 's16le', '-'],
      { stdio: ['pipe', 'pipe', 'pipe'] }
    );
    endsWithPage(child);
    const chunks: Buffer[] = [];
    let stderr = '';
    child.stdout.on('data', chunk => chunks.push(chunk as Buffer));
    child.stderr.on('data', chunk => {
      if (stderr.length < 4000) stderr += String(chunk);
    });
    child.on('error', () => resolve('failed'));
    child.on('close', (code, signal) => {
      if (signal) return resolve('failed');
      if (code !== 0) {
        // The file read, but there is no sound in it to map: no line in it.
        return resolve(
          /does not contain any stream|matches no streams/i.test(stderr) ? 'no-sound' : 'failed'
        );
      }
      const pcm = Buffer.concat(chunks);
      if (pcm.length < RATE / 10) return resolve('no-sound');
      const ints = new Int16Array(pcm.buffer, pcm.byteOffset, Math.floor(pcm.length / 2));
      resolve(Float32Array.from(ints, value => value / 32768));
    });
    child.stdin.on('error', () => undefined);
    child.stdin.end(Buffer.from(bytes));
  });
}

/** A picture (an animated WebP or GIF "clip"): it has no sound, so no line in it. */
function isPictureFile(contentType: string | undefined, name: string): boolean {
  return /^image\//i.test(contentType ?? '') || /\.(webp|gif|png|jpe?g|avif)(\?|#|$)/i.test(name);
}

export type SpeechSpan = LineSpan;

/** The most pauses heard for one line (each a short transcription). */
const MAX_PAUSES_HEARD = 6;

/** ffmpeg's arguments for the clip up to a time. */
export function clipUpToArgs(source: string, endSec: number, out: string): string[] {
  return [
    '-v',
    'error',
    '-y',
    '-i',
    source,
    '-t',
    endSec.toFixed(2),
    '-c:v',
    'libx264',
    '-preset',
    'ultrafast',
    '-c:a',
    'aac',
    ...CLIP_AUDIO_FORMAT_ARGS,
    out,
  ];
}

/** The clip up to a time, as a file ComfyUI can load. */
function clipUpTo(ffmpeg: string, source: string, endSec: number, out: string): Promise<boolean> {
  return new Promise(resolve => {
    const child = spawn(ffmpeg, clipUpToArgs(source, endSec, out), { stdio: 'ignore' });
    endsWithPage(child);
    child.on('error', () => resolve(false));
    child.on('close', code => resolve(code === 0));
  });
}

type HeardPauseResult =
  { kind: 'found'; sec: number } | { kind: 'not-found' } | { kind: 'unheard' };

/**
 * The first pause by which the clip has said all of its line, heard. Returns:
 * - `found`: the pause where the whole line was heard;
 * - `not-found`: every pause was heard and none had the whole line (keep first sound to last);
 * - `unheard`: transcription could not run (no ComfyUI / node, upload or transcribe failed), so
 *   the caller must leave the span out of the answer instead of keeping it as final (#508).
 */
async function pauseAfterLine(input: {
  ffmpeg: string;
  source: ToolOutputSource;
  pauses: readonly number[];
  line: string;
}): Promise<HeardPauseResult> {
  const baseUrl = comfyBaseUrl();
  if (!(await resolveComfyNode(baseUrl, [COMFY_TRANSCRIBE_NODE]))) return { kind: 'unheard' };
  const dir = await readyFilmTempOsDir();
  const source = path.join(dir, `castcut-line-${randomUUID()}.mp4`);
  try {
    await fs.writeFile(/* turbopackIgnore: true */ source, input.source.bytes);
    // The clip's last sound last: when that's the first heard whole, it ends there.
    for (const pause of input.pauses) {
      const part = path.join(dir, `castcut-line-${randomUUID()}.mp4`);
      try {
        if (!(await clipUpTo(input.ffmpeg, source, pause + 0.12, part))) return { kind: 'unheard' };
        const uploaded = await uploadComfyInputContent({
          baseUrl,
          bytes: new Uint8Array(await fs.readFile(/* turbopackIgnore: true */ part)),
          filename: 'castcut-line-part.mp4',
          mimeType: 'video/mp4',
          madeFrom: { sources: input.source },
        }).catch(() => null);
        if (!uploaded) return { kind: 'unheard' };
        const transcript = await transcribeInComfy(baseUrl, uploaded.name);
        if (transcript === null) return { kind: 'unheard' };
        if (heardWholeLine(transcript, input.line)) return { kind: 'found', sec: pause };
      } finally {
        await fs.rm(/* turbopackIgnore: true */ part, { force: true }).catch(() => undefined);
      }
    }
    return { kind: 'not-found' };
  } finally {
    await fs.rm(/* turbopackIgnore: true */ source, { force: true }).catch(() => undefined);
  }
}

/**
 * Where each clip's line is. `null` only when the clip was read and has no speech (no sound
 * track, or nothing above the quiet); a clip that couldn't be fetched or decoded — or no ffmpeg
 * here — is left out of the answer, so nothing is kept for it and it is asked again (#505).
 */
export async function speechSpans(
  shots: ReadonlyArray<{ key: string; url: string; entryId?: string; spoken?: string }>,
  context: { userId?: string | null; requestOrigin?: string },
  /** Tests: a stand-in ffmpeg. */
  testing?: { ffmpeg?: string }
): Promise<Record<string, SpeechSpan | null>> {
  const ffmpeg = testing?.ffmpeg ?? (await resolveFfmpegBinary());
  const out: Record<string, SpeechSpan | null> = {};
  if (!ffmpeg) return out;
  for (const shot of shots) {
    stopIfPageGone();
    const fetched = await fetchFilmShotBytes({
      url: shot.url,
      entryId: shot.entryId,
      userId: context.userId,
      requestOrigin: context.requestOrigin,
    }).catch(() => null);
    // Not fetched (gone, refused, unreachable): no answer for it.
    if (!fetched?.buffer.byteLength) continue;
    if (isPictureFile(fetched.contentType, fetched.filenameHint || shot.url)) {
      out[shot.key] = null;
      continue;
    }
    const decoded = await monoFromBytes(ffmpeg, new Uint8Array(fetched.buffer));
    if (decoded === 'failed') continue;
    const samples = decoded === 'no-sound' ? null : decoded;
    const bursts = samples ? speechBursts(samples, RATE) : [];
    if (!samples || !bursts.length) {
      out[shot.key] = null;
      continue;
    }
    const startSec = bursts[0]!.startSec;
    const pauses = speechPauses(samples, RATE);
    const lastSec = pauses[pauses.length - 1] ?? bursts[bursts.length - 1]!.endSec;
    // More than one place it could end: heard, from the earliest.
    let heardEnd: number | null = null;
    if (shot.spoken?.trim() && pauses.length > 1) {
      const heard = await pauseAfterLine({
        ffmpeg,
        source: {
          url: shot.url,
          entryId: shot.entryId,
          bytes: new Uint8Array(fetched.buffer),
          readFrom: fetched.readFrom,
        },
        pauses: pauses.slice(0, MAX_PAUSES_HEARD - 1).concat(lastSec),
        line: shot.spoken,
      }).catch((): HeardPauseResult => ({ kind: 'unheard' }));
      // Transcription couldn't run: leave it out so it is asked again when back (#508).
      if (heard.kind === 'unheard') continue;
      heardEnd = heard.kind === 'found' ? heard.sec : null;
    }
    // Ended by hearing, before its last sound: where it talks on, the shot must end before.
    const resumeSec =
      heardEnd !== null && heardEnd < lastSec
        ? speechResumesAt(samples, RATE, heardEnd + 0.04)
        : null;
    out[shot.key] = {
      startSec,
      endSec: heardEnd ?? lastSec,
      ...(resumeSec !== null ? { resumeSec } : {}),
    };
  }
  return out;
}

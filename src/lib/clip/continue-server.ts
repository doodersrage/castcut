/**
 * Server: a clip continued with a directed move ("Continue with a directed move…"). The clip's
 * last frame is the still Copy moves starts from (motion-transfer-server.ts); its clip is then
 * joined on: the clip's own size at 24 fps, Copy moves' 16 fps filled in by motion interpolation
 * (repeating frames stuttered — 23 of every 72 repeated), its colours matched to the frame it
 * started from, its first frame (that frame again) dropped, and quiet room tone under it where
 * the clip had sound (Wan Animate makes none). Spike (2026-10-29, M11 T8): colour step at the
 * join 0.5–0.8, motion at the join as the frames around it.
 */

import { promises as fs } from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { uploadComfyInputContent } from '@/lib/comfyui/comfy-input-upload-server';
import { recordAdultHeldDerived } from '@/lib/sqlite/adult-held';
import { sha256Hex } from '@/lib/gallery/adult-seal-server';
import { comfyBaseUrl } from '@/lib/comfyui/comfy-utility-graph-server';
import { filmTempOsDir, resolveFfmpegBinary } from '@/lib/video/server-encode';
import { writeClipSource } from './clip-source-server';
import { frameStats, grabFrame, normalizePiece, probe } from './clip-pieces-server';
import { colorMatchFilter, colorMatchGains } from './extend';
import { CHAIN_FRAME_WINDOW, sharpestFrameIndex } from './end-frame';
import { endsWithPage } from '../server/page-child-server';

function run(bin: string, args: string[]): Promise<string> {
  return new Promise((resolve, reject) => {
    const child = spawn(bin, args, { stdio: ['ignore', 'ignore', 'pipe'] });
    endsWithPage(child);
    let stderr = '';
    child.stderr.on('data', chunk => {
      stderr += String(chunk);
    });
    child.on('error', reject);
    child.on('close', code =>
      code === 0 ? resolve(stderr) : reject(new Error(stderr.trim() || `ffmpeg exited ${code}`))
    );
  });
}

/** The clip's last frame as a PNG (`out`), for the still a continuation starts from. */
export async function clipLastFrame(
  ffmpeg: string,
  clip: Buffer,
  dir: string
): Promise<{ png: string; source: string }> {
  const source = path.join(/* turbopackIgnore: true */ dir, 'clip.bin');
  await writeClipSource(ffmpeg, clip, source);
  const png = path.join(/* turbopackIgnore: true */ dir, 'last.png');
  await run(ffmpeg, ['-y', '-v', 'error', '-sseof', '-0.1', '-i', source, '-update', '1', png]);
  return { png, source };
}

/** The sharpest of a clip's last frames: the PNG, its time, its index and the clip's frame rate. */
export type SharpestEndFrame = { png: string; atSec: number; frame: number; fps: number };

/**
 * The sharpest of the clip's last frames as a PNG (decoded, so lossless), its time, its frame
 * index and the clip's frame rate: what a continuous take, a Cut bridge or a Continue starts on
 * — the clip is cut just after it, by its index (film/join-frame.ts). H3's last frames can blur
 * as it eases out; the last frame alone is not always the best one.
 */
export async function clipSharpestEndFrame(
  ffmpeg: string,
  clip: Buffer,
  dir: string,
  window = CHAIN_FRAME_WINDOW
): Promise<SharpestEndFrame> {
  const source = path.join(/* turbopackIgnore: true */ dir, 'clip.bin');
  await writeClipSource(ffmpeg, clip, source);
  return sharpestEndFrameOfFile(ffmpeg, source, dir, window);
}

/** clipSharpestEndFrame for a clip already on disk (a video ffmpeg reads). */
export async function sharpestEndFrameOfFile(
  ffmpeg: string,
  source: string,
  dir: string,
  window = CHAIN_FRAME_WINDOW
): Promise<SharpestEndFrame> {
  // How many frames it has (a counting pass), then its last `window` with their times.
  const counted = await run(ffmpeg, [
    '-v',
    'info',
    '-i',
    source,
    '-map',
    '0:v:0',
    '-f',
    'null',
    '-',
  ]);
  const total = Number([...counted.matchAll(/frame=\s*(\d+)/g)].at(-1)?.[1] ?? 0);
  if (!(total > 0)) throw new Error('The clip has no frames to read.');
  const first = Math.max(0, total - window);
  const log = await run(ffmpeg, [
    '-v',
    'info',
    '-y',
    '-i',
    source,
    '-map',
    '0:v:0',
    '-vf',
    `select='gte(n\\,${first})',showinfo`,
    '-fps_mode',
    'passthrough',
    path.join(/* turbopackIgnore: true */ dir, 'end-%03d.png'),
  ]);
  const times = [...log.matchAll(/\bpts_time:\s*([\d.]+)/g)].map(match => Number(match[1]));
  const sharp = (await import('sharp')).default;
  const scores: number[] = [];
  for (let index = 0; index < times.length; index += 1) {
    const file = path.join(
      /* turbopackIgnore: true */ dir,
      `end-${String(index + 1).padStart(3, '0')}.png`
    );
    scores.push(await sharpness(sharp, file));
  }
  const best = sharpestFrameIndex(scores);
  if (best < 0) throw new Error('The clip’s last frames could not be read.');
  return {
    png: path.join(/* turbopackIgnore: true */ dir, `end-${String(best + 1).padStart(3, '0')}.png`),
    atSec: Math.round(times[best]! * 1000) / 1000,
    frame: first + best,
    fps: frameRateOfTimes(times) || (await frameRate(ffmpeg, source)) || 24,
  };
}

/** Sharpness: the spread of a Laplacian (edges), on grey, offset so its negatives survive. */
export async function sharpness(
  sharp: typeof import('sharp').default,
  input: string | Buffer
): Promise<number> {
  const stats = await sharp(input)
    .greyscale()
    .convolve({ width: 3, height: 3, kernel: [0, 1, 0, 1, -4, 1, 0, 1, 0], offset: 128 })
    .stats()
    .catch(() => null);
  return stats?.channels[0]?.stdev ?? Number.NaN;
}

/** A clip's frame rate from its frames' times (the most common step), 0 when it can't tell. */
export function frameRateOfTimes(times: readonly number[]): number {
  const steps = times
    .slice(1)
    .map((time, index) => time - times[index]!)
    .filter(step => step > 0)
    .sort((a, b) => a - b);
  const step = steps[Math.floor(steps.length / 2)];
  return step ? Math.round((1 / step) * 1000) / 1000 : 0;
}

/**
 * The clip's last frame in ComfyUI's input, as a view URL: the still the Director reads her pose
 * and framing from to continue the clip.
 */
export async function clipLastFrameUrl(input: {
  clipUrl: string;
  comfyUrl?: string;
  requestOrigin?: string;
  userId?: string | null;
}): Promise<string> {
  return (await clipEndFrameUrl(input)).url;
}

/**
 * The clip's last frame — or, with `sharpest`, the sharpest of its last few and its time (a
 * continuous take's start) — in ComfyUI's input, as a view URL.
 */
export async function clipEndFrameUrl(input: {
  clipUrl: string;
  comfyUrl?: string;
  requestOrigin?: string;
  userId?: string | null;
  sharpest?: boolean;
}): Promise<{ url: string; atSec?: number; frame?: number; fps?: number }> {
  // The clip first: one this reader may not have is refused (not found) whatever this server has.
  const { fetchFilmShotBytes } = await import('@/lib/video/shot-fetch');
  const clip = await fetchFilmShotBytes({
    url: input.clipUrl,
    requestOrigin: input.requestOrigin,
    userId: input.userId,
  });
  const ffmpeg = await resolveFfmpegBinary();
  if (!ffmpeg) throw new Error('ffmpeg is not available on this server.');
  const dir = path.join(/* turbopackIgnore: true */ filmTempOsDir(), `clip-frame-${randomUUID()}`);
  await fs.mkdir(/* turbopackIgnore: true */ dir, { recursive: true });
  try {
    const frame = input.sharpest
      ? await clipSharpestEndFrame(ffmpeg, clip.buffer, dir)
      : {
          ...(await clipLastFrame(ffmpeg, clip.buffer, dir)),
          atSec: undefined,
          frame: undefined,
          fps: undefined,
        };
    const kept = await uploadComfyInputContent({
      baseUrl: comfyBaseUrl(input.comfyUrl),
      bytes: new Uint8Array(await fs.readFile(/* turbopackIgnore: true */ frame.png)),
      filename: 'castcut-clip-last-frame.png',
      mimeType: 'image/png',
    });
    // The frame is held exactly while its clip is (the adult check's link, as a master's cut has
    // it): a still taken from a held or withheld clip never leaves where the clip couldn't. Not
    // recorded (the record can't be read or written): thrown, and the frame isn't handed out.
    recordAdultHeldDerived(
      input.userId ?? null,
      { url: input.clipUrl, sha256: sha256Hex(clip.buffer) },
      [{ filename: kept.name, subfolder: kept.subfolder, type: kept.type }]
    );
    const url = `/api/comfyui/view?${new URLSearchParams({ filename: kept.name, type: 'input' }).toString()}`;
    return {
      url,
      ...(frame.atSec !== undefined ? { atSec: frame.atSec } : {}),
      ...(frame.frame !== undefined ? { frame: frame.frame, fps: frame.fps } : {}),
    };
  } finally {
    await fs
      .rm(/* turbopackIgnore: true */ dir, { recursive: true, force: true })
      .catch(() => undefined);
  }
}

/** The first seconds of the move eased in from the clip's last frame. */
const EASE_IN = 0.25;

async function frameRate(ffmpeg: string, file: string): Promise<number> {
  const log = await run(ffmpeg, ['-i', file]).catch(error =>
    String(error instanceof Error ? error.message : error)
  );
  const match = log.match(/,\s*([\d.]+)\s*fps/);
  return match ? Number(match[1]) : 0;
}

/** Room tone under a part without sound: brown noise far under speech (about −48 dBFS). */
const ROOM_TONE = 'anoisesrc=color=brown:amplitude=0.004:sample_rate=48000';

/** `clip` (a written clip source) and `moves` joined into `out` (MP4, 24 fps). */
export async function joinContinuation(
  ffmpeg: string,
  input: { clip: string; moves: string; dir: string; out: string }
): Promise<{ seconds: number }> {
  const at = (name: string) => path.join(/* turbopackIgnore: true */ input.dir, name);
  const original = await probe(ffmpeg, input.clip);
  const size = { width: original.width & ~1, height: original.height & ~1 };
  const first = await normalizePiece(ffmpeg, input.clip, at('join-a.mp4'), size);
  // Copy moves' clip at the clip's size (cropped to its shape) — at 24 fps already when the
  // Director filmed it so; a 16 fps one is filled in (motion interpolation smears a fast hand
  // now and then, so the Director films continuations at 24).
  const rate = await frameRate(ffmpeg, input.moves);
  const fill =
    rate > 0 && rate < 23
      ? ',minterpolate=fps=24:mi_mode=mci:mc_mode=aobmc:me_mode=bidir:vsbmc=1'
      : ',fps=24';
  await run(ffmpeg, [
    '-y',
    '-i',
    input.moves,
    '-an',
    '-vf',
    `scale=${size.width}:${size.height}:force_original_aspect_ratio=increase:flags=lanczos,crop=${size.width}:${size.height}${fill}`,
    '-c:v',
    'libx264',
    '-crf',
    '14',
    '-pix_fmt',
    'yuv420p',
    at('moves24.mp4'),
  ]);
  await grabFrame(ffmpeg, at('join-a.mp4'), Math.max(0, first.frames - 1) / 24, at('seam.png'));
  await grabFrame(ffmpeg, at('moves24.mp4'), 0, at('moves-first.png'));
  const match = colorMatchFilter(
    colorMatchGains(await frameStats(at('seam.png')), await frameStats(at('moves-first.png')))
  );
  await normalizePiece(ffmpeg, at('moves24.mp4'), at('join-m.mp4'), size, 1, match);
  // Eased in from the clip's last frame over EASE_IN seconds: Copy moves refits her to the
  // driving video's body at its first frame, a little off the still (a jump of 7× the frame-to-
  // frame change at the join, live).
  await run(ffmpeg, [
    '-y',
    '-loop',
    '1',
    '-t',
    String(EASE_IN),
    '-framerate',
    '24',
    '-i',
    at('seam.png'),
    '-i',
    at('join-m.mp4'),
    '-filter_complex',
    `[0:v]scale=${size.width}:${size.height},setsar=1,fps=24,settb=1/24,format=yuv420p[a];[1:v]fps=24,settb=1/24,format=yuv420p[b];[a][b]xfade=transition=fade:duration=${EASE_IN}:offset=0[v]`,
    '-map',
    '[v]',
    '-map',
    '1:a',
    '-c:v',
    'libx264',
    '-crf',
    '14',
    '-pix_fmt',
    'yuv420p',
    '-c:a',
    'copy',
    at('join-b.mp4'),
  ]);
  const second = await probe(ffmpeg, at('join-b.mp4'));
  const seconds = second.frames / 24;
  // Sound: the clip's, then room tone where it had any (silence stays silence), crossfaded.
  const tone = original.audio
    ? `${ROOM_TONE}:duration=${(seconds + 0.5).toFixed(3)},volume=1[tone];[0:a][tone]acrossfade=d=0.3:c1=tri:c2=tri,atrim=end=${((first.frames + second.frames) / 24).toFixed(3)}[a]`
    : `[0:a][1:a]concat=n=2:v=0:a=1[a]`;
  await run(ffmpeg, [
    '-y',
    '-i',
    at('join-a.mp4'),
    '-i',
    at('join-b.mp4'),
    '-filter_complex',
    `[0:v][1:v]concat=n=2:v=1:a=0[v];${tone}`,
    '-map',
    '[v]',
    '-map',
    '[a]',
    '-c:v',
    'libx264',
    '-crf',
    '18',
    '-pix_fmt',
    'yuv420p',
    '-c:a',
    'aac',
    '-b:a',
    '160k',
    '-movflags',
    '+faststart',
    input.out,
  ]);
  const done = await probe(ffmpeg, input.out);
  await fs
    .rm(/* turbopackIgnore: true */ at('moves24.mp4'), { force: true })
    .catch(() => undefined);
  return { seconds: Math.round((done.frames / 24) * 10) / 10 };
}

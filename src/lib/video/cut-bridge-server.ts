/**
 * The frame a Cut bridge starts or ends on (cut-bridge.ts), as a ComfyUI input: a still shot as
 * it is, a clip's first or last frame. Animated WebP (WAN / LTX clips) is read with sharp — ffmpeg
 * misreads its frames; MP4 / WebM with ffmpeg.
 */

import { linkToolOutput } from '@/lib/adult/tool-output-server';
import { promises as fs } from 'node:fs';
import { randomUUID } from 'node:crypto';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { uploadComfyInputContent } from '../comfyui/comfy-input-upload-server';
import { filmTempOsDir, resolveFfmpegBinary } from './server-encode';
import { endsWithPage } from '../server/page-child-server';

/** A clip's first or last frame, or the frame at a second (a freeze frame). */
export type CutBridgeEdge = 'first' | 'last' | { atSec: number };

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

function looksLikeVideo(bytes: Uint8Array, contentType?: string): boolean {
  if (/^video\//i.test(contentType ?? '')) return true;
  // ISO-BMFF ("ftyp" at 4) or Matroska / WebM (1A 45 DF A3).
  const ftyp = bytes.length > 12 && String.fromCharCode(...bytes.slice(4, 8)) === 'ftyp';
  const ebml = bytes[0] === 0x1a && bytes[1] === 0x45 && bytes[2] === 0xdf && bytes[3] === 0xa3;
  return ftyp || ebml;
}

/** The page of an animated picture shown at `atSec` (its per-page delays in ms). */
export function animatedPageAt(delays: readonly number[], pages: number, atSec: number): number {
  let elapsed = 0;
  for (let page = 0; page < pages; page += 1) {
    elapsed += (delays[page] ?? 100) / 1000;
    if (atSec < elapsed) return page;
  }
  return Math.max(0, pages - 1);
}

/** One frame of the shot as PNG bytes: a still as it is, a clip's first or last frame. */
export async function shotFramePng(
  bytes: Uint8Array,
  edge: CutBridgeEdge,
  contentType?: string
): Promise<Uint8Array> {
  return (await shotEdgeFrame(bytes, edge, contentType)).png;
}

/**
 * One frame of the shot as PNG bytes — a still as it is; a clip's first frame, its frame at a
 * second, or (for `last`) the sharpest of its last frames with that frame's index and the clip's
 * frame rate: a bridge starts on it, and Cut ends the clip on it by its index (film/join-frame.ts).
 * A clip's true last frame is often blurred as it eases out, and the bridge would carry the blur.
 */
export async function shotEdgeFrame(
  bytes: Uint8Array,
  edge: CutBridgeEdge,
  contentType?: string
): Promise<{ png: Uint8Array; frame?: number; fps?: number }> {
  const sharp = (await import('sharp')).default;
  if (!looksLikeVideo(bytes, contentType)) {
    // A still, or an animated WebP / GIF clip: sharp reads its pages.
    const meta = await sharp(bytes, { animated: true }).metadata();
    const pages = meta.pages ?? 1;
    if (edge === 'last' && pages > 1) {
      const { sharpness } = await import('../clip/continue-server');
      const { CHAIN_FRAME_WINDOW, sharpestFrameIndex } = await import('../clip/end-frame');
      const first = Math.max(0, pages - CHAIN_FRAME_WINDOW);
      const scores: number[] = [];
      for (let page = first; page < pages; page += 1) {
        scores.push(await sharpness(sharp, await sharp(bytes, { page }).png().toBuffer()));
      }
      const best = sharpestFrameIndex(scores);
      const page = best < 0 ? pages - 1 : first + best;
      const delayMs = meta.delay?.[page] ?? 100;
      return {
        png: new Uint8Array(await sharp(bytes, { page }).png().toBuffer()),
        frame: page,
        fps: Math.round((1000 / (delayMs > 0 ? delayMs : 100)) * 1000) / 1000,
      };
    }
    const page =
      edge === 'last'
        ? pages - 1
        : edge === 'first'
          ? 0
          : animatedPageAt(meta.delay ?? [], pages, edge.atSec);
    return { png: new Uint8Array(await sharp(bytes, { page }).png().toBuffer()) };
  }
  const ffmpeg = await resolveFfmpegBinary();
  if (!ffmpeg) throw new Error('ffmpeg is not available on this server.');
  const dir = path.join(/* turbopackIgnore: true */ filmTempOsDir(), `bridge-${randomUUID()}`);
  await fs.mkdir(/* turbopackIgnore: true */ dir, { recursive: true });
  try {
    const clip = path.join(/* turbopackIgnore: true */ dir, 'clip');
    await fs.writeFile(/* turbopackIgnore: true */ clip, bytes);
    if (edge === 'last') {
      const { sharpestEndFrameOfFile } = await import('../clip/continue-server');
      const end = await sharpestEndFrameOfFile(ffmpeg, clip, dir);
      return {
        png: new Uint8Array(await fs.readFile(/* turbopackIgnore: true */ end.png)),
        frame: end.frame,
        fps: end.fps,
      };
    }
    const png = path.join(/* turbopackIgnore: true */ dir, 'frame.png');
    await run(
      ffmpeg,
      edge === 'first'
        ? ['-y', '-v', 'error', '-i', clip, '-frames:v', '1', png]
        : [
            '-y',
            '-v',
            'error',
            '-ss',
            Math.max(0, edge.atSec).toFixed(3),
            '-i',
            clip,
            '-frames:v',
            '1',
            png,
          ]
    );
    return { png: new Uint8Array(await fs.readFile(/* turbopackIgnore: true */ png)) };
  } finally {
    await fs.rm(/* turbopackIgnore: true */ dir, { recursive: true, force: true }).catch(() => {});
  }
}

/** The shot's frame uploaded to ComfyUI's input folder → its filename (and, for a clip's last, its frame). */
export async function uploadCutBridgeFrame(input: {
  url: string;
  edge: CutBridgeEdge;
  baseUrl: string;
  requestOrigin?: string;
  userId?: string | null;
}): Promise<{ filename: string; frame?: number; fps?: number }> {
  const { fetchFilmShotBytes } = await import('./shot-fetch');
  const fetched = await fetchFilmShotBytes({
    url: input.url,
    requestOrigin: input.requestOrigin,
    userId: input.userId,
  });
  const { png, frame, fps } = await shotEdgeFrame(
    new Uint8Array(fetched.buffer),
    input.edge,
    fetched.contentType
  );
  const uploaded = await uploadComfyInputContent({
    baseUrl: input.baseUrl,
    bytes: png,
    filename: `castcut-${typeof input.edge === 'string' ? `bridge-${input.edge}` : 'freeze'}.png`,
    mimeType: 'image/png',
  });
  // Held while its source is (adult/tool-output-server.ts).
  linkToolOutput(input.userId, { url: input.url, bytes: fetched.buffer }, [
    { ...uploaded, filename: uploaded.name },
  ]);
  return { filename: uploaded.name, ...(frame !== undefined && fps ? { frame, fps } : {}) };
}

/**
 * Server: "Add voice" on a finished clip (ltx25-renderer buildLtx25DubGraph). The clip (WAN's
 * animated WebP or an MP4) becomes a 24 fps MP4 of 8k+1 frames, goes to ComfyUI's input, and
 * LTX-2.5 writes only its soundtrack. Returns the new MP4's ComfyUI view URL.
 */

import { linkToolJobOutput, type ToolOutputSource } from '@/lib/adult/tool-output-server';
import { renderSeed } from '../comfyui/test-seed';
import { promises as fs } from 'node:fs';
import { writeClipSource } from './clip-source-server';
import { randomUUID } from 'node:crypto';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { uploadComfyInputContent } from '../comfyui/comfy-input-upload-server';
import {
  comfyBaseUrl,
  runComfyUtilityGraph,
  type ComfyImageRef,
} from '../comfyui/comfy-utility-graph-server';
import {
  buildLtx25DubGraph,
  dubPrompt,
  LTX25_DUB_SAVE_NODE,
  LTX25_FPS,
  ltx25DubFrames,
} from '../video/ltx25-renderer';
import { filmTempOsDir, resolveFfmpegBinary } from '../video/server-encode';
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

/** ffmpeg args: the picture copied, the sound brought to −23 LUFS. */
export function dubLevelArgs(input: string, output: string): string[] {
  return [
    '-y',
    '-v',
    'error',
    '-i',
    input,
    '-c:v',
    'copy',
    '-af',
    'loudnorm=I=-23:LRA=11:TP=-1.5',
    '-c:a',
    'aac',
    '-b:a',
    '160k',
    output,
  ];
}

/** Long side of the frozen encode: the audio pass needs to see the motion, not every pixel. */
const DUB_LONG_SIDE = 544;

/** Encode size from the clip's size: long side DUB_LONG_SIDE, both sides multiples of 32. */
export function dubEncodeSize(width: number, height: number): { width: number; height: number } {
  const w = Math.max(1, width);
  const h = Math.max(1, height);
  const scale = DUB_LONG_SIDE / Math.max(w, h);
  const snap = (value: number) => Math.max(32, Math.round((value * scale) / 32) * 32);
  return { width: snap(w), height: snap(h) };
}

export async function dubClipWithVoice(input: {
  clipUrl: string;
  scene: string;
  line?: string;
  heat?: 'clean' | 'flirty' | 'sensual' | 'explicit';
  lead?: 'woman' | 'man';
  /** Where the clip happens — its ambience (dubPrompt). */
  place?: string;
  /** The soundtrack prompt in place of dubPrompt's (Dub: the line in another language). */
  soundPrompt?: string;
  comfyUrl?: string;
  requestOrigin?: string;
  userId?: string | null;
  seed?: number;
  /** What else the clip was made from, when its address doesn't say (Extend's inline copy). */
  alsoFrom?: readonly ToolOutputSource[];
  /** The request's signal: aborted, this run's prompt is taken off ComfyUI's queue. */
  signal?: AbortSignal;
}): Promise<string> {
  const ffmpeg = await resolveFfmpegBinary();
  if (!ffmpeg) throw new Error('ffmpeg is not available on this server.');
  const { fetchFilmShotBytes } = await import('../video/shot-fetch');
  const fetched = await fetchFilmShotBytes({
    url: input.clipUrl,
    requestOrigin: input.requestOrigin,
    userId: input.userId,
  });
  // Held while any of these is (adult/tool-output-server.ts). An inline copy has no address.
  const sources: ToolOutputSource[] = [
    {
      ...(input.clipUrl.startsWith('data:') ? {} : { url: input.clipUrl }),
      bytes: fetched.buffer,
      readFrom: fetched.readFrom,
    },
    ...(input.alsoFrom ?? []),
  ];
  const dir = path.join(/* turbopackIgnore: true */ filmTempOsDir(), `dub-${randomUUID()}`);
  await fs.mkdir(/* turbopackIgnore: true */ dir, { recursive: true });
  try {
    const source = path.join(/* turbopackIgnore: true */ dir, 'clip.bin');
    const at24 = path.join(/* turbopackIgnore: true */ dir, 'at24.mp4');
    const cut = path.join(/* turbopackIgnore: true */ dir, 'dub-input.mp4');
    await writeClipSource(ffmpeg, fetched.buffer, source);
    const encode = ['-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-an'];
    // Pass 1: 24 fps, and count what came out; pass 2: cut to an 8k+1 frame count.
    const log = await run(ffmpeg, [
      '-y',
      '-i',
      source,
      '-vf',
      `fps=${LTX25_FPS},scale=trunc(iw/2)*2:trunc(ih/2)*2`,
      ...encode,
      at24,
    ]);
    const probe = await run(ffmpeg, ['-i', at24, '-map', '0:v:0', '-f', 'null', '-']).catch(error =>
      String(error instanceof Error ? error.message : error)
    );
    const frames = Number([...probe.matchAll(/frame=\s*(\d+)/g)].at(-1)?.[1] ?? 0);
    const size = (log + probe).match(/,\s(\d{2,5})x(\d{2,5})[\s,[]/);
    if (!frames || !size) throw new Error('Could not read that clip.');
    const dubFrames = ltx25DubFrames(frames);
    await run(ffmpeg, ['-y', '-i', at24, '-frames:v', String(dubFrames), ...encode, cut]);
    const baseUrl = comfyBaseUrl(input.comfyUrl);
    const uploaded = await uploadComfyInputContent({
      baseUrl,
      bytes: new Uint8Array(await fs.readFile(/* turbopackIgnore: true */ cut)),
      filename: 'castcut-dub.mp4',
      mimeType: 'video/mp4',
      madeFrom: { sources },
    });
    let promptId = '';
    const run2 = await runComfyUtilityGraph<ComfyImageRef>({
      baseUrl,
      label: 'add-voice',
      onQueued: id => (promptId = id),
      timeoutMs: 240_000,
      signal: input.signal,
      prompt: buildLtx25DubGraph({
        video: uploaded.name,
        prompt: input.soundPrompt?.trim() || dubPrompt(input),
        frames: dubFrames,
        ...dubEncodeSize(Number(size[1]), Number(size[2])),
        seed: input.seed ?? renderSeed('dub'),
        prefix: 'Castcut-voiced',
      }),
      read: entry => {
        const out = (
          entry.outputs?.[LTX25_DUB_SAVE_NODE] as { images?: ComfyImageRef[] } | undefined
        )?.images?.[0];
        return out?.filename ? out : undefined;
      },
    });
    const clip = run2.result;
    if (!clip) throw new Error('Add voice finished without a clip — check the ComfyUI log.');
    linkToolJobOutput(input.userId, promptId, sources, [clip]);
    // Wordless dubs come out quiet (about −50 dB mean live): bring the sound up to a steady level,
    // picture copied as it is, and keep that as the clip (a ComfyUI input).
    const view = new URLSearchParams({
      filename: clip.filename,
      subfolder: clip.subfolder ?? '',
      type: clip.type || 'output',
    });
    const raw = path.join(/* turbopackIgnore: true */ dir, 'voiced.mp4');
    const level = path.join(/* turbopackIgnore: true */ dir, 'voiced-level.mp4');
    const response = await fetch(`${baseUrl}/view?${view.toString()}`);
    if (!response.ok) return `/api/comfyui/view?${view.toString()}`;
    await fs.writeFile(/* turbopackIgnore: true */ raw, Buffer.from(await response.arrayBuffer()));
    try {
      await run(ffmpeg, dubLevelArgs(raw, level));
    } catch {
      return `/api/comfyui/view?${view.toString()}`;
    }
    const kept = await uploadComfyInputContent({
      baseUrl,
      bytes: new Uint8Array(await fs.readFile(/* turbopackIgnore: true */ level)),
      filename: 'castcut-voiced.mp4',
      mimeType: 'video/mp4',
      madeFrom: { owner: input.userId ?? null, sources },
    });
    return `/api/comfyui/view?${new URLSearchParams({ filename: kept.name, type: 'input' }).toString()}`;
  } finally {
    await fs
      .rm(/* turbopackIgnore: true */ dir, { recursive: true, force: true })
      .catch(() => undefined);
  }
}

/**
 * Server: "Make more realistic" (realism.ts). The clip is cut into WAN-sized chunks with ffmpeg,
 * each chunk is re-rendered on ComfyUI (one heavy job at a time), and the results are crossfaded
 * back into one MP4 with the clip's own sound. Returns the new clip's ComfyUI view URL (an input
 * file; the caller keeps it in the Gallery).
 */

import { renderSeed } from '../comfyui/test-seed';
import { promises as fs } from 'node:fs';
import { writeClipSource } from './clip-source-server';
import { randomUUID } from 'node:crypto';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { uploadComfyInputContent } from '../comfyui/comfy-input-upload-server';
import { comfyBaseUrl, type ComfyImageRef } from '../comfyui/comfy-utility-graph-server';
import {
  freeComfyAndSettle,
  requireComfyModels,
  runHeavyComfyGraph,
} from '../server/heavy-graph-server';
import {
  buildClipRealismGraph,
  CLIP_REALISM_DENOISE,
  CLIP_REALISM_MODELS,
  CLIP_REALISM_SAVE_NODE,
  clipRealismChunks,
  clipRealismJoinFilter,
  clipRealismSize,
  type ClipRealismChunk,
  type ClipRealismStrength,
} from './realism';
import { readClipStream } from './finish-server';
import { filmTempOsDir, resolveFfmpegBinary } from '../video/server-encode';
import { throwIfCancelled, type ClipJobContext } from './clip-jobs-server';
import { ffmpegFailureMessage } from './clip-jobs';
import type { ToolOutputSource } from '@/lib/adult/tool-output-server';

function run(bin: string, args: string[], signal?: AbortSignal): Promise<string> {
  return new Promise((resolve, reject) => {
    const child = spawn(bin, args, { stdio: ['ignore', 'ignore', 'pipe'], signal });
    let stderr = '';
    child.stderr.on('data', chunk => {
      stderr += String(chunk);
    });
    child.on('error', reject);
    child.on('close', code => {
      if (code === 0) return resolve(stderr);
      if (!signal?.aborted) console.error('[clip] ffmpeg failed:', stderr.trim().slice(-4000));
      // The short reason for people; the whole log rides along for callers that parse it.
      reject(Object.assign(new Error(ffmpegFailureMessage(stderr, code)), { stderr }));
    });
  });
}

/** A failed run's full ffmpeg log (stream lines included), for parsing. */
function ffmpegLog(error: unknown): string {
  const stderr = (error as { stderr?: unknown } | null)?.stderr;
  return typeof stderr === 'string'
    ? stderr
    : String(error instanceof Error ? error.message : error);
}

/** Frames decoded, from ffmpeg's last progress line ("frame=  243 …"). */
export function readFrameCount(log: string): number | null {
  const matches = [...log.matchAll(/frame=\s*(\d+)/g)];
  const last = matches.at(-1)?.[1];
  return last ? Number(last) : null;
}

/** A finished clip to re-render in chunks, and the job running it. */
export type ChunkedClipInput = {
  clipUrl: string;
  entryId?: string;
  comfyUrl?: string;
  requestOrigin?: string;
  userId?: string | null;
  seed?: number;
  /** The background job's signal and progress (clip-jobs-server.ts). */
  job?: ClipJobContext;
};

/**
 * How a chunked re-render runs (Make more realistic; Restyle and Remove on VACE, vace-server.ts):
 * the models it needs, its words, and the graph for one chunk.
 */
export type ChunkedRerender = {
  /** Its name in a missing-models message. */
  label: string;
  models: Array<{ folder: string; file: string }>;
  /** "Re-rendering" part 2 of 4. */
  verb: string;
  /** Each chunk's upload name, and the result's. */
  uploadName: string;
  outName: string;
  saveNode: string;
  /**
   * Once, after the models check (a mask uploaded, the clip described): passed to every chunk's
   * graph. `source` is the whole clip on disk.
   */
  prepare?: (context: ChunkedRerenderContext) => Promise<Record<string, string>>;
  /**
   * Per chunk, before its graph (a tracked mask's slice cut and uploaded): merged over `prepare`'s
   * values for that chunk's graph.
   */
  perChunk?: (
    chunk: ClipRealismChunk & { index: number },
    context: ChunkedRerenderContext & {
      extra: Record<string, string>;
      /** The chunk before, as rendered (its file and first source frame); none for the first. */
      previous?: { file: string; start: number };
    }
  ) => Promise<Record<string, string>>;
  /**
   * Unload ComfyUI's models when done (or failed): VACE's two 14B experts stayed in RAM after a
   * job (~30 GB), and the next one took the machine to 3 GB free (2026-11-04).
   */
  freeAfter?: boolean;
  graph: (chunk: {
    video: string;
    width: number;
    height: number;
    fps: number;
    /** Frames rendered (4k + 1). */
    frames: number;
    seed: number;
    extra: Record<string, string>;
  }) => Record<string, unknown>;
};

/** What `prepare` and `perChunk` get: the clip on disk, how big it renders, and a chunk cutter. */
export type ChunkedRerenderContext = {
  baseUrl: string;
  source: string;
  ffmpeg: string;
  /** The job's work folder (removed when it ends). */
  dir: string;
  size: { width: number; height: number };
  fps: number;
  /** The clip, for an upload made from it (or from a part made of it): madeFrom. */
  clipSource: { sources: ToolOutputSource };
  signal?: AbortSignal;
  /** Cuts `chunk`'s frames out of `from` (a video as long as the clip) into `to`, as the clip's own. */
  cut: (from: string, to: string, chunk: ClipRealismChunk) => Promise<void>;
};

export function makeClipRealistic(
  input: ChunkedClipInput & { strength: ClipRealismStrength }
): Promise<string> {
  return rerenderClipInChunks(input, {
    label: 'Make more realistic',
    models: [
      { folder: 'diffusion_models', file: CLIP_REALISM_MODELS.unet },
      { folder: 'loras', file: CLIP_REALISM_MODELS.lora },
      { folder: 'text_encoders', file: CLIP_REALISM_MODELS.textEncoder },
      { folder: 'vae', file: CLIP_REALISM_MODELS.vae },
    ],
    verb: 'Re-rendering',
    uploadName: 'castcut-realism',
    outName: 'castcut-realistic.mp4',
    saveNode: CLIP_REALISM_SAVE_NODE,
    graph: chunk =>
      buildClipRealismGraph({
        video: chunk.video,
        width: chunk.width,
        height: chunk.height,
        fps: chunk.fps,
        denoise: CLIP_REALISM_DENOISE[input.strength],
        seed: chunk.seed,
        prefix: 'Castcut-realism-part',
      }),
  });
}

/**
 * The clip cut into WAN-sized chunks (clipRealismChunks), each re-rendered on ComfyUI by `how`'s
 * graph (one heavy job at a time), crossfaded back over their shared frames with the clip's own
 * sound. Returns the new clip's ComfyUI view URL (an input file).
 */
export async function rerenderClipInChunks(
  input: ChunkedClipInput,
  how: ChunkedRerender
): Promise<string> {
  const signal = input.job?.signal;
  const progress = input.job?.progress ?? (() => undefined);
  const ffmpeg = await resolveFfmpegBinary();
  if (!ffmpeg) throw new Error('ffmpeg is not available on this server.');
  const { fetchFilmShotBytes } = await import('../video/shot-fetch');
  const fetched = await fetchFilmShotBytes({
    url: input.clipUrl,
    entryId: input.entryId,
    requestOrigin: input.requestOrigin,
    userId: input.userId,
  });
  const dir = path.join(/* turbopackIgnore: true */ filmTempOsDir(), `realism-${randomUUID()}`);
  await fs.mkdir(/* turbopackIgnore: true */ dir, { recursive: true });
  const file = (name: string) => path.join(/* turbopackIgnore: true */ dir, name);
  try {
    const source = file('clip.bin');
    await writeClipSource(ffmpeg, fetched.buffer, source);
    const probe = await run(
      ffmpeg,
      ['-i', source, '-map', '0:v:0', '-f', 'null', '-'],
      signal
    ).catch(error => ffmpegLog(error));
    const stream = readClipStream(probe);
    const total = readFrameCount(probe);
    if (!stream || !total) throw new Error('Could not read that clip.');
    // WAN's WebP reads as 16.13 fps (frame delays in whole milliseconds): it is 16.
    const whole = Math.round(stream.fps);
    const fps = Math.abs(stream.fps - whole) < 0.25 ? whole : stream.fps;
    const chunks = clipRealismChunks(total);
    if (!chunks.length) throw new Error('That clip is too short to re-render.');
    const size = clipRealismSize(stream.width, stream.height);
    // One step per chunk, then the join.
    progress({ total: chunks.length + 1, note: 'Checking the models…' });

    const baseUrl = comfyBaseUrl(input.comfyUrl);
    await requireComfyModels(baseUrl, how.label, how.models);
    const cut = async (from: string, to: string, chunk: ClipRealismChunk) => {
      const pad = chunk.rendered - chunk.frames;
      await run(
        ffmpeg,
        [
          '-y',
          '-i',
          from,
          '-vf',
          [
            `select='between(n\\,${chunk.start}\\,${chunk.start + chunk.frames - 1})'`,
            'setpts=N/FRAME_RATE/TB',
            ...(pad > 0 ? [`tpad=stop_mode=clone:stop=${pad}`] : []),
            'scale=trunc(iw/2)*2:trunc(ih/2)*2',
          ].join(','),
          '-an',
          '-r',
          String(fps),
          '-c:v',
          'libx264',
          '-crf',
          '12',
          '-pix_fmt',
          'yuv420p',
          to,
        ],
        signal
      );
    };
    const context: ChunkedRerenderContext = {
      baseUrl,
      source,
      ffmpeg,
      dir,
      size,
      fps,
      clipSource: {
        sources: {
          url: input.clipUrl,
          entryId: input.entryId,
          bytes: fetched.buffer,
          readFrom: fetched.readFrom,
        },
      },
      signal,
      cut,
    };
    const extra = how.prepare ? await how.prepare(context) : {};

    // One seed for every chunk, so the shared frames match where they crossfade.
    const seed = input.seed ?? renderSeed('realism');
    const rendered: string[] = [];
    for (const [index, chunk] of chunks.entries()) {
      throwIfCancelled(signal);
      progress({
        done: index,
        note:
          chunks.length > 1
            ? `${how.verb} part ${index + 1} of ${chunks.length}`
            : `${how.verb} the clip`,
      });
      const part = file(`chunk-${index}.mp4`);
      await cut(source, part, chunk);
      const before = index > 0 ? chunks[index - 1] : undefined;
      const previous =
        before && rendered[index - 1]
          ? { file: rendered[index - 1]!, start: before.start }
          : undefined;
      const chunkExtra = how.perChunk
        ? {
            ...extra,
            ...(await how.perChunk({ ...chunk, index }, { ...context, extra, previous })),
          }
        : extra;
      const uploaded = await uploadComfyInputContent({
        baseUrl,
        bytes: new Uint8Array(await fs.readFile(/* turbopackIgnore: true */ part)),
        filename: `${how.uploadName}-${index}.mp4`,
        mimeType: 'video/mp4',
        madeFrom: context.clipSource,
      });
      const result = await runHeavyComfyGraph<ComfyImageRef>({
        baseUrl,
        comfyUrl: input.comfyUrl,
        label: 'clip-realism',
        priority: 'queue',
        // One 81-frame chunk on WAN 14B takes a few minutes; leave room for a cold model load.
        timeoutMs: 20 * 60_000,
        signal,
        prompt: how.graph({
          video: uploaded.name,
          ...size,
          fps,
          frames: chunk.rendered,
          seed,
          extra: chunkExtra,
        }),
        read: entry => {
          const out = (entry.outputs?.[how.saveNode] as { images?: ComfyImageRef[] } | undefined)
            ?.images?.[0];
          return out?.filename ? out : undefined;
        },
      });
      const out = result.result;
      if (!out) throw new Error('A chunk ended without a clip — check the ComfyUI log.');
      const view = new URLSearchParams({
        filename: out.filename,
        subfolder: out.subfolder ?? '',
        type: out.type || 'output',
      });
      const response = await fetch(`${baseUrl}/view?${view.toString()}`);
      if (!response.ok) throw new Error(`Could not read chunk ${index + 1} from ComfyUI.`);
      const done = file(`rendered-${index}.mp4`);
      await fs.writeFile(
        /* turbopackIgnore: true */ done,
        Buffer.from(await response.arrayBuffer())
      );
      rendered.push(done);
    }

    throwIfCancelled(signal);
    progress({ done: chunks.length, note: 'Joining the parts and putting the sound back' });
    // Join: chunks crossfaded over their shared frames, the clip's own sound (if any) put back.
    const joined = file('realistic.mp4');
    await run(
      ffmpeg,
      [
        '-y',
        ...rendered.flatMap(part => ['-i', part]),
        '-i',
        source,
        '-filter_complex',
        clipRealismJoinFilter(chunks, fps),
        '-map',
        '[out]',
        '-map',
        `${rendered.length}:a?`,
        '-c:v',
        'libx264',
        '-crf',
        '14',
        '-pix_fmt',
        'yuv420p',
        '-c:a',
        'aac',
        '-b:a',
        '192k',
        '-shortest',
        joined,
      ],
      signal
    );
    const uploaded = await uploadComfyInputContent({
      baseUrl,
      bytes: new Uint8Array(await fs.readFile(/* turbopackIgnore: true */ joined)),
      filename: how.outName,
      mimeType: 'video/mp4',
      // Held while its source is (adult/tool-output-server.ts).
      madeFrom: {
        owner: input.userId ?? null,
        sources: {
          url: input.clipUrl,
          entryId: input.entryId,
          bytes: fetched.buffer,
          readFrom: fetched.readFrom,
        },
      },
    });
    const view = new URLSearchParams({
      filename: uploaded.name,
      subfolder: uploaded.subfolder ?? '',
      type: 'input',
    });
    return `/api/comfyui/view?${view.toString()}`;
  } finally {
    await fs
      .rm(/* turbopackIgnore: true */ dir, { recursive: true, force: true })
      .catch(() => undefined);
    if (how.freeAfter) await freeComfyAndSettle(input.comfyUrl);
  }
}

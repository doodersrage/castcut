/**
 * Server: "Lip-sync to a recording" (lip-sync.ts). The recording (a browser recording, MP3, WAV,
 * or a clip's own sound) becomes a mono WAV of at most LIP_SYNC_MAX_SECONDS in ComfyUI's input,
 * the still goes beside it, and InfiniteTalk renders the still's person saying it. Returns the
 * clip's view URL.
 */

import { linkToolJobOutput } from '@/lib/adult/tool-output-server';
import { renderSeed } from '../comfyui/test-seed';
import { promises as fs } from 'node:fs';
import { randomUUID } from 'node:crypto';
import path from 'node:path';
import { knownSoundSources } from './sound-source-server';
import { uploadComfyInputContent } from '../comfyui/comfy-input-upload-server';
import { comfyBaseUrl, type ComfyImageRef } from '../comfyui/comfy-utility-graph-server';
import { nullUnlessEnded, runEncode } from '../server/encode-run-server';
import { requireComfyModels, runHeavyComfyGraph } from '../server/heavy-graph-server';
import type { ClipJobContext } from '../clip/clip-jobs-server';
import {
  buildLipSyncGraph,
  LIP_SYNC_MAX_SECONDS,
  LIP_SYNC_MODELS,
  LIP_SYNC_SAVE_NODE,
  lipSyncSize,
} from './lip-sync';
import { filmTempOsDir, resolveFfmpegBinary } from '../video/server-encode';
import sharp from 'sharp';
import { castcutCanAnalyze, castcutFaceBoxes, castcutRoutes } from '../castcut/routes-server';

async function run(bin: string, args: string[], signal?: AbortSignal): Promise<string> {
  const { code, stderr } = await runEncode(bin, args, signal);
  if (code === 0) return stderr;
  throw new Error(stderr.trim() || `ffmpeg exited ${code}`);
}

/** "Duration: 00:00:07.48" → 7.48. */
export function readDurationSeconds(log: string): number {
  const match = log.match(/Duration:\s*(\d+):(\d+):(\d+(?:\.\d+)?)/);
  return match ? Number(match[1]) * 3600 + Number(match[2]) * 60 + Number(match[3]) : 0;
}

/**
 * Where to split the picture between two speakers: halfway between the two largest faces'
 * centres (0–1 across), else the middle. Left of it is the first speaker.
 */
export function speakerSplit(
  boxes: ReadonlyArray<{ x: number; y: number; width: number; height: number }>,
  width: number
): number {
  const faces = [...boxes]
    .filter(box => box.width > 0 && box.height > 0)
    .sort((a, b) => b.width * b.height - a.width * a.height)
    .slice(0, 2)
    .map(box => (box.x + box.width / 2) / Math.max(1, width))
    .sort((a, b) => a - b);
  if (faces.length < 2 || faces[1]! - faces[0]! < 0.1) return 0.5;
  return (faces[0]! + faces[1]!) / 2;
}

/** A white-on-black PNG mask: the left (or right) of `split` white. */
async function halfMask(
  width: number,
  height: number,
  split: number,
  side: 'left' | 'right'
): Promise<Uint8Array> {
  const cut = Math.round(width * split);
  const left = side === 'left' ? 255 : 0;
  const pixels = Buffer.alloc(width * height);
  for (let y = 0; y < height; y += 1) {
    pixels.fill(left, y * width, y * width + cut);
    pixels.fill(255 - left, y * width + cut, (y + 1) * width);
  }
  return new Uint8Array(
    await sharp(pixels, { raw: { width, height, channels: 1 } })
      .png()
      .toBuffer()
  );
}

/** A picture's size from ffmpeg's stream line. */
export function readPictureSize(log: string): { width: number; height: number } | null {
  const line = log.split('\n').find(text => /Stream #.*Video:/.test(text));
  const size = line?.match(/,\s(\d{2,5})x(\d{2,5})[\s,[]/);
  return size ? { width: Number(size[1]), height: Number(size[2]) } : null;
}

export async function lipSyncStill(input: {
  audio: Uint8Array;
  /** Two people: the right-hand person's recording, said after the left-hand person's. */
  secondAudio?: Uint8Array;
  stillUrl: string;
  /** What the clip shows ("a woman talking to the camera in a kitchen"). */
  prompt: string;
  comfyUrl?: string;
  requestOrigin?: string;
  userId?: string | null;
  /** The background job's signal and progress (clip/clip-jobs-server.ts). */
  job?: ClipJobContext;
  seed?: number;
}): Promise<string> {
  const ffmpeg = await resolveFfmpegBinary();
  if (!ffmpeg) throw new Error('ffmpeg is not available on this server.');
  const encode = (args: string[]) => run(ffmpeg, args, input.job?.signal);
  const { fetchFilmShotBytes } = await import('../video/shot-fetch');
  const still = await fetchFilmShotBytes({
    url: input.stillUrl,
    requestOrigin: input.requestOrigin,
    userId: input.userId,
  });
  const dir = path.join(/* turbopackIgnore: true */ filmTempOsDir(), `lipsync-${randomUUID()}`);
  await fs.mkdir(/* turbopackIgnore: true */ dir, { recursive: true });
  try {
    const source = path.join(/* turbopackIgnore: true */ dir, 'voice.bin');
    const wav = path.join(/* turbopackIgnore: true */ dir, 'voice.wav');
    const picture = path.join(/* turbopackIgnore: true */ dir, 'still.bin');
    await fs.writeFile(/* turbopackIgnore: true */ source, input.audio);
    await fs.writeFile(/* turbopackIgnore: true */ picture, still.buffer);
    await encode([
      '-y',
      '-i',
      source,
      '-vn',
      '-t',
      String(LIP_SYNC_MAX_SECONDS),
      '-ac',
      '1',
      '-ar',
      '16000',
      wav,
    ]);
    const seconds = readDurationSeconds(
      await encode(['-i', wav, '-f', 'null', '-']).catch(
        error => nullUnlessEnded(error) ?? String(error)
      )
    );
    if (seconds < 0.5) throw new Error('That recording is too short or has no sound.');
    let secondSeconds = 0;
    const secondWav = path.join(/* turbopackIgnore: true */ dir, 'voice-2.wav');
    if (input.secondAudio) {
      const secondSource = path.join(/* turbopackIgnore: true */ dir, 'voice-2.bin');
      await fs.writeFile(/* turbopackIgnore: true */ secondSource, input.secondAudio);
      await encode([
        '-y',
        '-i',
        secondSource,
        '-vn',
        '-t',
        String(Math.max(0.5, LIP_SYNC_MAX_SECONDS - seconds)),
        '-ac',
        '1',
        '-ar',
        '16000',
        secondWav,
      ]);
      secondSeconds = readDurationSeconds(
        await encode(['-i', secondWav, '-f', 'null', '-']).catch(
          error => nullUnlessEnded(error) ?? String(error)
        )
      );
      if (secondSeconds < 0.5)
        throw new Error('The second recording is too short or has no sound.');
    }
    const size = readPictureSize(
      await encode(['-i', picture, '-f', 'null', '-']).catch(
        error => nullUnlessEnded(error) ?? String(error)
      )
    );
    if (!size) throw new Error('Could not read that still.');
    const baseUrl = comfyBaseUrl(input.comfyUrl);
    await requireComfyModels(baseUrl, 'Lip-sync', [
      { folder: 'diffusion_models', file: LIP_SYNC_MODELS.unet },
      {
        folder: 'model_patches',
        file: input.secondAudio ? LIP_SYNC_MODELS.patchTwo : LIP_SYNC_MODELS.patch,
      },
      { folder: 'loras', file: LIP_SYNC_MODELS.lora },
      { folder: 'audio_encoders', file: LIP_SYNC_MODELS.audioEncoder },
      { folder: 'text_encoders', file: LIP_SYNC_MODELS.clip },
      { folder: 'vae', file: LIP_SYNC_MODELS.vae },
    ]);
    // One of the app's own sounds (a read line, a kept voice) is known by its content.
    const said = await knownSoundSources(input.audio);
    const saidSecond = input.secondAudio ? await knownSoundSources(input.secondAudio) : [];
    const [audio, image] = await Promise.all([
      uploadComfyInputContent({
        baseUrl,
        bytes: new Uint8Array(await fs.readFile(/* turbopackIgnore: true */ wav)),
        filename: 'castcut-lipsync.wav',
        mimeType: 'audio/wav',
        // It may have come out of a clip.
        madeFrom: { sources: said },
      }),
      uploadComfyInputContent({
        baseUrl,
        bytes: new Uint8Array(still.buffer),
        filename: 'castcut-lipsync-still.png',
        mimeType: still.contentType || 'image/png',
        madeFrom: {
          sources: { url: input.stillUrl, bytes: still.buffer, readFrom: still.readFrom },
        },
      }),
    ]);
    const genSize = lipSyncSize(size.width, size.height);
    let second: { audio: string; mask1: string; mask2: string } | undefined;
    if (input.secondAudio) {
      let split = 0.5;
      try {
        const routes = await castcutRoutes(baseUrl);
        if (castcutCanAnalyze(routes, 'face-boxes')) {
          const turns = await castcutFaceBoxes(baseUrl, {
            image: { data: Buffer.from(still.buffer).toString('base64') },
            rotations: ['none'],
          });
          split = speakerSplit(turns[0]?.boxes ?? [], size.width);
        }
      } catch {
        // No face boxes: the middle of the picture.
      }
      const [voice2, mask1, mask2] = await Promise.all([
        uploadComfyInputContent({
          baseUrl,
          bytes: new Uint8Array(await fs.readFile(/* turbopackIgnore: true */ secondWav)),
          filename: 'castcut-lipsync-2.wav',
          mimeType: 'audio/wav',
          madeFrom: { sources: saidSecond },
        }),
        uploadComfyInputContent({
          baseUrl,
          bytes: await halfMask(genSize.width, genSize.height, split, 'left'),
          filename: 'castcut-lipsync-mask-1.png',
          mimeType: 'image/png',
          madeFrom: { noPicture: 'a plain half-and-half mask' },
        }),
        uploadComfyInputContent({
          baseUrl,
          bytes: await halfMask(genSize.width, genSize.height, split, 'right'),
          filename: 'castcut-lipsync-mask-2.png',
          mimeType: 'image/png',
          madeFrom: { noPicture: 'a plain half-and-half mask' },
        }),
      ]);
      second = { audio: voice2.name, mask1: mask1.name, mask2: mask2.name };
    }
    input.job?.progress({ total: 2, done: 1, note: 'Lip-syncing on ComfyUI' });
    let promptId = '';
    const result = await runHeavyComfyGraph<ComfyImageRef>({
      signal: input.job?.signal,
      baseUrl,
      comfyUrl: input.comfyUrl,
      label: 'lip-sync',
      // The last one: a job run again has another id.
      onQueued: id => (promptId = id),
      priority: 'queue',
      timeoutMs: 30 * 60_000,
      prompt: buildLipSyncGraph({
        image: image.name,
        audio: audio.name,
        prompt: input.prompt,
        ...genSize,
        seconds: seconds + secondSeconds,
        second,
        seed: input.seed ?? renderSeed('lip-sync'),
        prefix: 'Castcut-lipsync',
      }),
      read: entry => {
        const out = (
          entry.outputs?.[LIP_SYNC_SAVE_NODE] as { images?: ComfyImageRef[] } | undefined
        )?.images?.[0];
        return out?.filename ? out : undefined;
      },
    });
    const clip = result.result;
    if (!clip) throw new Error('Lip-sync ended without a clip — check the ComfyUI log.');
    // Held while anything it was made from is (adult/tool-output-server.ts).
    linkToolJobOutput(
      input.userId,
      promptId,
      [
        { url: input.stillUrl, bytes: still.buffer, readFrom: still.readFrom },
        ...said,
        ...saidSecond,
      ],
      [clip]
    );
    return `/api/comfyui/view?${new URLSearchParams({
      filename: clip.filename,
      subfolder: clip.subfolder ?? '',
      type: clip.type || 'output',
    }).toString()}`;
  } finally {
    await fs
      .rm(/* turbopackIgnore: true */ dir, { recursive: true, force: true })
      .catch(() => undefined);
  }
}

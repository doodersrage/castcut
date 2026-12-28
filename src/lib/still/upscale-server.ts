/**
 * Server: "Upscale" (still-upscale.ts). The still goes into ComfyUI's input and SeedVR2 brings it
 * to 2× or 4K. Returns the new still's view URL.
 */

import { linkToolOutput } from '@/lib/adult/tool-output-server';
import { renderSeed } from '../comfyui/test-seed';
import sharp from 'sharp';
import { uploadComfyInputContent } from '../comfyui/comfy-input-upload-server';
import { comfyBaseUrl, type ComfyImageRef } from '../comfyui/comfy-utility-graph-server';
import { CLIP_FINISH_MODELS } from '../clip/finish';
import { requireComfyModels, runHeavyComfyGraph } from '../server/heavy-graph-server';
import type { ClipJobContext } from '../clip/clip-jobs-server';
import {
  buildStillUpscaleGraph,
  STILL_UPSCALE_SAVE_NODE,
  stillUpscaleSize,
  type StillUpscaleTarget,
} from './upscale';

export class StillAlreadyLargeError extends Error {}

export async function upscaleStill(input: {
  stillUrl: string;
  target: StillUpscaleTarget;
  comfyUrl?: string;
  requestOrigin?: string;
  userId?: string | null;
  /** The background job's signal and progress (clip/clip-jobs-server.ts). */
  job?: ClipJobContext;
  seed?: number;
}): Promise<string> {
  const { fetchFilmShotBytes } = await import('../video/shot-fetch');
  const still = await fetchFilmShotBytes({
    url: input.stillUrl,
    requestOrigin: input.requestOrigin,
    userId: input.userId,
  });
  const meta = await sharp(still.buffer).metadata();
  if (!meta.width || !meta.height) throw new Error('Could not read that still.');
  const size = stillUpscaleSize(meta.width, meta.height, input.target);
  if (!size) throw new StillAlreadyLargeError('This still is already that size.');
  const baseUrl = comfyBaseUrl(input.comfyUrl);
  await requireComfyModels(baseUrl, 'Upscale', [
    { folder: 'diffusion_models', file: CLIP_FINISH_MODELS.seedvr },
    { folder: 'vae', file: CLIP_FINISH_MODELS.seedvrVae },
  ]);
  const uploaded = await uploadComfyInputContent({
    baseUrl,
    bytes: new Uint8Array(still.buffer),
    filename: 'castcut-upscale.png',
    mimeType: still.contentType || 'image/png',
    madeFrom: { sources: { url: input.stillUrl, bytes: still.buffer, readFrom: still.readFrom } },
  });
  input.job?.progress({ total: 2, done: 1, note: 'Upscaling on ComfyUI' });
  const result = await runHeavyComfyGraph<ComfyImageRef>({
    signal: input.job?.signal,
    baseUrl,
    comfyUrl: input.comfyUrl,
    label: 'upscale',
    priority: 'queue',
    timeoutMs: 15 * 60_000,
    prompt: buildStillUpscaleGraph({
      image: uploaded.name,
      ...size,
      seed: input.seed ?? renderSeed('upscale'),
      prefix: 'Castcut-upscaled',
    }),
    read: entry => {
      const out = (
        entry.outputs?.[STILL_UPSCALE_SAVE_NODE] as { images?: ComfyImageRef[] } | undefined
      )?.images?.[0];
      return out?.filename ? out : undefined;
    },
  });
  const image = result.result;
  if (!image) throw new Error('Upscale ended without a picture — check the ComfyUI log.');
  // Held while its source is (adult/tool-output-server.ts).
  linkToolOutput(
    input.userId,
    { url: input.stillUrl, bytes: still.buffer, readFrom: still.readFrom },
    [image]
  );
  return `/api/comfyui/view?${new URLSearchParams({
    filename: image.filename,
    subfolder: image.subfolder ?? '',
    type: image.type || 'output',
  }).toString()}`;
}

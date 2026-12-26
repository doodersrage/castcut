/**
 * Server: put a seat into the still before Copy moves (motion-seat.ts) — a plain edit on the
 * installed Qwen Rapid AIO checkpoint, as Sketch does. Returns the edited picture's bytes, or null
 * when the checkpoint is missing (the clip then runs on the still as it is). Out of GPU memory it
 * frees and tries once more (runHeavyComfyGraph); a second failure throws, and the caller falls back.
 */

import { renderSeed } from '../comfyui/test-seed';
import sharp from 'sharp';
import { uploadComfyInputContent } from '../comfyui/comfy-input-upload-server';
import { linkToolOutput, type ToolOutputSource } from '../adult/tool-output-server';
import type { ComfyImageRef } from '../comfyui/comfy-utility-graph-server';
import { runHeavyComfyGraph } from '../server/heavy-graph-server';
import { buildRelightGraph, RELIGHT_SAVE_NODE, relightSize } from '../edit/relight';
import { pickRelightCheckpoint } from '../edit/relight-server';
import { seatStillPrompt } from './motion-seat';

export async function seatStill(input: {
  baseUrl: string;
  comfyUrl?: string;
  still: Uint8Array;
  /** What the still was read from, and for whom: the edit is held while that is. */
  madeFrom: ToolOutputSource;
  userId?: string | null;
  contentType?: string;
  seat: string;
  signal?: AbortSignal;
  seed?: number;
  /** Out of GPU memory, about to free and try again. */
  onRetry?: () => void;
}): Promise<{ bytes: Uint8Array; contentType: string } | null> {
  const listed = await fetch(`${input.baseUrl}/models/checkpoints`, {
    signal: AbortSignal.timeout(8000),
  }).catch(() => null);
  const names = listed?.ok ? ((await listed.json()) as unknown) : [];
  const checkpoint = pickRelightCheckpoint(Array.isArray(names) ? names.map(String) : []);
  if (!checkpoint) return null;
  const meta = await sharp(input.still).metadata();
  if (!meta.width || !meta.height) return null;
  const uploaded = await uploadComfyInputContent({
    baseUrl: input.baseUrl,
    bytes: input.still,
    filename: 'castcut-moves-seat.png',
    mimeType: input.contentType || 'image/png',
  });
  // The edit's own file follows the copy it is made from.
  linkToolOutput(input.userId, input.madeFrom, [{ ...uploaded, filename: uploaded.name }]);
  const result = await runHeavyComfyGraph<ComfyImageRef>({
    baseUrl: input.baseUrl,
    comfyUrl: input.comfyUrl,
    onRetry: input.onRetry,
    label: 'moves-seat',
    signal: input.signal,
    timeoutMs: 10 * 60_000,
    prompt: buildRelightGraph({
      checkpoint,
      image: uploaded.name,
      prompt: seatStillPrompt(input.seat),
      ...relightSize(meta.width, meta.height),
      seed: input.seed ?? renderSeed('motion-seat'),
      prefix: 'Castcut-moves-seat',
      noLora: true,
    }),
    read: entry => {
      const out = (entry.outputs?.[RELIGHT_SAVE_NODE] as { images?: ComfyImageRef[] } | undefined)
        ?.images?.[0];
      return out?.filename ? out : undefined;
    },
  });
  const image = result.result;
  if (!image) return null;
  const view = await fetch(
    `${input.baseUrl}/view?${new URLSearchParams({
      filename: image.filename,
      subfolder: image.subfolder ?? '',
      type: image.type || 'output',
    }).toString()}`,
    { signal: AbortSignal.timeout(30_000) }
  );
  if (!view.ok) return null;
  return {
    bytes: new Uint8Array(await view.arrayBuffer()),
    contentType: view.headers.get('content-type') || 'image/png',
  };
}

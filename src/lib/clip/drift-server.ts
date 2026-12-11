/** A clip's first and last frames to the vision model: did it hold its shot (drift.ts)? */

import 'server-only';

import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import type { CheckNotRun } from '../gallery/play-checks';
import { visionCompletion } from '../llm/client';
import { llmFailureReason, type LlmFallbackReason } from '../llm/fallback-tally';
import {
  resolveRequestLlmEnabled,
  resolveRequestLlmEndpoint,
  type LlmRequestOptions,
} from '../llm/request-options';
import { resolveVisionModel } from '../vision/model-auto';
import { fetchFilmShotBytes } from '../video/shot-fetch';
import { readyFilmTempOsDir, resolveFfmpegBinary } from '../video/server-encode';
import { CLIP_DRIFT_PROMPT, CLIP_DRIFT_SYSTEM, parseClipDrift, type ClipDrift } from './drift';
import { llmForPictures } from '@/lib/adult/held-picture-llm-server';
import { endsWithPage } from '../server/page-child-server';

/** The middle look: a clip pinned to end on its still can drift and snap back (10D). */
const DRIFT_MIDDLE_SEC = 2.2;

function frameJpeg(ffmpeg: string, file: string, at: 'first' | 'middle' | 'last'): Promise<Buffer> {
  return new Promise(resolve => {
    const child = spawn(
      ffmpeg,
      [
        '-v',
        'error',
        ...(at === 'last'
          ? ['-sseof', '-0.2']
          : ['-ss', at === 'middle' ? String(DRIFT_MIDDLE_SEC) : '0']),
        '-i',
        file,
        '-frames:v',
        '1',
        '-vf',
        'scale=512:-1',
        '-f',
        'image2',
        '-c:v',
        'mjpeg',
        '-',
      ],
      { stdio: ['ignore', 'pipe', 'ignore'] }
    );
    endsWithPage(child);
    const chunks: Buffer[] = [];
    child.stdout.on('data', chunk => chunks.push(chunk as Buffer));
    child.on('error', () => resolve(Buffer.alloc(0)));
    child.on('close', () => resolve(Buffer.concat(chunks)));
  });
}

/**
 * Did the clip hold its shot. `{ unchecked: why }` when it couldn't be looked at — the LLM off or
 * failing, no vision model, no ffmpeg, the clip unreachable — never read as holding its shot.
 */
export async function clipDrift(input: {
  url: string;
  entryId?: string;
  llm?: LlmRequestOptions;
  userId?: string | null;
  requestOrigin?: string;
}): Promise<ClipDrift | CheckNotRun> {
  // A clip held for the adult check: the server's own LLM only (held-picture-llm-server.ts).
  const llm = llmForPictures(
    input.llm,
    [input.url, input.entryId ? { entryId: input.entryId } : null],
    input.userId
  );
  if (!resolveRequestLlmEnabled(llm)) return { unchecked: 'off' };
  const ffmpeg = await resolveFfmpegBinary();
  if (!ffmpeg) return { unchecked: 'other', detail: 'ffmpeg is missing' };
  let model: string | undefined;
  try {
    model = await resolveVisionModel(llm);
  } catch (error) {
    return { unchecked: llmFailureReason(error) };
  }
  if (!model) return { unchecked: 'novision' };
  const unreadable: CheckNotRun = { unchecked: 'other', detail: 'the clip could not be read' };
  const fetched = await fetchFilmShotBytes({
    url: input.url,
    entryId: input.entryId,
    userId: input.userId,
    requestOrigin: input.requestOrigin,
  }).catch(() => null);
  if (!fetched?.buffer.byteLength) return unreadable;
  const file = path.join(await readyFilmTempOsDir(), `castcut-drift-${randomUUID()}.mp4`);
  try {
    await fs.writeFile(/* turbopackIgnore: true */ file, fetched.buffer);
    const [first, middle, last] = await Promise.all([
      frameJpeg(ffmpeg, file, 'first'),
      frameJpeg(ffmpeg, file, 'middle'),
      frameJpeg(ffmpeg, file, 'last'),
    ]);
    if (!first.length || !last.length) return unreadable;
    const dataUrl = (bytes: Buffer) => `data:image/jpeg;base64,${bytes.toString('base64')}`;
    // Why the first look that failed did (said when no look answered).
    let failed: LlmFallbackReason | null = null;
    const ask = (later: Buffer) =>
      visionCompletion({
        systemPrompt: CLIP_DRIFT_SYSTEM,
        textPrompt: CLIP_DRIFT_PROMPT,
        imageDataUrl: dataUrl(first),
        extraImageDataUrls: [dataUrl(later)],
        maxTokens: 400,
        temperature: 0,
        model,
        endpoint: resolveRequestLlmEndpoint(llm),
      })
        .then(reply => {
          const read = parseClipDrift(reply);
          if (!read) failed ??= 'unreadable';
          return read;
        })
        .catch((error: unknown) => {
          failed ??= llmFailureReason(error);
          return null;
        });
    // The end against the start, then the middle (a zoom in that snapped back to the still).
    const atEnd = await ask(last);
    if (atEnd?.drifted) return atEnd;
    const atMiddle = middle.length ? await ask(middle) : null;
    if (atMiddle?.drifted) return atMiddle;
    return atEnd ?? atMiddle ?? { unchecked: failed ?? 'other' };
  } finally {
    await fs.rm(/* turbopackIgnore: true */ file, { force: true }).catch(() => undefined);
  }
}

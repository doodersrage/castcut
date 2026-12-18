/**
 * A voice file named by a request (a kept voice sample, a voice clip: ComfyUI input names), read
 * only by an account the ComfyUI owner rule lets have it (comfyui/file-access-server.ts) — before
 * it is pitched, transcribed, or read aloud in its voice. A refusal is "Not found." (404), as
 * /api/comfyui/view answers.
 */

import { getComfyUiBaseUrl } from '@/lib/comfyui/client';
import { stripEmptyComfyUiRuntime } from '@/lib/comfyui/config';
import { comfyFileReadableBy, type ComfyReader } from '@/lib/comfyui/file-access-server';
import { currentComfyReader } from '@/lib/comfyui/graph-file-access-server';

const VOICE_INPUT_NAME = /^[\w.-]{1,200}$/;

/** May this reader use this ComfyUI input by name? Never throws: an answer that can't be had is no. */
export async function voiceInputReadableBy(
  reader: ComfyReader,
  name: string,
  comfyUrl?: string | null
): Promise<boolean> {
  // A plain input name only (as clip/extend takes one): no folder, no `[output]` / `[temp]` suffix
  // that ComfyUI would read from another folder under a name no record holds.
  if (!VOICE_INPUT_NAME.test(name)) return false;
  let baseUrl: string;
  try {
    baseUrl = getComfyUiBaseUrl(stripEmptyComfyUiRuntime({ apiUrl: comfyUrl ?? undefined }));
  } catch {
    return false;
  }
  return comfyFileReadableBy(
    reader,
    { filename: name, subfolder: '', type: 'input' },
    {
      comfyUrl: baseUrl,
    }
  );
}

/**
 * voiceInputReadableBy for the work in progress: a server job's recorded owner (runAsComfyOwner),
 * else the request's user (currentComfyReader). Never throws.
 */
export async function voiceInputReadableNow(
  name: string,
  comfyUrl?: string | null
): Promise<boolean> {
  try {
    return await voiceInputReadableBy(await currentComfyReader(), name, comfyUrl);
  } catch {
    return false;
  }
}

/** The refusal a route gives for a voice file the asker may not have. */
export const VOICE_INPUT_REFUSED = 'Not found.';

/**
 * The line-read job's word for a voice its owner may not have: what the voice engine says of a
 * sample ComfyUI no longer has — no more, and it tells the owner what to do.
 */
export const VOICE_INPUT_GONE = 'That voice sample is gone from ComfyUI — keep a voice again.';

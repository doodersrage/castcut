/**
 * A voice file named by a request (a kept voice sample, a voice clip: ComfyUI input names), read
 * only by an account the ComfyUI owner rule lets have it (comfyui/file-access-server.ts) — before
 * it is pitched, transcribed, or read aloud in its voice. A refusal is "Not found." (404), as
 * /api/comfyui/view answers.
 */

import { getComfyUiBaseUrl } from '@/lib/comfyui/client';
import { stripEmptyComfyUiRuntime } from '@/lib/comfyui/config';
import { comfyFileReadableBy, type ComfyReader } from '@/lib/comfyui/file-access-server';

/** May this reader use this ComfyUI input by name? Never throws: an answer that can't be had is no. */
export async function voiceInputReadableBy(
  reader: ComfyReader,
  name: string,
  comfyUrl?: string | null
): Promise<boolean> {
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

/** The refusal a route gives for a voice file the asker may not have. */
export const VOICE_INPUT_REFUSED = 'Not found.';

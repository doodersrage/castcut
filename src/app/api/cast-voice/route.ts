import { apiError, apiJson, apiMethodNotAllowed } from '@/lib/api/response';
import { resolveRequestUser } from '@/lib/auth/access';
import { comfyReaderOf } from '@/lib/comfyui/file-access-server';
import { VOICE_INPUT_REFUSED, voiceInputReadableBy } from '@/lib/cast/voice-input-access-server';
import { isAuthEnabled } from '@/lib/auth/store';
import {
  extractVoiceSample,
  shiftVoiceSample,
  type VoiceSample,
  VOICE_UPLOAD_MAX_BYTES,
  voiceSampleFromUpload,
} from '@/lib/cast/voice-server';
import {
  shiftVoiceAnchor,
  voiceAnchorFromClipUrl,
  voiceAnchorWords,
  linkVoiceToSource,
  VoiceClipNotRecordedError,
  type VoiceAnchor,
} from '@/lib/cast/voice-anchor-server';
import { uploadComfyInputContent } from '@/lib/comfyui/comfy-input-upload-server';
import { getComfyUiBaseUrl } from '@/lib/comfyui/client';
import { stripEmptyComfyUiRuntime } from '@/lib/comfyui/config';
import type { ToolOutputSource } from '@/lib/adult/tool-output-server';
import { recordingSources } from '@/lib/audio/sound-source-server';
import { stopsWithPage } from '@/lib/server/request-abort-server';

export const runtime = 'nodejs';
export const maxDuration = 120;

/**
 * A voice clip that couldn't be cut: the sample goes without one. One whose source couldn't be
 * recorded fails the request: nothing new is kept, and the page says why.
 */
function noVoiceClip(error: unknown): null {
  if (error instanceof VoiceClipNotRecordedError) throw error;
  return null;
}

/** A voice clip and its words as the client keeps them (CastVoice.clip / clipWords). */
function anchorJson(anchor: VoiceAnchor | null): { clip?: string; clipWords?: string } {
  if (!anchor) return {};
  return { clip: anchor.clip, ...(anchor.words !== undefined ? { clipWords: anchor.words } : {}) };
}

export async function GET() {
  return apiMethodNotAllowed(['POST'], '/api/cast-voice');
}

/**
 * POST { clipUrl, comfyUrl? } → { sample }, or { sample, shift: 'deeper' | 'higher' } → the kept
 * sample pitched about two semitones: a ~5 s voice sample cut from a talking clip, uploaded
 * to ComfyUI's input folder for LTXVReferenceAudio (cast-voice.ts). Multipart `file` (+ `comfyUrl`)
 * → { sample }: the player's own recording, first ~5 s of speech. A voice clip comes back with
 * what it says (`clipWords`); { clip, wordsOnly: true } → { clipWords } for one kept before.
 */
async function handlePost(request: Request) {
  const user = isAuthEnabled() ? resolveRequestUser(request) : null;
  if (isAuthEnabled() && !user?.enabled) {
    return apiError('Authentication required.', 401);
  }
  let body: Record<string, unknown>;
  let upload: Uint8Array | null = null;
  if ((request.headers.get('content-type') ?? '').includes('multipart/form-data')) {
    let form: FormData;
    try {
      form = await request.formData();
    } catch {
      return apiError('Invalid upload.', 400);
    }
    const file = form.get('file');
    if (!(file instanceof Blob) || file.size === 0) return apiError('file is required.', 400);
    if (file.size > VOICE_UPLOAD_MAX_BYTES) {
      return apiError('That file is too big — 40 MB at most (a short clip is enough).', 413);
    }
    upload = new Uint8Array(await file.arrayBuffer());
    body = { comfyUrl: form.get('comfyUrl') ?? undefined };
  } else {
    try {
      body = (await request.json()) as Record<string, unknown>;
    } catch {
      return apiError('Invalid JSON body.', 400);
    }
  }
  const clipUrl = typeof body.clipUrl === 'string' ? body.clipUrl.trim() : '';
  const shift = body.shift === 'deeper' || body.shift === 'higher' ? body.shift : null;
  const sample = typeof body.sample === 'string' ? body.sample.trim() : '';
  // The kept voice's clip for MiniMax-H3 (cast/voice-anchor-server.ts), pitched with its sample.
  const voiceClip = typeof body.clip === 'string' ? body.clip.trim() : '';
  const wordsOnly = body.wordsOnly === true && Boolean(voiceClip);
  if (!upload && !clipUrl && !(shift && sample) && !wordsOnly) {
    return apiError('clipUrl is required.', 400);
  }

  let comfyUrl: string;
  try {
    comfyUrl = getComfyUiBaseUrl(
      stripEmptyComfyUiRuntime({
        apiUrl: typeof body.comfyUrl === 'string' ? body.comfyUrl : undefined,
      })
    ).replace(/\/+$/, '');
  } catch (error) {
    return apiError(error instanceof Error ? error.message : 'Invalid ComfyUI URL.', 400);
  }

  // A kept sample or voice clip named by the request is read only if the asker may have it (the
  // ComfyUI owner rule): another account's voice is not found, never pitched or transcribed.
  const reader = comfyReaderOf(request);
  for (const name of [
    ...(shift && sample ? [sample] : []),
    ...((wordsOnly || shift) && voiceClip ? [voiceClip] : []),
  ]) {
    if (!(await voiceInputReadableBy(reader, name, comfyUrl))) {
      return apiError(VOICE_INPUT_REFUSED, 404);
    }
  }

  // What a kept voice clip says, for a voice kept before its words were (H3 never says them).
  if (wordsOnly) {
    if (!/^[\w.-]{1,200}$/.test(voiceClip))
      return apiError('clip must be a ComfyUI input name.', 400);
    const words = await voiceAnchorWords(comfyUrl, voiceClip).catch(() => undefined);
    return apiJson({ ...(words !== undefined ? { clipWords: words } : {}) });
  }

  // Only the voice clip, for a voice kept before it was cut too.
  if (body.clipOnly === true && clipUrl) {
    try {
      const anchor = await voiceAnchorFromClipUrl({
        clipUrl,
        baseUrl: comfyUrl,
        requestOrigin: new URL(request.url).origin,
        userId: user?.id ?? null,
      });
      return apiJson(anchorJson(anchor));
    } catch (error) {
      return apiError(error instanceof Error ? error.message : 'Could not read that clip.', 422);
    }
  }

  // The player's own recording is made from nothing the app holds, unless it is one of the app's
  // own sounds or a clip it knows (sound-source-server.ts).
  let voice: { bytes: Uint8Array; madeFrom: VoiceSample['madeFrom'] | ToolOutputSource[] | null };
  try {
    voice = upload
      ? { bytes: await voiceSampleFromUpload(upload), madeFrom: await recordingSources(upload) }
      : shift
        ? await shiftVoiceSample({ baseUrl: comfyUrl, sample, direction: shift })
        : await extractVoiceSample({
            clipUrl,
            requestOrigin: new URL(request.url).origin,
            userId: user?.id ?? null,
          });
  } catch (error) {
    return apiError(error instanceof Error ? error.message : 'Could not read that clip.', 422);
  }
  try {
    // Its voice clip beside the sample: cut from the clip, or pitched as the sample was. First, so
    // that nothing is sent when it can't be recorded.
    const anchor = clipUrl
      ? await voiceAnchorFromClipUrl({
          clipUrl,
          baseUrl: comfyUrl,
          requestOrigin: new URL(request.url).origin,
          userId: user?.id ?? null,
        }).catch(noVoiceClip)
      : shift && voiceClip
        ? await shiftVoiceAnchor({
            baseUrl: comfyUrl,
            clip: voiceClip,
            userId: user?.id ?? null,
            direction: shift,
          })
            .then(clip => ({ clip }))
            .catch(noVoiceClip)
        : null;
    const uploaded = await uploadComfyInputContent({
      baseUrl: comfyUrl,
      bytes: voice.bytes,
      filename: 'castcut-voice.wav',
      mimeType: 'audio/wav',
      keepCopy: true,
      madeFrom: voice.madeFrom ? linkVoiceToSource(user?.id ?? null, voice.madeFrom) : 'sound only',
    });
    return apiJson({ sample: uploaded.name, ...anchorJson(anchor) });
  } catch (error) {
    if (error instanceof VoiceClipNotRecordedError)
      return apiError(`The voice wasn’t kept: ${error.message}. Try again.`, 503);
    return apiError(error instanceof Error ? error.message : 'ComfyUI upload failed.', 502);
  }
}

/** Stops when the page goes away (issue #142): its ffmpeg runs are killed, their temp files removed. */
export const POST = stopsWithPage(handlePost);

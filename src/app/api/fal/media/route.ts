import { NextResponse } from 'next/server';
import { apiError, apiJson, apiMethodNotAllowed } from '@/lib/api/response';
import { uploadFalCdnFile } from '@/lib/cloud/fal-client';
import { readParentClip } from '@/lib/cloud/parent-clip-server';
import { refuseUncheckedCloudUploadBytes, requestUserId } from '@/lib/gallery/adult-held-server';

export const runtime = 'nodejs';
export const maxDuration = 120;

const MAX_CLIP_BYTES = 90 * 1024 * 1024;

export async function GET() {
  return apiMethodNotAllowed(['POST'], '/api/fal/media');
}

/**
 * A clip for Fal's extend, put on Fal's storage. The page names it (`url`) and the server reads it
 * itself, as every other engine's extend does (readParentClip: whose it is, its check). A file
 * posted instead goes only once its own bytes pass the picture check.
 */
export async function POST(request: Request) {
  try {
    const form = await request.formData();
    const named = form.get('url');
    const url = typeof named === 'string' ? named.trim() : '';
    if (url) {
      const userId = await requestUserId(request);
      let clip: Awaited<ReturnType<typeof readParentClip>>;
      try {
        clip = await readParentClip(url, new URL(request.url).origin, userId);
      } catch (error) {
        return apiError(error instanceof Error ? error.message : 'Could not read the clip.', 409);
      }
      return await sendClip(form, {
        bytes: clip.bytes,
        name: 'parent-clip.mp4',
        mime: clip.contentType?.split(';')[0]?.trim() || 'video/mp4',
      });
    }
    const file = form.get('file');
    if (!(file instanceof File) || file.size === 0) {
      return apiError('Clip file is required.', 400);
    }
    if (file.size > MAX_CLIP_BYTES) {
      return apiError('Clip must be 90MB or smaller to upload to Fal.', 400);
    }
    const mime = file.type?.trim() || 'video/mp4';
    if (!mime.startsWith('video/')) {
      return apiError('Fal clip upload needs a video file.', 400);
    }
    const bytes = Buffer.from(await file.arrayBuffer());
    const unchecked = await refuseUncheckedCloudUploadBytes(request, bytes, mime);
    if (unchecked) return unchecked;
    return await sendClip(form, { bytes, name: file.name?.trim() || 'clip.mp4', mime });
  } catch (error) {
    const message = error instanceof Error ? error.message : 'Fal clip upload failed.';
    return apiError(message, /required|empty|must be|90mb|video/i.test(message) ? 400 : 502);
  }
}

async function sendClip(
  form: FormData,
  clip: { bytes: Buffer; name: string; mime: string }
): Promise<Response> {
  if (clip.bytes.length > MAX_CLIP_BYTES) {
    return apiError('Clip must be 90MB or smaller to upload to Fal.', 400);
  }
  if (!clip.mime.startsWith('video/')) {
    return apiError('Fal clip upload needs a video file.', 400);
  }
  const key = form.get('falApiKey');
  const uploaded = await uploadFalCdnFile({
    bytes: clip.bytes,
    fileName: clip.name,
    contentType: clip.mime,
    apiKey: (typeof key === 'string' && key.trim()) || undefined,
  });
  if (!uploaded.ok || !uploaded.fileUrl) {
    return apiError(uploaded.error || 'Fal clip upload failed.', uploaded.status || 502);
  }
  return apiJson({ fileUrl: uploaded.fileUrl });
}

export function OPTIONS() {
  return new NextResponse(null, {
    status: 204,
    headers: {
      'Access-Control-Allow-Origin': '*',
      'Access-Control-Allow-Methods': 'POST, OPTIONS',
      'Access-Control-Allow-Headers': 'Content-Type, Authorization',
    },
  });
}

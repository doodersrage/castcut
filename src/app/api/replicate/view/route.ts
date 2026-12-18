import { NextResponse } from 'next/server';
import { engineViewAdultCheck } from '@/lib/gallery/adult-view-server';
import { apiError, apiMethodNotAllowed } from '@/lib/api/response';
import { engineFileAllowedFor, engineFileUntraced } from '@/lib/engine/engine-file-owner-server';
import {
  contentTypeForViewBytes,
  isAnimatedImageBytes,
  isHtmlVideoContentType,
} from '@/lib/comfyui/outputs';
import { ensureReplicateOutput } from '@/lib/cloud/replicate-client';
import { sanitizeComfyViewFilename, sanitizeComfyViewSubfolder } from '@/lib/server/url-safety';

export const runtime = 'nodejs';
export const maxDuration = 60;

function parseThumbWidth(raw: string | null): number | null {
  if (!raw?.trim()) {
    return null;
  }
  const value = Number(raw);
  if (!Number.isFinite(value) || value <= 0) {
    return null;
  }
  return Math.min(Math.floor(value), 2048);
}

export async function GET(request: Request) {
  const { searchParams } = new URL(request.url);

  let filename: string;
  let subfolder: string;
  try {
    filename = sanitizeComfyViewFilename(searchParams.get('filename') ?? '');
    subfolder = sanitizeComfyViewSubfolder(searchParams.get('subfolder') ?? '');
  } catch (error) {
    return apiError(error instanceof Error ? error.message : 'Invalid view parameters.', 400);
  }

  // The owner rule (engine-file-owner-server.ts), before any cache read or provider fetch: another
  // account's file is not found, and the provider is never asked about it.
  const promptId = searchParams.get('promptId')?.trim() || undefined;
  if (!engineFileAllowedFor(request, 'replicate', { filename, subfolder, promptId })) {
    return apiError('Not found.', 404);
  }

  try {
    const file = await ensureReplicateOutput({
      promptId,
      filename,
      subfolder,
    });
    if (!file) {
      return apiError('Replicate image is not available yet.', 404);
    }
    // The adult check, as /api/comfyui/view gives it (adult-view-server.ts).
    // No owner record: held for its picture check from this open (adult-view-server.ts).
    const adult = engineViewAdultCheck(
      request,
      { filename, subfolder },
      file.bytes,
      engineFileUntraced('replicate', { filename, subfolder })
        ? {
            engine: 'replicate',
            contentType: file.mimeType,
            load: async () => {
              const again = await ensureReplicateOutput({ promptId, filename, subfolder });
              if (!again) throw new Error('the file is gone');
              return again.bytes;
            },
          }
        : null
    );
    if (adult.refused) return adult.refused;

    const contentType = contentTypeForViewBytes(filename, file.mimeType, file.bytes);
    const isVideo = isHtmlVideoContentType(contentType);
    const thumbWidth = parseThumbWidth(searchParams.get('w'));
    if (thumbWidth && !isVideo && !isAnimatedImageBytes(filename, file.bytes)) {
      const sharp = (await import('sharp')).default;
      const resized = await sharp(file.bytes)
        .rotate()
        .resize({
          width: thumbWidth,
          height: thumbWidth,
          fit: 'inside',
          withoutEnlargement: true,
        })
        .png()
        .toBuffer();
      const body = new Uint8Array(resized.byteLength);
      body.set(resized);
      return new NextResponse(body, {
        status: 200,
        headers: {
          'Content-Type': 'image/png',
          'Cache-Control': adult.cacheControl('private, max-age=3600'),
        },
      });
    }

    const body = new Uint8Array(file.bytes.byteLength);
    body.set(file.bytes);
    return new NextResponse(body, {
      status: 200,
      headers: {
        'Content-Type': contentType,
        'Cache-Control': adult.cacheControl('private, max-age=3600'),
        ...(isVideo ? { 'Accept-Ranges': 'bytes' } : {}),
      },
    });
  } catch (error) {
    return apiError(error instanceof Error ? error.message : 'Replicate view failed.', 502);
  }
}

export async function POST() {
  return apiMethodNotAllowed(['GET'], '/api/replicate/view');
}

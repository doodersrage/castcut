import { NextResponse } from 'next/server';
import { apiError, apiJson, apiMethodNotAllowed } from '@/lib/api/response';
import { parseEngineUploadRequest } from '@/lib/engine/upload-parse';
import { storeLumaUpload } from '@/lib/cloud/luma-client';
import { LUMA_API_HOST } from '@/lib/engine/capabilities';

export const runtime = 'nodejs';

/**
 * The page's start frame, kept on the server until its job is queued. Luma is sent the picture
 * itself (luma-client.ts), so nothing here is served back out: no GET.
 */
export function GET() {
  return apiMethodNotAllowed(['POST'], '/api/luma/upload');
}

export async function POST(request: Request) {
  try {
    const incoming = await parseEngineUploadRequest(request);
    const buffer = Buffer.from(await incoming.file.arrayBuffer());
    const stored = storeLumaUpload({
      bytes: buffer,
      mimeType: incoming.file.type || 'image/png',
    });
    return apiJson({
      name: stored.name,
      subfolder: stored.subfolder,
      type: stored.type,
      engineUrl: LUMA_API_HOST,
      comfyUrl: LUMA_API_HOST,
    });
  } catch (error) {
    const message = error instanceof Error ? error.message : 'Luma upload failed.';
    const status = /required|empty|must be|too large|12mb|invalid/i.test(message) ? 400 : 502;
    return apiError(message, status);
  }
}

export function OPTIONS() {
  return new NextResponse(null, {
    status: 204,
    headers: {
      'Access-Control-Allow-Origin': '*',
      'Access-Control-Allow-Methods': 'POST, GET, OPTIONS',
      'Access-Control-Allow-Headers': 'Content-Type, Authorization',
    },
  });
}

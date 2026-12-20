import { arriveEngineUpload } from '@/lib/media/arrival-upload-server';
import { NextResponse } from 'next/server';
import { apiError, apiJson, apiMethodNotAllowed } from '@/lib/api/response';
import { parseEngineUploadRequest } from '@/lib/engine/upload-parse';
import {
  refuseAdultHeldCloudUpload,
  refuseUncheckedCloudUploadBytes,
} from '@/lib/gallery/adult-held-server';
import { storeReplicateUpload } from '@/lib/cloud/replicate-client';
import { REPLICATE_API_HOST } from '@/lib/engine/capabilities';

export const runtime = 'nodejs';

export async function GET() {
  return apiMethodNotAllowed(['POST'], '/api/replicate/upload');
}

export async function POST(request: Request) {
  try {
    const incoming = await parseEngineUploadRequest(request);
    // A take the adult check hasn't passed never goes to a cloud engine (adult-held-server.ts).
    const held = await refuseAdultHeldCloudUpload(request, incoming);
    if (held) return held;
    // The bytes themselves get the picture check before they go, whatever source is named.
    const received = Buffer.from(await incoming.file.arrayBuffer());
    const unchecked = await refuseUncheckedCloudUploadBytes(request, received, incoming.file.type);
    if (unchecked) return unchecked;
    // The picture made ready for the engine (upright, sRGB, personal metadata removed).
    const ready = await arriveEngineUpload(
      {
        bytes: received,
        mimeType: incoming.file.type || 'image/png',
        filename: incoming.file.name,
      },
      { forCloud: true }
    );
    const buffer = ready.bytes;
    const stored = storeReplicateUpload({
      bytes: buffer,
      mimeType: ready.mimeType || 'image/png',
    });
    return apiJson({
      name: stored.name,
      ...(ready.arrival ? { arrival: ready.arrival } : {}),
      subfolder: stored.subfolder,
      type: stored.type,
      engineUrl: REPLICATE_API_HOST,
      comfyUrl: REPLICATE_API_HOST,
    });
  } catch (error) {
    const message = error instanceof Error ? error.message : 'Replicate upload failed.';
    const status = /required|empty|must be|too large|12mb|invalid/i.test(message) ? 400 : 502;
    return apiError(message, status);
  }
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

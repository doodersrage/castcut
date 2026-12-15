import { arriveEngineUpload } from '@/lib/media/arrival-upload-server';
import { getDiffusersBaseUrl } from '@/lib/engine/diffusers-client';
import { parseEngineUploadRequest } from '@/lib/engine/upload-parse';
import { apiError, apiJson, apiMethodNotAllowed } from '@/lib/api/response';
import { comfyOwnerOfRequest } from '@/lib/comfyui/file-owner-server';
import { diffusersUploadName, recordEngineInputOwner } from '@/lib/engine/engine-file-owner-server';

export const runtime = 'nodejs';

export async function GET() {
  return apiMethodNotAllowed(['POST'], '/api/diffusers/upload');
}

export async function POST(request: Request) {
  try {
    const incoming = await parseEngineUploadRequest(request);
    const image = incoming.file;

    const engineUrlHint = incoming.engineUrl || incoming.comfyUrl || undefined;

    let engineUrl: string;
    try {
      engineUrl = getDiffusersBaseUrl(engineUrlHint);
    } catch (error) {
      return apiError(error instanceof Error ? error.message : 'Invalid Diffusers URL.', 400);
    }

    // Made ready for the engine (upright, sRGB from its profile); a local engine, so its
    // metadata stays.
    const ready = await arriveEngineUpload(
      {
        bytes: Buffer.from(await image.arrayBuffer()),
        mimeType: image.type || 'image/png',
        filename: image.name,
      },
      { forCloud: false }
    );
    // Named by the app, never by the browser: a name another account could guess (or take first,
    // and so overwrite this one) is a name it could read back (engine-file-owner-server.ts).
    const uploadName = diffusersUploadName(ready.filename || image.name, ready.mimeType);
    const uploadForm = new FormData();
    uploadForm.append(
      'image',
      new Blob([new Uint8Array(ready.bytes)], { type: ready.mimeType || 'image/png' }),
      uploadName
    );

    const response = await fetch(`${engineUrl}/v1/upload`, {
      method: 'POST',
      body: uploadForm,
      signal: AbortSignal.timeout(60_000),
    });

    if (!response.ok) {
      const text = await response.text();
      return apiError(text || `Diffusers upload returned HTTP ${response.status}`, 502);
    }

    const data = (await response.json()) as {
      name?: string;
      subfolder?: string;
      type?: string;
    };

    if (!data.name?.trim()) {
      return apiError('Diffusers upload did not return a filename.', 502);
    }
    await recordEngineInputOwner('diffusers', data.name.trim(), comfyOwnerOfRequest(request));

    return apiJson({
      name: data.name.trim(),
      subfolder: data.subfolder?.trim() || '',
      type: data.type?.trim() || 'input',
      engineUrl,
      comfyUrl: engineUrl,
      ...(ready.arrival ? { arrival: ready.arrival } : {}),
    });
  } catch (error) {
    const message = error instanceof Error ? error.message : 'Diffusers upload failed.';
    const status = /required|must be|could not read|upload must|too large|25mb|invalid/i.test(
      message
    )
      ? 400
      : 502;
    return apiError(message, status);
  }
}

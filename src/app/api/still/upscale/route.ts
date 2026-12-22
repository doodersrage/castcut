import { comfyOwnerOfRequest } from '@/lib/comfyui/file-owner-server';
import { apiError, apiJson, apiMethodNotAllowed } from '@/lib/api/response';
import { resolveRequestUser } from '@/lib/auth/access';
import { isAuthEnabled } from '@/lib/auth/store';
import { upscaleStill } from '@/lib/still/upscale-server';
import { comfyReaderOf, refuseUnreadableComfyUrls } from '@/lib/comfyui/file-read-server';
import {
  clipJobBusyRefusal,
  describeClipJobError,
  runningClipJob,
  startClipJob,
} from '@/lib/clip/clip-jobs-server';

export const runtime = 'nodejs';

export async function GET() {
  return apiMethodNotAllowed(['POST'], '/api/still/upscale');
}

/** POST { stillUrl, target: '2x' | '4k', comfyUrl? } → { job } at once (a background job — follow it at /api/clip/jobs?jobId=): the still upscaled (SeedVR2). */
export async function POST(request: Request) {
  const user = isAuthEnabled() ? resolveRequestUser(request) : null;
  if (isAuthEnabled() && !user?.enabled) return apiError('Authentication required.', 401);
  let body: Record<string, unknown>;
  try {
    body = (await request.json()) as Record<string, unknown>;
  } catch {
    return apiError('Invalid JSON body.', 400);
  }
  const stillUrl = typeof body.stillUrl === 'string' ? body.stillUrl.trim().slice(0, 2000) : '';
  if (!stillUrl) return apiError('stillUrl is required.', 400);
  // A still this account may not have is not there (file-read-server.ts): refused before any work.
  const unreadable = await refuseUnreadableComfyUrls(comfyReaderOf(request), [stillUrl]);
  if (unreadable) return unreadable;
  if (runningClipJob()) return clipJobBusyRefusal(request);
  const job = startClipJob(
    'upscale',
    context =>
      upscaleStill({
        stillUrl,
        target: body.target === '2x' ? '2x' : '4k',
        comfyUrl:
          typeof body.comfyUrl === 'string' ? body.comfyUrl.trim().slice(0, 300) : undefined,
        requestOrigin: new URL(request.url).origin,
        userId: user?.id ?? null,
        job: context,
      }),
    {
      describeError: describeClipJobError,
      owner: user?.id ?? null,
      comfyOwner: comfyOwnerOfRequest(request),
    }
  );
  return job ? apiJson({ job }) : clipJobBusyRefusal(request);
}

import { apiError, apiJson, apiMethodNotAllowed } from '@/lib/api/response';
import { getComfyUiBaseUrl } from '@/lib/comfyui/client';
import { stripEmptyComfyUiRuntime } from '@/lib/comfyui/config';
import { parseComfyJobList } from '@/lib/comfyui/jobs';
import { comfyJobFilterFor } from '@/lib/comfyui/file-access-server';
import { jobFilesAreItsOwn } from '@/lib/comfyui/job-files-server';
import { watchedPromptStatus } from '@/lib/server/run-watcher-server';

export const runtime = 'nodejs';

export async function GET(request: Request) {
  const { searchParams } = new URL(request.url);
  const runtime = stripEmptyComfyUiRuntime({
    apiUrl: searchParams.get('comfyUrl') ?? undefined,
  });

  let baseUrl: string;
  try {
    baseUrl = getComfyUiBaseUrl(runtime).replace(/\/+$/, '');
  } catch (error) {
    return apiError(error instanceof Error ? error.message : 'Invalid ComfyUI URL.', 400);
  }

  const promptId = searchParams.get('promptId')?.trim() || searchParams.get('id')?.trim();
  if (promptId) {
    // The owner rule (file-access-server.ts): someone else's job is not found.
    if (!comfyJobFilterFor(request)(promptId)) return apiError('Not found.', 404);
    const { fetchComfyJobImportItem } = await import('@/lib/comfyui/status');
    const [item, status] = await Promise.all([
      fetchComfyJobImportItem(promptId, baseUrl),
      // As /api/comfyui/status answers it: a job queued again (ComfyUI restarted) as the job it is
      // now. The Gallery asks here first; told "not found", its entry kept no picture (#750).
      watchedPromptStatus(promptId, runtime),
    ]);
    // Asked before an old entry gets a finished job's picture (gallery/stalled-recovery.ts).
    const filesAreItsOwn =
      searchParams.get('files') === '1' ? { filesAreItsOwn: await jobFilesAreItsOwn(status) } : {};
    return apiJson({
      ok: true,
      promptId,
      comfyUrl: baseUrl,
      item,
      status,
      found: Boolean(item || status),
      ...filesAreItsOwn,
    });
  }

  const params = new URLSearchParams();
  const status = searchParams.get('status')?.trim();
  const limit = searchParams.get('limit')?.trim();
  if (status) {
    params.set('status', status);
  }
  if (limit) {
    params.set('limit', limit);
  }
  const query = params.toString() ? `?${params.toString()}` : '';

  try {
    const response = await fetch(`${baseUrl}/api/jobs${query}`, {
      cache: 'no-store',
      signal: AbortSignal.timeout(8000),
      redirect: 'manual',
    });
    if (response.status === 404) {
      return apiJson({ ok: true, jobs: [], unsupported: true });
    }
    if (!response.ok) {
      return apiError(`ComfyUI jobs failed: HTTP ${response.status}`, 502);
    }
    // The owner rule, as for one job above and /api/comfyui/history: only the asker's jobs (and,
    // for the administrator, those no one could be traced to). Another account's ids, states and
    // times are not listed.
    const mayHave = comfyJobFilterFor(request);
    const jobs = parseComfyJobList(await response.json()).filter(job => mayHave(job.id));
    return apiJson({ ok: true, jobs, comfyUrl: baseUrl });
  } catch (error) {
    return apiError(error instanceof Error ? error.message : 'ComfyUI jobs failed.', 502);
  }
}

export async function POST() {
  return apiMethodNotAllowed(['GET'], '/api/comfyui/jobs');
}

import { apiError, apiJson } from '@/lib/api/response';
import { getComfyUiBaseUrl } from '@/lib/comfyui/client';
import { stripEmptyComfyUiRuntime } from '@/lib/comfyui/config';
import { honoursTargetedInterrupt, readComfyVersion } from '@/lib/comfyui/targeted-interrupt';
import { comfyJobFilterFor, comfyQueueWideAllowed } from '@/lib/comfyui/file-access-server';
import { comfyJobOwners } from '@/lib/sqlite/comfy-file-owners';
import { readGoingRunStates } from '@/lib/sqlite/scene-run-patches';
import { goingRunJob } from '@/lib/server/run-interrupt';
import { runUtilityJob } from '@/lib/server/run-utility-jobs';
import type { InterruptQueueJob } from '@/lib/comfyui/interrupt-confirm';

export const runtime = 'nodejs';

export async function POST(request: Request) {
  let body: { comfyUrl?: string; promptId?: string } = {};
  try {
    body = (await request.json()) as typeof body;
  } catch {
    body = {};
  }

  const runtime = stripEmptyComfyUiRuntime({ apiUrl: body.comfyUrl });
  let baseUrl: string;
  try {
    baseUrl = getComfyUiBaseUrl(runtime);
  } catch (error) {
    return apiError(error instanceof Error ? error.message : 'Invalid ComfyUI URL.', 400);
  }

  const promptId = body.promptId?.trim();
  // With no id, ComfyUI stops whatever is running, whoever's it is: an administrator's (or the
  // operator's) call. One job by its id: its owner's (an administrator: any).
  if (!promptId && !comfyQueueWideAllowed(request)) {
    return apiError('Only an administrator can stop whatever is running.', 403);
  }
  if (promptId && !comfyJobFilterFor(request)(promptId)) return apiError('Not found.', 404);
  const interruptUrl = `${baseUrl.replace(/\/+$/, '')}/interrupt`;

  // One prompt by its id: only on a ComfyUI that honours `prompt_id` (v0.3.57+). An older or
  // unknown one would stop whatever is running, so nothing is sent, and the reply says so.
  if (promptId) {
    const version = await readComfyVersion(baseUrl);
    if (!honoursTargetedInterrupt(version)) {
      console.info(
        `[comfyui] ${promptId} not interrupted: this ComfyUI (${version ?? 'version unknown'}) ` +
          'would stop whatever is running on /interrupt, not only this prompt.'
      );
      return apiJson({ ok: true, leftRunning: true });
    }
  }

  try {
    const response = await fetch(interruptUrl, {
      method: 'POST',
      ...(promptId
        ? {
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ prompt_id: promptId }),
          }
        : {}),
    });
    if (!response.ok) {
      return apiError(`ComfyUI interrupt failed: HTTP ${response.status}`, 502);
    }
    return apiJson({ ok: true });
  } catch (error) {
    return apiError(error instanceof Error ? error.message : 'ComfyUI interrupt failed.', 502);
  }
}

/**
 * What an untargeted interrupt would stop, for the Queue page's question first
 * (lib/comfyui/interrupt-confirm.ts): the running job and the waiting ones, each with whether
 * Castcut queued it (the server's record of its jobs), and for the running one, what a going
 * Scene run does next if it is stopped (server/run-interrupt.ts). Read from ComfyUI's `/queue`,
 * which every version has. The same people as the interrupt itself; 502 when ComfyUI or the record can't be
 * read, so the page says it couldn't check.
 */
export async function GET(request: Request) {
  if (!comfyQueueWideAllowed(request)) {
    return apiError('Only an administrator can stop whatever is running.', 403);
  }
  const { searchParams } = new URL(request.url);
  let baseUrl: string;
  try {
    baseUrl = getComfyUiBaseUrl(
      stripEmptyComfyUiRuntime({ apiUrl: searchParams.get('comfyUrl') ?? undefined })
    ).replace(/\/+$/, '');
  } catch (error) {
    return apiError(error instanceof Error ? error.message : 'Invalid ComfyUI URL.', 400);
  }
  try {
    const response = await fetch(`${baseUrl}/queue`, {
      cache: 'no-store',
      signal: AbortSignal.timeout(4000),
      redirect: 'manual',
    });
    if (!response.ok) {
      return apiError(`ComfyUI queue read failed: HTTP ${response.status}`, 502);
    }
    const queue = (await response.json()) as {
      queue_running?: unknown[];
      queue_pending?: unknown[];
    };
    let runs: unknown[] = [];
    try {
      runs = readGoingRunStates();
    } catch {
      // The runs couldn't be read: the question says nothing about a run.
    }
    // A going run's job is Castcut's whatever the owner record says (running or waiting), and the
    // running one says which shot it is and what the run does next: its takes and clips from its
    // saved record (server/run-interrupt.ts), its cut's jobs from memory (run-utility-jobs.ts).
    const runJob = (promptId: string) =>
      (runs.length ? goingRunJob(runs, promptId) : null) ?? runUtilityJob(promptId);
    const jobsOf = (items: unknown[] | undefined): InterruptQueueJob[] =>
      (Array.isArray(items) ? items : [])
        .map(item => (Array.isArray(item) && typeof item[1] === 'string' ? item[1] : ''))
        .filter(Boolean)
        .map(promptId => {
          const run = runJob(promptId);
          return { promptId, castcut: Boolean(run) || comfyJobOwners(promptId).length > 0 };
        });
    const running = jobsOf(queue.queue_running);
    const first = running[0] ?? null;
    const run = first ? runJob(first.promptId) : null;
    return apiJson({
      ok: true,
      running:
        first && run
          ? { ...first, run: run.next, ...(run.label ? { label: run.label } : {}) }
          : first,
      // ComfyUI runs one job at a time; any other it lists as running waits like the rest.
      waiting: [...running.slice(1), ...jobsOf(queue.queue_pending)],
    });
  } catch (error) {
    return apiError(error instanceof Error ? error.message : 'ComfyUI queue read failed.', 502);
  }
}

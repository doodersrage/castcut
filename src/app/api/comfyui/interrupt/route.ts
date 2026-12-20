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
import { shortComfyHostLabel } from '@/lib/comfyui/host-ready';
import { configuredComfyPoolMembers } from '@/lib/server/service-health';

export const runtime = 'nodejs';

export async function POST(request: Request) {
  let body: { comfyUrl?: string; promptId?: string; runningPromptId?: string } = {};
  try {
    body = (await request.json()) as typeof body;
  } catch {
    body = {};
  }

  // The job you picked (#369): stopped on that ComfyUI only — one of the pool's members as
  // configured, never one the app's routing would choose instead.
  const picked = body.runningPromptId?.trim();
  if (picked) {
    const target = pickedMemberUrl(body.comfyUrl);
    if (!target.ok) return apiError(target.error, 400);
    return stopRunningJob(request, target.url, picked);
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
 * which every version has. The same people as the interrupt itself; 502 when ComfyUI or the
 * record can't be read, so the page says it couldn't check. `?pool=1` (#369): every configured
 * ComfyUI, each `{ url, label, ok, running, waiting }`; one that doesn't answer is `ok: false`.
 */
export async function GET(request: Request) {
  if (!comfyQueueWideAllowed(request)) {
    return apiError('Only an administrator can stop whatever is running.', 403);
  }
  const { searchParams } = new URL(request.url);
  // Every ComfyUI (#369): each pool member read on its own; one that doesn't answer is said.
  // With no pool, the one the page uses.
  if (searchParams.get('pool') === '1') {
    let urls = configuredComfyPoolMembers();
    if (urls.length === 0) {
      try {
        urls = [
          getComfyUiBaseUrl(
            stripEmptyComfyUiRuntime({ apiUrl: searchParams.get('comfyUrl') ?? undefined })
          ),
        ];
      } catch (error) {
        return apiError(error instanceof Error ? error.message : 'Invalid ComfyUI URL.', 400);
      }
    }
    const members = await Promise.all(
      urls.map(async raw => {
        const url = raw.replace(/\/+$/, '');
        const read = await readMember(url);
        const label = shortComfyHostLabel(url);
        return read.ok
          ? { url, label, ok: true, running: read.running, waiting: read.waiting }
          : { url, label, ok: false };
      })
    );
    return apiJson({ ok: true, members });
  }
  let baseUrl: string;
  try {
    baseUrl = getComfyUiBaseUrl(
      stripEmptyComfyUiRuntime({ apiUrl: searchParams.get('comfyUrl') ?? undefined })
    ).replace(/\/+$/, '');
  } catch (error) {
    return apiError(error instanceof Error ? error.message : 'Invalid ComfyUI URL.', 400);
  }
  const read = await readMember(baseUrl);
  if (!read.ok) return apiError(read.error, 502);
  const { running, waiting } = read;
  return apiJson({ ok: true, running, waiting });
}

type MemberRead =
  | { ok: true; running: InterruptQueueJob | null; waiting: InterruptQueueJob[] }
  | { ok: false; error: string };

/** One ComfyUI's `/queue`: its running job (with what a going run does next) and the waiting. */
async function readMember(baseUrl: string): Promise<MemberRead> {
  try {
    const response = await fetch(`${baseUrl}/queue`, {
      cache: 'no-store',
      signal: AbortSignal.timeout(4000),
      redirect: 'manual',
    });
    if (!response.ok) {
      return { ok: false, error: `ComfyUI queue read failed: HTTP ${response.status}` };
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
    return {
      ok: true,
      running:
        first && run
          ? { ...first, run: run.next, ...(run.label ? { label: run.label } : {}) }
          : first,
      // ComfyUI runs one job at a time; any other it lists as running waits like the rest.
      waiting: [...running.slice(1), ...jobsOf(queue.queue_pending)],
    };
  } catch (error) {
    return {
      ok: false,
      error: error instanceof Error ? error.message : 'ComfyUI queue read failed.',
    };
  }
}

/**
 * The ComfyUI a picked job is stopped on: with a pool, one of its members exactly as configured
 * (400 for any other); with none, the one the page uses (configured addresses only, as ever).
 */
function pickedMemberUrl(
  raw: string | undefined
): { ok: true; url: string } | { ok: false; error: string } {
  const members = configuredComfyPoolMembers().map(url => url.replace(/\/+$/, ''));
  const asked = raw?.trim().replace(/\/+$/, '') ?? '';
  if (members.length > 0) {
    const url = members.find(member => member.toLowerCase() === asked.toLowerCase());
    return url ? { ok: true, url } : { ok: false, error: "That ComfyUI isn't in the pool." };
  }
  try {
    return {
      ok: true,
      url: getComfyUiBaseUrl(stripEmptyComfyUiRuntime({ apiUrl: asked || undefined })),
    };
  } catch (error) {
    return { ok: false, error: error instanceof Error ? error.message : 'Invalid ComfyUI URL.' };
  }
}

/**
 * Stops the job you picked on one ComfyUI (#369), and nothing else: its `/queue` is read first,
 * and only while that job is the one running there is `/interrupt` sent — to that ComfyUI only,
 * by its id where ComfyUI honours one (v0.3.57+), else untargeted (it is the running job). Your
 * own job, or anyone's for those who may stop the whole queue. 409 when it no longer runs there,
 * 502 when that ComfyUI can't be read or refuses: never said stopped when it wasn't.
 */
async function stopRunningJob(request: Request, baseUrl: string, promptId: string) {
  if (!comfyQueueWideAllowed(request) && !comfyJobFilterFor(request)(promptId)) {
    return apiError('Not found.', 404);
  }
  const base = baseUrl.replace(/\/+$/, '');
  const read = await readMember(base);
  if (!read.ok)
    return apiError(`Couldn't reach ${shortComfyHostLabel(base)}. Nothing was stopped.`, 502);
  if (read.running?.promptId !== promptId) {
    return apiError("That job isn't rendering any more. Nothing was stopped.", 409);
  }
  const version = await readComfyVersion(base);
  const targeted = honoursTargetedInterrupt(version);
  // An older or unknown ComfyUI stops whatever runs on /interrupt: only those who may stop the
  // whole queue send that. Anyone else's own job is left to finish, and the reply says so (as the
  // stop by `promptId` above).
  if (!targeted && !comfyQueueWideAllowed(request)) {
    console.info(
      `[comfyui] ${promptId} not interrupted: this ComfyUI (${version ?? 'version unknown'}) ` +
        'would stop whatever is running on /interrupt, not only this prompt.'
    );
    return apiJson({ ok: true, leftRunning: true });
  }
  try {
    const response = await fetch(`${base}/interrupt`, {
      method: 'POST',
      ...(targeted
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

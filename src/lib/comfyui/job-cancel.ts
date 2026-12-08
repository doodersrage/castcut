import { buildComfyQueueDeletePayload } from './queue-control';
import { deleteComfyUiHistoryItems } from './status';
import { honoursTargetedInterrupt, readComfyVersion } from './targeted-interrupt';

export type ComfyJobCancelResult = {
  ok: boolean;
  error?: string;
  /** Running on a ComfyUI that can't stop one prompt by id: it will finish (not interrupted). */
  leftRunning?: boolean;
};

async function postJson(
  url: string,
  body: Record<string, unknown> | undefined,
  timeoutMs = 5000
): Promise<{ ok: boolean; status: number }> {
  const response = await fetch(url, {
    method: 'POST',
    ...(body
      ? {
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(body),
        }
      : {}),
    signal: AbortSignal.timeout(timeoutMs),
  });
  return { ok: response.ok, status: response.status };
}

async function promptIsRunning(base: string, promptId: string): Promise<boolean | null> {
  try {
    const response = await fetch(`${base}/queue`, { signal: AbortSignal.timeout(5000) });
    if (!response.ok) return null;
    const queue = (await response.json()) as { queue_running?: unknown[] } | null;
    if (!Array.isArray(queue?.queue_running)) return null;
    return queue.queue_running.some(item => Array.isArray(item) && item[1] === promptId);
  } catch {
    return null;
  }
}

/**
 * Cancels one ComfyUI job by its prompt id: the jobs API's `/api/jobs/{id}/cancel` when present,
 * then a `/queue` delete of that id. `/interrupt` is sent only when ComfyUI's queue shows this
 * prompt running **and** ComfyUI honours `/interrupt {prompt_id}` (v0.3.57+, targeted-interrupt.ts).
 * An older ComfyUI, or one whose version or queue can't be read, would stop whatever is running —
 * possibly someone else's job — so the prompt is left to finish (`leftRunning`). Optionally prunes
 * `/history`.
 */
export async function cancelComfyUiJobOnHost(input: {
  baseUrl: string;
  promptId: string;
  deleteHistory?: boolean;
}): Promise<ComfyJobCancelResult> {
  const base = input.baseUrl.replace(/\/+$/, '');
  const promptId = input.promptId.trim();
  if (!promptId) {
    return { ok: false, error: 'Missing prompt id.' };
  }

  try {
    await postJson(`${base}/api/jobs/${encodeURIComponent(promptId)}/cancel`, undefined);
  } catch {
    // Older ComfyUI has no jobs API.
  }

  let queueOk = false;
  try {
    const deleted = await postJson(`${base}/queue`, buildComfyQueueDeletePayload({ promptId }));
    queueOk = deleted.ok;
  } catch {
    queueOk = false;
  }

  let interruptOk = false;
  let leftRunning = false;
  if ((await promptIsRunning(base, promptId)) === true) {
    const version = await readComfyVersion(base);
    if (honoursTargetedInterrupt(version)) {
      try {
        const interrupted = await postJson(`${base}/interrupt`, { prompt_id: promptId });
        interruptOk = interrupted.ok;
      } catch {
        interruptOk = false;
      }
    } else {
      leftRunning = true;
      console.info(
        `[comfyui] ${promptId} left to finish: this ComfyUI (${version ?? 'version unknown'}) ` +
          'would stop whatever is running on /interrupt, not only this prompt.'
      );
    }
  }

  if (input.deleteHistory) {
    await deleteComfyUiHistoryItems(base, [promptId]);
  }

  if (!interruptOk && !queueOk) {
    return { ok: false, error: 'ComfyUI cancel failed.' };
  }

  return { ok: true, ...(leftRunning ? { leftRunning: true } : {}) };
}

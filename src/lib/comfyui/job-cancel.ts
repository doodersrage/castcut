import { buildComfyQueueDeletePayload } from './queue-control';
import { deleteComfyUiHistoryItems } from './status';
import { honoursTargetedInterrupt, readComfyVersion } from './targeted-interrupt';
import { COMFY_RUN_READ_MS } from './read-limits';

export type ComfyJobCancelResult = {
  ok: boolean;
  error?: string;
  /**
   * Not interrupted: it was running on a ComfyUI that can't stop one prompt by id, or ComfyUI's
   * queue couldn't be read (`couldNotCheck`) to tell whether it was running. It may finish; its
   * picture is discarded (its history entry is pruned once it does, pruneHistoryWhenFinished).
   */
  leftRunning?: boolean;
  /** ComfyUI's queue couldn't be read: whether it was running is unknown. */
  couldNotCheck?: boolean;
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

/** Where the prompt is in ComfyUI's queue, or null when the queue can't be read. */
async function promptInQueue(
  base: string,
  promptId: string
): Promise<'running' | 'pending' | 'gone' | null> {
  try {
    const response = await fetch(`${base}/queue`, {
      signal: AbortSignal.timeout(COMFY_RUN_READ_MS),
    });
    if (!response.ok) return null;
    const queue = (await response.json()) as {
      queue_running?: unknown[];
      queue_pending?: unknown[];
    } | null;
    if (!Array.isArray(queue?.queue_running)) return null;
    const has = (list: unknown[] | undefined) =>
      Boolean(list?.some(item => Array.isArray(item) && item[1] === promptId));
    return has(queue.queue_running)
      ? 'running'
      : has(Array.isArray(queue.queue_pending) ? queue.queue_pending : [])
        ? 'pending'
        : 'gone';
  } catch {
    return null;
  }
}

/**
 * A cancelled prompt left running: ComfyUI writes its history entry when it finishes, after the
 * cancel's prune — and Gallery → Import host jobs would then bring the discarded take back. This
 * waits (in the background) until the prompt has left ComfyUI's queue, then prunes its history
 * entry once. Its picture stays in ComfyUI's output folder, linked to nothing. Gives up after
 * `maxMs`. Never throws.
 */
export function pruneHistoryWhenFinished(
  base: string,
  promptId: string,
  options: { pollMs?: number; maxMs?: number } = {}
): Promise<'pruned' | 'gave-up'> {
  const pollMs = options.pollMs ?? 5000;
  const until = Date.now() + (options.maxMs ?? 30 * 60_000);
  return new Promise(resolve => {
    const check = async () => {
      const where = await promptInQueue(base, promptId);
      if (where === 'gone') {
        await deleteComfyUiHistoryItems(base, [promptId]);
        return resolve('pruned');
      }
      if (Date.now() >= until) {
        console.info(`[comfyui] ${promptId}: gave up waiting to prune its history (still queued).`);
        return resolve('gave-up');
      }
      setTimeout(() => void check(), pollMs).unref?.();
    };
    setTimeout(() => void check(), pollMs).unref?.();
  });
}

/**
 * Cancels one ComfyUI job by its prompt id: the jobs API's `/api/jobs/{id}/cancel` when present,
 * then a `/queue` delete of that id. `/interrupt` is sent only when ComfyUI's queue shows this
 * prompt running **and** ComfyUI honours `/interrupt {prompt_id}` (v0.3.57+, targeted-interrupt.ts).
 * An older ComfyUI, or one whose version can't be read, would stop whatever is running — possibly
 * someone else's job — so the prompt is left to finish (`leftRunning`); a queue that can't be read
 * is `leftRunning` + `couldNotCheck`. Both are logged. Optionally prunes `/history` — for a prompt
 * left running, again once it has finished.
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
  const where = await promptInQueue(base, promptId);
  const couldNotCheck = where === null;
  if (couldNotCheck) {
    // Not known to be running — nor known not to be: never interrupted blind, and said so.
    leftRunning = true;
    console.info(
      `[comfyui] ${promptId}: ComfyUI's queue couldn't be read, so it was not interrupted; ` +
        'if it was running it will finish.'
    );
  } else if (where === 'running') {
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
    // Left running: its history is written when it finishes, after this prune.
    if (leftRunning) void pruneHistoryWhenFinished(base, promptId);
  }

  if (!interruptOk && !queueOk) {
    return { ok: false, error: 'ComfyUI cancel failed.' };
  }

  return {
    ok: true,
    ...(leftRunning ? { leftRunning: true } : {}),
    ...(couldNotCheck ? { couldNotCheck: true } : {}),
  };
}

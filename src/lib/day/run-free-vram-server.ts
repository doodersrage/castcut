import { countComfyQueue } from '../castcut/nodes-setup-server';
import { comfyQueueWideAllowedForScope } from '../comfyui/file-access-server';
import { getComfyUiBaseUrl } from '../comfyui/client';
import { freeComfyUiMemoryAt } from '../comfyui/free-server';
import { queueTakeToComfyUi } from '../comfyui/queue-take-server';
import type { ComfyPromptStatus } from '../comfyui/status';
import { freesVramAfterMax } from '../queue/free-after-max';
import { withFreeVramOutcome, type FreeVramOutcome, type RunFreeVram } from './run-free-vram';

type Queue = typeof queueTakeToComfyUi;
type QueueCounts = { running: number; pending: number };

/** ComfyUI's queue now (GET /queue at a resolved address), or null when it can't be read. */
async function readComfyQueue(baseUrl: string): Promise<QueueCounts | null> {
  try {
    const response = await fetch(`${baseUrl.replace(/\/+$/, '')}/queue`, {
      redirect: 'manual',
      signal: AbortSignal.timeout(8_000),
    });
    if (!response.ok) return null;
    return countComfyQueue(await response.json().catch(() => null));
  } catch {
    return null;
  }
}

/**
 * Settings → Free VRAM after Max on server runs (audit B9). The page frees ComfyUI's memory when
 * a Max job finishes (the gallery's completion hook); a run never did, so VRAM stayed full between
 * Max takes. The run's queue notes which jobs went out at Max; the first time one of them is seen
 * finished, ComfyUI is freed — takes and clips alike — but only when:
 * - the run's account may act on ComfyUI's whole queue (sign-in off, or an administrator's run):
 *   a free unloads everyone's models (comfyQueueWideAllowedForScope);
 * - the run's address resolves to a configured ComfyUI (getComfyUiBaseUrl, once: the queue read
 *   and the free go to that one host), and its queue, read just before, has nothing running or
 *   waiting — anyone's. Unreadable: not freed.
 * Every free and skip is counted for What it did (run-free-vram.ts).
 */
export function freeVramAfterMaxSteps(input: {
  /** The run's Settings → Free VRAM after Max. */
  enabled: boolean | undefined;
  comfyUrl: string;
  /** The run's scope ("user:<id>", or "global" with sign-in off): whose run it is. */
  scope: string;
  /** The counts the run's record already has (picked up again, another start). */
  counted?: RunFreeVram | null;
  queue?: Queue;
  /** Both given the one resolved address (tests stand in for ComfyUI's /free and /queue). */
  free?: (baseUrl: string) => Promise<boolean>;
  readQueue?: (baseUrl: string) => Promise<QueueCounts | null>;
}): {
  queue: Queue;
  /**
   * Call with each status the run reads for a job, and the id it waits on (a lost job queued
   * again is waited for under its first id: run-watcher-server.ts); frees once when a Max job is
   * seen finished. What it did then, or null when there was nothing to do.
   */
  seen: (status: ComfyPromptStatus, promptId?: string) => Promise<FreeVramOutcome | null>;
  /** The counts so far (null: none). */
  counts: () => RunFreeVram | null;
} {
  const queue = input.queue ?? queueTakeToComfyUi;
  const free = input.free ?? freeComfyUiMemoryAt;
  const readQueue = input.readQueue ?? readComfyQueue;
  const maxJobs = new Set<string>();
  let counts: RunFreeVram | null = input.counted ?? null;

  const freeNow = async (): Promise<FreeVramOutcome> => {
    if (!comfyQueueWideAllowedForScope(input.scope)) return 'not-allowed';
    // Resolved once (only a configured address; it throws for any other): the queue read and the
    // free then go to the same host.
    let baseUrl: string;
    try {
      baseUrl = getComfyUiBaseUrl({ apiUrl: input.comfyUrl });
    } catch {
      return 'not-configured';
    }
    const now = await readQueue(baseUrl).catch(() => null);
    if (!now) return 'unreadable';
    if (now.running > 0 || now.pending > 0) return 'busy';
    return (await free(baseUrl).catch(() => false)) ? 'freed' : 'failed';
  };

  return {
    queue: async (body, prompt, access) => {
      const queued = await queue(body, prompt, access);
      if (
        queued.ok &&
        queued.promptId &&
        freesVramAfterMax(input.enabled, body.comfy?.queueQualityProfile)
      ) {
        maxJobs.add(queued.promptId);
      }
      return queued;
    },
    seen: async (status, promptId = status.promptId) => {
      if (status.status !== 'completed' || !maxJobs.delete(promptId)) return null;
      const outcome = await freeNow();
      counts = withFreeVramOutcome(counts ?? undefined, outcome);
      return outcome;
    },
    counts: () => counts,
  };
}

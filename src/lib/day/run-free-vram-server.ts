import { freeComfyUiMemoryServer } from '../comfyui/free-server';
import { queueTakeToComfyUi } from '../comfyui/queue-take-server';
import type { ComfyPromptStatus } from '../comfyui/status';
import { freesVramAfterMax } from '../queue/free-after-max';

type Queue = typeof queueTakeToComfyUi;

/**
 * Settings → Free VRAM after Max on server runs (audit B9). The page frees ComfyUI's memory when
 * a Max job finishes (the gallery's completion hook); a run never did, so VRAM stayed full between
 * Max takes. The run's queue notes which jobs went out at Max, and its job watch frees ComfyUI the
 * first time one of them is seen finished — takes and clips alike, as on the page.
 */
export function freeVramAfterMaxSteps(input: {
  /** The run's Settings → Free VRAM after Max. */
  enabled: boolean | undefined;
  comfyUrl: string;
  queue?: Queue;
  free?: (comfyUrl: string) => Promise<unknown>;
}): {
  queue: Queue;
  /** Call with each status the run reads; frees once when a Max job is seen finished. */
  seen: (status: ComfyPromptStatus) => void;
} {
  const queue = input.queue ?? queueTakeToComfyUi;
  const free = input.free ?? freeComfyUiMemoryServer;
  const maxJobs = new Set<string>();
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
    seen: status => {
      if (status.status !== 'completed' || !maxJobs.delete(status.promptId)) return;
      // Best-effort, never holding the run (as the page's hook).
      void Promise.resolve(free(input.comfyUrl)).catch(() => undefined);
    },
  };
}

/**
 * The question before "Interrupt queue" (2026-12-15). An untargeted `/interrupt` stops whatever
 * ComfyUI is running, whoever queued it (Castcut, another app, someone on ComfyUI's own page), so
 * the Queue page asks first: what runs, by the app's own name for it where it has one, and how
 * many jobs on ComfyUI Castcut didn't start. ComfyUI's `/interrupt` stops only the running job;
 * waiting jobs keep their place.
 *
 * Castcut's own jobs: the server's record of the prompts it queued (`comfy_owned_jobs`,
 * sqlite/comfy-file-owners.ts, read by GET /api/comfyui/interrupt), plus this browser's Gallery.
 */

/** One job on ComfyUI, as GET /api/comfyui/interrupt answers it. */
export type InterruptQueueJob = {
  promptId: string;
  /** Castcut queued it (the server's record). */
  castcut: boolean;
};

/** What ComfyUI is running and holding, read just before the question. */
export type InterruptQueueRead = {
  /** The job ComfyUI is running (null: nothing). */
  running: InterruptQueueJob | null;
  /** Jobs waiting on ComfyUI. */
  waiting: InterruptQueueJob[];
};

/** A job the app knows (in this browser's Gallery): its label and progress, when known. */
export type KnownQueueJob = { label?: string | null; percent?: number | null };

export type InterruptConfirmText = {
  title: string;
  /** Absent when there is nothing more to say. */
  body?: string;
  confirmLabel: string;
  cancelLabel: string;
};

export const INTERRUPT_CONFIRM_LABEL = 'Interrupt';
export const INTERRUPT_CANCEL_LABEL = 'Keep running';

const plural = (count: number, one: string, many: string) => (count === 1 ? one : many);

/**
 * The question's words, from the queue as read (`null`: the read failed or timed out) and what
 * the app knows of each job (`known`: a job in this Gallery; undefined for any other).
 */
export function interruptConfirmText(
  read: InterruptQueueRead | null,
  known: (promptId: string) => KnownQueueJob | null | undefined = () => undefined
): InterruptConfirmText {
  const labels = { confirmLabel: INTERRUPT_CONFIRM_LABEL, cancelLabel: INTERRUPT_CANCEL_LABEL };
  if (!read) {
    return {
      title: 'Stop the running job?',
      body: "Couldn't check what's running on ComfyUI.",
      ...labels,
    };
  }
  const ours = (job: InterruptQueueJob) => job.castcut || known(job.promptId) != null;

  let title = 'Stop the running job?';
  const running = read.running;
  if (running && !ours(running)) {
    title = "Stop a job Castcut didn't start?";
  } else if (running) {
    const job = known(running.promptId);
    const label = job?.label?.trim();
    if (label) {
      const percent =
        typeof job?.percent === 'number' && Number.isFinite(job.percent)
          ? ` (${Math.round(job.percent)}% done)`
          : '';
      title = `Stop “${label}”${percent}?`;
    }
  }

  const foreignWaiting = read.waiting.filter(job => !ours(job)).length;
  const body =
    foreignWaiting > 0
      ? `${foreignWaiting} waiting ${plural(foreignWaiting, 'job', 'jobs')} Castcut didn't start ${plural(foreignWaiting, 'stays', 'stay')} in ComfyUI's queue.`
      : undefined;
  return body ? { title, body, ...labels } : { title, ...labels };
}

/** Parses GET /api/comfyui/interrupt's answer; null when it isn't one. */
export function parseInterruptQueueRead(raw: unknown): InterruptQueueRead | null {
  if (!raw || typeof raw !== 'object') return null;
  const record = raw as { ok?: unknown; running?: unknown; waiting?: unknown };
  if (record.ok !== true || !Array.isArray(record.waiting)) return null;
  const job = (value: unknown): InterruptQueueJob | null => {
    if (!value || typeof value !== 'object') return null;
    const { promptId, castcut } = value as { promptId?: unknown; castcut?: unknown };
    return typeof promptId === 'string' && promptId && typeof castcut === 'boolean'
      ? { promptId, castcut }
      : null;
  };
  const running = record.running == null ? null : job(record.running);
  if (record.running != null && !running) return null;
  const waiting = record.waiting.map(job);
  if (waiting.some(entry => entry === null)) return null;
  return { running, waiting: waiting as InterruptQueueJob[] };
}

/** Reads what ComfyUI runs and holds (GET /api/comfyui/interrupt). Null on any failure or timeout. */
export async function readInterruptQueue(
  comfyUrl?: string,
  timeoutMs = 5000
): Promise<InterruptQueueRead | null> {
  try {
    const params = new URLSearchParams();
    if (comfyUrl?.trim()) params.set('comfyUrl', comfyUrl.trim());
    const query = params.toString() ? `?${params.toString()}` : '';
    const response = await fetch(`/api/comfyui/interrupt${query}`, {
      cache: 'no-store',
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (!response.ok) return null;
    return parseInterruptQueueRead(await response.json());
  } catch {
    return null;
  }
}

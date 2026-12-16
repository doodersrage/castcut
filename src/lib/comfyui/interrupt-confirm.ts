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

/**
 * What a going Scene run does next when this job of its is stopped (run-interrupt.ts, read from
 * the server's run): `pauses` — its take failed, the run stops there (run-loop-server.ts);
 * `other-take` — one of a shot's two takes: the run goes on with the other, and pauses if it
 * failed too or can't be shown (#382); `next-shot` — its clip: marked failed, the run goes on.
 */
export type InterruptRunNext = 'pauses' | 'other-take' | 'next-shot';

/** One job on ComfyUI, as GET /api/comfyui/interrupt answers it. */
export type InterruptQueueJob = {
  promptId: string;
  /** Castcut queued it (the server's record). */
  castcut: boolean;
  /** A going run's job: what the run does next if it is stopped. Absent: no run's. */
  run?: InterruptRunNext;
  /**
   * A going run's job: its shot, "Shot · ‹name›" (the server's run; its takes reach this page's
   * Gallery only once they land). Used when the Gallery has no entry for it.
   */
  label?: string;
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
  /** Absent when nothing is rendering: there is nothing to stop, only Close. */
  confirmLabel?: string;
  cancelLabel: string;
};

export const INTERRUPT_CONFIRM_LABEL = 'Stop this render';
export const INTERRUPT_CANCEL_LABEL = 'Keep running';
export const INTERRUPT_CLOSE_LABEL = 'Close';

const plural = (count: number, one: string, many: string) => (count === 1 ? one : many);

const RUN_NEXT_TEXT: Record<InterruptRunNext, string> = {
  pauses: 'The run pauses.',
  'other-take': "The run goes on with this shot's other take, or pauses if that one fails too.",
  'next-shot': 'The run moves on to the next shot.',
};

/**
 * The question's words, from the queue as read (`null`: the read failed or timed out) and what
 * the app knows of each job (`known`: a job in this Gallery; undefined for any other). Said: what
 * is stopped and that its progress is lost, what a going run does next, and what carries on —
 * Castcut's waiting jobs and those it didn't start (ComfyUI's `/interrupt` stops only the running
 * job). Keep running stays the default answer (danger tone: it has the focus).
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
  const running = read.running;
  if (!running) {
    return { title: 'Nothing is rendering right now.', cancelLabel: INTERRUPT_CLOSE_LABEL };
  }
  const ours = (job: InterruptQueueJob) => job.castcut || known(job.promptId) != null;

  const lines: string[] = [];
  let title = 'Stop the running job?';
  if (!ours(running)) {
    lines.push("This job wasn't started by Castcut.");
  } else {
    // This Gallery's entry (label and live progress), else the shot the server's run names.
    const job = known(running.promptId) ?? (running.label ? { label: running.label } : undefined);
    const label = job?.label?.trim();
    if (label) {
      const percent =
        typeof job?.percent === 'number' && Number.isFinite(job.percent)
          ? ` (${Math.round(job.percent)}% done)`
          : '';
      title = `Stop “${label}”${percent}?`;
    }
  }
  lines.push('Its progress is lost.');
  if (running.run && ours(running)) lines.push(RUN_NEXT_TEXT[running.run]);

  const ownWaiting = read.waiting.filter(ours).length;
  if (ownWaiting > 0) {
    lines.push(
      `Castcut's ${ownWaiting} waiting ${plural(ownWaiting, 'job', 'jobs')} ${plural(ownWaiting, 'carries', 'carry')} on.`
    );
  }
  const foreignWaiting = read.waiting.length - ownWaiting;
  if (foreignWaiting > 0) {
    lines.push(
      `${foreignWaiting} ${plural(foreignWaiting, 'job', 'jobs')} Castcut didn't start ${plural(foreignWaiting, 'stays', 'stay')} in ComfyUI's queue.`
    );
  }
  return { title, body: lines.join(' '), ...labels };
}

const RUN_NEXT = new Set<string>(Object.keys(RUN_NEXT_TEXT));

/** Parses GET /api/comfyui/interrupt's answer; null when it isn't one. */
export function parseInterruptQueueRead(raw: unknown): InterruptQueueRead | null {
  if (!raw || typeof raw !== 'object') return null;
  const record = raw as { ok?: unknown; running?: unknown; waiting?: unknown };
  if (record.ok !== true || !Array.isArray(record.waiting)) return null;
  const job = (value: unknown): InterruptQueueJob | null => {
    if (!value || typeof value !== 'object') return null;
    const { promptId, castcut, run, label } = value as {
      promptId?: unknown;
      castcut?: unknown;
      run?: unknown;
      label?: unknown;
    };
    if (typeof promptId !== 'string' || !promptId || typeof castcut !== 'boolean') return null;
    const named = typeof label === 'string' && label.trim() ? label.trim().slice(0, 200) : '';
    return {
      promptId,
      castcut,
      ...(typeof run === 'string' && RUN_NEXT.has(run) ? { run: run as InterruptRunNext } : {}),
      ...(named ? { label: named } : {}),
    };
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

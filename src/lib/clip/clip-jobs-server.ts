/**
 * Server: clip finishing jobs (clip-jobs.ts) run in the background, one at a time — each is a
 * minutes-long pass on the GPU, and two at once would only fight over VRAM. A job reports its
 * steps as it goes, can be cancelled, and keeps its result until the browser comes back for it
 * (also after a reload). Jobs live in memory while they run, and are recorded when they start and
 * end (sqlite/server-jobs.ts): after a restart a finished job still gives its clip, and one that
 * was running reads as stopped by the restart.
 */

import { randomUUID } from 'node:crypto';
import { CLIP_JOB_LABEL, ClipJobBusyError, type ClipJob, type ClipJobTool } from './clip-jobs';
import { apiError } from '../api/response';
import { jobViewerOf, jobVisibleTo } from '../auth/job-owner-server';
import { friendlyError } from '../server/friendly-error';
import { journalServerJob, readJournaledServerJob } from '../sqlite/server-jobs';
import { addServerNotice } from '../sqlite/server-notices';
import { runAsComfyOwner } from '../comfyui/file-owner-server';

export type ClipJobContext = {
  signal: AbortSignal;
  /** Report a step: `done` of `total` finished, `note` what is happening now. */
  progress: (update: { done?: number; total?: number; note?: string }) => void;
};

export class ClipJobCancelledError extends Error {
  constructor() {
    super('Cancelled.');
  }
}

type Entry = {
  job: ClipJob;
  /** Who started it (the signed-in user's id); null with sign-in off. Not part of the job's answer. */
  owner: string | null;
  controller: AbortController;
  stepStartedAt: number;
  stepSecs: number[];
};

const MAX_JOBS = 20;
/** Shared by every route module (dev builds can load this file more than once). */
const store = ((globalThis as { __castcutClipJobs?: Map<string, Entry> }).__castcutClipJobs ??=
  new Map<string, Entry>());

const snapshot = (entry: Entry): ClipJob => ({ ...entry.job });

/** A job as recorded, with whose it is (`owner`, absent on a row from before owners were kept). */
type RecordedClipJob = ClipJob & { owner?: string };

export function getClipJob(id: string): ClipJob | null {
  const entry = store.get(id.trim());
  if (entry) return snapshot(entry);
  const recorded = readJournaledServerJob<RecordedClipJob>('clip', id);
  if (!recorded) return null;
  const { owner: _owner, ...job } = recorded;
  return job;
}

/** Whose a job is: its owner's id, null when none was recorded; undefined: no such job. */
export function clipJobOwner(id: string): string | null | undefined {
  const entry = store.get(id.trim());
  if (entry) return entry.owner;
  const recorded = readJournaledServerJob<RecordedClipJob>('clip', id);
  return recorded ? recorded.owner || null : undefined;
}

const record = (entry: Entry) =>
  journalServerJob('clip', {
    ...entry.job,
    etaSec: undefined,
    ...(entry.owner ? { owner: entry.owner } : {}),
  });

/** The job holding the GPU now, if any. */
export function runningClipJob(): ClipJob | null {
  for (const entry of store.values()) if (entry.job.status === 'running') return snapshot(entry);
  return null;
}

/**
 * The 409 a clip tool answers while another clip job holds the GPU (one runs at a time). The
 * running job (its id, tool and progress) is named only to someone who may see it: its owner, an
 * admin, or anyone with sign-in off. Anyone else is told only that another clip job is running.
 */
export function clipJobBusyRefusal(request: Request): Response {
  let running: Entry | null = null;
  for (const entry of store.values()) if (entry.job.status === 'running') running = entry;
  const viewer = jobViewerOf(request);
  if (running && !(viewer instanceof Response) && jobVisibleTo(running.owner, viewer)) {
    const job = snapshot(running);
    return apiError(new ClipJobBusyError(job).message, 409, { running: job });
  }
  return apiError(new ClipJobBusyError().message, 409, { busy: true });
}

/** The jobs held now, newest first; with `visible`, only those whose owner it allows. */
export function listClipJobs(visible?: (owner: string | null) => boolean): ClipJob[] {
  return [...store.values()]
    .filter(entry => !visible || visible(entry.owner))
    .map(snapshot)
    .reverse();
}

/** Estimated seconds left: the mean timed step, times the steps still to go. */
export function clipJobEta(stepSecs: number[], done: number, total: number): number | undefined {
  if (!stepSecs.length || total <= done) return undefined;
  const mean = stepSecs.reduce((sum, secs) => sum + secs, 0) / stepSecs.length;
  return Math.round(mean * (total - done));
}

/**
 * Start `work` as a job; returns it at once, or null when another job is running (the caller
 * answers 409 with {@link runningClipJob}). `work` resolves to the new clip's URL — or `{ url, note }`
 * when the finished job has something to say ("Done, without the seat — …"); it should stop soon
 * after `signal` aborts.
 */
export function startClipJob(
  tool: ClipJobTool,
  work: (context: ClipJobContext) => Promise<string | { url: string; note?: string }>,
  options: {
    describeError?: (error: unknown) => Pick<ClipJob, 'error' | 'missing'>;
    /** Whose job it is (the signed-in user): only they (and an admin) see it; its notice is theirs. */
    owner?: string | null;
    /**
     * Whose ComfyUI work it is (the owner rule): `comfyOwnerOfRequest(request)`, read in the route
     * while its request is live — the job queues and uploads after the answer has gone. null or
     * absent: nothing is carried, so its files stay untraced (the administrator's); never shared.
     */
    comfyOwner?: string | null;
  } = {}
): ClipJob | null {
  if (runningClipJob()) return null;
  const controller = new AbortController();
  const entry: Entry = {
    job: {
      id: randomUUID(),
      tool,
      status: 'running',
      done: 0,
      total: 1,
      note: 'Getting ready…',
      startedAt: Date.now(),
    },
    owner: options.owner?.trim() || null,
    controller,
    stepStartedAt: Date.now(),
    stepSecs: [],
  };
  store.set(entry.job.id, entry);
  record(entry);
  while (store.size > MAX_JOBS) {
    const oldest = [...store.entries()].find(([, value]) => value.job.status !== 'running');
    if (!oldest) break;
    store.delete(oldest[0]);
  }
  const { job } = entry;
  const progress: ClipJobContext['progress'] = update => {
    if (job.status !== 'running') return;
    if (update.total != null) job.total = Math.max(1, update.total);
    if (update.done != null && update.done > job.done) {
      const now = Date.now();
      // The first step also carries the set-up (fetch, probe, model load): a cautious estimate.
      entry.stepSecs.push((now - entry.stepStartedAt) / 1000);
      entry.stepStartedAt = now;
      job.done = Math.min(update.done, job.total);
    }
    if (update.note) job.note = update.note;
    job.etaSec = clipJobEta(entry.stepSecs, job.done, job.total);
  };
  const begin = () => work({ signal: controller.signal, progress });
  const { comfyOwner } = options;
  void (typeof comfyOwner === 'string' ? runAsComfyOwner(comfyOwner, begin) : begin())
    .then(result => {
      if (job.status !== 'running') return;
      const { url, note } = typeof result === 'string' ? { url: result, note: undefined } : result;
      Object.assign(job, {
        status: 'completed',
        url,
        done: job.total,
        note: note || 'Done',
        etaSec: undefined,
      });
      record(entry);
      addServerNotice({
        key: `clip:${job.id}`,
        owner: options.owner,
        title: `${CLIP_JOB_LABEL[tool]} is done`,
        ...(note ? { body: note } : {}),
        href: '/gallery',
        tone: 'success',
      });
    })
    .catch(error => {
      if (job.status !== 'running') return;
      if (controller.signal.aborted || error instanceof ClipJobCancelledError) {
        Object.assign(job, { status: 'cancelled', note: 'Cancelled', etaSec: undefined });
        record(entry);
        return;
      }
      console.error(`[clip-jobs] ${tool} failed:`, error);
      const described = options.describeError?.(error) ?? {
        error: error instanceof Error ? error.message : 'The clip job failed.',
      };
      Object.assign(job, { status: 'error', note: 'Failed', etaSec: undefined, ...described });
      record(entry);
      addServerNotice({
        key: `clip:${job.id}`,
        owner: options.owner,
        title: `${CLIP_JOB_LABEL[tool]} didn’t finish`,
        ...(job.error ? { body: job.error } : {}),
        tone: 'danger',
      });
    });
  return snapshot(entry);
}

/** Cancel a running job: its work is aborted and it reads cancelled at once. */
export function cancelClipJob(id: string): ClipJob | null {
  const entry = store.get(id.trim());
  if (!entry) return null;
  if (entry.job.status === 'running') {
    entry.controller.abort();
    Object.assign(entry.job, { status: 'cancelled', note: 'Cancelled', etaSec: undefined });
    record(entry);
  }
  return snapshot(entry);
}

/** Throws {@link ClipJobCancelledError} once the job is cancelled; call between steps. */
export function throwIfCancelled(signal: AbortSignal | undefined): void {
  if (signal?.aborted) throw new ClipJobCancelledError();
}

/** Test hook: forget every job. */
export function resetClipJobsForTest(): void {
  for (const entry of store.values()) entry.controller.abort();
  store.clear();
}

/** A failed job's message, and the missing model files when that is why. */
export function describeClipJobError(error: unknown): Pick<ClipJob, 'error' | 'missing'> {
  const message = friendlyError(error, {
    service: 'comfyui',
    fallback: 'The clip job failed.',
  }).message;
  // A tool's MissingModelsError (server/heavy-graph-server.ts, Play's), read by shape so this
  // shared store doesn't import it.
  const listed = (error as { name?: unknown; missing?: unknown } | null)?.missing;
  if ((error as { name?: unknown } | null)?.name !== 'MissingModelsError')
    return { error: message };
  const missing =
    Array.isArray(listed) && listed.length
      ? listed.map(String)
      : (/needs (.+?) in ComfyUI/
          .exec(error instanceof Error ? error.message : '')?.[1]
          ?.split(/,\s*/) ?? []);
  return { error: message, missing };
}

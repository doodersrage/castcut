/**
 * One job status in the app frame (App-wide item 2): what GET /api/jobs answers, as the page sees
 * it. Client-safe: types and fixed words only; the server side is job-status-server.ts.
 *
 * A summary is a fixed shape built from fixed lists (the adult gate): no prompt, script text,
 * file name, URL, picture or raw error ever reaches it — only its kind, its state, how far it is,
 * when it started and a label from {@link JOB_KIND_LABEL} (or a clip tool's own name).
 */

import type { ServerJobRow, ServerJobsCounts } from '../app/server-jobs-poll';

/** The server's long jobs, by kind. */
export type JobStatusKind =
  /** Cut's render queue (film/cut-render-queue-server.ts). */
  | 'cut-render'
  /** A Scene run rendered by the server (day/run-service-server.ts). */
  | 'scene-run'
  /** The episode writer (day/writer-job-server.ts). */
  | 'writer'
  /** The episode autopilot's steps before the run (day/autopilot-job-server.ts). */
  | 'autopilot'
  /** Cut's lines read aloud (film/line-read-job-server.ts). */
  | 'lines'
  /** A run made ready to cut (film/cut-ready-server.ts). */
  | 'cut-ready'
  /** Clip finishing tools (clip/clip-jobs-server.ts). */
  | 'clip'
  /** Make longer (clip/extend-server.ts). */
  | 'extend'
  /** A film encode (video/assemble-jobs.ts). */
  | 'film'
  /** LoRA training (api/lora-train). */
  | 'lora';

/**
 * Where a job is: `waiting` needs a person (the autopilot's review point, a trainer run by hand);
 * `stopped` ended before its end (stopped, or cut off by a server restart: `reason`).
 */
export type JobStatusState =
  'queued' | 'running' | 'waiting' | 'done' | 'failed' | 'stopped' | 'cancelled';

export type JobSummary = {
  /** Stable for this job, and nothing else (a hash of its kind and id). */
  key: string;
  kind: JobStatusKind;
  state: JobStatusState;
  /** 0–1 when known, else null. */
  progress: number | null;
  /** When it started (ms), when known. */
  startedAt: number | null;
  /** What it is, from a fixed list. */
  label: string;
  /** It was running when the server restarted. */
  reason?: 'restarted';
  /** Whose it is: an administrator's view with sign-in on, of someone's job. */
  user?: string;
};

export type JobStatusResponse = { jobs: JobSummary[] };

export const JOB_KIND_LABEL: Record<JobStatusKind, string> = {
  'cut-render': 'Film render',
  'scene-run': 'Scene run',
  writer: 'Writing the episode',
  autopilot: 'Episode autopilot',
  lines: 'Reading lines aloud',
  'cut-ready': 'Getting ready to cut',
  clip: 'Clip tool',
  extend: 'Make longer',
  film: 'Film encode',
  lora: 'LoRA training',
};

/** Still going (or waiting for a person): counted as live. */
export function isLiveJobState(state: JobStatusState): boolean {
  return state === 'queued' || state === 'running' || state === 'waiting';
}

const KINDS = new Set<string>(Object.keys(JOB_KIND_LABEL));
const STATES = new Set<string>([
  'queued',
  'running',
  'waiting',
  'done',
  'failed',
  'stopped',
  'cancelled',
]);

/**
 * GET /api/jobs's answer counted for the app frame's chip and tray (lib/app/server-jobs-poll.ts,
 * registered in play/features.ts): live jobs, those queued or running, those waiting for a
 * person, and live jobs by kind. Null when the answer isn't one (then the count is unknown).
 */
export function countJobSummaries(body: unknown): ServerJobsCounts | null {
  const jobs = (body as { jobs?: unknown } | null)?.jobs;
  if (!Array.isArray(jobs)) return null;
  const counts: ServerJobsCounts = { live: 0, active: 0, waiting: 0, byKind: {} };
  for (const raw of jobs) {
    const job = raw as { kind?: unknown; state?: unknown } | null;
    const kind = typeof job?.kind === 'string' ? job.kind : '';
    const state = typeof job?.state === 'string' ? job.state : '';
    if (!KINDS.has(kind) || !STATES.has(state)) continue;
    if (!isLiveJobState(state as JobStatusState)) continue;
    counts.live += 1;
    if (state === 'waiting') counts.waiting += 1;
    else counts.active += 1;
    counts.byKind[kind] = (counts.byKind[kind] ?? 0) + 1;
  }
  return counts;
}

/** A label longer than this is cut (labels come from a fixed list; this only bounds a bad one). */
const LABEL_MAX = 80;

/**
 * GET /api/jobs's answer as rows for the tray's and the Queue page's "On the server" sections
 * (registered in play/features.ts). Only the fixed fields are read: kind, state, progress,
 * started, label, `restarted`, whose. A row of a kind or state it doesn't know is left out.
 * Null when the answer isn't one (then nothing is known).
 */
export function listJobSummaries(body: unknown): ServerJobRow[] | null {
  const jobs = (body as { jobs?: unknown } | null)?.jobs;
  if (!Array.isArray(jobs)) return null;
  const rows: ServerJobRow[] = [];
  for (const raw of jobs) {
    const job = raw as Partial<Record<keyof JobSummary, unknown>> | null;
    const kind = typeof job?.kind === 'string' ? job.kind : '';
    const state = typeof job?.state === 'string' ? job.state : '';
    const key = typeof job?.key === 'string' ? job.key : '';
    if (!KINDS.has(kind) || !STATES.has(state) || !key) continue;
    const progress =
      typeof job?.progress === 'number' && job.progress >= 0 && job.progress <= 1
        ? job.progress
        : null;
    const startedAt =
      typeof job?.startedAt === 'number' && Number.isFinite(job.startedAt) ? job.startedAt : null;
    const label =
      typeof job?.label === 'string' && job.label.trim()
        ? job.label.trim().slice(0, LABEL_MAX)
        : JOB_KIND_LABEL[kind as JobStatusKind];
    rows.push({
      key,
      kind,
      label,
      state: state as JobStatusState,
      progress,
      startedAt,
      ...(job?.reason === 'restarted' ? { restarted: true } : {}),
      ...(typeof job?.user === 'string' && job.user ? { user: job.user } : {}),
    });
  }
  return rows;
}

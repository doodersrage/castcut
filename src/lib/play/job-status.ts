/**
 * One job status in the app frame (App-wide item 2): what GET /api/jobs answers, as the page sees
 * it. Client-safe: types and fixed words only; the server side is job-status-server.ts.
 *
 * A summary is a fixed shape built from fixed lists (the adult gate): no prompt, script text,
 * file name, URL, picture or raw error ever reaches it — only its kind, its state, how far it is,
 * when it started and a label from {@link JOB_KIND_LABEL} (or a clip tool's own name).
 */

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

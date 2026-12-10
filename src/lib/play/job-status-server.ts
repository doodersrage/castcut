/**
 * Server: one job status in the app frame (App-wide item 2) — GET /api/jobs gathers the server's
 * long jobs in-process into fixed-shape summaries (job-status.ts).
 *
 * Sources: the jobs this process holds (clip, Make longer, film encodes, lines read aloud, Cut's
 * render queue, Scene runs), the server's job record (sqlite/server-jobs.ts: also the writer, the
 * autopilot, ready-to-cut, and what an earlier process left), and LoRA training. The job record is
 * read with a narrow query: its columns and a few numbers and ids picked out of each row's json —
 * never a whole row (the writer's and autopilot's rows hold the script and its inputs).
 *
 * Who sees what (on the server, never the page's word): sign-in off, every job; sign-in on, your
 * own; an administrator every job, with whose it is; a job with no recorded owner, administrators
 * only.
 *
 * The adult gate: a summary is built from fixed lists and numbers only (kind, state, progress,
 * started, a fixed label) — no prompt, script text, file name, URL, picture or raw error.
 */
import { createHash } from 'node:crypto';
import { resolveRequestUser } from '@/lib/auth/access';
import { findUserById, isAuthEnabled } from '@/lib/auth/store';
import { CLIP_JOB_LABEL, type ClipJobTool } from '@/lib/clip/clip-jobs';
import { listClipJobs } from '@/lib/clip/clip-jobs-server';
import { listClipExtendJobs } from '@/lib/clip/extend-server';
import { listActiveServerRuns } from '@/lib/day/run-service-server';
import { cutRenderQueue } from '@/lib/film/cut-render-queue-server';
import type { CutRender } from '@/lib/film/cut-render-queue';
import { listHeldLineReadJobs } from '@/lib/film/line-read-job-server';
import { listDurableTrainJobs } from '@/lib/lora/train-store';
import type { TrainJob } from '@/lib/lora/train-job';
import { serverJobBoot } from '@/lib/sqlite/server-jobs';
import { getStudioDb } from '@/lib/sqlite/studio-db';
import { isServerStorageEnabled } from '@/lib/storage/server-storage';
import { listFilmAssembleJobs } from '@/lib/video/assemble-jobs';
import {
  isLiveJobState,
  JOB_KIND_LABEL,
  type JobStatusKind,
  type JobStatusResponse,
  type JobStatusState,
  type JobSummary,
} from './job-status';

/** An ended job is listed this long after it ended (a restart's stopped jobs too). */
export const JOB_STATUS_RECENT_MS = 24 * 60 * 60 * 1000;
/** At most this many summaries (live ones first). */
export const JOB_STATUS_MAX = 50;

/** A job as gathered, before it is summed up: ids, a status word and numbers only. */
export type JobSource = {
  kind: JobStatusKind;
  id: string;
  /** The job's own status word (each kind has its own). */
  status: string;
  /** Whose it is: a user id; null when none was recorded. */
  owner: string | null;
  startedAt?: number | null;
  /** When it last changed (ended, for an ended job). */
  updatedAt?: number | null;
  done?: number | null;
  total?: number | null;
  /** 0–1, when the job keeps its own. */
  ratio?: number | null;
  /** A clip job's tool. */
  tool?: string | null;
  /** Running when the server stopped (an earlier process's row). */
  restarted?: boolean;
};

/** Who is asking: sign-in off, or a signed-in user (and whether an administrator). */
export type JobViewer =
  | { signIn: false }
  | {
      signIn: true;
      userId: string;
      admin: boolean;
      /** A user's name for an administrator's view; null when there is no such user. */
      usernameOf: (userId: string) => string | null;
    };

const STATE_OF: Record<string, JobStatusState> = {
  queued: 'queued',
  pending: 'queued',
  waiting: 'queued',
  running: 'running',
  completed: 'done',
  done: 'done',
  error: 'failed',
  stopped: 'stopped',
  cancelled: 'cancelled',
};

/** A kind's own words, where they differ from {@link STATE_OF}. */
const KIND_STATE_OF: Partial<Record<JobStatusKind, Record<string, JobStatusState>>> = {
  // The review point (a page makes the Cast and starts the run), or stopped to ask.
  autopilot: { ready: 'waiting', waiting: 'waiting', started: 'done' },
  'cut-ready': { ready: 'done', cut: 'done' },
  lora: { manual: 'waiting' },
};

const finite = (value: unknown): number | null =>
  typeof value === 'number' && Number.isFinite(value) ? value : null;

/** A source's state, or null when its status word isn't one this knows (then it isn't listed). */
export function jobStateOf(source: Pick<JobSource, 'kind' | 'status' | 'restarted'>): {
  state: JobStatusState;
  reason?: 'restarted';
} | null {
  const word = String(source.status);
  const state = KIND_STATE_OF[source.kind]?.[word] ?? STATE_OF[word];
  if (!state) return null;
  // Cut off by a restart: stopped, whatever it was doing.
  if (source.restarted && isLiveJobState(state)) return { state: 'stopped', reason: 'restarted' };
  return { state };
}

function progressOf(source: JobSource, state: JobStatusState): number | null {
  if (state === 'done') return 1;
  const ratio = finite(source.ratio);
  if (ratio != null) return Math.min(1, Math.max(0, ratio));
  const done = finite(source.done);
  const total = finite(source.total);
  if (done == null || total == null || total <= 0) return null;
  return Math.min(1, Math.max(0, done / total));
}

function labelOf(source: JobSource): string {
  if (
    source.kind === 'clip' &&
    typeof source.tool === 'string' &&
    Object.hasOwn(CLIP_JOB_LABEL, source.tool)
  ) {
    return CLIP_JOB_LABEL[source.tool as ClipJobTool];
  }
  return JOB_KIND_LABEL[source.kind];
}

/** A key for the job that says nothing of it: its kind and id, hashed. */
export function jobKeyOf(kind: JobStatusKind, id: string): string {
  return createHash('sha256').update(`${kind}\u0000${id}`).digest('hex').slice(0, 16);
}

/** One source as a summary (no `user`: that is the viewer's), or null when it isn't listed. */
export function summarizeJob(source: JobSource, now = Date.now()): JobSummary | null {
  if (!source.id || !Object.hasOwn(JOB_KIND_LABEL, source.kind)) return null;
  const read = jobStateOf(source);
  if (!read) return null;
  const startedAt = finite(source.startedAt);
  if (!isLiveJobState(read.state)) {
    const endedAt = finite(source.updatedAt) ?? startedAt;
    if (endedAt == null || now - endedAt > JOB_STATUS_RECENT_MS) return null;
  }
  return {
    key: jobKeyOf(source.kind, source.id),
    kind: source.kind,
    state: read.state,
    progress: progressOf(source, read.state),
    startedAt,
    label: labelOf(source),
    ...(read.reason ? { reason: read.reason } : {}),
  };
}

/** Whether the viewer may see a job of this owner (null: none recorded — administrators only). */
export function jobVisibleTo(owner: string | null, viewer: JobViewer): boolean {
  if (!viewer.signIn) return true;
  if (viewer.admin) return true;
  return owner != null && owner !== '' && owner === viewer.userId;
}

/**
 * The summaries the viewer may see: live first, then the newest; at most {@link JOB_STATUS_MAX}.
 * An administrator's view names whose each job is (when the user is known).
 */
export function jobSummariesFor(
  sources: readonly JobSource[],
  viewer: JobViewer,
  now = Date.now()
): JobSummary[] {
  const out: Array<{ summary: JobSummary; at: number }> = [];
  for (const source of sources) {
    if (!jobVisibleTo(source.owner, viewer)) continue;
    const summary = summarizeJob(source, now);
    if (!summary) continue;
    if (viewer.signIn && viewer.admin && source.owner) {
      const name = viewer.usernameOf(source.owner);
      if (name) summary.user = name;
    }
    out.push({ summary, at: finite(source.updatedAt) ?? summary.startedAt ?? 0 });
  }
  out.sort(
    (a, b) =>
      Number(isLiveJobState(b.summary.state)) - Number(isLiveJobState(a.summary.state)) ||
      (b.summary.startedAt ?? b.at) - (a.summary.startedAt ?? a.at) ||
      a.summary.key.localeCompare(b.summary.key)
  );
  return out.slice(0, JOB_STATUS_MAX).map(entry => entry.summary);
}

// ---------------------------------------------------------------------------------------------
// Gathering

const RECORDED_KINDS: Record<string, JobStatusKind> = {
  clip: 'clip',
  extend: 'extend',
  film: 'film',
  writer: 'writer',
  lines: 'lines',
  autopilot: 'autopilot',
  'cut-ready': 'cut-ready',
};

/** A number picked out of a row's json, only when it is one. */
const NUMBER_AT = (pathExpr: string) =>
  `CASE WHEN json_type(json, '${pathExpr}') IN ('integer', 'real') THEN json_extract(json, '${pathExpr}') END`;
/** A short text picked out of a row's json, only when it is text (an id or a tool's name). */
const ID_AT = (pathExpr: string) =>
  `CASE WHEN json_type(json, '${pathExpr}') = 'text' THEN substr(json_extract(json, '${pathExpr}'), 1, 200) END`;

/**
 * The job record, narrowly: each row's columns, and from its json only its owner (the autopilot
 * keeps it with its input), its start, its counts and a clip job's tool. The writer's counts are
 * the lengths of its scene lists, counted in SQLite.
 */
const RECORDED_SQL = `SELECT kind, id, status, boot, updated_at AS updatedAt,
  CASE WHEN kind = 'autopilot' THEN ${ID_AT('$.input.owner')} ELSE ${ID_AT('$.owner')} END AS owner,
  CASE WHEN kind = 'film' THEN ${NUMBER_AT('$.createdAt')} ELSE ${NUMBER_AT('$.startedAt')} END AS startedAt,
  CASE
    WHEN kind = 'autopilot' THEN ${NUMBER_AT('$.drafted')}
    WHEN kind = 'writer' AND json_type(json, '$.written') = 'array' THEN json_array_length(json, '$.written')
    ELSE ${NUMBER_AT('$.done')}
  END AS done,
  CASE
    WHEN kind = 'autopilot' THEN ${NUMBER_AT('$.scenes')}
    WHEN kind = 'writer' AND json_type(json, '$.outline.scenes') = 'array'
      THEN json_array_length(json, '$.outline.scenes')
    ELSE ${NUMBER_AT('$.total')}
  END AS total,
  CASE WHEN kind = 'film' THEN ${NUMBER_AT('$.ratio')} END AS ratio,
  CASE WHEN kind = 'clip' THEN ${ID_AT('$.tool')} END AS tool,
  CASE WHEN kind = 'lines' AND json_extract(json, '$.quiet') = 1 THEN 1 ELSE 0 END AS quiet
FROM server_jobs
WHERE updated_at >= ? OR (boot = ? AND status IN ('queued', 'running'))
ORDER BY updated_at DESC
LIMIT 500`;

type RecordedRow = {
  kind: string;
  id: string;
  status: string;
  boot: string;
  updatedAt: number;
  owner: string | null;
  startedAt: number | null;
  done: number | null;
  total: number | null;
  ratio: number | null;
  tool: string | null;
  quiet: number;
};

/** The job record as sources (none without server storage). */
export function recordedJobSources(now = Date.now()): JobSource[] {
  if (!isServerStorageEnabled()) return [];
  const boot = serverJobBoot();
  const rows = getStudioDb()
    .prepare(RECORDED_SQL)
    .all(now - JOB_STATUS_RECENT_MS, boot) as RecordedRow[];
  return rows.flatMap(row => {
    const kind = RECORDED_KINDS[row.kind];
    // Lines read ahead for a ready-to-cut job: that job is listed instead.
    if (!kind || row.quiet) return [];
    return [
      {
        kind,
        id: String(row.id),
        status: String(row.status),
        owner: row.owner || null,
        startedAt: row.startedAt,
        updatedAt: row.updatedAt,
        done: row.done,
        total: row.total,
        ratio: row.ratio,
        tool: row.tool,
        restarted: (row.status === 'queued' || row.status === 'running') && row.boot !== boot,
      },
    ];
  });
}

const ownerOfScope = (scope: string): string | null =>
  scope.startsWith('user:') ? scope.slice('user:'.length) || null : null;

const cutRenderAt = (entry: CutRender) => entry.finishedAt ?? entry.startedAt ?? entry.createdAt;

const trainAt = (job: TrainJob): number | null => {
  const at = Date.parse(job.createdAt);
  return Number.isFinite(at) ? at : null;
};

/** Where the jobs held in this process come from (replaceable in tests). */
export type HeldJobReaders = {
  clips: typeof listClipJobs;
  extends: typeof listClipExtendJobs;
  films: typeof listFilmAssembleJobs;
  lines: typeof listHeldLineReadJobs;
  runs: typeof listActiveServerRuns;
  renders: () => Promise<{ entries: CutRender[]; encodeIds: string[] }>;
  trains: () => TrainJob[];
};

export const heldJobReaders: HeldJobReaders = {
  clips: listClipJobs,
  extends: listClipExtendJobs,
  films: listFilmAssembleJobs,
  lines: listHeldLineReadJobs,
  runs: listActiveServerRuns,
  renders: async () => {
    const queue = cutRenderQueue();
    return { entries: await queue.peek(), encodeIds: queue.encodeIds() };
  },
  // Kept in the studio database: none without server storage.
  trains: () => (isServerStorageEnabled() ? listDurableTrainJobs() : []),
};

/**
 * Every job source: the record first, then what this process holds over it (newer: its progress,
 * its owner when the record has none). A film encode Cut's render queue runs is its render's.
 */
export async function gatherJobSources(
  readers: HeldJobReaders = heldJobReaders,
  now = Date.now()
): Promise<JobSource[]> {
  const byKey = new Map<string, JobSource>();
  const put = (source: JobSource) => {
    const key = `${source.kind}\u0000${source.id}`;
    const known = byKey.get(key);
    byKey.set(
      key,
      known
        ? {
            ...known,
            ...source,
            owner: source.owner ?? known.owner,
            startedAt: source.startedAt ?? known.startedAt,
            updatedAt: source.updatedAt ?? known.updatedAt,
            restarted: false,
          }
        : source
    );
  };
  for (const source of recordedJobSources(now)) put(source);

  for (const job of readers.clips()) {
    put({
      kind: 'clip',
      id: job.id,
      status: job.status,
      owner: null,
      startedAt: job.startedAt,
      done: job.done,
      total: job.total,
      tool: job.tool,
    });
  }
  for (const job of readers.extends()) {
    put({
      kind: 'extend',
      id: job.id,
      status: job.status,
      owner: null,
      done: job.done,
      total: job.total,
    });
  }
  const renders = await readers.renders();
  const renderEncodes = new Set(renders.encodeIds);
  for (const job of readers.films()) {
    if (renderEncodes.has(job.id)) {
      byKey.delete(`film\u0000${job.id}`);
      continue;
    }
    put({
      kind: 'film',
      id: job.id,
      status: job.status,
      owner: null,
      startedAt: job.createdAt,
      updatedAt: job.updatedAt,
      ratio: job.ratio,
    });
  }
  for (const id of renderEncodes) byKey.delete(`film\u0000${id}`);
  for (const job of readers.lines()) {
    if (job.quiet) continue;
    put({
      kind: 'lines',
      id: job.id,
      status: job.status,
      owner: job.owner,
      startedAt: job.startedAt,
      done: job.done,
      total: job.total,
    });
  }
  for (const run of readers.runs()) {
    put({
      kind: 'scene-run',
      id: `${run.scope}\u0000${run.runId}`,
      status: 'running',
      owner: ownerOfScope(run.scope),
      startedAt: run.startedAt,
    });
  }
  for (const entry of renders.entries) {
    put({
      kind: 'cut-render',
      id: entry.id,
      status: entry.status,
      owner: entry.userId ?? null,
      startedAt: entry.startedAt ?? entry.createdAt,
      updatedAt: cutRenderAt(entry),
      ratio: entry.status === 'running' ? entry.ratio : null,
    });
  }
  for (const job of readers.trains()) {
    put({
      kind: 'lora',
      id: job.id,
      status: job.status,
      // Not recorded: administrators only with sign-in on.
      owner: null,
      startedAt: trainAt(job),
      ratio: job.progress,
    });
  }
  return [...byKey.values()];
}

/** Who is asking, from the request (its session or personal key); a Response when refused. */
export function jobViewerOf(request: Request): JobViewer | Response {
  if (!isAuthEnabled()) return { signIn: false };
  const user = resolveRequestUser(request);
  if (!user?.enabled) {
    return Response.json({ error: 'Authentication required.' }, { status: 401 });
  }
  return {
    signIn: true,
    userId: user.id,
    admin: user.role === 'admin',
    usernameOf: id => {
      const owner = findUserById(id);
      return owner ? owner.username : null;
    },
  };
}

/** The response body for a viewer, and its ETag (a hash of the body: it changes when it does). */
export function jobStatusBody(
  sources: readonly JobSource[],
  viewer: JobViewer,
  now = Date.now()
): { body: string; etag: string } {
  const response: JobStatusResponse = { jobs: jobSummariesFor(sources, viewer, now) };
  const body = JSON.stringify(response);
  const etag = `W/"${createHash('sha256').update(body).digest('hex').slice(0, 32)}"`;
  return { body, etag };
}

/** Whether an If-None-Match header names this ETag (weak comparison). */
export function etagMatches(header: string | null, etag: string): boolean {
  if (!header) return false;
  const bare = (tag: string) => tag.trim().replace(/^W\//, '');
  const wanted = bare(etag);
  return header.split(',').some(tag => tag.trim() === '*' || bare(tag) === wanted);
}

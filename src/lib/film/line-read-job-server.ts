/**
 * Server: reading Cut's lines as a job (stage 1, narration lines). Cut builds the list of lines a
 * cut still needs read — each with the key its read is kept under (film/read-lines.ts) and the
 * same fields POST /api/film/narration takes — and hands it here. The server reads them one at a
 * time, keeps each as it finishes (sqlite/read-lines.ts, under the owner), and carries on after a
 * restart, so a page closed halfway loses nothing: cutting again finds every line read.
 *
 * Recorded after every line (sqlite/server-jobs.ts, kind 'lines'). Jobs read one after another,
 * never two lines at once (one voice engine, one GPU). A line that fails is counted and left: the
 * page reads it itself, as it did before there was a job.
 *
 * Each job's lines are read for the account that asked for them. With sign-in on, a
 * job whose account is gone, disabled or not known reads none.
 */
import { randomUUID } from 'node:crypto';
import { renderNarration } from './narration-server';
import {
  journalServerJob,
  listInterruptedServerJobs,
  readJournaledServerJob,
} from '../sqlite/server-jobs';
import { jobOwnerRefusalWithRetry } from '../auth/run-owner-server';
import { runAsComfyOwner } from '../comfyui/file-owner-server';
import { addServerNotice } from '../sqlite/server-notices';
import { keepServerLines, readServerLinesKeptSince, READ_LINE_KEY_MAX } from '../sqlite/read-lines';
import { narrationInputFrom } from './narration-input';
import { comfyReaderForOwner } from '../comfyui/file-access-server';
import { VOICE_INPUT_GONE, voiceInputReadableBy } from '../cast/voice-input-access-server';

/** What /api/film/narration takes (narration route): one line's read. */
export type LineReadInput = Parameters<typeof renderNarration>[0];

/** One line to read: kept under `key`; its length, when known, under `secsKey`. */
export type LineToRead = { key: string; secsKey?: string; input: LineReadInput };

export type LineReadJobStatus = 'running' | 'completed' | 'error';

/** A job as the page sees it. */
export type LineReadJob = {
  id: string;
  status: LineReadJobStatus;
  /** What it is for ("Rae’s episode"), for its notice. */
  label: string;
  total: number;
  /** Lines finished, read or failed. */
  done: number;
  failed: number;
  /** What each line read was kept as (key → value; its length under its secsKey). */
  read: Record<string, string>;
  /** Set only when the account itself was refused (distinct from a technical failure). */
  refused?: 'all' | 'partway';
  error?: string;
  startedAt: number;
  updatedAt: number;
};

type StoredLineReadJob = LineReadJob & {
  lines: LineToRead[];
  owner?: string | null;
  /** Reading ahead for another job (cut-ready-server.ts): it says the end itself, no notice. */
  quiet?: boolean;
};

type Entry = StoredLineReadJob & { askedAt: number; settled?: Promise<void> };

/** Lines one job takes (a half-hour episode has a few hundred). */
export const LINE_READ_JOB_MAX = 2000;
/** A page that asked within this long is watching: no notice, it says it itself. */
const WATCHED_MS = 15_000;

const jobs = ((
  globalThis as { __castcutLineReadJobs?: Map<string, Entry> }
).__castcutLineReadJobs ??= new Map<string, Entry>());

/**
 * One line at a time across every job: on globalThis, so jobs resumed at start (from
 * instrumentation, a module graph of its own) and jobs a route starts share it.
 */
const lineQueue = ((
  globalThis as { __castcutLineReadQueue?: { chain: Promise<void> } }
).__castcutLineReadQueue ??= { chain: Promise.resolve() });

/**
 * One line's read, as the route gives it. CASTCUT_NARRATION_URL (tests only:
 * e2e/helpers/fake-narration.ts) asks a stand-in instead.
 */
export async function serverReadLine(
  input: LineReadInput
): Promise<{ url: string; seconds?: number }> {
  const standIn = process.env.CASTCUT_NARRATION_URL?.trim().replace(/\/+$/, '');
  if (!standIn) return renderNarration(input);
  const response = await fetch(`${standIn}/api/film/narration`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(input),
  });
  const json = (await response.json().catch(() => ({}))) as {
    url?: string;
    seconds?: number;
    error?: string;
  };
  if (!response.ok || !json.url) throw new Error(json.error ?? 'Narration failed.');
  return { url: json.url, ...(json.seconds ? { seconds: json.seconds } : {}) };
}

const keyOf = (value: unknown): string | undefined =>
  typeof value === 'string' && value && value.length <= READ_LINE_KEY_MAX ? value : undefined;

/** The lines to read, as the narration route would take each (unreadable ones left out). */
export function linesToReadFrom(raw: unknown): LineToRead[] {
  return (Array.isArray(raw) ? raw : []).slice(0, LINE_READ_JOB_MAX).flatMap(entry => {
    if (!entry || typeof entry !== 'object') return [];
    const { key, secsKey, input } = entry as Record<string, unknown>;
    const at = keyOf(key);
    if (!at || !input || typeof input !== 'object') return [];
    const read = narrationInputFrom(input as Record<string, unknown>);
    if (!read.line.trim()) return [];
    const secs = keyOf(secsKey);
    return [{ key: at, ...(secs ? { secsKey: secs } : {}), input: read }];
  });
}

let readLine = serverReadLine;

/** Test hook: lines read by a stand-in. */
export function setLineReaderForTest(next: typeof serverReadLine | null): void {
  readLine = next ?? serverReadLine;
}

function publicJob(job: StoredLineReadJob | Entry): LineReadJob {
  const {
    lines: _lines,
    owner: _owner,
    askedAt: _askedAt,
    quiet: _quiet,
    settled: _settled,
    ...clean
  } = job as Entry;
  return clean;
}

function record(job: Entry): void {
  // Only the live one: a run this process let go of (a restart, in tests) writes nothing.
  if (jobs.get(job.id) !== job) return;
  const { askedAt: _askedAt, settled: _settled, ...stored } = job;
  journalServerJob('lines', stored);
}

async function readOne(job: Entry, line: LineToRead): Promise<void> {
  if (jobs.get(job.id) !== job) return;
  // Read by another job since this one started (the server reading ahead for a cut, and the page
  // asking for the same lines meanwhile): taken as it is, not read twice. A line kept before this
  // job started is read again when asked for (a read too short for its words).
  const meanwhile = readServerLinesKeptSince(
    job.owner ?? null,
    line.secsKey ? [line.key, line.secsKey] : [line.key],
    job.startedAt
  );
  if (meanwhile[line.key]) {
    Object.assign(job.read, meanwhile);
    job.done += 1;
    job.updatedAt = Date.now();
    record(job);
    return;
  }
  try {
    // A voice sample is read aloud only for the job's owner if they may have it (the ComfyUI owner
    // rule): another account's voice is not found, and the line is not read.
    if (
      line.input.voiceSample &&
      !(await voiceInputReadableBy(
        comfyReaderForOwner(job.owner ?? null),
        line.input.voiceSample,
        line.input.comfyUrl
      ))
    ) {
      throw new Error(VOICE_INPUT_GONE);
    }
    const got = await readLine(line.input);
    const kept: Record<string, string> = { [line.key]: got.url };
    if (line.secsKey && got.seconds) kept[line.secsKey] = String(got.seconds);
    keepServerLines(job.owner ?? null, kept);
    Object.assign(job.read, kept);
  } catch (error) {
    job.failed += 1;
    job.error = error instanceof Error ? error.message : 'A line could not be read.';
  }
  job.done += 1;
  job.updatedAt = Date.now();
  record(job);
}

/** Its account may not have its lines read: the rest are left, and the administrator is told. */
function refuse(job: Entry, why: string): void {
  const readAny = Object.keys(job.read).length > 0;
  job.refused = readAny ? 'partway' : 'all';
  job.failed += job.total - job.done;
  job.done = job.total;
  job.status = 'error';
  job.error = `${readAny ? 'The rest were not read' : 'Not read'}: ${why}. The cut itself is unchanged.`;
  job.updatedAt = Date.now();
  record(job);
  if (job.quiet) return;
  addServerNotice({
    key: `lines:${job.id}`,
    // No one's: with sign-in on the administrators read it (server-notices.ts).
    owner: null,
    title: readAny
      ? `The rest of the lines for ${job.label} were not read`
      : `Lines for ${job.label} were not read`,
    body: job.error,
    href: '/cut',
    tone: 'danger',
  });
}

function run(job: Entry): void {
  let refused = false;
  for (const line of job.lines.slice(job.done)) {
    lineQueue.chain = lineQueue.chain.then(async () => {
      if (refused || jobs.get(job.id) !== job) return;
      const checked = jobOwnerRefusalWithRetry(job.owner, 'asked for them');
      const why = typeof checked === 'object' && checked ? await checked : checked;
      if (why) {
        refused = true;
        refuse(job, why);
        return;
      }
      // For its own account.
      await runAsComfyOwner(job.owner, () => readOne(job, line));
    });
  }
  lineQueue.chain = lineQueue.chain.then(() => {
    if (refused || jobs.get(job.id) !== job) return;
    job.status = job.failed === job.total && job.total > 0 ? 'error' : 'completed';
    job.updatedAt = Date.now();
    record(job);
    if (job.quiet || Date.now() - job.askedAt < WATCHED_MS) return;
    const read = job.total - job.failed;
    addServerNotice({
      key: `lines:${job.id}`,
      owner: job.owner ?? null,
      ...(job.status === 'completed'
        ? {
            title: `The lines for ${job.label} are read`,
            body: `${read} line${read === 1 ? '' : 's'}${job.failed ? `, ${job.failed} not read` : ''} — open Cut to cut it.`,
            tone: 'success' as const,
          }
        : {
            title: `The lines for ${job.label} could not be read`,
            ...(job.error ? { body: job.error } : {}),
            tone: 'danger' as const,
          }),
      href: '/cut',
    });
  });
  job.settled = lineQueue.chain;
}

/** Start reading `lines` for this owner. */
export function startLineReadJob(input: {
  lines: LineToRead[];
  label: string;
  owner: string | null;
  /** No notice at its end (the job that started it says it). */
  quiet?: boolean;
}): LineReadJob {
  resumeLineReadJobs();
  const now = Date.now();
  const lines = input.lines.slice(0, LINE_READ_JOB_MAX);
  const job: Entry = {
    id: randomUUID(),
    status: 'running',
    label: input.label.trim().slice(0, 120) || 'your film',
    total: lines.length,
    done: 0,
    failed: 0,
    read: {},
    startedAt: now,
    updatedAt: now,
    lines,
    owner: input.owner,
    ...(input.quiet ? { quiet: true } : {}),
    askedAt: now,
  };
  jobs.set(job.id, job);
  record(job);
  run(job);
  return publicJob(job);
}

/** A job: from memory while this process holds it, else as recorded. Asking marks it watched. */
export function getLineReadJob(id: string): LineReadJob | null {
  resumeLineReadJobs();
  const held = jobs.get(id.trim());
  if (held) {
    held.askedAt = Date.now();
    return publicJob(held);
  }
  const stored = readJournaledServerJob<StoredLineReadJob>('lines', id);
  return stored ? publicJob(stored as StoredLineReadJob) : null;
}

/**
 * When a job has ended (read, or failed): as it ended; null when there is no such job. A job an
 * earlier server process was reading is waited for once resumed (resumeLineReadJobs).
 */
export async function lineReadJobSettled(id: string): Promise<LineReadJob | null> {
  resumeLineReadJobs();
  const held = jobs.get(id.trim());
  if (held) {
    await held.settled;
    return publicJob(held);
  }
  const stored = readJournaledServerJob<StoredLineReadJob>('lines', id);
  return stored ? publicJob(stored as StoredLineReadJob) : null;
}

/** Whose it is: its owner's id, null when none was recorded; undefined: no such job. */
export function lineReadJobOwner(id: string): string | null | undefined {
  const held = jobs.get(id.trim());
  if (held) return held.owner ?? null;
  const stored = readJournaledServerJob<StoredLineReadJob>('lines', id);
  return stored ? (stored.owner ?? null) : undefined;
}

/**
 * The jobs this process holds, counts only (the jobs status, api/jobs): no line, no read; `quiet`
 * ones read ahead for a cut-ready job, which is counted instead.
 */
export function listHeldLineReadJobs(): Array<
  Pick<LineReadJob, 'id' | 'status' | 'done' | 'total' | 'startedAt'> & {
    owner: string | null;
    quiet: boolean;
  }
> {
  return [...jobs.values()].map(job => ({
    id: job.id,
    status: job.status,
    done: job.done,
    total: job.total,
    startedAt: job.startedAt,
    owner: job.owner ?? null,
    quiet: job.quiet === true,
  }));
}

/** After a restart: each job the server was reading carries on from its next line. */
export function resumeLineReadJobs(): number {
  let resumed = 0;
  for (const stored of listInterruptedServerJobs<StoredLineReadJob>('lines')) {
    if (!stored?.id || jobs.has(stored.id) || !Array.isArray(stored.lines)) continue;
    const job: Entry = { ...stored, status: 'running', askedAt: 0 };
    jobs.set(job.id, job);
    record(job);
    run(job);
    resumed += 1;
  }
  return resumed;
}

/** Test hook: forget every job held in memory (as a restart does). */
export function resetLineReadJobsForTest(): void {
  jobs.clear();
  lineQueue.chain = Promise.resolve();
}

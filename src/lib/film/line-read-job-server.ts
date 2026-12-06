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
 */
import { randomUUID } from 'node:crypto';
import { renderNarration } from './narration-server';
import {
  journalServerJob,
  listInterruptedServerJobs,
  readJournaledServerJob,
} from '../sqlite/server-jobs';
import { addServerNotice } from '../sqlite/server-notices';
import { keepServerLines, READ_LINE_KEY_MAX } from '../sqlite/read-lines';
import { narrationInputFrom } from './narration-input';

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
  error?: string;
  startedAt: number;
  updatedAt: number;
};

type StoredLineReadJob = LineReadJob & { lines: LineToRead[]; owner?: string | null };

type Entry = StoredLineReadJob & { askedAt: number };

/** Lines one job takes (a half-hour episode has a few hundred). */
export const LINE_READ_JOB_MAX = 2000;
/** A page that asked within this long is watching: no notice, it says it itself. */
const WATCHED_MS = 15_000;

const jobs = ((
  globalThis as { __castcutLineReadJobs?: Map<string, Entry> }
).__castcutLineReadJobs ??= new Map<string, Entry>());

/** One line at a time across every job. */
let queue: Promise<void> = Promise.resolve();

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
  const { lines: _lines, owner: _owner, askedAt: _askedAt, ...clean } = job as Entry;
  return clean;
}

function record(job: Entry): void {
  // Only the live one: a run this process let go of (a restart, in tests) writes nothing.
  if (jobs.get(job.id) !== job) return;
  const { askedAt: _askedAt, ...stored } = job;
  journalServerJob('lines', stored);
}

async function readOne(job: Entry, line: LineToRead): Promise<void> {
  if (jobs.get(job.id) !== job) return;
  try {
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

function run(job: Entry): void {
  for (const line of job.lines.slice(job.done)) {
    queue = queue.then(() => readOne(job, line));
  }
  queue = queue.then(() => {
    if (jobs.get(job.id) !== job) return;
    job.status = job.failed === job.total && job.total > 0 ? 'error' : 'completed';
    job.updatedAt = Date.now();
    record(job);
    if (Date.now() - job.askedAt < WATCHED_MS) return;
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
}

/** Start reading `lines` for this owner. */
export function startLineReadJob(input: {
  lines: LineToRead[];
  label: string;
  owner: string | null;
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

/** Owned by this owner (a job without one counts as anyone's); undefined: no such job. */
export function lineReadJobOwner(id: string): string | null | undefined {
  const held = jobs.get(id.trim());
  if (held) return held.owner ?? null;
  const stored = readJournaledServerJob<StoredLineReadJob>('lines', id);
  return stored ? (stored.owner ?? null) : undefined;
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
  queue = Promise.resolve();
}

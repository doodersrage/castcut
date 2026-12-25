'use client';
/**
 * Cut's read lines on the server (POST/PUT /api/film/read-lines, sqlite/read-lines.ts). Both are
 * best-effort: a server that can't answer (an older one, no server storage, offline) finds nothing
 * and keeps nothing, and Cut goes on with this browser's cache as before.
 */

import { loadReadLines, pickReadLines, rememberReadLine } from './read-lines';

/** Ask in batches this size (the route takes 5000 a request). */
const ASK_BATCH = 1000;

/** The server's kept values for `keys` ({} when it can't say). */
export async function fetchServerReadLines(
  keys: readonly string[]
): Promise<Record<string, string>> {
  const wanted = [...new Set(keys.filter(Boolean))];
  const found: Record<string, string> = {};
  for (let at = 0; at < wanted.length; at += ASK_BATCH) {
    try {
      const response = await fetch('/api/film/read-lines', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'same-origin',
        body: JSON.stringify({ keys: wanted.slice(at, at + ASK_BATCH) }),
      });
      if (!response.ok) continue;
      const json = (await response.json().catch(() => ({}))) as { lines?: unknown };
      if (!json.lines || typeof json.lines !== 'object') continue;
      for (const [key, value] of Object.entries(json.lines as Record<string, unknown>)) {
        if (typeof value === 'string' && value) found[key] = value;
      }
    } catch {
      // Nothing found: the browser's cache answers.
    }
  }
  return found;
}

/**
 * The server's kept values for `keys`, for a count that must not be read as zero when it couldn't
 * ask (Cut's "no speech" count, #514 review): in batches of up to 5000 (the route's limit), and an
 * error — with the server's status — when a batch can't be read.
 */
export async function fetchServerReadLinesOrThrow(
  keys: readonly string[]
): Promise<Record<string, string>> {
  const wanted = [...new Set(keys.filter(Boolean))];
  const found: Record<string, string> = {};
  for (let at = 0; at < wanted.length; at += 5000) {
    const response = await fetch('/api/film/read-lines', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      credentials: 'same-origin',
      body: JSON.stringify({ keys: wanted.slice(at, at + 5000) }),
    });
    if (!response.ok) throw new ReadLinesCountError(response.status);
    const json = (await response.json()) as { lines?: unknown };
    if (!json.lines || typeof json.lines !== 'object')
      throw new ReadLinesCountError(response.status);
    for (const [key, value] of Object.entries(json.lines as Record<string, unknown>)) {
      if (typeof value === 'string' && value) found[key] = value;
    }
  }
  return found;
}

/** The server answered a count's question with an error (its HTTP status). */
export class ReadLinesCountError extends Error {
  constructor(readonly status: number) {
    super(`The server answered with error ${status}.`);
    this.name = 'ReadLinesCountError';
  }
}

/** Keep `lines` on the server (nothing happens when it can't). */
export async function keepServerReadLines(lines: Record<string, string>): Promise<void> {
  if (!Object.keys(lines).length) return;
  try {
    await fetch('/api/film/read-lines', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      credentials: 'same-origin',
      body: JSON.stringify({ lines }),
    });
  } catch {
    // Kept in this browser still.
  }
}

/**
 * The reads found only in this browser, for the server to keep (stage 1, item 5): a read is
 * uploaded when it is next used, never in bulk (nothing else in the browser's cache is sent).
 */
export function browserOnlyReads(
  found: Record<string, string>,
  server: Record<string, string>
): Record<string, string> {
  return Object.fromEntries(Object.entries(found).filter(([key]) => !server[key]));
}

/**
 * Lines read before (this cut's `cache`, then the server, then this browser): the ones found,
 * also put in `cache`. The same key is the same read everywhere, so a film cut again plays the
 * same lines. One found only in this browser is kept on the server too, as it is used.
 */
export async function readLinesKept(
  cache: Map<string, string>,
  keys: readonly string[]
): Promise<Record<string, string>> {
  const known: Record<string, string> = {};
  const ask: string[] = [];
  for (const key of keys) {
    const kept = cache.get(key);
    if (kept) known[key] = kept;
    else ask.push(key);
  }
  if (!ask.length) return known;
  const server = await fetchServerReadLines(ask);
  const found = pickReadLines(ask, server, loadReadLines());
  void keepServerReadLines(browserOnlyReads(found, server));
  for (const [key, value] of Object.entries(found)) {
    cache.set(key, value);
    known[key] = value;
  }
  return known;
}

/** Keep a line just read: in this cut's `cache`, this browser and on the server. */
export function keepReadLineEverywhere(
  cache: Map<string, string>,
  key: string,
  value: string
): void {
  cache.set(key, value);
  rememberReadLine(key, value);
  void keepServerReadLines({ [key]: value });
}

/** One line for the server to read (line-read-job-server.ts): its key and what the route takes. */
export type LineToReadOnServer = {
  key: string;
  secsKey?: string;
  input: Record<string, unknown> & { line: string };
};

type LineReadJobView = {
  id: string;
  status: 'running' | 'completed' | 'error';
  total: number;
  done: number;
  read: Record<string, string>;
};

const wait = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));

/**
 * Read `lines` on the server (POST /api/film/read-lines/job), one at a time, each kept there as
 * it finishes, so the page can close: the reads as kept (key → value; a length under its
 * secsKey), and in this browser's cache too. Null when the server can't take them (an older
 * one): the page reads them itself, as before. A line the server couldn't read isn't in the
 * answer: the page reads it.
 */
export async function readLinesOnServer(
  lines: readonly LineToReadOnServer[],
  label: string,
  onProgress?: (done: number, total: number) => void,
  pollMs = 1500
): Promise<Record<string, string> | null> {
  if (!lines.length) return {};
  let job: LineReadJobView | undefined;
  try {
    const response = await fetch('/api/film/read-lines/job', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      credentials: 'same-origin',
      body: JSON.stringify({ label, lines }),
    });
    if (!response.ok) return null;
    job = ((await response.json().catch(() => ({}))) as { job?: LineReadJobView }).job;
  } catch {
    return null;
  }
  if (!job?.id) return null;
  let current: LineReadJobView = job;
  let misses = 0;
  while (current.status === 'running') {
    onProgress?.(current.done, current.total);
    await wait(pollMs);
    try {
      const response: Response = await fetch(
        `/api/film/read-lines/job?id=${encodeURIComponent(current.id)}`,
        {
          credentials: 'same-origin',
        }
      );
      if (response.status === 404) break;
      const next: LineReadJobView | undefined = response.ok
        ? ((await response.json().catch(() => ({}))) as { job?: LineReadJobView }).job
        : undefined;
      if (next) {
        current = next;
        misses = 0;
      } else if (++misses > 40) break; // A minute without an answer: the page reads the rest.
    } catch {
      if (++misses > 40) break;
    }
  }
  onProgress?.(current.done, current.total);
  const read = current.read ?? {};
  for (const [key, value] of Object.entries(read)) {
    if (typeof value === 'string' && value) rememberReadLine(key, value);
  }
  return read;
}

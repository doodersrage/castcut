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
 * Lines read before (this cut's `cache`, then the server, then this browser): the ones found,
 * also put in `cache`. The same key is the same read everywhere, so a film cut again plays the
 * same lines.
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
  const found = pickReadLines(ask, await fetchServerReadLines(ask), loadReadLines());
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

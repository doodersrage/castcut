/**
 * Lines read aloud, kept on the server (stage 1, narration lines). Cut remembers each line it
 * read — narration, a still's line, its delivery, a talking clip's speech span — in this browser
 * (film/read-lines.ts, `film-read-lines`). The same keys, with the same values, are kept here too,
 * so a cut on another page or device, or a server job, reuses a line instead of reading it again.
 *
 * Cut asks here first, then its browser cache: nothing in the browser is copied or moved, and a
 * key means the same read in both places, so a film cut again plays the same lines.
 *
 * Rows belong to an owner (the signed-in user; '' without sign-in). A signed-in user also gets
 * the rows no one owns (kept before sign-in, or by a job without one). Newest kept, at most
 * {@link SERVER_READ_LINES_MAX} an owner; a talking clip's speech span is never dropped and not
 * counted (#511: measured again, an old "no speech" could shorten a shot of a cut already made).
 * Without server storage nothing is kept or found.
 */
import { isServerStorageEnabled } from '@/lib/storage/server-storage';
import { getStudioDb } from './studio-db';

/** How many lines an owner keeps, speech spans aside (the browser keeps 4000). */
export const SERVER_READ_LINES_MAX = 20000;
/** The longest key or value kept (a key holds the line's words and how it's said). */
export const READ_LINE_KEY_MAX = 8000;
export const READ_LINE_VALUE_MAX = 8000;

const ownerKey = (owner: string | null | undefined) => owner?.trim() || '';

const usable = (key: unknown, value?: unknown): boolean =>
  typeof key === 'string' &&
  key.length > 0 &&
  key.length <= READ_LINE_KEY_MAX &&
  (value === undefined ||
    (typeof value === 'string' && value.length > 0 && value.length <= READ_LINE_VALUE_MAX));

/** The kept values of `keys` for this owner (theirs first, then no one's); missing keys left out. */
export function readServerLines(
  owner: string | null | undefined,
  keys: readonly string[]
): Record<string, string> {
  const found: Record<string, string> = {};
  try {
    if (!isServerStorageEnabled()) return found;
    const wanted = [...new Set(keys.filter(key => usable(key)))];
    if (!wanted.length) return found;
    const who = ownerKey(owner);
    const owners = who ? [who, ''] : [''];
    const db = getStudioDb();
    for (const from of owners) {
      const missing = wanted.filter(key => !(key in found));
      // SQLite's bound-parameter limit is far above this; batches keep each query small.
      for (let at = 0; at < missing.length; at += 400) {
        const batch = missing.slice(at, at + 400);
        const rows = db
          .prepare(
            `SELECT key, value FROM read_lines WHERE owner = ? AND key IN (${batch
              .map(() => '?')
              .join(', ')})`
          )
          .all(from, ...batch) as { key: string; value: string }[];
        for (const row of rows) found[row.key] = row.value;
      }
    }
  } catch (error) {
    console.warn('Could not read the kept lines:', error);
  }
  return found;
}

/**
 * The values of `keys` kept for this owner at or after `since` (ms): a line another job read while
 * this one waited its turn, so it isn't read twice. Missing keys left out.
 */
export function readServerLinesKeptSince(
  owner: string | null | undefined,
  keys: readonly string[],
  since: number
): Record<string, string> {
  const found: Record<string, string> = {};
  try {
    if (!isServerStorageEnabled()) return found;
    const wanted = [...new Set(keys.filter(key => usable(key)))];
    if (!wanted.length) return found;
    const rows = getStudioDb()
      .prepare(
        `SELECT key, value FROM read_lines WHERE owner = ? AND at >= ? AND key IN (${wanted
          .map(() => '?')
          .join(', ')})`
      )
      .all(ownerKey(owner), since, ...wanted) as { key: string; value: string }[];
    for (const row of rows) found[row.key] = row.value;
  } catch (error) {
    console.warn('Could not read the kept lines:', error);
  }
  return found;
}

/** A talking clip's speech span, as Cut keeps it (film/read-lines.ts): `line-span-v4:<clip url>`. */
export const LINE_SPAN_KEY_PREFIX = 'line-span-v4:';
/** A row that is a speech span; binds {@link LINE_SPAN_KEY_PREFIX}. */
const IS_SPAN = `substr(key, 1, ${LINE_SPAN_KEY_PREFIX.length}) = ?`;

/**
 * How many clips are kept as "no speech" (`line-span-v4:<url>` = `'none'`) for this owner — their
 * own row first, then the row no one owns, exactly as {@link readServerLines} picks — and how many
 * rows the owner holds against {@link SERVER_READ_LINES_MAX} (no spans). Counts only, no addresses: the page
 * learns a clip's value only by asking for an address it already has (POST /api/film/read-lines).
 * `available: false` without server storage. A database error is thrown, never read as zero
 * (speech-recheck count, #514 review).
 */
export function serverNoSpeechCount(owner: string | null | undefined): {
  available: boolean;
  noSpeech: number;
  rows: number;
} {
  if (!isServerStorageEnabled()) return { available: false, noSpeech: 0, rows: 0 };
  const who = ownerKey(owner);
  const owners = who ? [who, ''] : [''];
  const db = getStudioDb();
  const value = new Map<string, string>();
  for (const from of owners) {
    const rows = db
      .prepare(`SELECT key, value FROM read_lines WHERE owner = ? AND ${IS_SPAN}`)
      .all(from, LINE_SPAN_KEY_PREFIX) as { key: string; value: string }[];
    for (const row of rows) if (!value.has(row.key)) value.set(row.key, row.value);
  }
  const noSpeech = [...value.values()].filter(kept => kept === 'none').length;
  const rows = (
    db
      .prepare(`SELECT COUNT(*) AS n FROM read_lines WHERE owner = ? AND NOT ${IS_SPAN}`)
      .get(who, LINE_SPAN_KEY_PREFIX) as { n: number }
  ).n;
  return { available: true, noSpeech, rows };
}

let prunedAt = 0;

/** Keep `lines` (key → value) for this owner as the newest. Returns how many were kept. */
export function keepServerLines(
  owner: string | null | undefined,
  lines: Record<string, string>,
  now = Date.now()
): number {
  try {
    if (!isServerStorageEnabled()) return 0;
    const entries = Object.entries(lines).filter(([key, value]) => usable(key, value));
    if (!entries.length) return 0;
    const who = ownerKey(owner);
    const db = getStudioDb();
    const put = db.prepare(
      `INSERT INTO read_lines (owner, key, value, at) VALUES (?, ?, ?, ?)
       ON CONFLICT(owner, key) DO UPDATE SET value = excluded.value, at = excluded.at`
    );
    db.exec('BEGIN IMMEDIATE');
    try {
      for (const [key, value] of entries) put.run(who, key, value, now);
      db.exec('COMMIT');
    } catch (error) {
      db.exec('ROLLBACK');
      throw error;
    }
    if (now - prunedAt > 10 * 60 * 1000) {
      prunedAt = now;
      pruneServerLines(who);
    }
    return entries.length;
  } catch (error) {
    console.warn('Could not keep the read lines:', error);
    return 0;
  }
}

/** Drop this owner's oldest lines past `max`; speech spans stay, and don't count. */
export function pruneServerLines(
  owner: string | null | undefined,
  max = SERVER_READ_LINES_MAX
): void {
  const who = ownerKey(owner);
  getStudioDb()
    .prepare(
      `DELETE FROM read_lines WHERE owner = ? AND NOT ${IS_SPAN} AND rowid NOT IN (
         SELECT rowid FROM read_lines WHERE owner = ? AND NOT ${IS_SPAN}
         ORDER BY at DESC, rowid DESC LIMIT ?
       )`
    )
    .run(who, LINE_SPAN_KEY_PREFIX, who, LINE_SPAN_KEY_PREFIX, max);
}

/** Test hook: prune on the next write. */
export function resetReadLinesPruneForTest(): void {
  prunedAt = 0;
}

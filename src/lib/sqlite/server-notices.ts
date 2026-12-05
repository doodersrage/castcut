/**
 * What the server says when a long job ends (stage 1, jobs: "done" notices come from the server).
 * A clip job, Make longer, a Cut film kept on its Cast, a render in Cut's queue: each writes one
 * notice when it ends, and every open page reads the new ones (ServerNoticeWatcher) — so an end
 * is said with the page that started it closed, and on coming back.
 *
 * One notice per `key` (the job and how it ended), so writing it again changes nothing. A notice
 * belongs to its `owner` (the signed-in user; '' without sign-in, or when the job has none). Kept
 * two weeks, at most 500. Without server storage nothing is written, as before.
 */
import { isServerStorageEnabled } from '@/lib/storage/server-storage';
import { decodeJson, encodeJson, getStudioDb } from './studio-db';

export type ServerNotice = {
  /** Its place in the log: a page asks for the ones after the last it saw. */
  seq: number;
  /** The job and how it ended ("clip:<id>"): a page that said it already marks it said. */
  key: string;
  at: number;
  title: string;
  body?: string;
  href?: string;
  tone: 'success' | 'danger';
};

export const SERVER_NOTICE_KEEP_MS = 14 * 24 * 60 * 60 * 1000;
const MAX_NOTICES = 500;

/** Say that a job ended. Best-effort: a failed write is logged, never fails the job. */
export function addServerNotice(
  notice: Omit<ServerNotice, 'seq' | 'at'> & { owner?: string | null },
  now = Date.now()
): void {
  try {
    if (!isServerStorageEnabled() || !notice.key.trim()) return;
    const { owner, key, ...said } = notice;
    const db = getStudioDb();
    db.prepare(
      'INSERT OR IGNORE INTO server_notices (key, owner, at, json) VALUES (?, ?, ?, ?)'
    ).run(key.trim(), owner?.trim() || '', now, encodeJson(said));
    db.prepare('DELETE FROM server_notices WHERE at < ?').run(now - SERVER_NOTICE_KEEP_MS);
    db.prepare(
      `DELETE FROM server_notices WHERE seq <= (
         SELECT seq FROM server_notices ORDER BY seq DESC LIMIT 1 OFFSET ?
       )`
    ).run(MAX_NOTICES);
  } catch (error) {
    console.warn('Could not record a notice:', error);
  }
}

/**
 * The notices after `afterSeq` (none asked yet: those since `sinceAt`), oldest first, for this
 * owner — with sign-in, also those no one owns. `seq` is where to ask from next time.
 */
export function readServerNotices(input: {
  owner: string | null;
  afterSeq?: number;
  sinceAt?: number;
  limit?: number;
}): { notices: ServerNotice[]; seq: number } {
  if (!isServerStorageEnabled()) return { notices: [], seq: 0 };
  const db = getStudioDb();
  const owner = input.owner?.trim() || '';
  const owners = owner ? [owner, ''] : [''];
  const where = `owner IN (${owners.map(() => '?').join(', ')})`;
  const latest = db.prepare('SELECT MAX(seq) AS seq FROM server_notices').get() as
    { seq: number | null } | undefined;
  const rows = db
    .prepare(
      input.afterSeq != null
        ? `SELECT seq, key, at, json FROM server_notices WHERE ${where} AND seq > ? ORDER BY seq LIMIT ?`
        : `SELECT seq, key, at, json FROM server_notices WHERE ${where} AND at >= ? ORDER BY seq LIMIT ?`
    )
    .all(
      ...owners,
      input.afterSeq ?? input.sinceAt ?? 0,
      Math.min(100, Math.max(1, input.limit ?? 50))
    ) as Array<{ seq: number; key: string; at: number; json: string }>;
  const notices = rows.flatMap(row => {
    try {
      const said = decodeJson<Omit<ServerNotice, 'seq' | 'key' | 'at'>>(row.json);
      return said?.title ? [{ ...said, seq: row.seq, key: row.key, at: row.at }] : [];
    } catch {
      return [];
    }
  });
  // Where to ask from next: past what was read, or the newest when nothing was.
  const seq = notices.at(-1)?.seq ?? Math.max(input.afterSeq ?? 0, latest?.seq ?? 0);
  return { notices, seq };
}

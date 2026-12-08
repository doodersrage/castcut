import type { ComfyGalleryEntry } from '@/lib/gallery/comfyui-gallery-entry';
import { decodeJson, encodeJson, getStudioDb, withStudioTransaction } from './studio-db';
import {
  galleryEntriesForSync,
  isGalleryEntryHidden,
  type AdultHeldMark,
} from '@/lib/gallery/adult-check';
import { kvScopeForUser } from './kv';
import { adultHeldRecordFor, recordAdultHeldPush, recordAdultHeldSources } from './adult-held';
import { enqueueAdultCheck } from './adult-check-records';
import { adultCheckRefOf } from '@/lib/adult/adult-check-record';

/** Soft cap on gallery rows returned through the blob `/api/storage` API. */
export const MAX_SERVER_GALLERY_READ = 20_000;

function asEntries(data: unknown): ComfyGalleryEntry[] {
  if (!Array.isArray(data)) {
    return [];
  }
  return data.filter((entry): entry is ComfyGalleryEntry => {
    return Boolean(entry && typeof entry === 'object' && typeof entry.id === 'string' && entry.id);
  });
}

function asIds(data: unknown): string[] {
  if (Array.isArray(data)) {
    return data.map(id => (typeof id === 'string' ? id.trim() : '')).filter(Boolean);
  }
  if (data && typeof data === 'object' && Array.isArray((data as { ids?: unknown }).ids)) {
    return (data as { ids: unknown[] }).ids
      .map(id => (typeof id === 'string' ? id.trim() : ''))
      .filter(Boolean);
  }
  return [];
}

export function upsertGalleryEntries(owner: string, data: unknown): void {
  const entries = asEntries(data);
  if (entries.length === 0) {
    return;
  }
  const now = Date.now();
  withStudioTransaction(db => {
    const stmt = db.prepare(
      `INSERT OR REPLACE INTO gallery_entries
        (owner, id, prompt_id, queued_at, completed_at, json, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?)`
    );
    for (const entry of entries) {
      // Held or withheld by the adult-appearance gate (a legacy 'unchecked' mark too): the
      // server keeps none of its text — only a bare stub, so its kept copies are not served
      // (/api/gallery/media/[id]) while it is hidden. Reads never return it.
      if (isGalleryEntryHidden(entry)) {
        const [synced] = galleryEntriesForSync([entry]);
        // Its file's address goes to the server's check queue below, never into the stub row.
        const { adultCheckRef: _ref, ...stub } = synced!;
        stmt.run(
          owner,
          entry.id,
          entry.promptId ?? null,
          entry.queuedAt ?? null,
          entry.completedAt ?? null,
          encodeJson(stub),
          now
        );
        continue;
      }
      stmt.run(
        owner,
        entry.id,
        entry.promptId ?? null,
        entry.queuedAt ?? null,
        entry.completedAt ?? null,
        encodeJson(entry),
        now
      );
    }
  });
  // What may not leave the app (pending, withheld, unchecked, or made from such a take): the
  // routes that send media out refuse it (adult-held.ts). Before the push is applied: which of
  // the pushed entries were held, so one a page now calls passed is checked by the server.
  const heldBefore = new Set(
    entries.filter(entry => adultHeldRecordFor(owner, entry.id)).map(entry => entry.id)
  );
  recordAdultHeldPush(owner, entries);
  queueHeldForServerCheck(owner, entries, heldBefore);
}

/**
 * The server's check is the only way off the held list (2026-12-08): every pushed entry the
 * register holds — or held before this push, now reported passed by its page — is queued by its
 * file's address for the server's own check (adult/adult-check-worker-server.ts). The page's
 * own pass, withhold or "couldn't check" (its LLM off) changes nothing here. A take held only
 * for the picture check needs only that; any other hold needs the age check too.
 */
function queueHeldForServerCheck(
  owner: string,
  entries: readonly ComfyGalleryEntry[],
  heldBefore: ReadonlySet<string>
): void {
  for (const entry of entries) {
    const hidden = isGalleryEntryHidden(entry);
    if (!hidden && !heldBefore.has(entry.id)) continue;
    // A withheld take (not "couldn't check") is decided: nothing to queue.
    const check = entry.adultCheck;
    if (check?.state === 'withheld' && check.cause !== 'unchecked') continue;
    const ref =
      (typeof entry.adultCheckRef === 'string' ? entry.adultCheckRef : null) ??
      adultCheckRefOf(entry);
    if (!ref) continue;
    // Made from a reference still being checked: held while it is (a link), and its own
    // picture check — its hold is the reference's, not a reason for the age check of its own.
    const sourceKeys = hidden && Array.isArray(entry.adultSourceKeys) ? entry.adultSourceKeys : [];
    if (sourceKeys.length) {
      try {
        recordAdultHeldSources(owner, entry, sourceKeys);
      } catch {
        // No store: its own hold still stands.
      }
    }
    const classifyOnly =
      check?.state === 'pending' &&
      ((check.classify === true && !check.sweep) ||
        (check.inherited === true && sourceKeys.length > 0));
    try {
      enqueueAdultCheck({
        owner: kvScopeForUser(owner.trim() === '_global' ? '' : owner),
        ref,
        // Reported passed by its page: checked for what it was held for (the age check when
        // the server never queued it).
        ...(hidden ? { need: classifyOnly ? ('classify' as const) : ('age' as const) } : {}),
        entryId: entry.id,
        promptId: entry.promptId,
        reason: check?.reason ?? null,
      });
    } catch {
      // No queue table (an older database being opened read-only): held, checked later.
    }
  }
}

export function readGalleryEntries(owner: string): ComfyGalleryEntry[] {
  const rows = getStudioDb()
    .prepare(
      `SELECT json FROM gallery_entries
       WHERE owner = ?
       ORDER BY COALESCE(completed_at, queued_at, 0) DESC
       LIMIT ?`
    )
    .all(owner, MAX_SERVER_GALLERY_READ) as Array<{ json?: string }>;
  const entries: ComfyGalleryEntry[] = [];
  for (const row of rows) {
    if (typeof row.json !== 'string') {
      continue;
    }
    try {
      const parsed = decodeJson<ComfyGalleryEntry>(row.json);
      if (parsed?.id && !isGalleryEntryHidden(parsed)) {
        entries.push(parsed);
      }
    } catch {
      // Skip corrupt rows.
    }
  }
  return entries;
}

/**
 * The entry is held or withheld by the adult check (or a legacy 'unchecked' mark), in this
 * owner's rows or the shared ones: its kept copies must not be served.
 */
/** One entry by id (null: none, or held — held rows are text-free stubs and never read back). */
export function readGalleryEntryById(owner: string, id: string): ComfyGalleryEntry | null {
  const row = getStudioDb()
    .prepare('SELECT json FROM gallery_entries WHERE owner = ? AND id = ?')
    .get(owner, id) as { json?: string } | undefined;
  if (typeof row?.json !== 'string') return null;
  try {
    const parsed = decodeJson<ComfyGalleryEntry>(row.json);
    return parsed?.id && !isGalleryEntryHidden(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

export function isGalleryEntryIdHidden(owner: string, id: string): boolean {
  const rows = getStudioDb()
    .prepare(`SELECT json FROM gallery_entries WHERE id = ? AND owner IN (?, '')`)
    .all(id, owner) as Array<{ json?: string }>;
  return rows.some(row => {
    if (typeof row.json !== 'string') return false;
    try {
      return isGalleryEntryHidden(decodeJson<ComfyGalleryEntry>(row.json));
    } catch {
      return false;
    }
  });
}

/**
 * The adult marks on this entry's rows (this owner's and the shared ones) that keep it hidden,
 * with whose row it is — for the file readers' per-user decision (adultServeVerdict).
 */
export function galleryEntryIdAdultMarks(owner: string, id: string): AdultHeldMark[] {
  const rows = getStudioDb()
    .prepare(`SELECT owner, json FROM gallery_entries WHERE id = ? AND owner IN (?, '')`)
    .all(id, owner) as Array<{ owner: string; json?: string }>;
  const marks: AdultHeldMark[] = [];
  for (const row of rows) {
    if (typeof row.json !== 'string') continue;
    try {
      const entry = decodeJson<ComfyGalleryEntry>(row.json);
      if (!isGalleryEntryHidden(entry) || !entry.adultCheck) continue;
      marks.push({ id, state: entry.adultCheck.state, owner: kvScopeForUser(row.owner) });
    } catch {
      // unreadable row: nothing known
    }
  }
  return marks;
}

/**
 * Hold a picture on the server before its kept copy is written (an upload that needs the adult
 * check — adult-check-needed.ts): a text-free stub marked pending, so /api/gallery/media/[id]
 * refuses its copies until the browser's re-check passes it. Never replaces a row already there.
 */
export function holdGalleryEntryOnServer(owner: string, id: string, now = Date.now()): void {
  const exists = getStudioDb()
    .prepare('SELECT 1 FROM gallery_entries WHERE owner = ? AND id = ?')
    .get(owner, id);
  if (exists) return;
  upsertGalleryEntries(owner, [
    {
      id,
      promptId: '',
      prompt: '',
      comfyUrl: '',
      status: 'completed',
      queuedAt: now,
      images: [],
      adultCheck: { state: 'pending', sweep: true, reason: 'held for the adult check', at: now },
    },
  ]);
}

export function countGalleryEntries(owner: string): number {
  const row = getStudioDb()
    .prepare('SELECT COUNT(*) AS count FROM gallery_entries WHERE owner = ?')
    .get(owner) as { count?: number | bigint } | undefined;
  return Number(row?.count ?? 0);
}

export function removeGalleryEntriesByPromptIds(owner: string, promptIds: string[]): number {
  const ids = [...new Set(promptIds.map(id => id.trim()).filter(Boolean))];
  if (ids.length === 0) {
    return 0;
  }
  return withStudioTransaction(db => {
    const stmt = db.prepare('DELETE FROM gallery_entries WHERE owner = ? AND prompt_id = ?');
    let removed = 0;
    for (const promptId of ids) {
      const result = stmt.run(owner, promptId);
      removed += Number(result.changes);
    }
    return removed;
  });
}

export function readGalleryDeletedIds(owner: string): string[] {
  const rows = getStudioDb()
    .prepare('SELECT id FROM gallery_deleted_ids WHERE owner = ? ORDER BY deleted_at ASC')
    .all(owner) as Array<{ id?: string }>;
  return rows.map(row => row.id).filter((id): id is string => Boolean(id));
}

export function writeGalleryDeletedIds(owner: string, data: unknown): void {
  const ids = [...new Set(asIds(data))];
  const now = Date.now();
  withStudioTransaction(db => {
    db.prepare('DELETE FROM gallery_deleted_ids WHERE owner = ?').run(owner);
    const insert = db.prepare(
      'INSERT INTO gallery_deleted_ids (owner, id, deleted_at) VALUES (?, ?, ?)'
    );
    const remove = db.prepare('DELETE FROM gallery_entries WHERE owner = ? AND id = ?');
    for (const id of ids) {
      insert.run(owner, id, now);
      remove.run(owner, id);
    }
  });
}

import type { ComfyGalleryEntry } from '@/lib/gallery/comfyui-gallery-entry';
import { decodeJson, encodeJson, getStudioDb, withStudioTransaction } from './studio-db';
import {
  galleryEntriesForSync,
  isGalleryEntryHidden,
  type AdultHeldMark,
} from '@/lib/gallery/adult-check';
import { kvScopeForUser } from './kv';
import { noteGalleryRowsChanged, recordAdultHeldPush } from './adult-held';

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

export type GalleryUpsertResult = {
  /** Pushed rows refused because this owner's tombstones (gallery_deleted_ids) hold their id. */
  refusedDeleted: number;
};

export type GalleryUpsertOptions = {
  /**
   * Write rows even when their id is tombstoned. Only the adult-check hold
   * (holdGalleryEntryOnServer) uses it: its text-free pending stub is never read back, and it
   * must be there before the kept copy is written.
   */
  allowDeleted?: boolean;
};

/**
 * Writes pushed Gallery rows for one owner. A row whose id is in that owner's tombstones
 * (gallery_deleted_ids) is refused: a device that still holds an entry the server deleted must
 * not bring it back. Trash restore makes a new id (gallery/trash.ts), so it is never refused.
 */
export function upsertGalleryEntries(
  owner: string,
  data: unknown,
  options: GalleryUpsertOptions = {}
): GalleryUpsertResult {
  const entries = asEntries(data);
  if (entries.length === 0) {
    return { refusedDeleted: 0 };
  }
  const now = Date.now();
  const refusedIds = new Set<string>();
  withStudioTransaction(db => {
    const tombstoned = db.prepare('SELECT 1 FROM gallery_deleted_ids WHERE owner = ? AND id = ?');
    const stmt = db.prepare(
      `INSERT OR REPLACE INTO gallery_entries
        (owner, id, prompt_id, queued_at, completed_at, json, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?)`
    );
    for (const entry of entries) {
      if (!options.allowDeleted && tombstoned.get(owner, entry.id)) {
        refusedIds.add(entry.id);
        continue;
      }
      // Held or withheld by the adult-appearance gate (a legacy 'unchecked' mark too): the
      // server keeps none of its text — only a bare stub, so its kept copies are not served
      // (/api/gallery/media/[id]) while it is hidden. Reads never return it.
      if (isGalleryEntryHidden(entry)) {
        const [stub] = galleryEntriesForSync([entry]);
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
  // routes that send media out refuse it (adult-held.ts).
  recordAdultHeldPush(owner, entries);
  noteGalleryRowsChanged();
  if (refusedIds.size > 0) {
    console.warn(
      `[gallery] refused ${refusedIds.size} pushed ${
        refusedIds.size === 1 ? 'entry' : 'entries'
      } the server has deleted (${owner ? 'a user' : 'shared'} Gallery)`
    );
  }
  return { refusedDeleted: refusedIds.size };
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

/**
 * The entry a kept copy is of, for its check before it leaves: the owner's row, else the shared
 * one. Null: no row of that id. 'unreadable': a row that won't decode, or a held one (a text-free
 * stub) — what it is can't be told from it.
 */
export function readGalleryEntryForCheck(
  owner: string,
  id: string
): ComfyGalleryEntry | 'unreadable' | null {
  for (const of of owner ? [owner, ''] : ['']) {
    const row = getStudioDb()
      .prepare('SELECT 1 FROM gallery_entries WHERE owner = ? AND id = ?')
      .get(of, id);
    if (row) return readGalleryEntryById(of, id) ?? 'unreadable';
  }
  return null;
}

/** The ids of every entry an owner's kept copies can be of: their rows, and the shared ones. */
export function galleryEntryIdsFor(owner: string): Set<string> {
  const rows = getStudioDb()
    .prepare(`SELECT id FROM gallery_entries WHERE owner IN (?, '')`)
    .all(owner) as Array<{ id: string }>;
  return new Set(rows.map(row => row.id));
}

/** A still's words from the Gallery, or why there are none (readGalleryPromptByPromptId). */
export type GalleryPromptRead =
  | { prompt: string }
  /** No entry for it here (not pushed from the page yet), or one without words. */
  | { why: 'missing' }
  /** An entry for it is held or withheld by the adult check: a text-free stub. */
  | { why: 'held' }
  /** A row for it can't be read (its JSON doesn't decode, or has no id): none is read past it. */
  | { why: 'unreadable' };

/**
 * The words a ComfyUI job's still was queued with, as the page's Gallery finds them
 * (`loadComfyGallery().find(entry => entry.promptId === id)` over the owner's rows merged with
 * the shared ones: namespace-storage.ts mergeOwnedAndGlobalGallery): the rows of this owner and
 * the shared owner ('') with that prompt id, by id with the owner's row winning, newest first.
 * Fails closed: when any of those rows is held or withheld, or can't be read, none is read.
 * Read-only.
 */
export function readGalleryPromptByPromptId(owner: string, promptId: string): GalleryPromptRead {
  const rows = getStudioDb()
    .prepare(`SELECT owner, id, json FROM gallery_entries WHERE prompt_id = ? AND owner IN (?, '')`)
    .all(promptId, owner) as Array<{ owner?: string; id?: string; json?: string }>;
  const byId = new Map<string, ComfyGalleryEntry>();
  // The shared rows first, so the owner's row of the same id replaces them.
  for (const row of [...rows].sort((a, b) => (a.owner ? 1 : 0) - (b.owner ? 1 : 0))) {
    // A row that can't be read might be the held one: never read past it.
    if (typeof row.json !== 'string') return { why: 'unreadable' };
    let parsed: ComfyGalleryEntry | null;
    try {
      parsed = decodeJson<ComfyGalleryEntry>(row.json);
    } catch {
      return { why: 'unreadable' };
    }
    if (!parsed?.id) return { why: 'unreadable' };
    if (isGalleryEntryHidden(parsed)) return { why: 'held' };
    byId.set(parsed.id, parsed);
  }
  const newest = [...byId.values()].sort(
    (a, b) => (b.completedAt ?? b.queuedAt ?? 0) - (a.completedAt ?? a.queuedAt ?? 0)
  )[0];
  const prompt = newest?.prompt?.trim();
  return prompt ? { prompt: newest!.prompt } : { why: 'missing' };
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
  upsertGalleryEntries(
    owner,
    [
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
    ],
    { allowDeleted: true }
  );
}

/** Is there a row for this entry id (any, held ones too)? Its prompt id when there is. */
export function galleryEntryRowById(owner: string, id: string): { promptId: string } | null {
  const row = getStudioDb()
    .prepare('SELECT prompt_id FROM gallery_entries WHERE owner = ? AND id = ?')
    .get(owner, id) as { prompt_id?: string | null } | undefined;
  return row ? { promptId: row.prompt_id?.trim() ?? '' } : null;
}

/** A row with this prompt id (any, held ones too): its entry id and prompt id. */
export function galleryEntryRowByPromptId(
  owner: string,
  promptId: string
): { id: string; promptId: string } | null {
  const id = promptId.trim();
  if (!id) return null;
  const row = getStudioDb()
    .prepare('SELECT id FROM gallery_entries WHERE owner = ? AND prompt_id = ? LIMIT 1')
    .get(owner, id) as { id?: string } | undefined;
  return row?.id ? { id: row.id, promptId: id } : null;
}

/**
 * Take back a hold stub (holdGalleryEntryOnServer) whose copy was never written: only a bare
 * stub — no prompt id — is removed, never an entry the browser has sent.
 */
export function dropGalleryHoldStub(owner: string, id: string): void {
  getStudioDb()
    .prepare(
      "DELETE FROM gallery_entries WHERE owner = ? AND id = ? AND (prompt_id IS NULL OR prompt_id = '')"
    )
    .run(owner, id);
  noteGalleryRowsChanged();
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
  const result = withStudioTransaction(db => {
    const stmt = db.prepare('DELETE FROM gallery_entries WHERE owner = ? AND prompt_id = ?');
    let removed = 0;
    for (const promptId of ids) {
      const result = stmt.run(owner, promptId);
      removed += Number(result.changes);
    }
    return removed;
  });
  noteGalleryRowsChanged();
  return result;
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
  noteGalleryRowsChanged();
}

import { createHash } from 'node:crypto';
import type { ComfyGalleryEntry } from '@/lib/gallery/comfyui-gallery-entry';
import { decodeJson, encodeJson, getStudioDb, withStudioTransaction } from './studio-db';
import {
  adultEntryHoldId,
  isGalleryEntryHidden,
  isServerRecordName,
  isStricterAdultCheck,
  pushedOverStoredRow,
  type AdultHeldMark,
  hiddenOverStoredRow,
} from '@/lib/gallery/adult-check';
import { kvScopeForUser } from './kv';
import {
  isAdultRegisterUnreadable,
  markFilesListedLate,
  readGalleryRowsStateAhead,
  noteGalleryRowsChanged,
  noteHoldsOwed,
  oweInMemory,
  readAdultHeldRegister,
  settleBeforeDelete,
  withAdultHeldPush,
  type RowFilesBefore,
} from './adult-held';
import { addServerNotice } from './server-notices';
import { entryConfirmed, entryConfirmedWith } from '@/lib/adult/server-verdict-server';
import { needsOfGoing } from '@/lib/adult/take-file-needs-server';
import { ensureComfyOwnerBackfill } from './comfy-file-owners';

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
  /** Pushed rows refused because the take is withheld here and the push says otherwise. */
  refusedHeld: number;
};

export type GalleryUpsertOptions = {
  /**
   * Write rows even when their id is tombstoned. Only the adult-check hold
   * (holdGalleryEntryOnServer) uses it: its pending stub is never read back, and it
   * must be there before the kept copy is written.
   */
  allowDeleted?: boolean;
};

/** A stored row as it is, a held one's stub too (null: none, or one that won't decode). */
function storedRow(row: unknown): ComfyGalleryEntry | null {
  const json = (row as { json?: unknown } | undefined)?.json;
  if (typeof json !== 'string') return null;
  try {
    return decodeJson<ComfyGalleryEntry>(json);
  } catch {
    return null;
  }
}

/** Writes Gallery rows; 'IGNORE' leaves a row that is there as it is. */
function rowWriter(owner: string, now: number, existing: 'REPLACE' | 'IGNORE') {
  const stmt = getStudioDb().prepare(
    `INSERT OR ${existing} INTO gallery_entries
      (owner, id, prompt_id, queued_at, completed_at, json, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?)`
  );
  /** Was it written? */
  return (entry: ComfyGalleryEntry, stored: ComfyGalleryEntry | null = null): boolean => {
    // Held or withheld by the adult-appearance gate (a legacy 'unchecked' mark too): nothing of
    // it is taken but a bare stub, and its kept copies are not served (/api/gallery/media/[id])
    // while it is hidden. What `stored`, the row here, says of it stays. Reads never return it.
    const kept = isGalleryEntryHidden(entry) ? hiddenOverStoredRow(entry, stored) : entry;
    const { changes } = stmt.run(
      owner,
      entry.id,
      entry.promptId ?? null,
      entry.queuedAt ?? null,
      entry.completedAt ?? null,
      encodeJson(kept),
      now
    );
    return Number(changes) > 0;
  };
}

/**
 * The save was undone: what the server doesn't have yet is stored as it was sent, so no take goes
 * missing. A row already there keeps all it has, except that a stricter mark replaces its own; a
 * deleted id or one of the server's own names is refused as ever. Each row stored or marked is
 * noted, and its hold is recorded next (adult-held.ts settleHoldsOwed). False: these could not be
 * stored, or not be noted, either.
 */
function storeNewRowsOnly(
  owner: string,
  entries: readonly ComfyGalleryEntry[],
  now: number,
  /** Tried again: the first failure was said. */
  again = false
): boolean {
  readGalleryRowsStateAhead();
  try {
    withStudioTransaction(db => {
      const tombstoned = db.prepare('SELECT 1 FROM gallery_deleted_ids WHERE owner = ? AND id = ?');
      markListedLate(owner, entries);
      const store = rowWriter(owner, now, 'IGNORE');
      const stored: string[] = [];
      const known = db.prepare('SELECT json FROM gallery_entries WHERE owner = ? AND id = ?');
      const mark = db.prepare(
        'UPDATE gallery_entries SET json = ?, updated_at = ? WHERE owner = ? AND id = ?'
      );
      /** The row is there: its mark alone, and only for a stricter one. Is there one to record? */
      const markStricter = (entry: ComfyGalleryEntry): boolean => {
        if (!isGalleryEntryHidden(entry)) return false;
        const row = storedRow(known.get(owner, entry.id));
        // One that can't be read is held by its own name (settleHoldsOwed).
        if (!row) return true;
        const { adultCheck } = entry;
        const stricter = isStricterAdultCheck(adultCheck, row.adultCheck);
        if (stricter) mark.run(encodeJson({ ...row, adultCheck }), now, owner, entry.id);
        return stricter;
      };
      for (const entry of entries) {
        if (isServerRecordName(entry.id) || tombstoned.get(owner, entry.id)) continue;
        if (store(entry) || markStricter(entry)) stored.push(entry.id);
      }
      noteHoldsOwed(owner, stored);
    });
    noteGalleryRowsChanged();
    return true;
  } catch (error) {
    if (!again) console.error('[gallery] new entries could not be stored:', error);
    return false;
  }
}

/**
 * Older files these rows are the first to list get their own check (markFilesListedLate), marked in
 * the same write, before any row is stored. A held row lists nothing. Throws when a mark can't be
 * written: the rows are then not saved.
 */
function markListedLate(
  owner: string,
  entries: readonly ComfyGalleryEntry[],
  allowDeleted = false
): void {
  const tombstoned = getStudioDb().prepare(
    'SELECT 1 FROM gallery_deleted_ids WHERE owner = ? AND id = ?'
  );
  markFilesListedLate(
    entries.filter(
      entry => !isGalleryEntryHidden(entry) && (allowDeleted || !tombstoned.get(owner, entry.id))
    ),
    owner
  );
}

/** Said once for the same entries: they stay in the browser that sent them. */
function noticeRefusedNames(owner: string, ids: readonly string[]): void {
  const one = ids.length === 1;
  const key = createHash('sha256')
    .update([...ids].sort().join('\n'))
    .digest('hex')
    .slice(0, 16);
  addServerNotice({
    key: `gallery-entry-names:${owner}:${key}`,
    owner,
    title: `${ids.length} Gallery picture${one ? '' : 's'} not saved on the server`,
    body:
      `${one ? 'Its id is a name' : 'Their ids are names'} the app keeps for its own records; ` +
      `an edited backup can have one. ${one ? 'It stays' : 'They stay'} in this browser. ` +
      `To save ${one ? 'it' : 'them'}, download and upload ${one ? 'it' : 'them'} again.`,
    href: '/gallery',
    tone: 'danger',
  });
}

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
    return { refusedDeleted: 0, refusedHeld: 0 };
  }
  const now = Date.now();
  const refusedIds = new Set<string>();
  const refusedNames: string[] = [];
  // Refused, and passed only by the page: held until the server's own check, as a saved row is.
  const askedAbout: ComfyGalleryEntry[] = [];
  // What the holds are recorded from: the rows as written, and the server's own row of a refused
  // take.
  const recorded: ComfyGalleryEntry[] = [];
  let refusedHeld = 0;
  // What the rows named until now: the hold of a take may be about one of those files.
  const filesBefore = new Map<string, ComfyGalleryEntry['images']>();
  // What the saved data named before these rows, read first: never part of this save.
  ensureComfyOwnerBackfill();
  const write = (
    record: (pushed: readonly ComfyGalleryEntry[], before?: RowFilesBefore) => void
  ): void => {
    const db = getStudioDb();
    markListedLate(owner, entries, options.allowDeleted);
    // Read in the same write as the rows: no other hold comes between.
    const holds = readAdultHeldRegister(owner).entries;
    const known = db.prepare('SELECT json FROM gallery_entries WHERE owner = ? AND id = ?');
    const tombstoned = db.prepare('SELECT 1 FROM gallery_deleted_ids WHERE owner = ? AND id = ?');
    const store = rowWriter(owner, now, 'REPLACE');
    for (const pushed of entries) {
      if (!options.allowDeleted && tombstoned.get(owner, pushed.id)) {
        refusedIds.add(pushed.id);
        const kept = pushedOverStoredRow(pushed, null, holds[adultEntryHoldId(pushed.id)]?.s);
        if (kept) recorded.push(kept);
        continue;
      }
      // Read before it is replaced: a take withheld for good stays so whatever a page's older copy
      // says (pushedOverStoredRow). Only that take is refused; the rest of the push is saved.
      const row = known.get(owner, pushed.id);
      const stored = storedRow(row);
      if (stored?.images?.length) filesBefore.set(pushed.id, stored.images);
      const hold = holds[adultEntryHoldId(pushed.id)];
      const entry = pushedOverStoredRow(pushed, stored, hold?.s);
      if (!entry) {
        refusedHeld += 1;
        if (stored && !hold) recorded.push(stored);
        continue;
      }
      // An id that reads as one of the server's own records gets no new row; what holds the
      // picture is recorded all the same.
      if (!row && isServerRecordName(entry.id)) {
        refusedNames.push(entry.id);
        const mark = entry.adultCheck;
        const waits =
          mark?.state === 'passed' && !mark.inherited && !entryConfirmed(owner, entry.id);
        recorded.push(waits ? { ...entry, adultCheck: { ...mark, state: 'pending' } } : entry);
        if (waits) askedAbout.push(entry);
        continue;
      }
      recorded.push(entry);
      store(entry, stored);
    }
    // What may not leave the app (pending, withheld, unchecked, or made from such a take): the
    // routes that send media out refuse it (adult-held.ts).
    record(recorded, filesBefore);
    record(askedAbout);
  };
  readGalleryRowsStateAhead();
  try {
    withAdultHeldPush(owner, write);
  } catch (error) {
    // Not for an upload's stub: that upload is refused, and sent again whole.
    if (isAdultRegisterUnreadable(error) && !options.allowDeleted) {
      error.galleryRowsLost = !storeNewRowsOnly(owner, entries, now);
      // Nothing can be written: what this save holds is kept in memory until it can.
      const held = entries.filter(isGalleryEntryHidden);
      if (error.galleryRowsLost && held.length > 0) {
        oweInMemory(owner, held, owed => storeNewRowsOnly(owner, owed, now, true));
      }
    }
    throw error;
  }
  noteGalleryRowsChanged();
  if (refusedNames.length > 0) noticeRefusedNames(owner, refusedNames);
  if (refusedIds.size > 0) {
    console.warn(
      `[gallery] refused ${refusedIds.size} pushed ${
        refusedIds.size === 1 ? 'entry' : 'entries'
      } the server has deleted (${owner ? 'a user' : 'shared'} Gallery)`
    );
  }
  if (refusedHeld > 0) {
    console.warn(
      `[gallery] refused ${refusedHeld} pushed ${
        refusedHeld === 1 ? 'entry' : 'entries'
      }: an older copy of what is withheld here (${owner ? 'a user' : 'shared'} Gallery)`
    );
  }
  return { refusedDeleted: refusedIds.size, refusedHeld };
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
/** One entry by id (null: none, or held — held rows are never read back). */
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
 * one. Null: no row of that id. 'unreadable': a row that won't decode, or a held one (never
 * read back) — what it is can't be told from it.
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

/** Has an account other than this one (and the shared one) a row of this entry? */
export function galleryEntryIsAnothers(owner: string, id: string): boolean {
  return Boolean(
    getStudioDb()
      .prepare("SELECT 1 FROM gallery_entries WHERE id = ? AND owner NOT IN (?, '') LIMIT 1")
      .get(id, owner)
  );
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
  /** An entry for it is held or withheld by the adult check: never read back. */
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

/**
 * Did a check pass this job's take itself: its row here says so, and no other row of it says no. A
 * pass taken over from the picture it was made from (`inherited`) says nothing of this one.
 */
export function galleryTakePassed(owner: string, promptId: string): boolean {
  const marks = getStudioDb()
    .prepare(`SELECT json FROM gallery_entries WHERE prompt_id = ? AND owner IN (?, '')`)
    .all(promptId, owner)
    .map(row => decodeJson<ComfyGalleryEntry>((row as { json: string }).json)?.adultCheck);
  return marks.length > 0 && marks.every(mark => mark?.state === 'passed' && !mark.inherited);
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
 * check — adult-check-needed.ts): a bare stub marked pending, so /api/gallery/media/[id]
 * refuses its copies until the browser's re-check passes it. Never replaces a row already there:
 * one that is there gets the hold alone.
 */
export function holdGalleryEntryOnServer(
  owner: string,
  id: string,
  now = Date.now(),
  /** The hash of the bytes to be kept: ones the server has let go for this entry get no new hold. */
  sha256?: string
): void {
  const row = getStudioDb()
    .prepare('SELECT json FROM gallery_entries WHERE owner = ? AND id = ?')
    .get(owner, id);
  const adultCheck = {
    state: 'pending' as const,
    sweep: true as const,
    reason: 'held for the adult check',
    at: now,
    // These very bytes are what it is held for: it names no file and no job yet.
    ...(sha256 ? { sha256 } : {}),
  };
  if (row) {
    withAdultHeldPush(owner, record => {
      if (readAdultHeldRegister(owner).entries[adultEntryHoldId(id)]) return;
      if (sha256 && entryConfirmedWith(owner, id, sha256)) return;
      record([{ ...storedRow(row), id, adultCheck }]);
    });
    return;
  }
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
        adultCheck,
      },
    ],
    { allowDeleted: true }
  );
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
  let ask = () => {};
  const named = getStudioDb().prepare(
    'SELECT id FROM gallery_entries WHERE owner = ? AND prompt_id = ?'
  );
  const takes = ids.flatMap(promptId =>
    (named.all(owner, promptId) as { id: string }[]).map(row => row.id)
  );
  const keepNeeds = needsOfGoing(owner, takes);
  const result = withStudioTransaction(db => {
    ask = settleBeforeDelete(owner, takes);
    keepNeeds();
    const stmt = db.prepare('DELETE FROM gallery_entries WHERE owner = ? AND prompt_id = ?');
    let removed = 0;
    for (const promptId of ids) {
      const result = stmt.run(owner, promptId);
      removed += Number(result.changes);
    }
    return removed;
  });
  noteGalleryRowsChanged();
  ask();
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
  let ask = () => {};
  const there = getStudioDb().prepare('SELECT 1 FROM gallery_entries WHERE owner = ? AND id = ?');
  const keepNeeds = needsOfGoing(
    owner,
    ids.filter(id => there.get(owner, id) !== undefined)
  );
  withStudioTransaction(db => {
    ask = settleBeforeDelete(owner, ids);
    keepNeeds();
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
  ask();
}

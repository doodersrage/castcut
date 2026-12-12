/**
 * The way back for the server-clip back-fill, on the store itself (scripts/clip-backfill-undo.mts
 * runs it; docs/clip-backfill.md): for each owner's record (kv `server-clip-backfill`), the Gallery
 * entries it filed are removed (tombstoned, as a Gallery delete is), and on the server's adult
 * list (kv `adult-held-register`, `adult-derived-links`) exactly what filing them added: their own
 * records, the links the record lists, the films held only by them (clipBackfillAdultUndo). A clip
 * read since it was filed with a result of its own is left as it is, its result and links with it. A dry run by
 * default: nothing is written. The record stays (marked undone): the clips are never filed again.
 */
import type { DatabaseSync } from 'node:sqlite';
import { normalizeAdultDerivedLinks, normalizeAdultHeldRegister } from '../gallery/adult-check';
import {
  CLIP_BACKFILL_KV_KEY,
  clipBackfillAdultUndo,
  clipBackfillUndoPlan,
  normalizeClipBackfillRecord,
  type ClipBackfillAdultUndoCounts,
  type ClipBackfillUndoRow,
} from './clip-backfill';

/** As sqlite/adult-held.ts stores them. */
const ADULT_HELD_KEY = 'adult-held-register';
const ADULT_LINKS_KEY = 'adult-derived-links';

export type ClipBackfillUndoReport = {
  scope: string;
  filed: number;
  remove: string[];
  /** Entries already gone: their records on the adult list are left (a later read may own them). */
  missing: number;
  /** Clips read since they were filed, with a result of their own: left, with it. */
  kept: number;
  adult: ClipBackfillAdultUndoCounts;
  /** The record can't be read: nothing done for this owner. */
  unreadable?: boolean;
};

function parse(json: string | undefined): unknown {
  if (json === undefined) return undefined;
  return JSON.parse(json) as unknown;
}

/** The value as stored when its shape is the expected one; else as normalized (empty when none). */
function stored<T>(raw: unknown, field: string, normalize: (raw: unknown) => T): T {
  const inner = (raw as Record<string, unknown> | null | undefined)?.[field];
  return inner && typeof inner === 'object' && !Array.isArray(inner)
    ? ({ v: 1, [field]: inner } as T)
    : normalize(raw);
}

export function undoClipBackfill(
  db: DatabaseSync,
  options: { apply: boolean; owner?: string; now?: number }
): ClipBackfillUndoReport[] {
  const now = options.now ?? Date.now();
  const records = db
    .prepare('SELECT scope, json FROM kv WHERE key = ?')
    .all(CLIP_BACKFILL_KV_KEY) as Array<{ scope: string; json: string }>;
  const reports: ClipBackfillUndoReport[] = [];
  const readKv = (scope: string, key: string) =>
    (
      db.prepare('SELECT json FROM kv WHERE scope = ? AND key = ?').get(scope, key) as
        { json: string } | undefined
    )?.json;
  for (const row of records) {
    // kv scope "user:<id>" ↔ Gallery owner "<id>"; "global" (sign-in off) ↔ "".
    const owner = row.scope.startsWith('user:') ? row.scope.slice('user:'.length) : '';
    if (options.owner !== undefined && owner !== options.owner) continue;
    let raw: unknown;
    try {
      raw = JSON.parse(row.json);
    } catch {
      reports.push({
        scope: row.scope,
        filed: 0,
        remove: [],
        missing: 0,
        kept: 0,
        adult: clipBackfillAdultUndo({
          record: normalizeClipBackfillRecord({}),
          removed: [],
          gallery: [],
          register: { v: 1, entries: {} },
          links: { v: 1, links: {} },
        }).counts,
        unreadable: true,
      });
      continue;
    }
    const record = normalizeClipBackfillRecord(raw);
    const gallery = (
      db
        .prepare('SELECT id, prompt_id, json FROM gallery_entries WHERE owner = ?')
        .all(owner) as Array<{
        id: string;
        prompt_id: string | null;
        json: string;
      }>
    ).map(entry => {
      let stored: Record<string, unknown> = {};
      try {
        stored = JSON.parse(entry.json) as Record<string, unknown>;
      } catch {
        stored = {};
      }
      return { ...stored, id: entry.id, promptId: entry.prompt_id } as ClipBackfillUndoRow & {
        filedFromRun?: unknown;
      };
    });
    const plan = clipBackfillUndoPlan(record, gallery);
    const removing = new Set(plan.remove);
    // Read strictly: an adult list that can't be read (JSON.parse throws) stops the way back
    // before anything is written for this owner. Records are kept as stored (not normalized), so
    // what is not taken off stays byte for byte.
    const registerJson = readKv(row.scope, ADULT_HELD_KEY);
    const linksJson = readKv(row.scope, ADULT_LINKS_KEY);
    const register = stored(parse(registerJson), 'entries', normalizeAdultHeldRegister);
    const links = stored(parse(linksJson), 'links', normalizeAdultDerivedLinks);
    const adult = clipBackfillAdultUndo({
      record,
      removed: gallery.filter(entry => removing.has(entry.id)),
      gallery,
      register,
      links,
    });
    reports.push({
      scope: row.scope,
      filed: record.ids.length,
      remove: plan.remove,
      missing: plan.missing.length,
      kept: plan.kept.length,
      adult: adult.counts,
    });
    if (!options.apply) continue;
    db.exec('BEGIN');
    try {
      const tomb = db.prepare(
        'INSERT OR REPLACE INTO gallery_deleted_ids (owner, id, deleted_at) VALUES (?, ?, ?)'
      );
      const drop = db.prepare('DELETE FROM gallery_entries WHERE owner = ? AND id = ?');
      for (const id of plan.remove) {
        tomb.run(owner, id, now);
        drop.run(owner, id);
      }
      const write = db.prepare(
        'INSERT OR REPLACE INTO kv (scope, key, json, updated_at) VALUES (?, ?, ?, ?)'
      );
      if (registerJson !== undefined && adult.register !== register) {
        // Nothing left held: as before a first record was written (no row).
        if (Object.keys(adult.register.entries).length === 0) {
          db.prepare('DELETE FROM kv WHERE scope = ? AND key = ?').run(row.scope, ADULT_HELD_KEY);
        } else {
          write.run(row.scope, ADULT_HELD_KEY, JSON.stringify(adult.register), now);
        }
      }
      if (linksJson !== undefined && adult.links !== links) {
        // No link left: as before a first link was written (no row).
        if (Object.keys(adult.links.links).length === 0) {
          db.prepare('DELETE FROM kv WHERE scope = ? AND key = ?').run(row.scope, ADULT_LINKS_KEY);
        } else {
          write.run(row.scope, ADULT_LINKS_KEY, JSON.stringify(adult.links), now);
        }
      }
      write.run(
        row.scope,
        CLIP_BACKFILL_KV_KEY,
        JSON.stringify({ ...(raw as object), undone: now }),
        now
      );
      db.exec('COMMIT');
    } catch (error) {
      db.exec('ROLLBACK');
      throw error;
    }
  }
  return reports;
}

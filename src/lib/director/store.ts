/**
 * Director: saved directions, per Cast member — stored and synced like My poses: one list in
 * browser storage, carried to the server in studio-extras (`directorDirections`, Play's section)
 * and merged record by record across devices (record-list-sync: the newest copy of each wins,
 * deletions travel). Newest first; a name the Cast member already uses gets a number. No limit,
 * per Cast member or in all: one more never pushes out or replaces another (#765).
 *
 * Before (v2.12.13) they were kept per browser only, as one object of lists by Cast id
 * (castcut-directions-v1); the first read moves those into the synced list once.
 */

import {
  BROWSER_STORAGE_HEALTH_EVENT,
  readBrowserValue,
  removeBrowserKey,
  writeBrowserValue,
} from '@/lib/storage/browser-storage';
import { findSaved, freeName, sameContent } from '@/lib/storage/free-name';
import { mergeRecordList, recordListSpec } from '@/lib/storage/record-list-sync';
import { trackRecordListWrite } from '@/lib/storage/record-tombstones';
import { normalizeDirection, type Direction } from './types';

export const DIRECTIONS_STORAGE_KEY = 'castcut-directions-v2';
/** The browser-only store before directions synced (one-time migration). */
export const DIRECTIONS_V1_STORAGE_KEY = 'castcut-directions-v1';
export const DIRECTIONS_CHANGED_EVENT = 'castcut-directions-changed';
/** Directions saved without a Cast member (a Gallery still of nobody in particular). */
export const NO_CAST = '_';

export type SavedDirection = {
  id: string;
  /** Whose direction it is (NO_CAST for nobody in particular). */
  castId: string;
  name: string;
  direction: Direction;
  savedAt: number;
  /** Last edit (record-list-sync: the newest copy wins across devices). */
  updatedAt?: number;
};

const DIRECTION_NAME_MAX = 60;

const castKey = (castId: string | null | undefined) => (castId || NO_CAST).slice(0, 80);

function newId(now: number): string {
  return `dir-${now.toString(36)}-${Math.random().toString(36).slice(2, 6)}`;
}

export function normalizeSavedDirection(raw: unknown, castId?: string): SavedDirection | null {
  if (!raw || typeof raw !== 'object') return null;
  const r = raw as Record<string, unknown>;
  const direction = normalizeDirection(r.direction);
  if (!direction) return null;
  const name =
    typeof r.name === 'string' && r.name.trim()
      ? r.name.trim().slice(0, DIRECTION_NAME_MAX)
      : 'Direction';
  const savedAt =
    typeof r.savedAt === 'number' && Number.isFinite(r.savedAt) ? r.savedAt : Date.now();
  return {
    id: typeof r.id === 'string' && r.id ? r.id.slice(0, 60) : newId(savedAt),
    castId: castKey(castId ?? (typeof r.castId === 'string' ? r.castId : '')),
    name,
    direction,
    savedAt,
    ...(typeof r.updatedAt === 'number' && Number.isFinite(r.updatedAt)
      ? { updatedAt: r.updatedAt }
      : {}),
  };
}

/** A stored list, checked: valid entries only. */
export function normalizeDirectionList(raw: unknown): SavedDirection[] {
  if (!Array.isArray(raw)) return [];
  return raw
    .map(entry => normalizeSavedDirection(entry))
    .filter((entry): entry is SavedDirection => Boolean(entry));
}

/** The v1 store (lists by Cast id) as one list, newest first; edit times from when saved. */
export function migrateDirectionStore(raw: unknown): SavedDirection[] {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return [];
  const all: SavedDirection[] = [];
  for (const [cast, list] of Object.entries(raw as Record<string, unknown>)) {
    if (!Array.isArray(list)) continue;
    for (const entry of list) {
      const saved = normalizeSavedDirection(entry, cast);
      if (saved) all.push({ ...saved, updatedAt: saved.updatedAt ?? saved.savedAt });
    }
  }
  return normalizeDirectionList(all.sort((a, b) => b.savedAt - a.savedAt));
}

function writeAll(entries: SavedDirection[], options: { fromSync?: boolean } = {}) {
  const valid = normalizeDirectionList(entries);
  const next = options.fromSync
    ? valid
    : trackRecordListWrite(recordListSpec('directorDirections'), loadAllDirections(), valid);
  if (typeof window === 'undefined') return next;
  try {
    writeBrowserValue(DIRECTIONS_STORAGE_KEY, next);
    window.dispatchEvent(new Event(DIRECTIONS_CHANGED_EVENT));
  } catch {
    /* quota / private mode: it lasts this visit */
  }
  return next;
}

/** Every saved direction, every Cast member (studio-extras collects this). */
export function loadAllDirections(): SavedDirection[] {
  if (typeof window === 'undefined') return [];
  try {
    const stored = readBrowserValue<unknown>(DIRECTIONS_STORAGE_KEY);
    if (stored == null) {
      // Once: the browser-only store moves into the synced list (and goes).
      const old = migrateDirectionStore(readBrowserValue<unknown>(DIRECTIONS_V1_STORAGE_KEY));
      if (old.length) {
        writeBrowserValue(DIRECTIONS_STORAGE_KEY, old);
        removeBrowserKey(DIRECTIONS_V1_STORAGE_KEY);
      }
      return old;
    }
    return normalizeDirectionList(stored);
  } catch {
    return [];
  }
}

export function loadDirections(castId: string | null | undefined): SavedDirection[] {
  const key = castKey(castId);
  return loadAllDirections().filter(entry => entry.castId === key);
}

/** The entry that already holds this direction under this name, or this name with a number. */
export function findSavedDirection(
  list: readonly SavedDirection[],
  castId: string | null | undefined,
  name: string,
  direction: Direction
): SavedDirection | undefined {
  const mine = list.filter(item => item.castId === castKey(castId));
  const content = normalizeDirection(direction);
  return findSaved(mine, name.trim() || 'Direction', DIRECTION_NAME_MAX, item =>
    sameContent(item.direction, content)
  );
}

/**
 * Put a direction at the top of the Cast member's list. A name this Cast member already uses gets
 * a number ("Wave 2"); the one that has it stays as it is (#765). The same direction saved again
 * under its name adds nothing.
 */
export function withSavedDirection(
  list: SavedDirection[],
  castId: string | null | undefined,
  name: string,
  direction: Direction,
  now = Date.now()
): SavedDirection[] {
  const key = castKey(castId);
  const clean = name.trim() || 'Direction';
  const mine = list.filter(item => item.castId === key);
  const others = list.filter(item => item.castId !== key);
  if (findSavedDirection(list, castId, name, direction)) return list;
  const used = mine.map(item => item.name);
  const entry: SavedDirection = {
    id: newId(now),
    castId: key,
    name: freeName(used, clean, DIRECTION_NAME_MAX),
    direction,
    savedAt: now,
  };
  return [entry, ...mine, ...others];
}

/** Saves it, unless it is there already: then `already` is that entry and nothing is written. */
export function saveDirection(
  castId: string | null | undefined,
  name: string,
  direction: Direction
): { saved: SavedDirection[]; already?: SavedDirection } {
  const all = loadAllDirections();
  const already = findSavedDirection(all, castId, name, direction);
  if (!already) writeAll(withSavedDirection(all, castId, name, direction));
  return { saved: loadDirections(castId), already };
}

export function removeDirection(castId: string | null | undefined, id: string): SavedDirection[] {
  writeAll(loadAllDirections().filter(entry => entry.id !== id));
  return loadDirections(castId);
}

/**
 * Undo for deleting one saved direction: puts it back at `index` (clamped) in the list as it is
 * now, so directions saved or deleted since stay as they are. "present" when it is there already.
 */
export function restoreDirection(
  castId: string | null | undefined,
  entry: SavedDirection,
  index = 0
): { saved: SavedDirection[]; outcome: 'restored' | 'present' } {
  const all = loadAllDirections();
  if (all.some(item => item.id === entry.id)) {
    return { saved: loadDirections(castId), outcome: 'present' };
  }
  const at = Math.max(0, Math.min(index, all.length));
  writeAll([...all.slice(0, at), entry, ...all.slice(at)]);
  return { saved: loadDirections(castId), outcome: 'restored' };
}

/** Server pull (studio-extras): the merged list as it is, no edit stamps or deletions. */
export function replaceDirections(entries: unknown): void {
  if (!Array.isArray(entries)) return;
  // Not migrated yet (the server's list came first): this browser's old ones join it. By id only,
  // so one with a name the server's list has too stays; and as a sync, so nothing is marked
  // deleted or stamped as edited here.
  const unmigrated =
    typeof window !== 'undefined' && readBrowserValue<unknown>(DIRECTIONS_STORAGE_KEY) == null;
  const old = unmigrated ? loadAllDirections() : [];
  if (old.length) {
    const { field, idOf } = recordListSpec('directorDirections');
    const joined = mergeRecordList({ field, idOf }, entries, old, undefined);
    writeAll(normalizeDirectionList(joined), { fromSync: true });
    return;
  }
  writeAll(normalizeDirectionList(entries), { fromSync: true });
}

export function subscribeDirections(onChange: () => void): () => void {
  if (typeof window === 'undefined') return () => {};
  const handler = () => onChange();
  window.addEventListener(DIRECTIONS_CHANGED_EVENT, handler);
  window.addEventListener('storage', handler);
  window.addEventListener(BROWSER_STORAGE_HEALTH_EVENT, handler);
  return () => {
    window.removeEventListener(DIRECTIONS_CHANGED_EVENT, handler);
    window.removeEventListener('storage', handler);
    window.removeEventListener(BROWSER_STORAGE_HEALTH_EVENT, handler);
  };
}

import {
  readBrowserValue,
  readBrowserValueOfAnyTab,
  writeBrowserValue,
} from '../storage/browser-storage';

const STORAGE_KEY = 'prompt-studio.gallery-deleted-ids';
const MAX_TOMBSTONES = 5000;

export type GalleryDeletedIdsPayload = {
  ids: string[];
  updatedAt: number;
};

function normalizeIds(ids: Iterable<string>): string[] {
  const seen = new Set<string>();
  const next: string[] = [];
  for (const id of ids) {
    const trimmed = id?.trim();
    if (!trimmed || seen.has(trimmed)) {
      continue;
    }
    seen.add(trimmed);
    next.push(trimmed);
  }
  return next;
}

type StoredIds = GalleryDeletedIdsPayload | string[] | null;

function idsOf(stored: StoredIds): string[] {
  if (Array.isArray(stored)) return normalizeIds(stored);
  return stored && Array.isArray(stored.ids) ? normalizeIds(stored.ids) : [];
}

/**
 * This page's list and what another tab has deleted since (#677): saving this page's alone wrote
 * over theirs, and their pictures came back.
 */
export function loadGalleryDeletedIds(): string[] {
  if (typeof window === 'undefined') {
    return [];
  }
  return mergeGalleryDeletedIds(
    idsOf(readBrowserValue<StoredIds>(STORAGE_KEY)),
    idsOf(readBrowserValueOfAnyTab<StoredIds>(STORAGE_KEY))
  );
}

export function saveGalleryDeletedIds(ids: string[]): void {
  if (typeof window === 'undefined') {
    return;
  }
  const normalized = normalizeIds(ids).slice(-MAX_TOMBSTONES);
  writeBrowserValue(STORAGE_KEY, {
    ids: normalized,
    updatedAt: Date.now(),
  } satisfies GalleryDeletedIdsPayload);
}

export function rememberGalleryDeletedIds(ids: string[]): string[] {
  if (ids.length === 0) {
    return loadGalleryDeletedIds();
  }
  const next = normalizeIds([...loadGalleryDeletedIds(), ...ids]);
  saveGalleryDeletedIds(next);
  return next;
}

export function clearGalleryDeletedIds(): void {
  saveGalleryDeletedIds([]);
}

/** Drop tombstoned ids from a gallery list. */
export function filterOutDeletedGalleryEntries<T extends { id: string }>(
  entries: T[],
  deletedIds: Iterable<string> = loadGalleryDeletedIds()
): T[] {
  const blocked = new Set([...deletedIds].map(id => id.trim()).filter(Boolean));
  if (blocked.size === 0) {
    return entries;
  }
  return entries.filter(entry => !blocked.has(entry.id));
}

/** Union of two tombstone lists (order preserved, capped). */
export function mergeGalleryDeletedIds(local: string[], server: string[]): string[] {
  return normalizeIds([...local, ...server]).slice(-MAX_TOMBSTONES);
}

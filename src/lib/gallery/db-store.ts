import { appDb } from '../app/db';
import {
  isGallerySaveRefused,
  noteGallerySave,
  readBrowserValue,
  removeBrowserKey,
  writeBrowserValue,
} from '../storage/browser-storage';
import type { ComfyGalleryEntry } from './comfyui-gallery-entry';
import {
  COMFYUI_GALLERY_KEY,
  COMFYUI_GALLERY_UPDATED_EVENT,
  MAX_GALLERY_ENTRIES,
} from './comfyui-gallery-storage-meta';
import { filterOutDeletedGalleryEntries } from './deleted-ids';
import { getActiveUserId, isUserScoped } from '../user/scope';
import { seedBatchCorpus } from '../search/embedding-rank';

/** First paint loads one page of recent entries; the rest hydrate in the background. */
export const INITIAL_GALLERY_LOAD_LIMIT = 48;

let allEntries: ComfyGalleryEntry[] = [];
let cache: ComfyGalleryEntry[] = [];
let cacheDirty = false;
let ready = false;
let readyPromise: Promise<void> | null = null;
let fullLoadPromise: Promise<void> | null = null;
let fullyRead = false;
/** Reads of the whole table that failed, one after another. */
let failedReads = 0;
const FULL_READ_TRIES = 3;
const FULL_READ_AGAIN_MS = 5_000;
/** Fingerprints of entries last written to IndexedDB (incremental sync). */
let persistedFingerprints = new Map<string, string>();

/** Long text stood in for by its length (a graph by its ends): fingerprinting stays cheap. */
const FINGERPRINT_HEAVY_FIELDS = new Set(['workflowJson', 'prompt', 'negativePrompt', '_corpus']);

function galleryEntryFingerprint(entry: ComfyGalleryEntry): string {
  // Covers every field but the heavy ones, so incremental IndexedDB sync can't skip a change.
  // It used to list the fields by hand and missed the marks / clip / miss checks, the adult
  // check, the review note and the stored-media paths: an edit to one of those alone never
  // reached IndexedDB and was gone after a reload (M6 D21). ~20 ms for 5000 entries, ~1 ms for 250.
  const light: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(entry)) {
    if (!FINGERPRINT_HEAVY_FIELDS.has(key)) light[key] = value;
  }
  const workflowLen = entry.workflowJson?.length ?? 0;
  const workflowSig = workflowLen
    ? `${workflowLen}:${entry.workflowJson!.slice(0, 24)}:${entry.workflowJson!.slice(-24)}`
    : entry.workflowJsonOmitted
      ? 'omitted'
      : '';
  return [
    JSON.stringify(light),
    entry.prompt?.length ?? 0,
    entry.negativePrompt?.length ?? 0,
    workflowSig,
  ].join('|');
}

/** Strip heavy workflow JSON from list projections; keep a flag for UI badges. */
export function projectGalleryEntryForList(entry: ComfyGalleryEntry): ComfyGalleryEntry {
  if (!entry.workflowJson) {
    return entry;
  }
  const { workflowJson: _omit, ...rest } = entry;
  return {
    ...rest,
    hasStoredWorkflow: true,
  };
}

/** Sync legacy localStorage into memory for instant first paint. */
export function primeGalleryCacheSync(): void {
  if (typeof window === 'undefined' || cache.length > 0) {
    return;
  }

  const legacy = readLegacyLocalStorageGallery();
  if (legacy.length === 0) {
    return;
  }

  allEntries = legacy.slice(0, MAX_GALLERY_ENTRIES);
  seedBatchCorpus(allEntries);
  assignLegacyGalleryEntriesToActiveUser();
  refreshCacheFromAll();
}

export function warmGalleryStore(): Promise<void> {
  primeGalleryCacheSync();
  return hydrateGalleryStore();
}

function stampEntryUserId(entry: ComfyGalleryEntry): ComfyGalleryEntry {
  const userId = getActiveUserId();
  if (!userId || entry.userId) {
    return entry;
  }
  return { ...entry, userId };
}

function filterEntriesForActiveUser(entries: ComfyGalleryEntry[]): ComfyGalleryEntry[] {
  const userId = getActiveUserId();
  if (!userId) {
    return entries;
  }
  // Fast path: all entries already carry the active user ID — zero allocation.
  let untagged = 0;
  for (let i = 0; i < entries.length; i++) {
    if (entries[i].userId && entries[i].userId !== userId) {
      untagged++;
      break;
    }
  }
  if (untagged === 0) {
    return entries;
  }
  return entries.filter(entry => !entry.userId || entry.userId === userId);
}

/**
 * Callers save the list they loaded — the projection, without `workflowJson` — so a save put the
 * stored graph back only if it had it, and every status / favorite / rating patch dropped it
 * while `hasStoredWorkflow` still said it was there (M0 audit, 2026-10-25). An entry that says it
 * has a graph and came without one gets the graph it had. Pruning drops one on purpose
 * (workflow-hygiene.ts), and says so with `hasStoredWorkflow: false`.
 */
export function withStoredWorkflows(entries: ComfyGalleryEntry[]): ComfyGalleryEntry[] {
  let stored: Map<string, string> | null = null;
  return entries.map(entry => {
    if (entry.workflowJson || entry.hasStoredWorkflow !== true || entry.workflowJsonOmitted) {
      return entry;
    }
    stored ??= new Map(
      allEntries
        .filter(full => Boolean(full.workflowJson))
        .map(full => [full.id, full.workflowJson!] as const)
    );
    const workflowJson = stored.get(entry.id);
    return workflowJson ? { ...entry, workflowJson } : entry;
  });
}

function mergeUserEntriesIntoAll(userEntries: ComfyGalleryEntry[]): ComfyGalleryEntry[] {
  const userId = getActiveUserId();
  // Not cut to the size limit here: the saves trim by what is in use (protected-ids.ts
  // `capGalleryForSavedWork`), and a cut by position would drop whatever comes last.
  const ownEntries = withStoredWorkflows(userEntries).map(stampEntryUserId);

  if (!userId) {
    return ownEntries;
  }

  const others = allEntries.filter(entry => entry.userId && entry.userId !== userId);
  return [...ownEntries, ...others];
}

/**
 * Tracks the (allEntries reference, active user) pair `cache` was last built
 * from. `null` for lastRefreshEntriesRef never equals a real array, so the
 * very first call always rebuilds regardless of lastRefreshUserId.
 */
let lastRefreshEntriesRef: ComfyGalleryEntry[] | null = null;
let lastRefreshUserId: string | null = null;

function refreshCacheFromAll(): void {
  const userId = getActiveUserId();
  // `allEntries` is always fully reassigned (never mutated in place) by every
  // writer in this module, so a reference check is a safe, exact proxy for
  // "did the underlying data actually change since the cache was last built."
  // This function runs after essentially every gallery mutation (favorite /
  // rating / tag toggle, poll completion, hydrate, etc.), so skipping the
  // full filter+map over up to MAX_GALLERY_ENTRIES items when nothing
  // changed avoids real, frequent, unnecessary work.
  if (lastRefreshEntriesRef === allEntries && lastRefreshUserId === userId) {
    return;
  }
  // Not cut to the size limit here: a save trims by what is in use, and an entry missing from this
  // list would be dropped by that save whatever uses it.
  cache = filterEntriesForActiveUser(allEntries).map(projectGalleryEntryForList);
  lastRefreshEntriesRef = allEntries;
  lastRefreshUserId = userId;
}

/** Full entry including stored workflowJson (not the list projection). */
export function getGalleryEntryById(id: string): ComfyGalleryEntry | undefined {
  return allEntries.find(entry => entry.id === id);
}

let graphIdsOf: ComfyGalleryEntry[] | null = null;
let graphIds = new Set<string>();

/**
 * Whether this browser holds the entry's exact graph (M6 D19). `hasStoredWorkflow` travels with
 * the entry through sync, but the graph itself doesn't — the projection pushed leaves it out — so
 * another browser, the phone or a restore from the server has the flag without the graph.
 */
export function hasLocalStoredWorkflow(
  entry: Pick<ComfyGalleryEntry, 'id' | 'workflowJson'>
): boolean {
  if (entry.workflowJson?.trim()) return true;
  if (graphIdsOf !== allEntries) {
    graphIds = new Set(allEntries.filter(full => full.workflowJson?.trim()).map(full => full.id));
    graphIdsOf = allEntries;
  }
  return graphIds.has(entry.id);
}

function assignLegacyGalleryEntriesToActiveUser(): void {
  if (!isUserScoped()) {
    return;
  }

  const userId = getActiveUserId();
  if (!userId) {
    return;
  }

  // Single-pass: check for user-matches AND find orphans simultaneously.
  let hasUserMatch = false;
  let needsAssign = false;
  for (let i = 0; i < allEntries.length; i++) {
    const entry = allEntries[i];
    if (!hasUserMatch && entry.userId === userId) {
      hasUserMatch = true;
    }
    if (!needsAssign && !entry.userId) {
      needsAssign = true;
    }
    if (hasUserMatch && !needsAssign) break; // early exit
  }

  if (hasUserMatch || !needsAssign) {
    return;
  }

  allEntries = allEntries.map(entry => (entry.userId ? entry : { ...entry, userId }));
}

export function isGalleryStoreReady(): boolean {
  return ready;
}

/**
 * 'all': every row is in memory, not only the first page, so a row that is missing is gone.
 * 'failed': the rest couldn't be read, though it was tried again.
 */
export type GalleryReadState = 'part' | 'all' | 'failed';
export function galleryReadState(): GalleryReadState {
  if (appDb ? fullyRead : ready) return 'all';
  return failedReads >= FULL_READ_TRIES ? 'failed' : 'part';
}

export function getGalleryCache(): ComfyGalleryEntry[] {
  return cache;
}

export function setGalleryCache(entries: ComfyGalleryEntry[]): ComfyGalleryEntry[] {
  allEntries = mergeUserEntriesIntoAll(entries);
  refreshCacheFromAll();
  cacheDirty = true;
  return cache;
}

export function notifyGalleryUpdated(): void {
  window.dispatchEvent(new CustomEvent(COMFYUI_GALLERY_UPDATED_EVENT));
}

export async function reloadGalleryForActiveUser(): Promise<void> {
  if (!ready) {
    return;
  }

  assignLegacyGalleryEntriesToActiveUser();
  refreshCacheFromAll();
  notifyGalleryUpdated();
}

/**
 * The table's entries as this page takes them in. A change the table refused stays as this page
 * has it, still to be written: reading the table back dropped it. Not one deleted in another tab.
 */
function takeEntriesFromDb(stored: ComfyGalleryEntry[]): void {
  if (!isGallerySaveRefused()) {
    allEntries = stored;
    assignLegacyGalleryEntriesToActiveUser();
    refreshCacheFromAll();
    persistedFingerprints = new Map(
      allEntries.map(entry => [entry.id, galleryEntryFingerprint(entry)])
    );
    return;
  }
  const here = new Set(allEntries.map(entry => entry.id));
  const unsaved = new Map(
    filterOutDeletedGalleryEntries(allEntries)
      .filter(entry => persistedFingerprints.get(entry.id) !== galleryEntryFingerprint(entry))
      .map(entry => [entry.id, entry])
  );
  const removed = (id: string) => persistedFingerprints.has(id) && !here.has(id);
  const fingerprints = new Map(stored.map(entry => [entry.id, galleryEntryFingerprint(entry)]));
  allEntries = [
    ...[...unsaved.values()].filter(entry => !fingerprints.has(entry.id)),
    ...stored.filter(entry => !removed(entry.id)).map(entry => unsaved.get(entry.id) ?? entry),
  ];
  refreshCacheFromAll();
  persistedFingerprints = fingerprints;
}

/** Re-read IndexedDB into memory (other tabs / external writers). */
export async function reloadGalleryFromDb(): Promise<void> {
  if (typeof window === 'undefined') {
    return;
  }
  if (cacheDirty) {
    await persistGalleryCache();
  }
  if (!appDb) {
    allEntries = filterOutDeletedGalleryEntries(
      readLegacyLocalStorageGallery().slice(0, MAX_GALLERY_ENTRIES)
    );
    assignLegacyGalleryEntriesToActiveUser();
    refreshCacheFromAll();
    notifyGalleryUpdated();
    return;
  }
  try {
    takeEntriesFromDb(await readAllGalleryEntriesFromDb());
    notifyGalleryUpdated();
  } catch {
    /* keep current cache */
  }
}

/**
 * The old localStorage copy, without removed entries: it's read whenever the Gallery is empty, so
 * removing the last picture listed it again.
 */
function readLegacyLocalStorageGallery(): ComfyGalleryEntry[] {
  const parsed = readBrowserValue<unknown>(COMFYUI_GALLERY_KEY);
  return Array.isArray(parsed) ? filterOutDeletedGalleryEntries(parsed as ComfyGalleryEntry[]) : [];
}

function writeLegacyLocalStorageGallery(entries: ComfyGalleryEntry[]): void {
  writeBrowserValue(COMFYUI_GALLERY_KEY, entries.slice(0, MAX_GALLERY_ENTRIES));
}

async function migrateGalleryFromLocalStorage(): Promise<void> {
  if (!appDb) {
    return;
  }

  const existing = await appDb.galleryEntries.orderBy('queuedAt').reverse().limit(1).first();
  if (existing) {
    return;
  }

  const legacy = readLegacyLocalStorageGallery();
  if (legacy.length === 0) {
    return;
  }

  await appDb.galleryEntries.bulkPut(legacy.slice(0, MAX_GALLERY_ENTRIES));
  removeBrowserKey(COMFYUI_GALLERY_KEY);
}

async function readAllGalleryEntriesFromDb(): Promise<ComfyGalleryEntry[]> {
  if (!appDb) {
    return [];
  }
  const full = await appDb.galleryEntries.orderBy('queuedAt').reverse().toArray();
  return filterOutDeletedGalleryEntries(full);
}

/**
 * Background completion of the initial partial hydrate. Must not clobber
 * in-memory deletes/edits: after a delete, `allEntries.length` shrinks, so a
 * naive "replace if DB is longer" check would resurrect removed ids from a
 * stale IndexedDB snapshot.
 */
async function loadRemainingGalleryEntries(): Promise<void> {
  if (!appDb || fullLoadPromise) {
    return fullLoadPromise ?? Promise.resolve();
  }

  fullLoadPromise = (async () => {
    try {
      // Flush pending mutations first so deletes are in IDB before we re-read.
      if (cacheDirty) {
        await persistGalleryCache();
      }
      let full = await readAllGalleryEntriesFromDb();
      // User may have mutated again while the read was in flight.
      if (cacheDirty) {
        await persistGalleryCache();
        full = await readAllGalleryEntriesFromDb();
      }

      seedBatchCorpus(full);
      takeEntriesFromDb(full);
      fullyRead = true;
      failedReads = 0;
      notifyGalleryUpdated();
    } catch {
      // The part that is here stays. Asked for again after a while, or by the next who needs it.
      fullLoadPromise = null;
      failedReads += 1;
      // The page closed while it was read: nobody to ask again for.
      if (typeof window === 'undefined') return;
      if (failedReads < FULL_READ_TRIES) {
        window.setTimeout(() => void loadRemainingGalleryEntries(), FULL_READ_AGAIN_MS);
      } else notifyGalleryUpdated();
    }
  })();

  return fullLoadPromise;
}

/**
 * Resolves once the FULL gallery (not just the initial `INITIAL_GALLERY_LOAD_LIMIT`-entry page)
 * has loaded into memory. `loadComfyGallery()`/`getGalleryCache()` only reflect the initial page
 * until the background hydrate (kicked off via `scheduleLoadRemainingGalleryEntries`, up to 4s+
 * after first paint) completes — a caller that needs a complete, non-partial snapshot (e.g. a
 * full-overwrite push to server storage) must await this first, or it can silently push a
 * truncated gallery that then overwrites — and discards — the server's older history.
 */
export async function awaitFullGalleryHydration(): Promise<void> {
  await hydrateGalleryStore();
  await loadRemainingGalleryEntries();
}

function scheduleLoadRemainingGalleryEntries(): void {
  if (typeof window === 'undefined') {
    return;
  }

  const run = () => {
    void loadRemainingGalleryEntries();
  };

  if (typeof window.requestIdleCallback === 'function') {
    window.requestIdleCallback(run, { timeout: 4000 });
    return;
  }

  window.setTimeout(run, 250);
}

export async function hydrateGalleryStore(): Promise<void> {
  if (typeof window === 'undefined') {
    return;
  }

  if (ready) {
    return;
  }

  if (readyPromise) {
    return readyPromise;
  }

  readyPromise = (async () => {
    if (!appDb) {
      if (allEntries.length === 0) {
        allEntries = readLegacyLocalStorageGallery().slice(0, MAX_GALLERY_ENTRIES);
        seedBatchCorpus(allEntries);
      }
      assignLegacyGalleryEntriesToActiveUser();
      refreshCacheFromAll();
      ready = true;
      return;
    }

    try {
      await migrateGalleryFromLocalStorage();

      if (!cacheDirty) {
        const initial = await appDb.galleryEntries
          .orderBy('queuedAt')
          .reverse()
          .limit(INITIAL_GALLERY_LOAD_LIMIT)
          .toArray();
        allEntries = filterOutDeletedGalleryEntries(initial);
        seedBatchCorpus(allEntries);
        assignLegacyGalleryEntriesToActiveUser();
        refreshCacheFromAll();
        persistedFingerprints = new Map(
          allEntries.map(entry => [entry.id, galleryEntryFingerprint(entry)])
        );
      } else {
        await persistGalleryCache();
      }
      scheduleLoadRemainingGalleryEntries();
    } catch {
      if (allEntries.length === 0) {
        allEntries = readLegacyLocalStorageGallery().slice(0, MAX_GALLERY_ENTRIES);
        seedBatchCorpus(allEntries);
        assignLegacyGalleryEntriesToActiveUser();
        refreshCacheFromAll();
      }
      // The old list stands in for the table: the table isn't read over it.
      if (allEntries.length > 0) failedReads = FULL_READ_TRIES;
      else scheduleLoadRemainingGalleryEntries();
    }

    ready = true;
    notifyGalleryUpdated();
  })();

  return readyPromise;
}

export async function persistGalleryCache(): Promise<void> {
  // One another tab has deleted since is not written again.
  allEntries = filterOutDeletedGalleryEntries(mergeUserEntriesIntoAll(cache));
  refreshCacheFromAll();

  const db = appDb;
  if (!db) {
    writeLegacyLocalStorageGallery(allEntries);
    persistedFingerprints = new Map(
      allEntries.map(entry => [entry.id, galleryEntryFingerprint(entry)])
    );
    return;
  }

  try {
    const nextFingerprints = new Map<string, string>();
    const toPut: ComfyGalleryEntry[] = [];
    for (const entry of allEntries) {
      const fingerprint = galleryEntryFingerprint(entry);
      nextFingerprints.set(entry.id, fingerprint);
      if (persistedFingerprints.get(entry.id) !== fingerprint) {
        toPut.push(entry);
      }
    }

    const toDelete: string[] = [];
    for (const id of persistedFingerprints.keys()) {
      if (!nextFingerprints.has(id)) {
        toDelete.push(id);
      }
    }

    if (toPut.length > 0 || toDelete.length > 0) {
      await db.transaction('rw', db.galleryEntries, async () => {
        if (toDelete.length > 0) {
          await db.galleryEntries.bulkDelete(toDelete);
        }
        if (toPut.length > 0) {
          await db.galleryEntries.bulkPut(toPut);
        }
      });
    }

    persistedFingerprints = nextFingerprints;
    noteGallerySave(false);
    removeBrowserKey(COMFYUI_GALLERY_KEY);
  } catch {
    noteGallerySave(true);
    writeLegacyLocalStorageGallery(allEntries);
  }
}

export async function clearGalleryDb(): Promise<void> {
  if (isUserScoped()) {
    allEntries = allEntries.filter(entry => entry.userId !== getActiveUserId());
    refreshCacheFromAll();
    cacheDirty = true;
    await persistGalleryCache();
    notifyGalleryUpdated();
    return;
  }

  allEntries = [];
  cache = [];
  cacheDirty = false;
  persistedFingerprints = new Map();
  noteGallerySave(false);
  removeBrowserKey(COMFYUI_GALLERY_KEY);

  if (appDb) {
    try {
      await appDb.galleryEntries.clear();
    } catch {
      /* ignore */
    }
  }
}

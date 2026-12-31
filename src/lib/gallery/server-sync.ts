import type { ComfyGalleryEntry } from './comfyui-gallery-entry';
import {
  pullNamespaceFromServer,
  pullNamespaceFromServerResult,
  syncNamespaceToServer,
} from '../storage/sync';
import { refreshSharedHealth } from '../storage/shared-health-poll';
import { isSettingsSyncedWithServer, pushAfterServerPull } from '../settings/push-flush';
import { whenBrowserStorageReady } from '../storage/browser-storage';
import { loadCharacters } from '../character/os';
import { capGalleryForSavedWork } from './protected-ids';
import { MAX_GALLERY_ENTRIES } from './comfyui-gallery-storage-meta';
import { isGalleryEntryHidden, pictureCheckHold, sweepAdultCheck } from './adult-check';
import { PICTURE_CHECK_SINCE, pictureCheckHoldWanted } from './picture-check';
import { adultCheckSignals } from '../adult/adult-check-needed';
import {
  filterOutDeletedGalleryEntries,
  loadGalleryDeletedIds,
  mergeGalleryDeletedIds,
  saveGalleryDeletedIds,
} from './deleted-ids';

const GALLERY_NAMESPACE = 'comfy-gallery' as const;
const DELETED_IDS_NAMESPACE = 'gallery-deleted-ids' as const;

type MergeableGalleryEntry = Pick<ComfyGalleryEntry, 'id' | 'queuedAt' | 'completedAt'> & {
  status?: ComfyGalleryEntry['status'];
  adultCheck?: ComfyGalleryEntry['adultCheck'];
};

function entryTimestamp(entry: MergeableGalleryEntry): number {
  return entry.completedAt ?? entry.queuedAt ?? 0;
}

export type GalleryMergeResult<T extends MergeableGalleryEntry> = {
  merged: T[];
  addedFromServer: number;
  updatedFromServer: number;
  skippedDeleted: number;
};

/**
 * A take the server made itself (a server scheduled batch) since the picture check came in, seen
 * here for the first time with no mark: held while its picture is read (picture-check.ts) — the
 * server keeps no row for a held take, so it can't carry the hold itself. Another browser's take
 * arrives already read (a held one is never sent), and one from before is not read again.
 */
function arrivalPictureCheckHold(
  entry: MergeableGalleryEntry & { tool?: string }
): ComfyGalleryEntry['adultCheck'] {
  if (entry.tool !== 'scheduled-batch') return undefined;
  if ((entry.queuedAt ?? 0) < PICTURE_CHECK_SINCE) return undefined;
  return pictureCheckHoldWanted(entry) ? pictureCheckHold() : undefined;
}

/**
 * An entry this browser first sees from the server (a scheduled batch the server queued, another
 * browser's take) with no adult mark: when the picture needs the adult check
 * (adult-check-needed.ts) it arrives held, and the Gallery's re-check checks it. A mark it
 * carries was written by this app's own server store and is kept.
 */
export function withArrivalAdultCheck<T extends MergeableGalleryEntry>(entry: T): T {
  if (entry.adultCheck) return entry;
  const loose = entry as T & {
    prompt?: string;
    workflowJson?: string;
    tool?: string;
    adultTarget?: boolean;
  };
  const adultCheck =
    sweepAdultCheck(
      adultCheckSignals({
        prompt: loose.prompt,
        graph: loose.workflowJson,
        tool: loose.tool,
        adultTarget: loose.adultTarget === true,
        external: loose.tool === 'comfyui-import',
      })
    ) ?? arrivalPictureCheckHold(entry);
  return adultCheck ? { ...entry, adultCheck } : entry;
}

/**
 * Merges a server-pulled gallery snapshot into the local list, deduping by
 * id and preferring whichever side is newer by completedAt (falling back to
 * queuedAt). Tombstoned ids are never re-added from the server.
 */
export function mergeGalleryWithServer<
  L extends MergeableGalleryEntry,
  S extends MergeableGalleryEntry = L,
>(local: L[], server: S[], deletedIds: Iterable<string> = []): GalleryMergeResult<L | S> {
  const blocked = new Set([...deletedIds].map(id => id.trim()).filter(Boolean));
  const byId = new Map<string, L | S>(
    local.filter(entry => !blocked.has(entry.id)).map(entry => [entry.id, entry])
  );
  let addedFromServer = 0;
  let updatedFromServer = 0;
  let skippedDeleted = 0;

  for (const serverEntry of server) {
    if (blocked.has(serverEntry.id)) {
      skippedDeleted += 1;
      continue;
    }
    const localEntry = byId.get(serverEntry.id);
    if (!localEntry) {
      byId.set(serverEntry.id, withArrivalAdultCheck(serverEntry));
      addedFromServer += 1;
      continue;
    }
    // Held or withheld here by the adult-appearance gate: a server copy never un-hides it.
    if (isGalleryEntryHidden(localEntry)) {
      continue;
    }
    if (
      (localEntry.status === 'pending' || localEntry.status === 'running') &&
      serverEntry.status !== 'completed' &&
      serverEntry.status !== 'error'
    ) {
      continue;
    }
    if (entryTimestamp(serverEntry) > entryTimestamp(localEntry)) {
      byId.set(serverEntry.id, serverEntry);
      updatedFromServer += 1;
    }
  }

  const merged = [...byId.values()].sort((a, b) => entryTimestamp(b) - entryTimestamp(a));
  return { merged, addedFromServer, updatedFromServer, skippedDeleted };
}

/**
 * Asked through the page's shared health read (storage/shared-health-poll.ts): one question for
 * every take that lands within a second. Each take asked for itself, and the takes of a 71-shot
 * film landing as Cut opened went past the 120 a minute the server answers (#512).
 */
async function isServerStorageEnabledClient(): Promise<boolean> {
  const health = (await refreshSharedHealth()) as { storage?: { enabled?: boolean } } | null;
  return Boolean(health?.storage?.enabled);
}

export type GalleryServerPullResult = {
  ok: boolean;
  changed: boolean;
  addedFromServer: number;
  updatedFromServer: number;
  evictedLocally: number;
  skippedDeleted?: number;
  /**
   * The server's deletion list was read. Until it has been, this page has not pulled (#410
   * review): the list it would push replaces the server's whole list.
   */
  deletedListPulled: boolean;
  error?: string;
};

/**
 * Pulls the server `comfy-gallery` namespace and merges it into the local
 * gallery (keeps local-only entries; never resurrects tombstoned deletions).
 */
export async function pullAndMergeGalleryFromServer(): Promise<GalleryServerPullResult> {
  if (typeof window === 'undefined') {
    return {
      ok: false,
      changed: false,
      addedFromServer: 0,
      updatedFromServer: 0,
      evictedLocally: 0,
      deletedListPulled: false,
    };
  }

  if (!(await isServerStorageEnabledClient())) {
    return {
      ok: false,
      changed: false,
      addedFromServer: 0,
      updatedFromServer: 0,
      evictedLocally: 0,
      deletedListPulled: false,
      error: 'Server storage disabled. Set PROMPT_DATA_DIR on the server.',
    };
  }

  const { loadComfyGallery, saveComfyGalleryAsync } = await import('./comfyui-gallery');
  // The whole local gallery, not the first-paint page, so an in-sync server can skip resending it.
  const { awaitFullGalleryHydration } = await import('./db-store');
  // And the saved work, which says what is in use when the merge passes the size limit (#697).
  await Promise.all([awaitFullGalleryHydration(), whenBrowserStorageReady()]);
  const [galleryPull, deletedPull] = await Promise.all([
    pullNamespaceFromServerResult<ComfyGalleryEntry[]>(GALLERY_NAMESPACE, loadComfyGallery()),
    pullNamespaceFromServerResult<string[] | { ids?: string[] }>(
      DELETED_IDS_NAMESPACE,
      loadGalleryDeletedIds()
    ),
  ]);
  const server = galleryPull.data;
  const serverDeleted = deletedPull.data;

  const serverDeletedIds = Array.isArray(serverDeleted)
    ? serverDeleted
    : Array.isArray(serverDeleted?.ids)
      ? serverDeleted.ids
      : [];
  const deletedIds = mergeGalleryDeletedIds(loadGalleryDeletedIds(), serverDeletedIds);
  saveGalleryDeletedIds(deletedIds);

  if (!server?.length) {
    return {
      ok: true,
      changed: false,
      addedFromServer: 0,
      updatedFromServer: 0,
      evictedLocally: 0,
      deletedListPulled: deletedPull.ok,
    };
  }

  const local = loadComfyGallery();
  const localClean = filterOutDeletedGalleryEntries(local, deletedIds);
  const droppedLocalDeleted = local.length - localClean.length;
  const { merged, addedFromServer, updatedFromServer, skippedDeleted } = mergeGalleryWithServer(
    localClean,
    server,
    deletedIds
  );

  if (
    addedFromServer === 0 &&
    updatedFromServer === 0 &&
    skippedDeleted === 0 &&
    droppedLocalDeleted === 0
  ) {
    return {
      ok: true,
      changed: false,
      addedFromServer: 0,
      updatedFromServer: 0,
      evictedLocally: 0,
      deletedListPulled: deletedPull.ok,
    };
  }

  const capped = capGalleryForSavedWork(merged, MAX_GALLERY_ENTRIES, loadCharacters());
  await saveComfyGalleryAsync(capped.kept);

  // Only from a merge with the server's deletion list (a failed pull of it read as empty, and the
  // shorter list sent replaces the server's), and only once this page has pulled (#402): until
  // then the full push after the startup pull sends the merged copies.
  if (
    (skippedDeleted > 0 || droppedLocalDeleted > 0 || capped.evicted.length > 0) &&
    deletedPull.ok
  ) {
    if (isSettingsSyncedWithServer()) {
      const serverSafe = filterOutDeletedGalleryEntries(merged, deletedIds);
      void syncNamespaceToServer(GALLERY_NAMESPACE, serverSafe);
      void syncNamespaceToServer(DELETED_IDS_NAMESPACE, deletedIds);
    } else {
      pushAfterServerPull(pushGalleryAfterPull);
    }
  }

  return {
    ok: true,
    changed: addedFromServer > 0 || updatedFromServer > 0 || droppedLocalDeleted > 0,
    addedFromServer,
    updatedFromServer,
    evictedLocally: capped.evicted.length,
    skippedDeleted,
    deletedListPulled: deletedPull.ok,
  };
}

/**
 * A Gallery push held back because this page had not pulled from the server yet (#402): once it
 * has, the full push sends this browser's Gallery and deletion list, merged with the server's by
 * that pull.
 */
function pushGalleryAfterPull(): void {
  void import('../storage/auto-storage-sync').then(({ scheduleAutoPushStorage }) =>
    scheduleAutoPushStorage()
  );
}

let snapshotPush: Promise<void> | null = null;
let snapshotPushAgain = false;

/**
 * Immediate write-through of the current Dexie gallery (add / complete / error). Each send holds
 * the whole Gallery, so one goes at a time: a change during a send asks for one more after it,
 * which reads the Gallery fresh (#512: 142 takes landing together sent it 142 times, past the 120
 * a minute the server answers).
 */
export function pushGallerySnapshotToServer(): Promise<void> {
  if (typeof window === 'undefined') {
    return Promise.resolve();
  }
  if (snapshotPush) {
    snapshotPushAgain = true;
    return snapshotPush;
  }
  snapshotPush = sendGallerySnapshots();
  return snapshotPush;
}

async function sendGallerySnapshots(): Promise<void> {
  let failure: unknown;
  do {
    snapshotPushAgain = false;
    failure = undefined;
    try {
      await sendGallerySnapshot();
    } catch (error) {
      failure = error;
    }
  } while (snapshotPushAgain);
  // In the same step as the last check above, so no change falls between them.
  snapshotPush = null;
  if (failure) throw failure;
}

/**
 * One send. Not before this page has pulled (#402): a stale browser's snapshot put back entries
 * deleted elsewhere (the server's Gallery write adds and updates rows, it never removes one).
 */
async function sendGallerySnapshot(): Promise<void> {
  if (!(await isServerStorageEnabledClient())) {
    return;
  }
  const { loadComfyGallery } = await import('./comfyui-gallery');
  // This overwrites the ENTIRE server namespace, so it must read the full local gallery — not
  // just the initial fast-paint page (see awaitFullGalleryHydration's doc comment). Skipping this
  // wait let an early job completion (during the first few seconds after load) push a truncated
  // ~48-entry snapshot that silently discarded all older server-persisted history.
  const { awaitFullGalleryHydration } = await import('./db-store');
  await awaitFullGalleryHydration();
  if (!isSettingsSyncedWithServer()) {
    pushAfterServerPull(pushGalleryAfterPull);
    return;
  }
  await syncNamespaceToServer(GALLERY_NAMESPACE, loadComfyGallery());
}

/**
 * Push gallery + tombstones immediately (used after delete/clear). Not before this page has
 * pulled (#402): the deletion list sent replaces the server's, and a stale browser's is shorter.
 * The deletion stays recorded in this browser and goes with the push after the pull.
 */
export async function pushGalleryDeletionsToServer(
  gallery: ComfyGalleryEntry[],
  deletedIds: string[]
): Promise<void> {
  if (!(await isServerStorageEnabledClient())) {
    return;
  }
  if (!isSettingsSyncedWithServer()) {
    pushAfterServerPull(pushGalleryAfterPull);
    return;
  }
  // The trash first (M10 T2): the server removes a deleted entry's media unless a stored row
  // links to it, and the trash item is that link.
  const { collectStudioExtras } = await import('../app/studio-extras');
  await syncNamespaceToServer('studio-extras', collectStudioExtras());
  await Promise.all([
    syncNamespaceToServer(GALLERY_NAMESPACE, gallery),
    syncNamespaceToServer(DELETED_IDS_NAMESPACE, deletedIds),
  ]);
}

export type GalleryServerPushResult = {
  ok: boolean;
  count: number;
  error?: string;
};

/** Pushes the full local gallery to server storage (overwrites the server namespace). */
export async function pushGalleryToServer(): Promise<GalleryServerPushResult> {
  if (typeof window === 'undefined') {
    return { ok: false, count: 0 };
  }
  const { assertSavedWorkKnown } = await import('../storage/unread-work');
  try {
    assertSavedWorkKnown();
  } catch (error) {
    return {
      ok: false,
      count: 0,
      error: error instanceof Error ? error.message : 'Saved work could not be read.',
    };
  }
  if (!(await isServerStorageEnabledClient())) {
    return {
      ok: false,
      count: 0,
      error: 'Server storage disabled. Set PROMPT_DATA_DIR on the server.',
    };
  }
  const { loadComfyGallery } = await import('./comfyui-gallery');
  const gallery = loadComfyGallery();
  const deletedIds = loadGalleryDeletedIds();
  const [okGallery, okDeleted] = await Promise.all([
    syncNamespaceToServer(GALLERY_NAMESPACE, gallery),
    syncNamespaceToServer(DELETED_IDS_NAMESPACE, deletedIds),
  ]);
  return { ok: okGallery && okDeleted, count: gallery.length };
}

/** Server gallery entry count for display in Settings → Data — null when unavailable. */
export async function fetchServerGalleryCount(): Promise<number | null> {
  const server = await pullNamespaceFromServer<ComfyGalleryEntry[]>(GALLERY_NAMESPACE);
  return Array.isArray(server) ? server.length : null;
}

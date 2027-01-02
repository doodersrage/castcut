import { settingsWithLocalSecrets } from '../settings/secret-fields';
import { whenBrowserStorageReady, isSavedWorkUnread } from './browser-storage';
import { assertSavedWorkKnown } from './unread-work';
import type { StorageNamespace } from './namespaces';
import {
  noteReplacedOnLoad,
  noteStartupPull,
  noteSyncPending,
  noteSyncPush,
  type SyncStatus,
} from './sync-status';
import { clearHeldEdits, readHeldEdits } from './held-edits';
import { studioExtrasFieldLabel } from '../app/studio-extras-labels';
import { SYNC_STORAGE_NAMESPACES } from './namespaces';
import { noteStoryListLoaded } from './story-list-complete';
import {
  pullNamespaceFromServer,
  pullNamespaceFromServerResult,
  syncNamespaceToServer,
  withStoragePullMemo,
} from './sync';
import { withLocalWritesPreserved, withSuppressedDurableSyncPush } from './browser-storage';
import { withOnlyTheirRecords, withOpenCastShort } from './tool-record-merge';
import {
  clearLocalResetPullFirst,
  isLocalResetPullFirst,
  markLocalResetPullFirst,
} from './reset-pull-first';
import { initAppDb } from '../app/db-init';
import { COMFYUI_GALLERY_UPDATED_EVENT } from '../gallery/comfyui-gallery-storage-meta';
import { loadSettingsCache, saveSettingsCache, type SettingsCache } from '../settings/cache';
import {
  clearSettingsPushPending,
  isSettingsSyncedWithServer,
  markSettingsSyncedWithServer,
} from '../settings/push-flush';
import {
  loadPromptHistoryStore,
  savePromptHistoryStore,
  type PromptHistoryEntry,
} from '../prompt/history';
import {
  loadComfyGallery,
  saveComfyGalleryAsync,
  type ComfyGalleryEntry,
} from '../gallery/comfyui-gallery';
import { awaitFullGalleryHydration } from '../gallery/db-store';
import {
  filterOutDeletedGalleryEntries,
  loadGalleryDeletedIds,
  mergeGalleryDeletedIds,
  saveGalleryDeletedIds,
} from '../gallery/deleted-ids';
import {
  applyStudioExtras,
  extrasForEmptyStartup,
  mergeServerRecordListsIntoLocal,
  collectStudioExtras,
  foldLegacyNamespacesIntoExtras,
  localStudioExtrasLooksEmpty,
  mergeStudioExtras,
  type StudioExtrasPayload,
  studioExtrasKeyFields,
  studioExtrasPlainFieldLoaders,
} from '../app/studio-extras';
import { getCharacter } from '../character/os';
import { castFromLink, forgetCastFromLink, keptForLinkedCast } from './linked-cast';
import {
  buildLoaderMapDiffSamples,
  detectLoaderMapDivergence,
  applyServerSessionStack,
  detectStorageConflicts,
  forgetLastStart,
  localSessionStackLooksEmpty,
  mergeArraysById,
  mergeSettingsCache,
  mergeStartupServerSettings,
  noteAdded,
  suggestMergeChoice,
  type MergeChoice,
  type StorageNamespaceConflict,
} from './merge';

export type AutoSyncResult = {
  synced: StorageNamespace[];
  conflicts: StorageNamespaceConflict[];
  skipped: boolean;
  /** True when browser had no history/gallery and we pulled server snapshots. */
  pulledIntoEmpty?: boolean;
};

const SYNC_NAMESPACES: StorageNamespace[] = [...SYNC_STORAGE_NAMESPACES];

function namespaceMeta(data: unknown): { updatedAt?: number; count?: number } {
  if (!data) {
    return {};
  }
  if (Array.isArray(data)) {
    const times = data
      .map(
        entry =>
          (entry as { updatedAt?: number; queuedAt?: number }).updatedAt ??
          (entry as { queuedAt?: number }).queuedAt ??
          0
      )
      .filter(Boolean);
    return {
      count: data.length,
      updatedAt: times.length ? Math.max(...times) : undefined,
    };
  }
  const record = data as { updatedAt?: number };
  return { updatedAt: record.updatedAt, count: 1 };
}

async function loadStudioExtrasFromServer(): Promise<StudioExtrasPayload | null> {
  const serverExtras = await pullNamespaceFromServer<StudioExtrasPayload>('studio-extras');
  if (serverExtras) {
    // studio-extras is the live snapshot — skip deprecated namespace probes
    // (webhook-settings / avoided-tokens / prompt-projects / scheduled-batch).
    return serverExtras;
  }
  const [scheduledBatch, webhookSettings, avoidedTokens, promptProjects] = await Promise.all([
    pullNamespaceFromServer<import('../batch/scheduled-batch').ScheduledBatchConfig>(
      'scheduled-batch'
    ),
    pullNamespaceFromServer<import('../settings/webhook-settings').WebhookSettings>(
      'webhook-settings'
    ),
    pullNamespaceFromServer<string[]>('avoided-tokens'),
    pullNamespaceFromServer<unknown>('prompt-projects'),
  ]);
  const hasLegacy = Boolean(
    scheduledBatch || webhookSettings || avoidedTokens?.length || promptProjects
  );
  if (!hasLegacy) {
    return null;
  }
  return foldLegacyNamespacesIntoExtras(collectStudioExtras(), {
    scheduledBatch,
    webhookSettings,
    avoidedTokens,
    promptProjects,
  });
}

export async function probeStorageConflicts(): Promise<StorageNamespaceConflict[]> {
  await initAppDb();
  const localSettings = loadSettingsCache();
  const localHistory = loadPromptHistoryStore();
  const localGallery = loadComfyGallery();
  const localDeleted = loadGalleryDeletedIds();
  const localExtras = collectStudioExtras();

  const [serverSettings, serverHistory, serverGallery, serverDeletedPayload, serverExtras] =
    await Promise.all([
      pullNamespaceFromServer<SettingsCache>('settings-cache'),
      pullNamespaceFromServer<PromptHistoryEntry[]>('prompt-history', localHistory),
      pullNamespaceFromServer<ComfyGalleryEntry[]>('comfy-gallery', localGallery),
      pullNamespaceFromServer<string[] | { ids?: string[] }>('gallery-deleted-ids', localDeleted),
      loadStudioExtrasFromServer(),
    ]);
  const serverDeletedIds = Array.isArray(serverDeletedPayload)
    ? serverDeletedPayload
    : Array.isArray(serverDeletedPayload?.ids)
      ? serverDeletedPayload.ids
      : [];
  const probes = [
    {
      namespace: 'settings-cache',
      local: namespaceMeta(localSettings),
      server: namespaceMeta(serverSettings),
    },
    {
      namespace: 'prompt-history',
      local: namespaceMeta(localHistory),
      server: namespaceMeta(serverHistory),
    },
    {
      namespace: 'comfy-gallery',
      local: namespaceMeta(localGallery),
      server: namespaceMeta(serverGallery),
    },
    {
      namespace: 'gallery-deleted-ids',
      local: { count: localDeleted.length, updatedAt: Date.now() },
      server: { count: serverDeletedIds.length },
    },
    {
      namespace: 'studio-extras',
      local: namespaceMeta(localExtras),
      server: namespaceMeta(serverExtras),
    },
  ];

  const conflicts = detectStorageConflicts({ namespaces: probes });
  // History entries carry `timestamp`, not `updatedAt`, so the time probe never fired and this
  // tab's push replaced entries another device had added. Anything the server has that this tab
  // lacks is merged in.
  if (
    localHistory.length > 0 &&
    serverHistory?.length &&
    !conflicts.some(conflict => conflict.namespace === 'prompt-history')
  ) {
    const localIds = new Set(localHistory.map(entry => entry.id));
    if (serverHistory.some(entry => !localIds.has(entry.id))) {
      conflicts.push({
        namespace: 'prompt-history',
        localCount: localHistory.length,
        serverCount: serverHistory.length,
      });
    }
  }
  const mapDiffKeys = detectLoaderMapDivergence(
    localSettings.shared as Record<string, unknown>,
    serverSettings?.shared as Record<string, unknown> | undefined
  );
  if (mapDiffKeys.length > 0) {
    const existing = conflicts.find(conflict => conflict.namespace === 'settings-cache');
    const detail = `Loader maps differ: ${mapDiffKeys.join(', ')}`;
    const mapDiffSamples = buildLoaderMapDiffSamples(
      localSettings.shared as Record<string, unknown>,
      serverSettings?.shared as Record<string, unknown> | undefined,
      mapDiffKeys
    );
    if (existing) {
      existing.mapDiffKeys = mapDiffKeys;
      existing.mapDiffSamples = mapDiffSamples;
      existing.detail = detail;
    } else {
      conflicts.push({
        namespace: 'settings-cache',
        localUpdatedAt: localSettings.updatedAt,
        serverUpdatedAt: serverSettings?.updatedAt,
        localCount: 1,
        serverCount: serverSettings ? 1 : 0,
        mapDiffKeys,
        mapDiffSamples,
        detail,
      });
    }
  }
  return conflicts;
}

/** Of one entry on both sides the newer; with one time, this browser's. */
const newerHistoryEntry = (here: PromptHistoryEntry, there: PromptHistoryEntry) =>
  (here.timestamp ?? 0) >= (there.timestamp ?? 0) ? here : there;

export async function applyStorageMerge(
  choices: Partial<Record<StorageNamespace, MergeChoice>>,
  /** At a start: the settings before its wait (LoRA strengths and Shorts, mergeSettingsCache). */
  settingsBeforeWait?: SettingsCache
): Promise<AutoSyncResult> {
  await initAppDb();
  await whenBrowserStorageReady();
  assertSavedWorkKnown();
  const conflicts = await probeStorageConflicts();
  const synced: StorageNamespace[] = [];

  for (const namespace of SYNC_NAMESPACES) {
    const choice = choices[namespace];
    if (namespace === 'gallery-deleted-ids') {
      const serverDeleted = await pullNamespaceFromServer<string[] | { ids?: string[] }>(namespace);
      const serverIds = Array.isArray(serverDeleted)
        ? serverDeleted
        : Array.isArray(serverDeleted?.ids)
          ? serverDeleted.ids
          : [];
      const localIds = loadGalleryDeletedIds();
      if (choice === 'server' && serverIds.length > 0) {
        saveGalleryDeletedIds(serverIds);
        synced.push(namespace);
        continue;
      }
      if (choice === 'local') {
        await syncNamespaceToServer(namespace, localIds);
        synced.push(namespace);
        continue;
      }
      const mergedIds = mergeGalleryDeletedIds(localIds, serverIds);
      saveGalleryDeletedIds(mergedIds);
      await syncNamespaceToServer(namespace, mergedIds);
      synced.push(namespace);
      continue;
    }

    if (namespace === 'studio-extras') {
      const server = await loadStudioExtrasFromServer();
      const local = collectStudioExtras();
      if (choice === 'server' && server) {
        // The startup sync's choice for a browser without a Cast or library: its own records and
        // deletions stay, as when it starts without renders.
        const { apply, ownRecords } = localStudioExtrasLooksEmpty(local)
          ? extrasForEmptyStartup(local, server)
          : { apply: server, ownRecords: false };
        applyStudioExtras(apply);
        if (ownRecords) await syncNamespaceToServer(namespace, collectStudioExtras());
        synced.push(namespace);
        continue;
      }
      if (choice === 'local') {
        await syncNamespaceToServer(namespace, local);
        synced.push(namespace);
        continue;
      }
      if (server) {
        const merged = mergeStudioExtras(local, server);
        applyStudioExtras(merged);
        await syncNamespaceToServer(namespace, collectStudioExtras());
      } else {
        await syncNamespaceToServer(namespace, local);
      }
      synced.push(namespace);
      continue;
    }

    const server =
      namespace === 'settings-cache'
        ? await pullNamespaceFromServer<SettingsCache>(namespace)
        : namespace === 'prompt-history'
          ? await pullNamespaceFromServer<PromptHistoryEntry[]>(namespace)
          : await pullNamespaceFromServer<ComfyGalleryEntry[]>(namespace);

    const local =
      namespace === 'settings-cache'
        ? loadSettingsCache()
        : namespace === 'prompt-history'
          ? loadPromptHistoryStore()
          : loadComfyGallery();

    if (choice === 'server' && server) {
      if (namespace === 'settings-cache') {
        // Keep this browser's credentials (settings/secret-fields.ts).
        saveSettingsCache(settingsWithLocalSecrets(server as SettingsCache, loadSettingsCache()));
      } else if (namespace === 'prompt-history') {
        savePromptHistoryStore(server as PromptHistoryEntry[]);
      } else if (server) {
        const cleaned = filterOutDeletedGalleryEntries(server as ComfyGalleryEntry[]);
        await saveComfyGalleryAsync(cleaned);
      }
      synced.push(namespace);
      continue;
    }

    if (choice === 'local' && local) {
      await syncNamespaceToServer(namespace, local);
      synced.push(namespace);
      continue;
    }

    if (choice === 'merge' && local && server) {
      if (namespace === 'settings-cache') {
        const merged = mergeSettingsCache(local as SettingsCache, server as SettingsCache, {
          beforeWait: settingsBeforeWait,
        });
        const localShared = (local as SettingsCache).shared;
        if (localShared?.useSystemWorkflows === true) {
          merged.shared = { ...merged.shared, useSystemWorkflows: true };
        }
        if (
          localShared?.sessionActiveLoraIdsByModel &&
          Object.keys(localShared.sessionActiveLoraIdsByModel).length > 0 &&
          !localSessionStackLooksEmpty(localShared as Record<string, unknown>)
        ) {
          merged.shared = {
            ...merged.shared,
            sessionActiveLoraIdsByModel: {
              ...(merged.shared.sessionActiveLoraIdsByModel ?? {}),
              ...localShared.sessionActiveLoraIdsByModel,
            },
          };
        } else if (server) {
          const stacked = applyServerSessionStack(merged, server as SettingsCache);
          merged.shared = stacked.shared;
        }
        saveSettingsCache(settingsWithLocalSecrets(merged, local as SettingsCache));
        await syncNamespaceToServer(namespace, loadSettingsCache());
      } else if (namespace === 'prompt-history') {
        const merged = mergeArraysById(
          local as PromptHistoryEntry[],
          server as PromptHistoryEntry[],
          newerHistoryEntry
        );
        savePromptHistoryStore(merged);
        await syncNamespaceToServer(namespace, merged);
      } else {
        const merged = filterOutDeletedGalleryEntries(
          mergeArraysById(local as ComfyGalleryEntry[], server as ComfyGalleryEntry[], (a, b) =>
            (a.completedAt ?? a.queuedAt) >= (b.completedAt ?? b.queuedAt) ? a : b
          )
        );
        await saveComfyGalleryAsync(merged);
        await syncNamespaceToServer(namespace, merged);
      }
      synced.push(namespace);
    }
  }

  return { synced, conflicts, skipped: false };
}

/**
 * Startup sync: pull when local is empty; otherwise silently merge/push.
 * Avoids blocking the UI with the conflict modal on every visit.
 */
export async function autoPullStorageIfEmpty(): Promise<AutoSyncResult> {
  // The inner sync marks settings as synced only after a successful pull. Its steps pull the
  // same namespaces more than once; they share one download.
  try {
    const result = await withStoragePullMemo(autoPullStorageIfEmptyInner);
    if (isSettingsSyncedWithServer()) {
      noteStoryListLoaded(
        result.skipped ? 0 : (collectStudioExtras().roleplayLibrary?.length ?? 0)
      );
    }
    return result;
  } finally {
    // A page whose pull failed pushes nothing (#402) — said in Settings → Server storage.
    const pulled = isSettingsSyncedWithServer();
    noteStartupPull(pulled);
    if (pulled) {
      // Everything held has reached the server or was kept over its copy: nothing held now.
      clearHeldEdits();
      heldSince = null;
      cancelStartupPullRetry();
    } else {
      // Kept from the FIRST failed try: everything this page wrote since then beats the server
      // copy a later try brings back (#432 review) — not only what it wrote since that try.
      heldSince ??= thisTry;
      scheduleStartupPullRetry();
    }
  }
}

/**
 * A page whose startup pull failed: when its first try started, and its settings then. Every
 * retry keeps local writes made since `at` and reads settings edits against `settingsBeforePull`
 * (the user goes on editing while the pushes are held). Cleared once a pull succeeds.
 */
type HeldSince = {
  at: number;
  settingsBeforePull: SettingsCache;
  /**
   * The settings as stored when the first try began. `settingsBeforePull` is read before browser
   * storage is ready and can be the defaults; only the merge of the settings needs the stored ones.
   */
  storedBeforePull?: SettingsCache;
};
let heldSince: HeldSince | null = null;
/** The try running now (set as it starts). */
let thisTry: HeldSince | null = null;

/**
 * How long a page whose startup pull failed waits before it tries again (#411), one wait per
 * try; the last repeats. Before, it held every push until the user reloaded the page.
 */
const STARTUP_PULL_RETRY_DELAYS_MS = [30_000, 60_000, 120_000, 300_000];
let startupPullRetryDelaysMs = STARTUP_PULL_RETRY_DELAYS_MS;
let startupPullRetryTimer: ReturnType<typeof setTimeout> | null = null;
let startupPullRetries = 0;

function cancelStartupPullRetry(): void {
  if (startupPullRetryTimer) clearTimeout(startupPullRetryTimer);
  startupPullRetryTimer = null;
  startupPullRetries = 0;
}

/** One retry of the startup pull at a time, waiting longer after each failed try. */
function scheduleStartupPullRetry(): void {
  if (typeof window === 'undefined' || startupPullRetryTimer) return;
  const delays = startupPullRetryDelaysMs;
  const delay = delays[Math.min(startupPullRetries, delays.length - 1)]!;
  startupPullRetries += 1;
  startupPullRetryTimer = setTimeout(() => {
    startupPullRetryTimer = null;
    void autoPullStorageIfEmpty()
      .then(result => {
        // As the page's own startup does: what the pull brought in is shown at once.
        if (result.pulledIntoEmpty) {
          window.dispatchEvent(new Event(COMFYUI_GALLERY_UPDATED_EVENT));
          window.dispatchEvent(new Event('prompt-history-updated'));
        }
      })
      .catch(() => undefined);
  }, delay);
}

/** Test hook: the retry waits (ms), and no retry pending. */
export function resetStartupPullRetryForTests(delaysMs = STARTUP_PULL_RETRY_DELAYS_MS): void {
  cancelStartupPullRetry();
  heldSince = null;
  historyUnread = true;
  forgetLastStart();
  forgetCastFromLink();
  startupPullRetryDelaysMs = delaysMs.length ? delaysMs : STARTUP_PULL_RETRY_DELAYS_MS;
}

/**
 * What only the server's copy has of Shorts, shots, scripts and Cut versions is added here; what
 * is here already stays (withOnlyTheirRecords). For a start that finds no difference: a save the
 * server joined leaves both copies with the same time, and this browser never showed what the
 * server has besides — a new Short for such a Cast then replaced hers. The open Cast's own goes on
 * the board, also after a merge (`server` null).
 */
function joinServerToolRecords(server: SettingsCache | null): void {
  const local = loadSettingsCache();
  const cast = local.shared.activeCharacterId?.trim() ?? '';
  const tools = withOpenCastShort(withOnlyTheirRecords(local.tools, server?.tools, cast), cast);
  // The lists come back as new ones, equal or not.
  if (tools === local.tools || JSON.stringify(tools) === JSON.stringify(local.tools)) return;
  // A page drawn before this joins what it saves late, as after a merge.
  noteAdded();
  // The server has all of it already: nothing to push for this. And it is no edit: with the
  // current time an old copy would look newer than another browser's.
  withSuppressedDurableSyncPush(() => saveSettingsCache({ ...local, tools }, { keepTime: true }));
}

/**
 * A story saved here while the start loads makes withLocalWritesPreserved keep this browser's whole
 * list. The server's stories are joined to it one by one, outside that: else a Cast's saved story
 * stayed out of sight, and a scene added then replaced it on the server as well (#1126).
 */
function joinServerStories(server: StudioExtrasPayload): void {
  mergeServerRecordListsIntoLocal({
    roleplayLibrary: server.roleplayLibrary,
  } as StudioExtrasPayload);
}

async function autoPullStorageIfEmptyInner(): Promise<AutoSyncResult> {
  // Edits made while the pull is in flight beat the server copy it brings back — on a retry,
  // every edit since the first failed try (#411).
  const pullStartedAt = heldSince?.at ?? Date.now();
  const settingsBeforePull = heldSince?.settingsBeforePull ?? loadSettingsCache();
  const tryNow: HeldSince = { at: pullStartedAt, settingsBeforePull };
  thisTry = tryNow;
  historyUnread = true;
  await initAppDb();
  await whenBrowserStorageReady();
  // Unreadable saved work: never pull, never mark synced, never clear reset mark, never push (#722).
  if (isSavedWorkUnread()) {
    return { synced: [], conflicts: [], skipped: true };
  }
  const storedBeforePull = heldSince?.storedBeforePull ?? loadSettingsCache();
  tryNow.storedBeforePull = storedBeforePull;
  const health = await fetch('/api/health')
    .then(response => response.json())
    .catch(() => null);
  if (!(health as { storage?: { enabled?: boolean } } | null)?.storage?.enabled) {
    // No server copy to wait for (health unreachable leaves pushes gated as before).
    if (health) {
      markSettingsSyncedWithServer();
      clearLocalResetPullFirst();
    }
    return { synced: [], conflicts: [], skipped: true };
  }

  const history = loadPromptHistoryStore();
  const gallery = loadComfyGallery();
  // After "Reset local data" this browser's copies are defaults, not edits: the server's copy is
  // taken as on an empty browser (reset-pull-first.ts), even if a Gallery pull came in first.
  // Read before this start marks the browser itself: an earlier page here held its pushes, and
  // which keys it wrote then (held-edits.ts, #411).
  const heldBefore = isLocalResetPullFirst();
  const heldEdits = heldBefore ? readHeldEdits() : null;
  if ((history.length === 0 && gallery.length === 0) || heldBefore) {
    // #402: this path writes the server's history and Gallery into this browser before it pulls
    // studio-extras and settings. A page that leaves in between left a browser that no longer
    // looks empty, and the next start merged only record lists into its extras and pushed them
    // back — the server's Film campaign went null. The mark sends the next start down this path
    // again until a pull here completes (cleared below).
    markLocalResetPullFirst();
    const synced: StorageNamespace[] = [];
    // Its result opens the gate too (#410 review): the deletion list this page pushes replaces the
    // server's, so a page that could not read the server's has not pulled.
    const deletedPull = await pullNamespaceFromServerResult<string[] | { ids?: string[] }>(
      'gallery-deleted-ids'
    );
    const serverDeleted = deletedPull.data;
    const serverDeletedIds = Array.isArray(serverDeleted)
      ? serverDeleted
      : Array.isArray(serverDeleted?.ids)
        ? serverDeleted.ids
        : [];
    if (serverDeletedIds.length > 0) {
      saveGalleryDeletedIds(mergeGalleryDeletedIds(loadGalleryDeletedIds(), serverDeletedIds));
      synced.push('gallery-deleted-ids');
    }
    // What this browser made while it waited, or since a try that failed, stays beside the
    // server's: these lists were replaced (#885).
    const historyOk = await readServerHistory();
    if (historyOk) synced.push('prompt-history');
    else noteSyncPush('prompt-history', false);
    const serverGallery = await pullNamespaceFromServer<ComfyGalleryEntry[]>('comfy-gallery');
    if (serverGallery) {
      const { mergeGalleryWithServer } = await import('../gallery/server-sync');
      await awaitFullGalleryHydration();
      const own = filterOutDeletedGalleryEntries(loadComfyGallery());
      const ownIds = new Set(own.map(entry => entry.id));
      const theirs = filterOutDeletedGalleryEntries(serverGallery);
      // What only the server has is taken as it is; what both have is compared, as on a used browser.
      const both = theirs.filter(entry => ownIds.has(entry.id));
      const { merged } = mergeGalleryWithServer(own, both);
      await saveComfyGalleryAsync(
        [...merged, ...theirs.filter(entry => !ownIds.has(entry.id))].sort(
          (a, b) => (b.completedAt ?? b.queuedAt ?? 0) - (a.completedAt ?? a.queuedAt ?? 0)
        )
      );
      synced.push('comfy-gallery');
    }
    // A failed pull is not an empty server: seeding it with this fresh profile's defaults
    // replaced the saved workflow library, characters and garments (studio-extras) in testing.
    const extrasPull = await pullNamespaceFromServerResult<StudioExtrasPayload>('studio-extras');
    const serverExtras = extrasPull.ok ? await loadStudioExtrasFromServer() : null;
    let keptLocalEdits = 0;
    if (serverExtras) {
      // Records this browser has that the server may not yet (a Cast member imported just before
      // a reload) are merged in, not replaced, and pushed once the pull is done.
      const localBefore = collectStudioExtras();
      const { apply, ownRecords } = extrasForEmptyStartup(localBefore, serverExtras);
      keptLocalEdits =
        withLocalWritesPreserved(pullStartedAt, () => applyStudioExtras(apply)) +
        (ownRecords ? 1 : 0);
      joinServerStories(serverExtras);
      if (heldBefore) {
        noteReplacedOnLoad(
          replacedOnLoad(localBefore, serverExtras, collectStudioExtras(), heldEdits)
        );
      }
      synced.push('studio-extras');
    } else if (extrasPull.ok) {
      await syncNamespaceToServer('studio-extras', collectStudioExtras());
      synced.push('studio-extras');
    }
    const settingsPull = await pullNamespaceFromServerResult<SettingsCache>('settings-cache');
    const serverSettings = settingsPull.data;
    let keptSettingsEdits = false;
    if (serverSettings?.shared) {
      // Settings changed on this page while the pulls ran are kept (mergeStartupServerSettings).
      const current = loadSettingsCache();
      // The server's Cast list is in by now: a linked Cast removed on another device isn't kept open.
      const noted = castFromLink();
      const link = getCharacter(String(noted?.activeCharacterId ?? '')) ? noted : null;
      keptSettingsEdits =
        Object.keys(keptForLinkedCast(link, { ...current.shared }, serverSettings.shared)).length >
          0 ||
        [settingsBeforePull, storedBeforePull].some(
          before => JSON.stringify(before.shared ?? {}) !== JSON.stringify(current.shared ?? {})
        );
      saveSettingsCache(
        settingsWithLocalSecrets(
          mergeStartupServerSettings(
            settingsBeforePull,
            current,
            serverSettings,
            storedBeforePull,
            link
          ),
          current
        )
      );
    } else if (settingsPull.ok) {
      // The server really has no settings yet — seed it. A failed pull must not: this fresh
      // profile's copy has no maps, and pushing it replaced the server's.
      await syncNamespaceToServer('settings-cache', loadSettingsCache());
    }
    if (settingsPull.ok && extrasPull.ok && deletedPull.ok) {
      markSettingsSyncedWithServer();
      clearLocalResetPullFirst();
      if (keptLocalEdits > 0 || keptSettingsEdits) {
        scheduleAutoPushStorage();
      }
      // Tried again with nothing edited, as a push that failed is.
      if (!historyOk) scheduleAutoPushRetry();
    }
    synced.push('settings-cache');
    return { synced, conflicts: [], skipped: false, pulledIntoEmpty: synced.length > 0 };
  }

  const { pullAndMergeGalleryFromServer } = await import('../gallery/server-sync');
  const galleryPull = await pullAndMergeGalleryFromServer();

  const settingsPull = await pullNamespaceFromServerResult<SettingsCache>('settings-cache');
  const serverSettings = settingsPull.data;
  const extrasReachable = (await pullNamespaceFromServerResult<unknown>('studio-extras')).ok;
  // The deletion list as well (#410 review): see the empty path above.
  if (settingsPull.ok && extrasReachable && galleryPull.deletedListPulled) {
    markSettingsSyncedWithServer();
  }
  // Read after the waits above: what was changed on the page meanwhile is in it.
  const localSettings = loadSettingsCache();
  if (
    serverSettings?.shared &&
    localSessionStackLooksEmpty(localSettings.shared as Record<string, unknown>)
  ) {
    // With no Cast open on one side the server's face picture is nobody else's, unless a Cast was
    // opened here since the start began. Keep the settings' own time so start-up doesn't make an
    // old copy look newer than the server's (#716).
    const latestLocal = loadSettingsCache();
    const looseFace =
      (settingsBeforePull.shared.activeCharacterId ?? '') ===
      (latestLocal.shared.activeCharacterId ?? '');
    saveSettingsCache(applyServerSessionStack(latestLocal, serverSettings, { looseFace }), {
      keepTime: true,
    });
  }

  const localExtras = collectStudioExtras();
  const serverExtras = await loadStudioExtrasFromServer();
  if (
    serverExtras &&
    localStudioExtrasLooksEmpty(localExtras) &&
    !localStudioExtrasLooksEmpty(serverExtras)
  ) {
    // Records only this browser has (a pose saved before a push went out) are merged in.
    const { apply } = extrasForEmptyStartup(localExtras, serverExtras);
    withLocalWritesPreserved(pullStartedAt, () => applyStudioExtras(apply));
  } else if (serverExtras) {
    // A device with its own data still takes the other device's Cast and stories, record by
    // record (before: it kept its whole Cast and pushed it back over the server's).
    withLocalWritesPreserved(pullStartedAt, () => {
      mergeServerRecordListsIntoLocal(serverExtras);
    });
  }
  if (serverExtras) joinServerStories(serverExtras);

  // The settings or studio-extras pull failed: this page has not pulled, so it pushes nothing —
  // the merge below sent this browser's copies wherever the server's could not be read (#402).
  if (!isSettingsSyncedWithServer()) {
    return { synced: [], conflicts: [], skipped: false, pulledIntoEmpty: galleryPull.changed };
  }

  // The history is merged here and sent by pushPromptHistory. One that couldn't be read would look
  // empty, and this browser's would replace it (#886).
  await readServerHistory();
  const conflicts = (await probeStorageConflicts()).filter(
    conflict => conflict.namespace !== 'prompt-history'
  );
  if (!conflicts.some(conflict => conflict.namespace === 'settings-cache')) {
    joinServerToolRecords(serverSettings);
  }
  if (conflicts.length === 0) {
    // Still push extras/settings so durable prefs stay backed up even without conflicts.
    await autoPushStorageDebounced();
    return {
      synced: [...SYNC_NAMESPACES],
      conflicts: [],
      skipped: false,
      pulledIntoEmpty: galleryPull.changed,
    };
  }

  const choices: Partial<Record<StorageNamespace, MergeChoice>> = {};
  for (const conflict of conflicts) {
    if (conflict.namespace === 'studio-extras') {
      choices[conflict.namespace] = localStudioExtrasLooksEmpty(collectStudioExtras())
        ? 'server'
        : 'local';
    } else if (conflict.namespace === 'settings-cache') {
      choices[conflict.namespace] = 'merge';
    } else {
      choices[conflict.namespace as StorageNamespace] = suggestMergeChoice(conflict);
    }
  }
  const result = await applyStorageMerge(choices, storedBeforePull);
  if (choices['settings-cache']) joinServerToolRecords(null);
  if (!(await pushPromptHistory())) scheduleAutoPushRetry();
  return {
    synced: result.synced,
    conflicts: [],
    skipped: false,
    pulledIntoEmpty: galleryPull.changed,
  };
}

/**
 * What a start that took the server's copy first replaced of this browser's own (#411): the plain
 * fields whose keys an earlier page wrote while its pushes were held (`held`) and whose value the
 * server's copy changed. With no list of held keys (an older build set the mark, or it can't be
 * read), only that something may have been, when any plain field changed.
 */
export function replacedOnLoad(
  before: StudioExtrasPayload,
  server: StudioExtrasPayload,
  after: StudioExtrasPayload,
  held: readonly string[] | null
): SyncStatus['replacedOnLoad'] | null {
  const value = (payload: StudioExtrasPayload, field: string) =>
    JSON.stringify((payload as Record<string, unknown>)[field] ?? null);
  const replaced = (field: string) =>
    value(before, field) !== value(server, field) && value(after, field) !== value(before, field);
  const plain = Object.keys(studioExtrasPlainFieldLoaders());
  if (held === null) return plain.some(replaced) ? { unknown: true } : null;
  const keyFields = studioExtrasKeyFields();
  const fields = [
    ...new Set(held.map(key => keyFields.get(key)).filter((f): f is string => Boolean(f))),
  ].filter(field => plain.includes(field) && replaced(field));
  return fields.length ? { names: fields.map(studioExtrasFieldLabel) } : null;
}

/**
 * The server's history isn't read and merged on this page yet. A push replaces its whole list, so a
 * push reads it first; if it can't be read only the history waits, and is tried with every push.
 */
let historyUnread = true;

/**
 * One read at a time, for the start and the pushes alike: each compares the answer with the history
 * as its read began, and a second one would bring back what was removed since the first.
 */
let historyRead: Promise<boolean> | null = null;
function readServerHistory(): Promise<boolean> {
  historyRead ??= readServerHistoryOnce().finally(() => {
    historyRead = null;
  });
  return historyRead;
}

/** Reads the server's history and merges it with this browser's. False: it couldn't be read. */
async function readServerHistoryOnce(): Promise<boolean> {
  const before = loadPromptHistoryStore();
  const pull = await pullNamespaceFromServerResult('prompt-history', before);
  if (!pull.ok) return false;
  historyUnread = false;
  // `before` itself: the server has the same.
  if (!pull.data || pull.data === before) return true;
  const own = loadPromptHistoryStore();
  const merged = own.length ? mergeArraysById(own, pull.data, newerHistoryEntry) : pull.data;
  if (merged.length !== own.length || merged.some((entry, index) => entry !== own[index])) {
    savePromptHistoryStore(merged);
    window.dispatchEvent(new Event('prompt-history-updated'));
  }
  return true;
}

async function pushPromptHistory(): Promise<boolean> {
  if (historyUnread && !(await readServerHistory())) {
    // Settings → Server storage says that the history isn't synced.
    noteSyncPush('prompt-history', false);
    return false;
  }
  // "Reset local data" since this push began: the emptied list isn't sent.
  if (!isSettingsSyncedWithServer()) return false;
  return syncNamespaceToServer('prompt-history', loadPromptHistoryStore());
}

export async function autoPushStorageDebounced(): Promise<void> {
  const health = await fetch('/api/health')
    .then(response => response.json())
    .catch(() => null);
  if (!(health as { storage?: { enabled?: boolean } } | null)?.storage?.enabled) {
    return;
  }
  await initAppDb();
  // Until this page has pulled from the server, its copies may be a fresh profile's defaults —
  // pushing those replaced the server's settings maps and studio-extras (workflow library,
  // characters, garments). Nothing is pushed before a successful startup pull.
  if (!isSettingsSyncedWithServer()) {
    return;
  }
  // Settings and studio-extras (Cast, stories, libraries) first and together: a page being
  // hidden or closed may not live through the gallery and history uploads that came before.
  const [settingsOk, extrasOk] = await Promise.all([
    syncNamespaceToServer('settings-cache', loadSettingsCache()),
    syncNamespaceToServer('studio-extras', collectStudioExtras()),
  ]);
  if (settingsOk) {
    clearSettingsPushPending();
  }
  const results = [
    settingsOk,
    extrasOk,
    await syncNamespaceToServer('gallery-deleted-ids', loadGalleryDeletedIds()),
    await pushPromptHistory(),
    await syncNamespaceToServer('comfy-gallery', loadComfyGallery()),
  ];
  // A failed push waited for the next edit; with nothing edited the server stayed behind.
  if (results.includes(false)) {
    scheduleAutoPushRetry();
  }
}

export type SavedWorkPushResult =
  /** Settings and studio extras are on the server as they are now. */
  | { pushed: true }
  /**
   * They may not be: this page has not pulled from the server yet (nothing is pushed before
   * that), or the push failed. A reader of the server's copy says it may be behind.
   */
  | { pushed: false; reason: 'not-synced' | 'failed' };

/**
 * Push the settings and studio extras now and wait (Gallery "Where it's used", 2026-12-10): a
 * lookup on the server must see the edit made a moment ago, not wait for the debounce. The
 * page-exit flush can't be awaited and its keepalive body is capped at 64 KB.
 * `restored`: it is a backup just restored, whose Shorts go over newer ones on the server.
 */
export async function pushSavedWorkNow({
  restored = false,
}: { restored?: boolean } = {}): Promise<SavedWorkPushResult> {
  if (!isSettingsSyncedWithServer()) return { pushed: false, reason: 'not-synced' };
  const [settingsOk, extrasOk] = await Promise.all([
    syncNamespaceToServer('settings-cache', loadSettingsCache(), Date.now, { restored }),
    syncNamespaceToServer('studio-extras', collectStudioExtras()),
  ]);
  if (settingsOk) clearSettingsPushPending();
  return settingsOk && extrasOk ? { pushed: true } : { pushed: false, reason: 'failed' };
}

let retryTimer: ReturnType<typeof setTimeout> | null = null;
const PUSH_RETRY_MS = 60_000;

function scheduleAutoPushRetry(): void {
  if (typeof window === 'undefined' || retryTimer) return;
  retryTimer = setTimeout(() => {
    retryTimer = null;
    scheduleAutoPushStorage();
  }, PUSH_RETRY_MS);
}

let pushTimer: ReturnType<typeof setTimeout> | null = null;
/** When the first write since the last push was scheduled. */
let pushPendingSince: number | null = null;
const PUSH_QUIET_MS = 5000;
/**
 * Longest a change waits for the server. Every write restarted the 5 s wait, and a Day or Story
 * that is rendering writes progress every second or two — nothing reached the server until the
 * page went quiet, and a tab closed soon after the renders left the server without the stills.
 */
const PUSH_MAX_WAIT_MS = 20_000;

/** Delay before the next push: the quiet wait, capped by how long the oldest change has waited. */
export function autoPushDelayMs(now: number, pendingSince: number | null): number {
  if (pendingSince == null) return PUSH_QUIET_MS;
  return Math.max(0, Math.min(PUSH_QUIET_MS, pendingSince + PUSH_MAX_WAIT_MS - now));
}

/**
 * Push now instead of waiting out the quiet period: the page is going away (closed, reloaded,
 * or hidden — a phone tab hidden may never come back). An edit made in the last few seconds
 * before closing the tab never reached the server.
 */
export function flushAutoPushStorage(): void {
  if (!pushTimer) return;
  clearTimeout(pushTimer);
  pushTimer = null;
  pushPendingSince = null;
  void Promise.all([
    startPageExitPush({
      synced: isSettingsSyncedWithServer(),
      push: syncNamespaceToServer,
      settings: loadSettingsCache,
      extras: collectStudioExtras,
    }),
    autoPushStorageDebounced(),
  ]).finally(() => {
    if (!pushTimer) noteSyncPending(false);
  });
}

/**
 * The page is going away: send settings and studio-extras in this same tick. The full push
 * first awaits `/api/health`, and a page navigating away (a link, `location.assign`, reload)
 * never got past that — the welcome's goal pick was lost, and the next page's pull brought the
 * welcome back. Small bodies go as keepalive (storage-sync), so they outlive the page.
 */
export function startPageExitPush(deps: {
  synced: boolean;
  push: (namespace: StorageNamespace, data: unknown) => Promise<boolean>;
  settings: () => unknown;
  extras: () => unknown;
}): Promise<boolean[]> {
  // Before the startup pull these are a fresh profile's defaults — never pushed (see above).
  if (!deps.synced) return Promise.resolve([]);
  return Promise.all([
    deps.push('settings-cache', deps.settings()),
    deps.push('studio-extras', deps.extras()),
  ]);
}

let flushListening = false;
function listenForPageHide(): void {
  if (
    flushListening ||
    typeof window === 'undefined' ||
    typeof window.addEventListener !== 'function' ||
    typeof document === 'undefined' ||
    typeof document.addEventListener !== 'function'
  ) {
    return;
  }
  flushListening = true;
  window.addEventListener('pagehide', flushAutoPushStorage);
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'hidden') flushAutoPushStorage();
  });
}

/**
 * Drop the pushes this page has waiting ("Reset local data": what they would send is this
 * browser's cleared copy). The next push is scheduled by the next write, and still waits for a
 * pull (isSettingsSyncedWithServer).
 */
export function cancelScheduledAutoPush(): void {
  if (pushTimer) clearTimeout(pushTimer);
  if (retryTimer) clearTimeout(retryTimer);
  pushTimer = null;
  retryTimer = null;
  pushPendingSince = null;
  noteSyncPending(false);
}

export function scheduleAutoPushStorage(): void {
  if (typeof window === 'undefined') {
    return;
  }
  listenForPageHide();
  if (pushTimer) {
    clearTimeout(pushTimer);
  }
  const now = Date.now();
  const delay = autoPushDelayMs(now, pushPendingSince);
  pushPendingSince ??= now;
  noteSyncPending(true);
  pushTimer = setTimeout(() => {
    pushTimer = null;
    pushPendingSince = null;
    void autoPushStorageDebounced().finally(() => {
      if (!pushTimer) noteSyncPending(false);
    });
  }, delay);
}

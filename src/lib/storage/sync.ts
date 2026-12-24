import type { StorageNamespace } from './namespaces';
import { SYNC_STORAGE_NAMESPACES } from './namespaces';
import { getSyncStatus, noteSyncPull, noteSyncPush, refusedSave } from './sync-status';
import { bytesIfNear, saveLimits, utf8Bytes } from './save-size';
import { fitsKeepalive } from './keepalive-size';
import { galleryEntriesForSync } from '../gallery/adult-check';
import type { ComfyGalleryEntry } from '../gallery/comfyui-gallery-entry';
import { extrasWithoutSecrets, settingsWithoutSecrets } from '../settings/secret-fields';

/**
 * What this tab last pulled from or pushed to the server, per namespace. Every save schedules a
 * push of every namespace, so a page load re-uploaded the ~13 MB it had just pulled (gallery,
 * history, settings). An upload identical to the server's copy is skipped.
 */
const serverFingerprints = new Map<StorageNamespace, string>();

type PullResult = { ok: boolean; data: unknown };

/** One startup sync asked for the same namespace up to three times (~22 MB on a returning load). */
let pullMemo: Map<StorageNamespace, Promise<PullResult>> | null = null;

/** Server-side these are rows re-sorted on read, so the order a tab holds them in is not a change. */
const UNORDERED_NAMESPACES = new Set<StorageNamespace>(['comfy-gallery', 'gallery-deleted-ids']);

function fingerprintText(namespace: StorageNamespace, data: unknown): string {
  if (Array.isArray(data) && UNORDERED_NAMESPACES.has(namespace)) {
    return data
      .map(entry => JSON.stringify(entry))
      .sort()
      .join('\n');
  }
  if (data && typeof data === 'object' && !Array.isArray(data) && 'updatedAt' in data) {
    // studio-extras is re-stamped on every collect; a new stamp alone is not new content.
    const { updatedAt: _updatedAt, ...rest } = data as Record<string, unknown>;
    return JSON.stringify(rest);
  }
  return JSON.stringify(data) ?? '';
}

/** FNV-1a over the serialized payload, plus its length. */
export function storageFingerprint(namespace: StorageNamespace, data: unknown): string {
  const text = fingerprintText(namespace, data);
  let hash = 0x811c9dc5;
  for (let index = 0; index < text.length; index += 1) {
    hash ^= text.charCodeAt(index);
    hash = Math.imul(hash, 0x01000193);
  }
  return `${text.length}:${(hash >>> 0).toString(36)}`;
}

function noteServerCopy(namespace: StorageNamespace, data: unknown): void {
  if (data === null || data === undefined) {
    serverFingerprints.delete(namespace);
    return;
  }
  serverFingerprints.set(namespace, storageFingerprint(namespace, data));
}

/** Test hook: forget what the server is known to hold. */
export function resetServerStorageFingerprints(): void {
  serverFingerprints.clear();
}

/**
 * What a push sends: gallery entries held or withheld by the adult-appearance gate go as bare
 * stubs (the server deletes its copy), never with their prompt or images.
 */
function syncPayload<T>(namespace: StorageNamespace, data: T): T {
  if (namespace === 'comfy-gallery' && Array.isArray(data)) {
    return galleryEntriesForSync(data as unknown as ComfyGalleryEntry[]) as unknown as T;
  }
  return withoutSyncSecrets(namespace, data);
}

/**
 * Settings and studio-extras with no credentials (settings/secret-fields.ts): never pushed, and
 * a server copy from before this still holding them is read as if it had none.
 */
function withoutSyncSecrets<T>(namespace: StorageNamespace, data: T): T {
  if (!data || typeof data !== 'object' || Array.isArray(data)) return data;
  if (namespace === 'settings-cache') return settingsWithoutSecrets(data as object) as T;
  if (namespace === 'studio-extras') return extrasWithoutSecrets(data as object) as T;
  return data;
}

/**
 * A namespace the server refused because its adult check record can't be read (503,
 * `adultRegisterUnreadable`): not pushed again before this time — about once a minute, whatever
 * is edited meanwhile (the retry in auto-storage-sync.ts comes back then).
 */
const unreadableUntil = new Map<StorageNamespace, number>();
export const ADULT_UNREADABLE_PUSH_BACKOFF_MS = 60_000;

/** Test hook. */
export function resetStoragePushBackoff(): void {
  unreadableUntil.clear();
}

/** How long a save a proxy refused as too big (413) waits before one of that size goes again. */
export const PROXY_REFUSED_PUSH_BACKOFF_MS = 10 * 60_000;

export async function syncNamespaceToServer<T>(
  namespace: StorageNamespace,
  rawData: T,
  now: () => number = Date.now,
  /** A person asked for this save: it doesn't wait out a proxy's refusal, whose limit may be raised. */
  byHand = false
): Promise<boolean> {
  const data = syncPayload(namespace, rawData);
  const fingerprint = storageFingerprint(namespace, data);
  const refused = refusedSave(getSyncStatus(), namespace);
  if (serverFingerprints.get(namespace) === fingerprint) {
    // A size noted before may be of another copy (refused, or since replaced by the server's).
    const noted = getSyncStatus().size?.[namespace];
    const size = noted ? bytesIfNear(JSON.stringify({ namespace, data })) : undefined;
    noteSyncPush(namespace, true, now(), undefined, size);
    return true;
  }
  if ((unreadableUntil.get(namespace) ?? 0) > now()) return false;
  const body = JSON.stringify({ namespace, data });
  const size = bytesIfNear(body);
  if (size > saveLimits.max) {
    // Never sent: the server would get it cut off.
    noteSyncPush(namespace, false, now(), 'too-big', size);
    return false;
  }
  if (
    !byHand &&
    refused?.refused === 'proxy' &&
    Math.abs(now() - refused.at) < PROXY_REFUSED_PUSH_BACKOFF_MS &&
    utf8Bytes(body) >= refused.bytes
  ) {
    return false;
  }
  try {
    const response = await fetch('/api/storage', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body,
      // Small pushes outlive the page (a push started as the tab closes); browsers cap keepalive
      // bodies at 64 KiB, so bigger ones go as a normal request.
      keepalive: fitsKeepalive(body),
    });
    if (response.ok) {
      serverFingerprints.set(namespace, fingerprint);
      unreadableUntil.delete(namespace);
    }
    pullMemo?.delete(namespace);
    const unreadable =
      response.status === 503 &&
      Boolean(
        ((await response.json().catch(() => null)) as { adultRegisterUnreadable?: boolean } | null)
          ?.adultRegisterUnreadable
      );
    if (unreadable) unreadableUntil.set(namespace, now() + ADULT_UNREADABLE_PUSH_BACKOFF_MS);
    const tooBigForProxy = response.status === 413;
    noteSyncPush(
      namespace,
      response.ok,
      now(),
      unreadable ? 'adult-register-unreadable' : tooBigForProxy ? 'proxy' : undefined,
      tooBigForProxy ? utf8Bytes(body) : size
    );
    return response.ok;
  } catch {
    // No answer: the server may or may not have it.
    const sent = utf8Bytes(body);
    noteSyncPush(namespace, false, now(), sent >= saveLimits.big ? 'unclear' : undefined, sent);
    return false;
  }
}

/** Runs `fn` with repeat pulls of a namespace sharing the first response (a push resets it). */
export async function withStoragePullMemo<T>(fn: () => Promise<T>): Promise<T> {
  const previous = pullMemo;
  pullMemo = previous ?? new Map();
  try {
    return await fn();
  } finally {
    pullMemo = previous;
  }
}

async function fetchNamespace(
  namespace: StorageNamespace,
  localCopy: unknown
): Promise<PullResult> {
  try {
    // With a local copy, the server answers "unchanged" instead of resending it (gallery ~9 MB).
    // Compared as the server would hold it: without this browser's credentials.
    const ifMatch =
      localCopy === undefined || localCopy === null
        ? ''
        : `&ifMatch=${encodeURIComponent(storageFingerprint(namespace, withoutSyncSecrets(namespace, localCopy)))}`;
    const response = await fetch(
      `/api/storage?namespace=${encodeURIComponent(namespace)}${ifMatch}`,
      { method: 'PUT' }
    );
    if (!response.ok) {
      return { ok: false, data: null };
    }
    const payload = (await response.json()) as { data?: unknown; unchanged?: boolean };
    const data = payload.unchanged && ifMatch ? localCopy : payload.data;
    // The copy as it is, so a server copy that still holds credentials is pushed over (cleaned).
    noteServerCopy(
      namespace,
      payload.unchanged && ifMatch ? withoutSyncSecrets(namespace, data) : data
    );
    noteSyncPull(true);
    return { ok: true, data: withoutSyncSecrets(namespace, data) ?? null };
  } catch {
    return { ok: false, data: null };
  }
}

function pullNamespace(namespace: StorageNamespace, localCopy: unknown): Promise<PullResult> {
  const memo = pullMemo;
  const shared = memo?.get(namespace);
  if (shared) {
    return shared;
  }
  const request = fetchNamespace(namespace, localCopy).then(result => {
    // A failed pull is retried by the next caller, not replayed.
    if (!result.ok) {
      memo?.delete(namespace);
    }
    return result;
  });
  memo?.set(namespace, request);
  return request;
}

/**
 * Pull that tells a failed request apart from an empty namespace. Callers that seed the server
 * from local data must only do so on `ok` — a 401 / network error used to read as "server is
 * empty" and a fresh profile's map-less settings were pushed over the real ones.
 *
 * `localCopy` (optional) is what this tab holds; when the server's copy matches it, the server
 * skips the download and the local copy is returned as the server's.
 */
export async function pullNamespaceFromServerResult<T>(
  namespace: StorageNamespace,
  localCopy?: T
): Promise<{ ok: boolean; data: T | null }> {
  return (await pullNamespace(namespace, localCopy)) as { ok: boolean; data: T | null };
}

export async function pullNamespaceFromServer<T>(
  namespace: StorageNamespace,
  localCopy?: T
): Promise<T | null> {
  return (await pullNamespace(namespace, localCopy)).data as T | null;
}

export function serverStorageStatus(): {
  enabled: boolean;
  namespaces: StorageNamespace[];
} {
  return {
    enabled: false,
    namespaces: [...SYNC_STORAGE_NAMESPACES],
  };
}

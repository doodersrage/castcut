import { appDb } from '../app/db';
import { COMFYUI_GALLERY_KEY } from '../gallery/comfyui-gallery-storage-meta';
import { mergeSessionLoraIdsByModel } from '../model/lora-map';
import { DURABLE_BROWSER_SYNC_KEYS } from './durable-sync-keys';
import { sameShape, withEarlyEdit, type EditAge, type OlderPart } from './early-edits';
import { noteHeldEdit } from './held-edits';
import { isLocalResetPullFirst } from './reset-pull-first';
import { getSyncStatus } from './sync-status';

const cache = new Map<string, unknown>();
const dirtyKeys = new Set<string>();
let ready = false;
/** Everything saved here was read: not so when a read failed, though `ready` is set then too. */
let savedWorkRead = false;
/** The Gallery's own table couldn't be read (gallery/db-store.ts). */
let galleryUnread = false;
let readyPromise: Promise<void> | null = null;
let persistTimer: ReturnType<typeof setTimeout> | null = null;
let flushListenersAttached = false;
let lastSavedAt: number | null = null;
let lastError: string | null = null;
const PERSIST_DEBOUNCE_MS = 350;
/** Nested apply from server pull — avoid scheduling a push storm. */
let suppressDurableSyncPush = 0;

export const BROWSER_STORAGE_HEALTH_EVENT = 'browser-storage-health';

export type BrowserStorageHealth = {
  ready: boolean;
  lastSavedAt: number | null;
  lastError: string | null;
  dirtyCount: number;
  /** The saved work couldn't be read: nothing can be saved until the page is loaded again. */
  unread: boolean;
  /** Saves asked of the page since. */
  refusedSaves: number;
  /** Unsaved edits not put onto what is stored, as that isn't the list or record it should be. */
  editsLeftOut: number;
  /** Unsaved edits of something changed or deleted again since, later: that stays. */
  editsOlder: number;
};

/**
 * Storage health as the server renders it: not ready, nothing saved. A page's hydration render
 * must show this too (useBrowserStorageHealth), or it differs from the server HTML.
 */
export const BROWSER_STORAGE_HEALTH_SERVER_SNAPSHOT: BrowserStorageHealth = Object.freeze({
  ready: false,
  lastSavedAt: null,
  lastError: null,
  dirtyCount: 0,
  unread: false,
  refusedSaves: 0,
  editsLeftOut: 0,
  editsOlder: 0,
});

function notifyBrowserStorageHealth(): void {
  if (typeof window === 'undefined' || typeof window.dispatchEvent !== 'function') {
    return;
  }
  window.dispatchEvent(new Event(BROWSER_STORAGE_HEALTH_EVENT));
}

export function getBrowserStorageHealth(): BrowserStorageHealth {
  return {
    ready,
    lastSavedAt,
    lastError,
    dirtyCount: dirtyKeys.size,
    unread: isSavedWorkUnread(),
    refusedSaves,
    editsLeftOut,
    editsOlder,
  };
}

/** Theme/ambient/density only — small keys read before paint. */
const SYNC_LOCALSTORAGE_KEYS = new Set([
  'comfy-app-theme-v1',
  'comfy-ambient-intensity-v1',
  'comfy-ui-density-v1',
  'comfy-calm-ui-v1',
]);

/**
 * Tiny preference sidecars — always mirror to localStorage so critical toggles
 * survive IndexedDB quota/errors and reload even when the main settings blob fails.
 */
const CRITICAL_LOCALSTORAGE_MIRROR_KEYS = new Set([
  'comfy-use-system-workflows-v1',
  'comfy-session-lora-prefs-v1',
]);

/**
 * Large or authoritative app data — IndexedDB only when Dexie is available.
 * Never mirror to localStorage (quota failures were wiping settings on refresh).
 */
export const IDB_ONLY_KEYS = new Set([
  'comfy-prompt-tool-settings-v1',
  'comfy-prompt-tool-settings-tools-v1',
  'comfy-prompt-tool-settings-plugins-v1',
  'comfy-prompt-tool-settings-maps-v1',
  'comfy-prompt-tool-history-v1',
  'comfyui-settings-v4',
  'comfy-onboarding-v2',
  'comfy-use-system-workflows-v1',
  'comfy-session-lora-prefs-v1',
  // Screenplays (day/scene-script-store.ts): megabytes at most, never in localStorage.
  'castcut-scene-scripts-v1',
]);

/**
 * Keys that code reads and writes straight in localStorage, not through readBrowserValue /
 * writeBrowserValue. This module leaves them alone: they are never moved into IndexedDB, and an
 * IndexedDB copy an older version made of one is never written back over it. Until this list
 * existed, every load moved them and the next load put the first moved value back, so each of
 * these kept resetting. A file that writes localStorage directly must list its key here
 * (raw-localstorage-keys.test.ts checks).
 */
export const RAW_LOCALSTORAGE_KEYS = new Set([
  'plate-stance-nudge-dismissed',
  'castcut-pose-editor-mode-v1',
  'comfy-pose-editor-backdrop-v1',
  'comfy-pose-editor-start-ghost-v1',
  'comfy-pose-editor-backdrop-opacity-v1',
  'plate-check-v1',
  'castcut-reference-checks-v1',
  'castcut.comfyInventoryFingerprint.v1',
  'castcut-run-lock-v1',
  'comfy-gallery-manage-v1',
  'comfy-gallery-session-v1',
  'gallery-stacks-v1',
  'castcut.poseLibrary.v1',
  'castcut.poseOutcomes.device',
  'comfy-prompt-sync-status-v1',
  'wardrobe-kit-recent-ids',
  'castcut-server-notice-seq-v1',
  'castcut-server-notice-said-v1',
  'castcut-autotag-after-run-v1',
  'castcut-local-reset-pull-first-v1',
  'castcut-held-edit-keys-v1',
  // Read only, in a build for the e2e harness (AutoStorageSyncInit): set by a spec.
  'castcut-e2e-startup-sync',
]);

/** Families of raw localStorage keys (one key per run). */
const RAW_LOCALSTORAGE_PREFIXES = [
  'castcut-server-run-seq:',
  'castcut-run-end-said:',
  // The review-set sheet (checks/review-sheet.ts): a page opened from disk, never the app's origin.
  'castcut-review-sheet:',
  // Edits still to be put onto the stored work (EARLY_EDITS_PREFIX below). An older version moves a
  // key it doesn't know into IndexedDB: this one takes it back out from there.
  'castcut-early-edits-v1:',
] as const;

export function isRawLocalStorageKey(key: string): boolean {
  return (
    RAW_LOCALSTORAGE_KEYS.has(key) ||
    RAW_LOCALSTORAGE_PREFIXES.some(prefix => key.startsWith(prefix))
  );
}

/** Keys loaded before the full KV table so settings/history hydrate sooner. */
const HOT_KV_KEYS = [
  'comfy-prompt-tool-settings-v1',
  'comfy-prompt-tool-settings-tools-v1',
  'comfy-prompt-tool-settings-plugins-v1',
  'comfy-prompt-tool-settings-maps-v1',
  'comfy-use-system-workflows-v1',
  'comfy-session-lora-prefs-v1',
  'comfyui-settings-v4',
  'comfy-prompt-tool-history-v1',
] as const;

function usesIndexedDbOnly(key: string): boolean {
  return Boolean(appDb) && IDB_ONLY_KEYS.has(key);
}

function readStorageUpdatedAt(value: unknown): number {
  if (!value || typeof value !== 'object') {
    return 0;
  }
  const updatedAt = (value as { updatedAt?: unknown }).updatedAt;
  return typeof updatedAt === 'number' && Number.isFinite(updatedAt) ? updatedAt : 0;
}

function readSystemWorkflowsSidecarFlag(value: unknown): boolean | null {
  if (value === '1' || value === 1 || value === true) {
    return true;
  }
  if (value === '0' || value === 0 || value === false) {
    return false;
  }
  return null;
}

const SESSION_LORA_PREFS_STORAGE_KEY = 'comfy-session-lora-prefs-v1';

type SessionLoraPrefsSidecar = {
  sessionActiveLoraIdsByModel?: Partial<Record<string, string[]>>;
  sessionLoraStrengthOverridesByModel?: Record<string, unknown>;
};

function asSessionLoraPrefsSidecar(value: unknown): SessionLoraPrefsSidecar | null {
  if (!value || typeof value !== 'object') {
    return null;
  }
  return value as SessionLoraPrefsSidecar;
}

function mergeSessionLoraPrefsSidecar(
  existing: unknown,
  incoming: unknown
): SessionLoraPrefsSidecar | null {
  const a = asSessionLoraPrefsSidecar(existing);
  const b = asSessionLoraPrefsSidecar(incoming);
  if (!a && !b) {
    return null;
  }
  // Incoming wins per model (including shorter / empty stacks) so unchecks stick.
  const byModel = mergeSessionLoraIdsByModel(
    a?.sessionActiveLoraIdsByModel,
    b?.sessionActiveLoraIdsByModel
  );
  const strength = {
    ...(a?.sessionLoraStrengthOverridesByModel ?? {}),
    ...(b?.sessionLoraStrengthOverridesByModel ?? {}),
  };
  const hasByModel = Object.keys(byModel).length > 0;
  const hasStrength = Object.keys(strength).length > 0;
  if (!hasByModel && !hasStrength) {
    return null;
  }
  return {
    ...(hasByModel ? { sessionActiveLoraIdsByModel: byModel } : {}),
    ...(hasStrength ? { sessionLoraStrengthOverridesByModel: strength } : {}),
  };
}

/** Prefer the value with the newest `updatedAt`; tie-break toward `incoming` (usually IDB). */
function pickNewerStorageValue(key: string, existing: unknown, incoming: unknown): unknown {
  if (key === 'comfy-use-system-workflows-v1') {
    const existingOn = readSystemWorkflowsSidecarFlag(existing);
    const incomingOn = readSystemWorkflowsSidecarFlag(incoming);
    if (existingOn === true || incomingOn === true) {
      return '1';
    }
    if (incomingOn === false) {
      return '0';
    }
    if (existingOn === false) {
      return '0';
    }
    return incoming ?? existing;
  }

  if (key === SESSION_LORA_PREFS_STORAGE_KEY) {
    return mergeSessionLoraPrefsSidecar(existing, incoming) ?? incoming ?? existing;
  }

  const existingAt = readStorageUpdatedAt(existing);
  const incomingAt = readStorageUpdatedAt(incoming);
  if (incomingAt > existingAt) {
    return incoming;
  }
  if (incomingAt < existingAt) {
    return existing;
  }
  return incoming;
}

function adoptStorageValue(key: string, incoming: unknown): void {
  if (incoming === undefined || dirtyKeys.has(key) || isRawLocalStorageKey(key)) {
    return;
  }
  const existing = cache.get(key);
  if (existing === undefined) {
    cache.set(key, incoming);
  } else {
    cache.set(key, pickNewerStorageValue(key, existing, incoming));
  }
  mirrorToLocalStorageIfAllowed(key);
}

function mirrorToLocalStorageIfAllowed(key: string): void {
  if (CRITICAL_LOCALSTORAGE_MIRROR_KEYS.has(key) || SYNC_LOCALSTORAGE_KEYS.has(key)) {
    const value = cache.get(key);
    if (value !== undefined) {
      writeLegacyLocalStorageValue(key, value);
    }
    return;
  }
  // An early save waits for what is stored (its journal keeps it if the page goes away).
  if (usesIndexedDbOnly(key) || earlyEdits.has(key)) {
    return;
  }
  const value = cache.get(key);
  if (value !== undefined) {
    writeLegacyLocalStorageValue(key, value);
  }
}

function readLegacyLocalStorageValue(key: string): unknown | undefined {
  if (typeof window === 'undefined') {
    return undefined;
  }

  const raw = window.localStorage.getItem(key);
  if (raw === null) {
    return undefined;
  }

  try {
    return JSON.parse(raw) as unknown;
  } catch {
    return raw;
  }
}

/** Null once written, else why not (quota, privacy mode). */
function writeLegacyLocalStorageValue(key: string, value: unknown): string | null {
  if (typeof window === 'undefined') {
    return null;
  }

  try {
    window.localStorage.setItem(key, typeof value === 'string' ? value : JSON.stringify(value));
    return null;
  } catch (error) {
    return saveErrorText(error);
  }
}

function saveErrorText(error: unknown): string {
  return (error instanceof Error && error.message) || 'Browser storage write failed';
}

function removeLegacyLocalStorageValue(key: string): void {
  if (typeof window === 'undefined') {
    return;
  }

  window.localStorage.removeItem(key);
}

export function isBrowserStorageReady(): boolean {
  return ready;
}

/** Resolves once IndexedDB KV (or legacy fallback) has finished hydrating. */
export function whenBrowserStorageReady(): Promise<void> {
  if (typeof window === 'undefined' || ready) {
    return Promise.resolve();
  }
  return initBrowserStorage();
}

/**
 * Whether what is saved here was read whole. Until then, and for this visit when a read failed, an
 * empty answer means "not known", not "none": nothing may be removed for being unused (#697), and
 * nothing written over it, here or on the server (#722).
 */
export function isSavedWorkLoaded(): boolean {
  return typeof window === 'undefined' || !appDb || (savedWorkRead && !galleryUnread);
}

/** A read failed: this page can't save until it is loaded again. */
export function isSavedWorkUnread(): boolean {
  return ready && !isSavedWorkLoaded();
}

/** No IndexedDB in this browser: nothing is stored there that a save could replace. */
const isNoIndexedDb = (error: unknown) => {
  // Dexie says the database is closed, with the reason inside.
  const { name, inner } = (error ?? {}) as { name?: unknown; inner?: { name?: unknown } };
  return name === 'MissingAPIError' || inner?.name === 'MissingAPIError';
};

/** How long a failed read waits before it is tried once more. */
export const READ_AGAIN_MS = 1_000;
let reopening: Promise<void> | null = null;

/** A database that failed to open, or was closed, stays closed until it is opened again. */
async function reopenAppDb(): Promise<void> {
  const db = appDb;
  if (!db || db.isOpen?.() !== false) return;
  reopening ??= (async () => {
    try {
      db.close();
      await db.open();
    } finally {
      reopening = null;
    }
  })();
  await reopening;
}

/** A read of the saved work, tried once more after a short wait: one passing error doesn't stop saving. */
export async function readSavedWork<T>(read: () => Promise<T>): Promise<T> {
  try {
    return await read();
  } catch (error) {
    if (isNoIndexedDb(error)) throw error;
    await new Promise(resolve => setTimeout(resolve, READ_AGAIN_MS));
    await reopenAppDb();
    return await read();
  }
}

/** The Gallery's table couldn't be read: the same as for the rest of the saved work. */
export function noteGalleryUnread(error: unknown): void {
  if (isNoIndexedDb(error) || galleryUnread) {
    return;
  }
  galleryUnread = true;
  notifyBrowserStorageHealth();
}

/** Keys the first, quick read has read: an edit of one is built on what is stored. */
const quickKeys = new Set<string>();
/** Keys replaced on purpose (withDeliberateSaves). */
const replacedKeys = new Set<string>();
const isKnownKey = (key: string) => quickKeys.has(key) || replacedKeys.has(key);
let deliberate = 0;

/**
 * "Reset local data": it replaces what is stored whether or not it could be read, and is the way
 * out when it can't be. Restoring a backup or taking the server's copy is refused then
 * (unread-work.ts): what is stored may be whole, and newer.
 */
export function withDeliberateSaves<T>(fn: () => T): T {
  deliberate += 1;
  try {
    return fn();
  } finally {
    deliberate -= 1;
  }
}

/** Whether a save of `key` now reaches the browser's storage. Refused ones are counted and said. */
export function maySave(key: string): boolean {
  if (deliberate > 0) {
    replacedKeys.add(key);
    earlyEdits.delete(key);
  }
  if (!isSavedWorkUnread() || replacedKeys.has(key)) {
    return true;
  }
  refusedSaves += 1;
  notifyBrowserStorageHealth();
  return false;
}
let refusedSaves = 0;
let editsLeftOut = 0;
let editsOlder = 0;

/**
 * Keys saved before the saved work had loaded, each with what could be read of it then. The value
 * is the cache's: one per key, however many saves.
 */
const earlyEdits = new Map<string, { base: unknown }>();
/**
 * What a store's loader answers when nothing can be read, if that isn't empty: its defaults. A save
 * made then carries them, and they are not edits. Called with the key out of the cache.
 */
const emptyViews = new Map<string, () => unknown>();

/** Every store whose loader fills in defaults registers here (early-edit-defaults.test.ts). */
export function registerEmptyView(key: string, view: () => unknown): void {
  emptyViews.set(key, view);
}

function noteEarlyEdit(key: string): void {
  if (!appDb || savedWorkRead || isKnownKey(key) || earlyEdits.has(key)) {
    return;
  }
  // From localStorage again: the copy handed out may have been changed in place.
  const readable = !usesIndexedDbOnly(key) || CRITICAL_LOCALSTORAGE_MIRROR_KEYS.has(key);
  const mirror = readable ? readLegacyLocalStorageValue(key) : undefined;
  const edit: { base: unknown } = { base: mirror };
  earlyEdits.set(key, edit);
  const view = emptyViews.get(key);
  if (!view) return;
  // What the store made of that copy, or of nothing: a loader may tidy what it reads.
  const had = cache.has(key);
  const value = cache.get(key);
  cache.delete(key);
  try {
    edit.base = structuredClone(view());
  } catch {
    // The copy as it is, then.
  }
  if (had) cache.set(key, value);
  else cache.delete(key);
}

/** The early saves out of the way of the stored values; the answer puts them onto those. */
function liftEarlyEdits(): () => void {
  const edits = [...earlyEdits].map(([key, { base }]) => {
    const edit = { key, base, value: cache.get(key), at: localWriteAt.get(key) };
    cache.delete(key);
    dirtyKeys.delete(key);
    localWriteAt.delete(key);
    return edit;
  });
  earlyEdits.clear();
  return () => {
    const leftOut: UnsavedWrite[] = [];
    const older: OlderEdit[] = [];
    for (const { key, base, value, at } of edits) {
      if (!sameShape(cache.get(key), value)) {
        editsLeftOut += 1;
        leftOut.push({ key, value, early: { base }, said: true });
        continue;
      }
      addEarlyEdit({ key, base, value, at: at ?? Date.now() }, older);
      dirtyKeys.add(key);
      if (at !== undefined) localWriteAt.set(key, at);
      mirrorToLocalStorageIfAllowed(key);
    }
    keepLeftOut(leftOut, Date.now());
    keepOlder(older, Date.now());
  };
}

/** Puts one early edit onto what is stored; what is stored later than it stays, and is noted. */
function addEarlyEdit(
  edit: { key: string; base: unknown; value: unknown; at: number },
  older: OlderEdit[],
  storedLater = false
): void {
  const { key, base, value, at } = edit;
  const stored = cache.get(key);
  const age: EditAge = { at, storedLater, older: [] };
  if (value !== undefined) {
    cache.set(key, withEarlyEdit(base, value, stored, age));
  } else if (stored !== undefined && (storedLater || readStorageUpdatedAt(stored) > at)) {
    age.older.push({ path: [], removed: true });
  } else {
    cache.delete(key);
  }
  if (age.older.length > 0) older.push({ key, parts: age.older });
}

export function resetBrowserStorageCache(): void {
  cache.clear();
  savedWorkRead = false;
  galleryUnread = false;
  quickKeys.clear();
  replacedKeys.clear();
  earlyEdits.clear();
  refusedSaves = 0;
  editsLeftOut = 0;
  editsOlder = 0;
  dirtyKeys.clear();
  localWriteAt.clear();
  // No Dexie (SSR / unit tests): there is nothing to hydrate — treat as ready so
  // settings writes are not refused. Real browsers keep ready=false until init.
  ready = !appDb;
  readyPromise = null;
  // A fresh page, as far as the journal and the flush listeners go (tests only).
  inFlightKeys.clear();
  failedKeys.clear();
  galleryRefused = false;
  galleryCopyWritten = undefined;
  lastError = null;
  journalId = null;
  journalWritten = false;
  flushListenersAttached = false;
}

/** While set: every key read through readBrowserValue (traceBrowserReads). */
let readTrace: Set<string> | null = null;

/**
 * The keys `fn` reads through readBrowserValue, with its result. The studio-extras key → field map
 * (studio-extras.ts studioExtrasKeyFields) is derived this way from the fields' own loaders.
 */
export function traceBrowserReads<T>(fn: () => T): { value: T; keys: string[] } {
  const previous = readTrace;
  const keys = new Set<string>();
  readTrace = keys;
  try {
    return { value: fn(), keys: [...keys] };
  } finally {
    readTrace = previous;
  }
}

export function readBrowserValue<T>(key: string): T | null {
  readTrace?.add(key);
  if (typeof window === 'undefined') {
    return null;
  }

  if (cache.has(key)) {
    return cache.get(key) as T;
  }

  // IndexedDB-authoritative keys must not read stale localStorage mirrors,
  // except tiny sidecars that are dual-written for reliability.
  if (usesIndexedDbOnly(key) && !CRITICAL_LOCALSTORAGE_MIRROR_KEYS.has(key)) {
    return null;
  }

  const legacy = readLegacyLocalStorageValue(key);
  if (legacy !== undefined) {
    cache.set(key, legacy);
    return legacy as T;
  }

  return null;
}

export function readBrowserString(key: string): string | null {
  const value = readBrowserValue<unknown>(key);
  if (typeof value === 'string') {
    return value;
  }
  if (value == null) {
    return null;
  }
  return String(value);
}

/** When this tab last wrote each key itself (writes under a suppressed push are pulls, not edits). */
const localWriteAt = new Map<string, number>();
let preserveLocalWritesSince: number | null = null;
let preservedLocalWriteCount = 0;

/**
 * Runs a startup pull's writes without clobbering keys this tab edited since `since` — a fresh
 * browser's first pull landed seconds after load and replaced edits made meanwhile (e.g. a
 * Scheduled batch toggle). Returns how many writes were skipped so the caller can push them.
 */
export function withLocalWritesPreserved(since: number, fn: () => void): number {
  const previous = preserveLocalWritesSince;
  preserveLocalWritesSince = since;
  preservedLocalWriteCount = 0;
  try {
    fn();
    return preservedLocalWriteCount;
  } finally {
    preserveLocalWritesSince = previous;
  }
}

function skipForPreservedLocalWrite(key: string): boolean {
  if (preserveLocalWritesSince === null) {
    return false;
  }
  const at = localWriteAt.get(key);
  if (at === undefined || at < preserveLocalWritesSince) {
    return false;
  }
  preservedLocalWriteCount += 1;
  return true;
}

function noteLocalWrite(key: string): void {
  if (suppressDurableSyncPush === 0) {
    localWriteAt.set(key, Date.now());
    // While this browser's pushes are held, the key's name is kept for the next start: if that
    // start takes the server's copy first, it says what it replaced (held-edits.ts, #411).
    if (pushesHeld()) noteHeldEdit(key);
  }
}

function pushesHeld(): boolean {
  return isLocalResetPullFirst() || getSyncStatus().pullFailedAt !== undefined;
}

export function withSuppressedDurableSyncPush<T>(fn: () => T): T {
  suppressDurableSyncPush += 1;
  try {
    return fn();
  } finally {
    suppressDurableSyncPush -= 1;
  }
}

function scheduleDurableServerPush(key: string): void {
  if (suppressDurableSyncPush > 0 || !DURABLE_BROWSER_SYNC_KEYS.has(key)) {
    return;
  }
  void import('./auto-storage-sync').then(({ scheduleAutoPushStorage }) =>
    scheduleAutoPushStorage()
  );
}

export function writeBrowserValue(key: string, value: unknown): void {
  if (typeof window === 'undefined') {
    return;
  }

  if (skipForPreservedLocalWrite(key)) {
    return;
  }
  // Refused: on this page only, until it is loaded again.
  if (!maySave(key)) {
    cache.set(key, value);
    return;
  }
  noteEarlyEdit(key);
  noteLocalWrite(key);
  localWrites.set(key, (localWrites.get(key) ?? 0) + 1);
  cache.set(key, value);
  dirtyKeys.add(key);
  mirrorToLocalStorageIfAllowed(key);
  schedulePersistDirtyKeys();
  scheduleDurableServerPush(key);
}

export function writeBrowserString(key: string, value: string): void {
  writeBrowserValue(key, value);
}

export function removeBrowserKey(key: string): void {
  if (typeof window === 'undefined') {
    return;
  }

  if (skipForPreservedLocalWrite(key)) {
    return;
  }
  if (!maySave(key)) {
    cache.delete(key);
    return;
  }
  noteEarlyEdit(key);
  noteLocalWrite(key);
  localWrites.set(key, (localWrites.get(key) ?? 0) + 1);
  cache.delete(key);
  dirtyKeys.add(key);
  if (!earlyEdits.has(key) && !usesIndexedDbOnly(key)) {
    removeLegacyLocalStorageValue(key);
  }
  schedulePersistDirtyKeys();
  scheduleDurableServerPush(key);
}

function schedulePersistDirtyKeys(): void {
  attachBrowserStorageFlushListeners();
  if (persistTimer) {
    return;
  }
  persistTimer = setTimeout(() => {
    persistTimer = null;
    void initBrowserStorage().then(() => persistDirtyBrowserKeys());
  }, PERSIST_DEBOUNCE_MS);
}

export function flushBrowserStorage(): void {
  if (typeof window === 'undefined') {
    return;
  }
  if (persistTimer) {
    clearTimeout(persistTimer);
    persistTimer = null;
  }
  void initBrowserStorage().then(() => persistDirtyBrowserKeys());
}

/** Await IndexedDB (or legacy) persistence for dirty keys — use before navigation or reload. */
export async function flushBrowserStorageNow(): Promise<void> {
  if (typeof window === 'undefined') {
    return;
  }
  if (persistTimer) {
    clearTimeout(persistTimer);
    persistTimer = null;
  }
  await initBrowserStorage();
  await persistDirtyBrowserKeys();
}

function attachBrowserStorageFlushListeners(): void {
  if (typeof window === 'undefined' || flushListenersAttached) {
    return;
  }
  if (typeof window.addEventListener !== 'function') {
    return;
  }
  flushListenersAttached = true;
  const flush = () => {
    journalUnsavedWrites();
    flushBrowserStorage();
  };
  window.addEventListener('pagehide', flush);
  if (typeof document !== 'undefined' && typeof document.addEventListener === 'function') {
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'hidden') {
        flush();
      }
    });
  }
}

/**
 * Writes not yet in IndexedDB when the page goes away. The debounce, or an IndexedDB write still in
 * flight, lost the last edit to a reload or a tab close; localStorage is synchronous, so the page
 * journals what is pending as it hides and the next load replays it. One journal per page, removed
 * once its writes land.
 */
export const UNSAVED_JOURNAL_PREFIX = 'castcut-unsaved-writes-v1:';
/**
 * The same for edits made before the saved work had loaded, and for those that don't fit what is
 * stored. Under a name of their own: an older version replays the other journals as they are, and
 * these are not whole lists (#722).
 */
export const EARLY_EDITS_PREFIX = 'castcut-early-edits-v1:';
/** A journal past this (a huge settings blob) keeps what fits; localStorage holds about 5 MB. */
const UNSAVED_JOURNAL_MAX_CHARS = 1_500_000;
/**
 * Keys being written to IndexedDB, each with its latest write. Saves of one key overlap, and only
 * the latest says it has landed: an earlier one landing left the last edit out of the journal.
 */
const inFlightKeys = new Map<string, number>();
let lastPersist = 0;
/** Keys whose last IndexedDB write failed (quota, say): journaled too, until a write lands. */
const failedKeys = new Set<string>();
/**
 * The Gallery's table refused this page's last change. The copy then written under the old key
 * doesn't save it: a load ignores that copy while the table has entries.
 */
let galleryRefused = false;
/** That copy, once it is in IndexedDB: not written again with every other save. */
let galleryCopyWritten: unknown;

export function noteGallerySave(refused: boolean): void {
  galleryRefused = refused;
}

export function isGallerySaveRefused(): boolean {
  return galleryRefused;
}

/** This page's name in both kinds of journal. */
let journalId: string | null = null;
let journalWritten = false;

type UnsavedWrite = {
  key: string;
  value?: unknown;
  removed?: true;
  /** Saved before the saved work had loaded: what could be seen of it then. */
  early?: { base?: unknown };
  /** Left out once, and said then: not said again on every load. */
  said?: true;
};
type UnsavedJournal = { at: number; writes: UnsavedWrite[] };

/** The parts of an early edit that stayed out, as what is stored was changed after it. */
type OlderEdit = { key: string; parts: OlderPart[] };
/** Kept as they are, never tried again: what is stored stays the later one. */
const OLDER_EDITS_PREFIX = `${EARLY_EDITS_PREFIX}older-`;

const newJournalId = () => `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
const ownJournalKeys = () =>
  journalId ? [`${UNSAVED_JOURNAL_PREFIX}${journalId}`, `${EARLY_EDITS_PREFIX}${journalId}`] : [];

/** Edits that don't fit what is stored, kept for a load that can add them. False: no room. */
function keepLeftOut(writes: UnsavedWrite[], at: number): boolean {
  if (writes.length === 0) return true;
  try {
    window.localStorage.setItem(
      `${EARLY_EDITS_PREFIX}${newJournalId()}`,
      JSON.stringify({ at, writes } satisfies UnsavedJournal)
    );
    return true;
  } catch {
    return false;
  }
}

/** Says that parts of early edits stayed out, and keeps them in this browser. */
function keepOlder(edits: OlderEdit[], at: number): void {
  if (edits.length === 0) return;
  editsOlder += edits.length;
  try {
    window.localStorage.setItem(
      `${OLDER_EDITS_PREFIX}${newJournalId()}`,
      JSON.stringify({ at, edits })
    );
  } catch {
    // No room: what is stored is the later one either way.
  }
}

function journalUnsavedWrites(): void {
  const keys = new Set([...dirtyKeys, ...inFlightKeys.keys(), ...failedKeys]);
  if (keys.size === 0) {
    return;
  }
  const writes: UnsavedWrite[] = [];
  const earlyWrites: UnsavedWrite[] = [];
  let size = 0;
  for (const key of keys) {
    const early = earlyEdits.get(key);
    const write = {
      key,
      ...(cache.has(key) ? { value: cache.get(key) } : { removed: true as const }),
      ...(early ? { early } : {}),
    };
    let json: string;
    try {
      json = JSON.stringify(write);
    } catch {
      continue;
    }
    if (size + json.length > UNSAVED_JOURNAL_MAX_CHARS) {
      continue;
    }
    size += json.length;
    (early ? earlyWrites : writes).push(write);
  }
  journalId ??= newJournalId();
  const at = Date.now();
  for (const [prefix, list] of [
    [UNSAVED_JOURNAL_PREFIX, writes],
    [EARLY_EDITS_PREFIX, earlyWrites],
  ] as const) {
    if (list.length === 0) continue;
    try {
      window.localStorage.setItem(
        `${prefix}${journalId}`,
        JSON.stringify({ at, writes: list } satisfies UnsavedJournal)
      );
      journalWritten = true;
    } catch {
      // quota / privacy mode: the IndexedDB flush is all there is
    }
  }
}

function clearOwnUnsavedJournal(): void {
  if (
    !journalWritten ||
    // An edit made while the saved work loaded, and then it couldn't be read: only the journal has it.
    isSavedWorkUnread() ||
    dirtyKeys.size > 0 ||
    inFlightKeys.size > 0 ||
    failedKeys.size > 0
  ) {
    return;
  }
  journalWritten = false;
  try {
    for (const key of ownJournalKeys()) window.localStorage.removeItem(key);
  } catch {
    /* ignore */
  }
}

function readUnsavedJournals(): Array<{ key: string; journal: UnsavedJournal }> {
  const found: Array<{ key: string; journal: UnsavedJournal }> = [];
  const own = ownJournalKeys();
  try {
    for (let index = 0; index < window.localStorage.length; index += 1) {
      const key = window.localStorage.key(index);
      if (
        !key ||
        !(key.startsWith(UNSAVED_JOURNAL_PREFIX) || key.startsWith(EARLY_EDITS_PREFIX)) ||
        key.startsWith(OLDER_EDITS_PREFIX) ||
        own.includes(key)
      ) {
        continue;
      }
      try {
        const journal = JSON.parse(window.localStorage.getItem(key) ?? '') as UnsavedJournal;
        if (typeof journal?.at === 'number' && Array.isArray(journal.writes)) {
          found.push({ key, journal });
          continue;
        }
      } catch {
        /* unreadable: dropped below */
      }
      found.push({ key, journal: { at: 0, writes: [] } });
    }
  } catch {
    return [];
  }
  // Whole values first: an early edit is only a change, and goes onto them.
  const early = (key: string) => Number(key.startsWith(EARLY_EDITS_PREFIX));
  return found.sort((a, b) => early(a.key) - early(b.key) || a.journal.at - b.journal.at);
}

/**
 * Replays journals left by pages that closed before their writes landed, oldest first, after the
 * IndexedDB hydrate. This page's own edits since load win, and so does a stored value stamped later
 * than the edit (another tab saved the key since). Early edits go in one after another, each onto
 * the result of the one before; what one leaves out is kept, and said.
 */
function replayUnsavedJournals(): void {
  const own = new Set([...dirtyKeys, ...localWriteAt.keys()]);
  for (const { key: storageKey, journal } of readUnsavedJournals()) {
    const leftOut: UnsavedWrite[] = [];
    const older: OlderEdit[] = [];
    for (const write of journal.writes) {
      if (typeof write?.key !== 'string') continue;
      const { key } = write;
      // Replaced or removed on this page: nothing is left of what the edit was made on.
      if (own.has(key) && (!write.early || replacedKeys.has(key) || !cache.has(key))) continue;
      if (!write.early && dirtyKeys.has(key)) continue;
      // The edit's own stamp when it has one (the journal is written later, as the page hides).
      const editedAt = readStorageUpdatedAt(write.value) || journal.at;
      if (!write.early && readStorageUpdatedAt(cache.get(write.key)) > editedAt) {
        continue;
      }
      if (!write.removed && !sameShape(cache.get(write.key), write.value)) {
        // Kept to be merged, not to replace a list that is whole again by then.
        leftOut.push({ ...write, early: write.early ?? {}, said: true });
        if (!write.said) editsLeftOut += 1;
        continue;
      }
      if (!write.removed && write.value === undefined) continue;
      if (write.early) {
        const value = write.removed ? undefined : write.value;
        addEarlyEdit({ key, base: write.early.base, value, at: journal.at }, older, own.has(key));
      } else if (write.removed) {
        cache.delete(key);
      } else {
        cache.set(key, write.value);
      }
      if (cache.has(key)) mirrorToLocalStorageIfAllowed(key);
      dirtyKeys.add(key);
    }
    try {
      // No room for the new one: the old one stays, and is tried again.
      if (keepLeftOut(leftOut, journal.at)) window.localStorage.removeItem(storageKey);
    } catch {
      /* ignore */
    }
    keepOlder(older, journal.at);
  }
}

const GALLERY_NOT_SAVED = 'The gallery could not be saved';

/**
 * Null once the key is saved, else why it isn't. A localStorage copy counts where a load relies on
 * it: without IndexedDB, and for the sidecars whose copy wins over IndexedDB's
 * (reconcileCriticalSidecarPrefs). Any other copy is a spare: IndexedDB has the save.
 */
async function persistBrowserKey(key: string): Promise<string | null> {
  const db = appDb;
  if (!db) {
    const value = cache.get(key);
    if (value === undefined) {
      removeLegacyLocalStorageValue(key);
      return null;
    }
    return writeLegacyLocalStorageValue(key, value);
  }

  try {
    if (!cache.has(key)) {
      await db.kv.delete(key);
      if (!usesIndexedDbOnly(key)) {
        removeLegacyLocalStorageValue(key);
      }
      return null;
    }

    const unsavedGallery = key === COMFYUI_GALLERY_KEY && galleryRefused;
    if (unsavedGallery && cache.get(key) === galleryCopyWritten) {
      return GALLERY_NOT_SAVED;
    }
    await db.kv.put({ key, value: cache.get(key) });
    if (unsavedGallery) {
      galleryCopyWritten = cache.get(key);
      return GALLERY_NOT_SAVED;
    }
    const critical = CRITICAL_LOCALSTORAGE_MIRROR_KEYS.has(key);
    if (critical || !usesIndexedDbOnly(key)) {
      const value = cache.get(key);
      if (value !== undefined) {
        const copyError = writeLegacyLocalStorageValue(key, value);
        // Only an older copy left there would win on the next load.
        if (critical && copyError && readLegacyLocalStorageValue(key) !== undefined) {
          return copyError;
        }
      }
    }
    return null;
  } catch (error) {
    const value = cache.get(key);
    if (
      value !== undefined &&
      (!usesIndexedDbOnly(key) || CRITICAL_LOCALSTORAGE_MIRROR_KEYS.has(key))
    ) {
      writeLegacyLocalStorageValue(key, value);
    }
    return saveErrorText(error);
  }
}

async function persistDirtyBrowserKeys(): Promise<void> {
  // A key whose last write failed goes again with the next flush.
  // Before the saved work has been read, a value written would replace it (#722).
  const keys = [...new Set([...dirtyKeys, ...failedKeys])].filter(
    key => !appDb || savedWorkRead || isKnownKey(key)
  );
  for (const key of keys) {
    dirtyKeys.delete(key);
  }
  if (keys.length === 0) {
    return;
  }
  lastPersist += 1;
  const persist = lastPersist;
  for (const key of keys) {
    inFlightKeys.set(key, persist);
  }
  const errors = await Promise.all(keys.map(key => persistBrowserKey(key)));
  keys.forEach((key, index) => {
    if (inFlightKeys.get(key) !== persist) {
      return;
    }
    inFlightKeys.delete(key);
    const error = errors[index];
    if (error) {
      failedKeys.add(key);
      lastError = error;
    } else {
      failedKeys.delete(key);
    }
  });
  clearOwnUnsavedJournal();
  if (errors.includes(null)) {
    lastSavedAt = Date.now();
  }
  // Saving works again once every refused key has landed.
  if (failedKeys.size === 0) {
    lastError = null;
  }
  notifyBrowserStorageHealth();
}

/** One-time: move legacy localStorage copies into IndexedDB, then delete LS copies. */
/** Prefer enabled sidecar + localStorage backup after IDB hydrate (stale IDB must not win). */
function reconcileCriticalSidecarPrefs(): void {
  const wfLs = readSystemWorkflowsSidecarFlag(
    readLegacyLocalStorageValue('comfy-use-system-workflows-v1')
  );
  const wfCache = readSystemWorkflowsSidecarFlag(cache.get('comfy-use-system-workflows-v1'));
  if (wfLs === true || wfCache === true) {
    cache.set('comfy-use-system-workflows-v1', '1');
    dirtyKeys.add('comfy-use-system-workflows-v1');
    mirrorToLocalStorageIfAllowed('comfy-use-system-workflows-v1');
  } else if (wfLs === false || wfCache === false) {
    cache.set('comfy-use-system-workflows-v1', '0');
    mirrorToLocalStorageIfAllowed('comfy-use-system-workflows-v1');
  }

  const loraLs = asSessionLoraPrefsSidecar(
    readLegacyLocalStorageValue(SESSION_LORA_PREFS_STORAGE_KEY)
  );
  const loraCache = asSessionLoraPrefsSidecar(cache.get(SESSION_LORA_PREFS_STORAGE_KEY));
  const mergedLoras = mergeSessionLoraPrefsSidecar(loraCache, loraLs);
  if (mergedLoras) {
    cache.set(SESSION_LORA_PREFS_STORAGE_KEY, mergedLoras);
    dirtyKeys.add(SESSION_LORA_PREFS_STORAGE_KEY);
    mirrorToLocalStorageIfAllowed(SESSION_LORA_PREFS_STORAGE_KEY);
  }
}

function migrateIdbOnlyKeysFromLocalStorage(): void {
  for (const key of IDB_ONLY_KEYS) {
    const legacy = readLegacyLocalStorageValue(key);
    if (legacy === undefined) {
      continue;
    }
    adoptStorageValue(key, legacy);
    if (!CRITICAL_LOCALSTORAGE_MIRROR_KEYS.has(key)) {
      removeLegacyLocalStorageValue(key);
    }
  }
}

/**
 * An IndexedDB copy of a raw localStorage key, left by an older version that moved it: put it
 * back in localStorage only if localStorage has lost it (what that version's move did), then
 * drop the copy so it can never be written back over a newer value.
 */
async function restoreRawLocalStorageKey(
  db: NonNullable<typeof appDb>,
  record: { key: string; value: unknown }
): Promise<void> {
  try {
    if (window.localStorage.getItem(record.key) === null && record.value !== undefined) {
      // No room there: the copy here is the only one.
      if (writeLegacyLocalStorageValue(record.key, record.value)) return;
    }
    await db.kv.delete(record.key);
  } catch {
    // Leave it: the next load tries again.
  }
}

async function migrateLocalStorageToBrowserDb(): Promise<void> {
  if (typeof window === 'undefined') {
    return;
  }

  const keysToMigrate: string[] = [];
  for (let index = 0; index < window.localStorage.length; index += 1) {
    const key = window.localStorage.key(index);
    if (
      !key ||
      key === COMFYUI_GALLERY_KEY ||
      key.startsWith(UNSAVED_JOURNAL_PREFIX) ||
      isRawLocalStorageKey(key) ||
      cache.has(key)
    ) {
      continue;
    }
    if (IDB_ONLY_KEYS.has(key) || SYNC_LOCALSTORAGE_KEYS.has(key)) {
      continue;
    }
    keysToMigrate.push(key);
  }

  for (const key of keysToMigrate) {
    const legacy = readLegacyLocalStorageValue(key);
    if (legacy === undefined) {
      continue;
    }
    cache.set(key, legacy);
    dirtyKeys.add(key);
    removeLegacyLocalStorageValue(key);
  }

  await persistDirtyBrowserKeys();
}

export async function initBrowserStorage(): Promise<void> {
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
    const db = appDb;
    if (!db) {
      ready = true;
      return;
    }

    try {
      await Promise.all(
        HOT_KV_KEYS.map(async key => {
          try {
            const record = await db.kv.get(key);
            if (record) {
              adoptStorageValue(record.key, record.value);
            }
            if (!earlyEdits.has(key)) {
              quickKeys.add(key);
            }
          } catch {
            // The full read below has this key too.
          }
        })
      );

      const records = await readSavedWork(async () => db.kv.toArray());
      // An older version was opened since: put back first, so that they are added now.
      for (const record of records) {
        if (record.key.startsWith(EARLY_EDITS_PREFIX)) await restoreRawLocalStorageKey(db, record);
      }
      // Nothing waits from here until the flag is set, so no save comes in between.
      const putBackEarlyEdits = liftEarlyEdits();
      migrateIdbOnlyKeysFromLocalStorage();
      for (const record of records) {
        if (!isKnownKey(record.key) && !isRawLocalStorageKey(record.key)) {
          adoptStorageValue(record.key, record.value);
        }
      }
      replayUnsavedJournals();
      putBackEarlyEdits();
      savedWorkRead = true;
      for (const record of records) {
        if (isRawLocalStorageKey(record.key) && !record.key.startsWith(EARLY_EDITS_PREFIX)) {
          await restoreRawLocalStorageKey(db, record);
        }
      }
      await migrateLocalStorageToBrowserDb();
      reconcileCriticalSidecarPrefs();
      await persistDirtyBrowserKeys();

      // Drop stale localStorage mirrors for large IDB-only keys — keep tiny sidecar backups.
      for (const key of IDB_ONLY_KEYS) {
        if (CRITICAL_LOCALSTORAGE_MIRROR_KEYS.has(key)) {
          mirrorToLocalStorageIfAllowed(key);
          continue;
        }
        removeLegacyLocalStorageValue(key);
      }
    } catch (error) {
      if (isNoIndexedDb(error)) {
        // localStorage is all there is: reads and writes go there.
        savedWorkRead = true;
        earlyEdits.clear();
        await persistDirtyBrowserKeys();
      } else if (!savedWorkRead) {
        // These saves can't be put onto what is stored: on this page only, and said.
        quickKeys.clear();
        for (const key of [...dirtyKeys]) {
          if (replacedKeys.has(key)) continue;
          dirtyKeys.delete(key);
          refusedSaves += 1;
        }
        earlyEdits.clear();
      }
    }

    ready = true;
    notifyBrowserStorageHealth();
  })();

  return readyPromise;
}

if (typeof window !== 'undefined') {
  void initBrowserStorage();
}

export async function clearBrowserKvStore(): Promise<void> {
  cache.clear();
  dirtyKeys.clear();

  if (typeof window === 'undefined') {
    return;
  }

  for (const { key } of readUnsavedJournals()) {
    window.localStorage.removeItem(key);
  }
  for (const key of ownJournalKeys()) window.localStorage.removeItem(key);
  journalWritten = false;

  if (appDb) {
    try {
      await appDb.kv.clear();
    } catch {
      /* ignore */
    }
  }
}

/** This tab's own writes, by key: how a reload knows of one made while it was reading. */
const localWrites = new Map<string, number>();
let reloadCount = 0;
/** The newest reload each key was taken from: an older one that ends later is left out. */
const lastReload = new Map<string, number>();

/**
 * Another tab saved these keys: read them again. This tab's copy stays until every read has ended.
 * Dropped first, an edit made meanwhile was built from empty settings and saved over everything
 * stored (#719). A key keeps this tab's copy when its read failed, or when it was changed here
 * and that isn't stored yet, or changed here since the read began. Of two reloads at once, the
 * later one counts, whichever ends first.
 */
export async function reloadBrowserStorageKeys(keys: readonly string[]): Promise<void> {
  // Once a read has failed, only a page load ends that: no part of it is read here.
  if (typeof window === 'undefined' || keys.length === 0 || isSavedWorkUnread()) {
    return;
  }

  reloadCount += 1;
  const reload = reloadCount;
  const db = appDb;
  const changedHere = (key: string) =>
    dirtyKeys.has(key) || inFlightKeys.has(key) || failedKeys.has(key);

  const reads = await Promise.all(
    keys.map(async key => {
      if (changedHere(key)) {
        return null;
      }
      const had = localWrites.get(key);
      try {
        const record = db ? await db.kv.get(key) : undefined;
        return { key, had, stored: record?.value };
      } catch {
        return null;
      }
    })
  );

  for (const read of reads) {
    if (
      !read ||
      changedHere(read.key) ||
      localWrites.get(read.key) !== read.had ||
      (lastReload.get(read.key) ?? 0) > reload
    ) {
      continue;
    }
    const { key, stored } = read;
    lastReload.set(key, reload);
    const indexedDbOnly = usesIndexedDbOnly(key);
    const legacy = indexedDbOnly ? undefined : readLegacyLocalStorageValue(key);
    const winner =
      legacy === undefined
        ? stored
        : stored === undefined
          ? legacy
          : pickNewerStorageValue(key, legacy, stored);
    if (winner === undefined) {
      cache.delete(key);
      continue;
    }
    cache.set(key, winner);
    if (!indexedDbOnly) {
      mirrorToLocalStorageIfAllowed(key);
    }
  }
}

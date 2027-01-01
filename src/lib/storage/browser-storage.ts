import { appDb } from '../app/db';
import { COMFYUI_GALLERY_KEY } from '../gallery/comfyui-gallery-storage-meta';
import { mergeSessionLoraIdsByModel } from '../model/lora-map';
import { DURABLE_BROWSER_SYNC_KEYS } from './durable-sync-keys';
import { noteHeldEdit } from './held-edits';
import { isLocalResetPullFirst } from './reset-pull-first';
import { getSyncStatus } from './sync-status';
import {
  asToolsRow,
  KEPT_TOGETHER,
  readToolsEdit,
  replaySettings,
  sameSettings,
  toolsEditOf,
  type LostEdit,
  type SettingsCopy,
} from './unsaved-tools';

const cache = new Map<string, unknown>();
const dirtyKeys = new Set<string>();
let ready = false;
/** Everything saved here was read: not so when a read failed, though `ready` is set then too. */
let savedWorkRead = false;
let savedWorkUnread = false;
let noDatabase = false;
let dbOpen = false;
let refusedSaves = 0;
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
  unread: boolean;
  refusedSaves: number;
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
    unread: savedWorkUnread,
    refusedSaves,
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
  'castcut-gallery-copies-waiting-v1',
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
] as const;

export function isRawLocalStorageKey(key: string): boolean {
  return (
    RAW_LOCALSTORAGE_KEYS.has(key) ||
    RAW_LOCALSTORAGE_PREFIXES.some(prefix => key.startsWith(prefix))
  );
}

/** Every tool's settings, one row (settings/cache.ts). */
const TOOLS_ROW_KEY = 'comfy-prompt-tool-settings-tools-v1';
const MAIN_ROW_KEY = 'comfy-prompt-tool-settings-v1';
/** The settings' other rows: every settings save writes these and the tools row. */
const SETTINGS_ROW_KEYS: readonly string[] = [
  MAIN_ROW_KEY,
  'comfy-prompt-tool-settings-plugins-v1',
  'comfy-prompt-tool-settings-maps-v1',
];
/**
 * Each settings row as IndexedDB has it, as far as this page knows, then this page's saves of it
 * sent since: what an unsaved edit is a change of.
 */
const storedSettings = new Map<string, unknown[]>();

function noteStored(key: string, value: unknown): void {
  if (key !== TOOLS_ROW_KEY && !SETTINGS_ROW_KEYS.includes(key)) return;
  if (value === undefined) {
    storedSettings.delete(key);
    return;
  }
  const known = storedSettings.get(key) ?? [];
  storedSettings.set(key, [value, ...known.slice(Math.max(known.lastIndexOf(value), 0) + 1)]);
}

/** A save of the row on its way; `refused`: it didn't land. */
function noteSent(key: string, value: unknown, refused = false): void {
  const known = storedSettings.get(key);
  if (!known) return;
  if (!refused) known.push(value);
  else if (known.lastIndexOf(value) > 0) known.splice(known.lastIndexOf(value), 1);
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

/**
 * IDB-only list keys whose writes fall back to localStorage during a "no database" visit and are
 * joined entry-by-entry on the next good visit. Every other key stays on the IndexedDB + page-close
 * journal path so edits are never falsely reported as saved and overwritten on the next good visit.
 */
const JOINED_ON_NEXT_VISIT_KEYS = new Set([
  'comfy-prompt-tool-history-v1',
  'castcut-scene-scripts-v1',
]);

function usesIndexedDbOnly(key: string): boolean {
  return (
    Boolean(appDb) && IDB_ONLY_KEYS.has(key) && !(noDatabase && JOINED_ON_NEXT_VISIT_KEYS.has(key))
  );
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
  if (usesIndexedDbOnly(key)) {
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

/**
 * Whether what is saved here was read whole. Until then, and for this visit when a read failed, an
 * empty answer means "not known", not "none": nothing may be removed for being unused (#697).
 */
export function isSavedWorkLoaded(): boolean {
  return typeof window === 'undefined' || !appDb || savedWorkRead;
}

/** True when IndexedDB is unavailable/disabled in this environment and localStorage is used. */
export function isNoDatabase(): boolean {
  return noDatabase;
}

/** True when reading saved work failed on this visit: nothing may overwrite it (#722, #715). */
export function isSavedWorkUnread(): boolean {
  return typeof window !== 'undefined' && Boolean(appDb) && savedWorkUnread;
}

/** Marks saved work unreadable for this visit and notifies storage-health listeners (#722). */
export function markSavedWorkUnread(): void {
  if (savedWorkUnread) return;
  savedWorkUnread = true;
  savedWorkRead = false;
  notifyBrowserStorageHealth();
}

/** Counts a save refused while saved work is unreadable so the notice can re-appear (#715). */
export function noteRefusedSave(): void {
  refusedSaves += 1;
  notifyBrowserStorageHealth();
}

/** Resolves once IndexedDB KV (or legacy fallback) has finished hydrating. */
export function whenBrowserStorageReady(): Promise<void> {
  if (typeof window === 'undefined' || ready) {
    return Promise.resolve();
  }
  return initBrowserStorage();
}

export function resetBrowserStorageCache(): void {
  cache.clear();
  dirtyKeys.clear();
  localWriteAt.clear();
  // No Dexie (SSR / unit tests): there is nothing to hydrate — treat as ready so
  // settings writes are not refused. Real browsers keep ready=false until init.
  ready = !appDb;
  savedWorkRead = false;
  savedWorkUnread = false;
  noDatabase = false;
  dbOpen = false;
  refusedSaves = 0;
  readyPromise = null;
  // A fresh page, as far as the journal and the flush listeners go (tests only).
  inFlightKeys.clear();
  failedKeys.clear();
  galleryRefused = false;
  galleryCopyWritten = undefined;
  lastError = null;
  journalKey = null;
  journalWritten = false;
  storedSettings.clear();
  lostEdits = [];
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

/**
 * The localStorage copy of a key as any tab last wrote it, where readBrowserValue gives this page's
 * own. Null for a key with no such copy (IndexedDB only), or with localStorage blocked.
 */
export function readBrowserValueOfAnyTab<T>(key: string): T | null {
  try {
    return (readLegacyLocalStorageValue(key) as T | undefined) ?? null;
  } catch {
    return null;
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

export const READ_AGAIN_MS = 1000;

/**
 * Errors meaning IndexedDB does not exist or is disabled in this browser context (private window,
 * blocked site storage, Node test env) — Castcut falls back to localStorage there. Any other error
 * (UnknownError, AbortError, VersionError, ReadOnlyError, QuotaExceededError, etc.) means a
 * database may be there but couldn't be read, so nothing may overwrite it (#715, #722).
 */
const NO_DATABASE_ERROR_NAMES = new Set([
  'MissingAPIError',
  'SecurityError',
  'InvalidStateError',
  'NotSupportedError',
]);

export function isNoDatabaseError(error: unknown, isOpen = false): boolean {
  const err = error as { name?: string; inner?: { name?: string } } | null;
  const name = err?.name ?? '';
  const innerName = err?.inner?.name ?? '';
  if (name === 'MissingAPIError' || innerName === 'MissingAPIError') return true;
  if (isOpen) return false;
  return NO_DATABASE_ERROR_NAMES.has(name) || NO_DATABASE_ERROR_NAMES.has(innerName);
}

function dropPendingEditsAsRefused(): void {
  const dropped = new Set([...dirtyKeys, ...failedKeys]).size;
  dirtyKeys.clear();
  failedKeys.clear();
  if (dropped > 0) {
    refusedSaves += dropped;
    notifyBrowserStorageHealth();
  }
}

export function writeBrowserValue(key: string, value: unknown): void {
  if (typeof window === 'undefined') {
    return;
  }
  if (savedWorkUnread) {
    noteRefusedSave();
    return;
  }

  if (skipForPreservedLocalWrite(key)) {
    return;
  }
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
  if (savedWorkUnread) {
    noteRefusedSave();
    return;
  }

  if (skipForPreservedLocalWrite(key)) {
    return;
  }
  noteLocalWrite(key);
  localWrites.set(key, (localWrites.get(key) ?? 0) + 1);
  cache.delete(key);
  dirtyKeys.add(key);
  if (!usesIndexedDbOnly(key)) {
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

let journalKey: string | null = null;
let journalWritten = false;

type JournalWrite = {
  key: string;
  value?: unknown;
  removed?: true;
  /**
   * The tool settings row: what changed in it, not the row (unsaved-tools.ts). Versions before
   * 2026-12-23 skip an entry with no `value`.
   */
  toolsEdit?: unknown;
};

type UnsavedJournal = {
  at: number;
  writes: JournalWrite[];
  /** Edits left out, too large for the journal: said on the next load if they weren't saved. */
  tooLarge?: Array<{ key: string; updatedAt: number; tools?: string[] }>;
};

function journalUnsavedWrites(): void {
  if (savedWorkUnread) return;
  const keys = new Set([...dirtyKeys, ...inFlightKeys.keys(), ...failedKeys]);
  if (keys.size === 0) {
    return;
  }
  const writes: string[] = [];
  const tooLarge: NonNullable<UnsavedJournal['tooLarge']> = [];
  let editedTools: string[] | undefined;
  let size = 0;
  /** The JSON of an entry, or part of one, if it still fits. */
  const fitting = (part: unknown): string | null => {
    try {
      const json = JSON.stringify(part);
      if (size + json.length > UNSAVED_JOURNAL_MAX_CHARS) return null;
      size += json.length;
      return json;
    } catch {
      return null;
    }
  };
  const add = (write: JournalWrite): boolean => {
    const json = fitting(write);
    if (json) writes.push(json);
    return json !== null;
  };
  for (const key of keys) {
    if (!cache.has(key)) {
      add({ key, removed: true });
      continue;
    }
    const value = cache.get(key);
    const updatedAt = readStorageUpdatedAt(value);
    const known = key === TOOLS_ROW_KEY ? (storedSettings.get(key) ?? []).map(asToolsRow) : [];
    const [base, ...sent] = known.filter(row => row !== null);
    const row = asToolsRow(value);
    if (!base || !row || known.includes(null)) {
      if (!add({ key, value })) tooLarge.push({ key, updatedAt });
      continue;
    }
    // Each tool made into JSON once: this runs as the page closes.
    const edit = toolsEditOf(base, row, sent);
    editedTools = Object.keys(edit.tools);
    const tools = new Map<string, string>();
    let left: string[] = [];
    for (const [tool, change] of Object.entries(edit.tools)) {
      const json = fitting(change);
      if (json) tools.set(tool, json);
      else left.push(tool);
    }
    if (left.some(tool => KEPT_TOGETHER.includes(tool))) {
      const both = KEPT_TOGETHER.filter(tool => tools.delete(tool));
      left = [...left, ...both];
    }
    const main = cache.get(MAIN_ROW_KEY) as { shared?: { activeCharacterId?: string } } | undefined;
    const rest = JSON.stringify({
      ...edit,
      tools: undefined,
      cast: main?.shared?.activeCharacterId,
      rows: SETTINGS_ROW_KEYS.filter(
        name => !(storedSettings.get(name) ?? []).every(old => sameSettings(old, cache.get(name)))
      ),
      left: left.length ? left : undefined,
    });
    const parts = [...tools].map(([tool, json]) => `${JSON.stringify(tool)}:${json}`);
    writes.push(
      `{"key":${JSON.stringify(key)},"toolsEdit":{"tools":{${parts.join(',')}},${rest.slice(1)}}`
    );
  }
  if (writes.length === 0 && tooLarge.length === 0) {
    return;
  }
  journalKey ??= `${UNSAVED_JOURNAL_PREFIX}${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
  const put = (entries: readonly string[], missed: typeof tooLarge) =>
    window.localStorage.setItem(
      journalKey!,
      `{"at":${Date.now()},"writes":[${entries.join(',')}],"tooLarge":${JSON.stringify(missed)}}`
    );
  try {
    put(writes, tooLarge);
    journalWritten = true;
  } catch {
    // Quota or privacy mode: the IndexedDB flush is all there is. A note of what isn't in it often
    // still fits, beside what this page journaled before.
    try {
      const before = JSON.parse(window.localStorage.getItem(journalKey) ?? '{}') as {
        writes?: unknown[];
      };
      put(
        (before.writes ?? []).map(write => JSON.stringify(write)),
        [...keys]
          .filter(key => !(editedTools?.length && SETTINGS_ROW_KEYS.includes(key)))
          .map(key => ({
            key,
            updatedAt: readStorageUpdatedAt(cache.get(key)),
            ...(key === TOOLS_ROW_KEY && editedTools ? { tools: editedTools } : {}),
          }))
      );
      journalWritten = true;
    } catch {
      /* ignore */
    }
  }
}

function clearOwnUnsavedJournal(): void {
  if (
    !journalWritten ||
    !journalKey ||
    dirtyKeys.size > 0 ||
    inFlightKeys.size > 0 ||
    failedKeys.size > 0
  ) {
    return;
  }
  journalWritten = false;
  try {
    window.localStorage.removeItem(journalKey);
  } catch {
    /* ignore */
  }
}

function readUnsavedJournals(): Array<{ key: string; journal: UnsavedJournal }> {
  const found: Array<{ key: string; journal: UnsavedJournal }> = [];
  try {
    for (let index = 0; index < window.localStorage.length; index += 1) {
      const key = window.localStorage.key(index);
      if (!key?.startsWith(UNSAVED_JOURNAL_PREFIX) || key === journalKey) {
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
  return found.sort((a, b) => a.journal.at - b.journal.at);
}

let lostEdits: LostEdit[] = [];

/** The edits found lost by this load, told once. */
export function takeLostEdits(): LostEdit[] {
  const found = lostEdits;
  lostEdits = [];
  return found;
}

function noteLostEdit(edit: LostEdit): void {
  if (!lostEdits.some(({ tool }) => tool === edit.tool)) lostEdits.push(edit);
}

/**
 * Replays journals left by pages that closed before their writes landed, oldest first, after the
 * IndexedDB hydrate. This page's own edits since load win, and so does a stored value stamped later
 * than the edit (another tab saved the key since).
 */
function replayUnsavedJournals(): void {
  // Written since load, before the replay: not what an earlier journal of this loop put in.
  const own = new Set([...dirtyKeys, ...localWriteAt.keys()]);
  const copies: SettingsCopy[] = [];
  for (const { key: storageKey, journal } of readUnsavedJournals()) {
    const stampBefore = new Map<string, number>();
    const stampOf = (key: string) => {
      if (!stampBefore.has(key)) stampBefore.set(key, readStorageUpdatedAt(cache.get(key)));
      return stampBefore.get(key)!;
    };
    // A page's settings rows go in together or not at all (replaySettings). With no stored tools
    // row (it couldn't be read, say) they wait for the next load: the edit alone would drop every
    // other setting.
    let waiting: JournalWrite[] = [];
    const settings = journal.writes.filter(
      write => write?.key === TOOLS_ROW_KEY || SETTINGS_ROW_KEYS.includes(write?.key)
    );
    const edit = readToolsEdit(settings.find(write => write.toolsEdit !== undefined)?.toolsEdit);
    if (edit && !asToolsRow(cache.get(TOOLS_ROW_KEY))) waiting = settings;
    else if (edit) {
      const rows = settings.filter(write => write.value !== undefined);
      copies.push({ edit, rows: Object.fromEntries(rows.map(write => [write.key, write.value])) });
    }
    for (const write of journal.writes) {
      if (typeof write?.key !== 'string' || own.has(write.key)) {
        continue;
      }
      if (edit && settings.includes(write)) {
        continue;
      }
      // The edit's own stamp when it has one (the journal is written later, as the page hides).
      const editedAt = readStorageUpdatedAt(write.value) || journal.at;
      if (stampOf(write.key) > editedAt) {
        continue;
      }
      if (write.removed) {
        cache.delete(write.key);
      } else if (write.value !== undefined) {
        cache.set(write.key, write.value);
        mirrorToLocalStorageIfAllowed(write.key);
      } else {
        continue;
      }
      localWrites.set(write.key, (localWrites.get(write.key) ?? 0) + 1);
      dirtyKeys.add(write.key);
    }
    for (const missed of Array.isArray(journal.tooLarge) ? journal.tooLarge : []) {
      // Stored as late as the edit or later: the edit landed after all, or can't be told.
      if (typeof missed?.key !== 'string' || !(stampOf(missed.key) < missed.updatedAt)) continue;
      for (const tool of Array.isArray(missed.tools) ? missed.tools : [undefined])
        noteLostEdit({ ...(tool ? { tool } : {}), why: 'too large' });
    }
    try {
      if (waiting.length)
        window.localStorage.setItem(
          storageKey,
          JSON.stringify({ at: journal.at, writes: waiting })
        );
      else window.localStorage.removeItem(storageKey);
    } catch {
      /* ignore */
    }
  }
  const tools = asToolsRow(cache.get(TOOLS_ROW_KEY));
  if (!copies.length || !tools) return;
  const stored = Object.fromEntries(SETTINGS_ROW_KEYS.map(key => [key, cache.get(key)]));
  // Saved by this page before the replay: its own settings stay, all of them.
  const saved = [TOOLS_ROW_KEY, ...SETTINGS_ROW_KEYS].some(key => own.has(key));
  const back = replaySettings(copies, tools, stored, saved);
  back.lost.forEach(noteLostEdit);
  const rows = { ...back.rows, ...(back.tools === tools ? {} : { [TOOLS_ROW_KEY]: back.tools }) };
  for (const [key, value] of Object.entries(rows)) {
    cache.set(key, value);
    mirrorToLocalStorageIfAllowed(key);
    dirtyKeys.add(key);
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
  if (!db || (noDatabase && JOINED_ON_NEXT_VISIT_KEYS.has(key))) {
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
      noteStored(key, undefined);
      if (!usesIndexedDbOnly(key)) {
        removeLegacyLocalStorageValue(key);
      }
      return null;
    }

    const unsavedGallery = key === COMFYUI_GALLERY_KEY && galleryRefused;
    if (unsavedGallery && cache.get(key) === galleryCopyWritten) {
      return GALLERY_NOT_SAVED;
    }
    const stored = cache.get(key);
    noteSent(key, stored);
    try {
      await db.kv.put({ key, value: stored });
    } catch (error) {
      noteSent(key, stored, true);
      throw error;
    }
    noteStored(key, stored);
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
  if (savedWorkUnread) {
    dropPendingEditsAsRefused();
    return;
  }
  // A key whose last write failed goes again with the next flush.
  const keys = [...new Set([...dirtyKeys, ...failedKeys])];
  dirtyKeys.clear();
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

function mergeIdByTimestamp<T extends { id?: unknown }>(
  existing: T[],
  incoming: T[],
  stamp: (item: T) => number
): T[] {
  const byId = new Map<string, T>();
  const withoutId: T[] = [];
  for (const item of [...existing, ...incoming]) {
    const id = typeof item?.id === 'string' && item.id ? item.id : null;
    if (!id) {
      withoutId.push(item);
      continue;
    }
    const had = byId.get(id);
    if (!had || stamp(item) > stamp(had)) {
      byId.set(id, item);
    }
  }
  return [...byId.values(), ...withoutId];
}

function mergeLegacyIdbOnlyValue(key: string, existing: unknown, legacy: unknown): unknown {
  if (key === 'comfy-use-system-workflows-v1' || key === SESSION_LORA_PREFS_STORAGE_KEY) {
    return pickNewerStorageValue(key, existing, legacy);
  }
  if (key === 'comfy-prompt-tool-history-v1' && Array.isArray(existing) && Array.isArray(legacy)) {
    const stampOf = (item: { id?: unknown; timestamp?: unknown }) =>
      typeof item.timestamp === 'number' && Number.isFinite(item.timestamp) ? item.timestamp : 0;
    return mergeIdByTimestamp(
      existing as Array<{ id?: unknown; timestamp?: unknown }>,
      legacy as Array<{ id?: unknown; timestamp?: unknown }>,
      stampOf
    ).sort((a, b) => stampOf(b) - stampOf(a));
  }
  if (
    key === 'castcut-scene-scripts-v1' &&
    existing &&
    typeof existing === 'object' &&
    legacy &&
    typeof legacy === 'object'
  ) {
    const a = existing as { scripts?: unknown; removedAt?: Record<string, unknown> };
    const b = legacy as { scripts?: unknown; removedAt?: Record<string, unknown> };
    const scriptsA = Array.isArray(a.scripts)
      ? (a.scripts as Array<{ id?: unknown; updatedAt?: unknown }>)
      : [];
    const scriptsB = Array.isArray(b.scripts)
      ? (b.scripts as Array<{ id?: unknown; updatedAt?: unknown }>)
      : [];
    const removedAt: Record<string, number> = {};
    for (const map of [a.removedAt, b.removedAt]) {
      if (!map || typeof map !== 'object') continue;
      for (const [id, at] of Object.entries(map)) {
        if (typeof at === 'number' && Number.isFinite(at)) {
          removedAt[id] = Math.max(removedAt[id] ?? 0, at);
        }
      }
    }
    const stampOf = (item: { id?: unknown; updatedAt?: unknown }) =>
      typeof item.updatedAt === 'number' && Number.isFinite(item.updatedAt) ? item.updatedAt : 0;
    const scripts = mergeIdByTimestamp(scriptsA, scriptsB, stampOf).filter(script => {
      const id = typeof script?.id === 'string' && script.id ? script.id : null;
      if (!id) return true;
      const at = removedAt[id];
      if (at === undefined) return true;
      if (stampOf(script) > at) {
        delete removedAt[id];
        return true;
      }
      return false;
    });
    return { scripts, removedAt };
  }
  // Never let a localStorage fallback replace an existing IndexedDB copy of other IDB_ONLY_KEYS.
  return existing;
}

async function migrateIdbOnlyKeysFromLocalStorage(): Promise<void> {
  if (typeof window === 'undefined' || !appDb) {
    return;
  }

  for (const key of IDB_ONLY_KEYS) {
    const legacy = readLegacyLocalStorageValue(key);
    if (legacy === undefined) {
      continue;
    }
    if (!dirtyKeys.has(key)) {
      const existing = cache.get(key);
      if (existing === undefined) {
        adoptStorageValue(key, legacy);
      } else {
        const merged = mergeLegacyIdbOnlyValue(key, existing, legacy);
        cache.set(key, merged);
        dirtyKeys.add(key);
      }
    }
    if (!CRITICAL_LOCALSTORAGE_MIRROR_KEYS.has(key)) {
      removeLegacyLocalStorageValue(key);
    }
  }

  await persistDirtyBrowserKeys();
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
      writeLegacyLocalStorageValue(record.key, record.value);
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

    const failedHotKeys = new Set<string>();
    try {
      await Promise.all(
        HOT_KV_KEYS.map(async key => {
          try {
            const record = await db.kv.get(key);
            dbOpen = true;
            if (record) {
              noteStored(record.key, record.value);
              adoptStorageValue(record.key, record.value);
            }
          } catch (error) {
            if (isNoDatabaseError(error, dbOpen || Boolean(db.isOpen?.()))) throw error;
            // Try taking it from the full read below (or retrying once).
            failedHotKeys.add(key);
          }
        })
      );

      let records;
      try {
        records = await db.kv.toArray();
        dbOpen = true;
      } catch (firstErr) {
        if (isNoDatabaseError(firstErr, dbOpen || Boolean(db.isOpen?.()))) throw firstErr;
        await new Promise(resolve => setTimeout(resolve, READ_AGAIN_MS));
        records = await db.kv.toArray();
        dbOpen = true;
      }

      // Recover any hot key that failed its first read using the full read, else retry once.
      for (const record of records) {
        if ((HOT_KV_KEYS as readonly string[]).includes(record.key)) {
          if (failedHotKeys.has(record.key)) {
            adoptStorageValue(record.key, record.value);
            failedHotKeys.delete(record.key);
          }
          continue;
        }
        if (isRawLocalStorageKey(record.key)) {
          await restoreRawLocalStorageKey(db, record);
          continue;
        }
        adoptStorageValue(record.key, record.value);
      }
      if (failedHotKeys.size > 0) {
        for (const key of [...failedHotKeys]) {
          try {
            const record = await db.kv.get(key);
            if (record) adoptStorageValue(record.key, record.value);
            failedHotKeys.delete(key);
          } catch {
            // Still unreadable after full read + retry.
          }
        }
      }
      if (failedHotKeys.size > 0) {
        savedWorkUnread = true;
        savedWorkRead = false;
        dropPendingEditsAsRefused();
        ready = true;
        notifyBrowserStorageHealth();
        return;
      }
      await migrateIdbOnlyKeysFromLocalStorage();
      replayUnsavedJournals();
      savedWorkRead = true;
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
      if (isNoDatabaseError(error, dbOpen || Boolean(db.isOpen?.()))) {
        // No IndexedDB in this browser/test environment: fall back to localStorage for this visit
        // and never claim saved work was loaded from IndexedDB.
        noDatabase = true;
        savedWorkRead = false;
      } else {
        // IndexedDB read failed twice — mark saved work unreadable and drop pending edits.
        savedWorkUnread = true;
        savedWorkRead = false;
        dropPendingEditsAsRefused();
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
  storedSettings.clear();

  if (typeof window === 'undefined') {
    return;
  }

  for (const { key } of readUnsavedJournals()) {
    window.localStorage.removeItem(key);
  }
  if (journalKey) {
    window.localStorage.removeItem(journalKey);
    journalWritten = false;
  }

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
 * How the settings rows were read. `kept here`: one was changed here and isn't stored yet, so this
 * tab's copy of it stays. `not saved`: one couldn't be saved from here. `unread`: one couldn't be
 * read. With either of the last two, all four stay as they are here.
 */
export type SettingsRead = 'read' | 'kept here' | 'not saved' | 'unread';

/**
 * Another tab saved these keys: read them again. This tab's copy stays until every read has ended.
 * Dropped first, an edit made meanwhile was built from empty settings and saved over everything
 * stored (#719). A key keeps this tab's copy when its read failed, or when it was changed here
 * and that isn't stored yet, or changed here since the read began. Of two reloads at once, the
 * later one counts, whichever ends first.
 *
 * The four settings rows belong together: with one unread, all stay. So does a key kept only in
 * IndexedDB that has no record: the database was emptied (the browser's data cleared). None of
 * those reloaded is ever removed on purpose; "Reset local data" stores defaults.
 *
 * Says how the settings rows were read; the other keys don't count.
 */
export async function reloadBrowserStorageKeys(keys: readonly string[]): Promise<SettingsRead> {
  if (typeof window === 'undefined' || keys.length === 0) {
    return 'read';
  }

  reloadCount += 1;
  const reload = reloadCount;
  const db = appDb;
  const changedHere = (key: string) =>
    dirtyKeys.has(key) || inFlightKeys.has(key) || failedKeys.has(key);
  const settingsRows: readonly string[] = HOT_KV_KEYS.slice(0, 4);
  let settingsUnread = false;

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
        settingsUnread ||= settingsRows.includes(key);
        return null;
      }
    })
  );

  // One this tab couldn't save isn't read either: its copy here is older than what is stored.
  const rows = keys.filter(key => settingsRows.includes(key));
  const notSaved = rows.some(key => failedKeys.has(key));
  settingsUnread ||= notSaved;
  const keptHere = rows.some(
    key =>
      changedHere(key) ||
      !reads.some(read => read?.key === key && read.had === localWrites.get(key))
  );
  for (const read of reads) {
    if (
      !read ||
      (settingsUnread && settingsRows.includes(read.key)) ||
      changedHere(read.key) ||
      localWrites.get(read.key) !== read.had ||
      (lastReload.get(read.key) ?? 0) > reload
    ) {
      continue;
    }
    const { key, stored } = read;
    lastReload.set(key, reload);
    const indexedDbOnly = usesIndexedDbOnly(key);
    if (indexedDbOnly && stored === undefined) {
      continue;
    }
    // Only a row taken in here: an edit made on the copy that stays is a change of that copy.
    noteStored(key, stored);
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
  if (notSaved) return 'not saved';
  if (settingsUnread) return 'unread';
  return keptHere ? 'kept here' : 'read';
}

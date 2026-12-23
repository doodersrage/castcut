/**
 * Settings saved just before leaving the page were lost: the server push waits 5 s, and is only
 * scheduled after the IndexedDB flush resolves, so a quick navigation dropped it and the next
 * load's sync restored the server's older copy (live: workflow remaps reverted on reload).
 *
 * saveSettingsCache marks settings dirty synchronously; on pagehide / hidden we POST the
 * in-memory copy with keepalive, which the browser completes after the page is gone. The
 * debounced push clears the mark when it lands.
 */

import { isSavedWorkUnread } from '../storage/browser-storage';
import { settingsWithoutSecrets } from './secret-fields';

/** keepalive request bodies are capped (~64 KB); larger settings fall back to the next sync. */
const KEEPALIVE_BODY_LIMIT = 60_000;

let dirty = false;
/** A fresh profile's copy has no maps until the first sync — never flush it over the server's. */
let syncedWithServer = false;
/** Pushes held back until this page has pulled, each kept once (pushAfterServerPull). */
let afterServerPull: Array<() => void> = [];
let listenersAttached = false;
let readSettings: (() => unknown) | null = null;

function flush(): void {
  if (!dirty || !readSettings || !syncedWithServer || isSavedWorkUnread()) {
    return;
  }
  dirty = false;
  try {
    // Never with this browser's credentials (secret-fields.ts), like every other push.
    const data = readSettings();
    const body = JSON.stringify({
      namespace: 'settings-cache',
      data: data && typeof data === 'object' ? settingsWithoutSecrets(data) : data,
    });
    if (body.length > KEEPALIVE_BODY_LIMIT || typeof fetch !== 'function') {
      return;
    }
    void fetch('/api/storage', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body,
      keepalive: true,
    }).catch(() => {});
  } catch {
    // Best effort — the next load's sync still merges.
  }
}

function attachListeners(): void {
  if (listenersAttached || typeof window === 'undefined') {
    return;
  }
  if (typeof window.addEventListener !== 'function') {
    return;
  }
  listenersAttached = true;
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
 * Called synchronously from saveSettingsCache. `read` must return the settings as they are when
 * the flush fires (not a snapshot from this save).
 */
export function markSettingsPushPending(read: () => unknown): void {
  readSettings = read;
  // Saves before this page's first sync are merged by that sync — only later edits need this.
  if (!syncedWithServer) {
    return;
  }
  dirty = true;
  attachListeners();
}

/** Called once a settings push has reached the server. */
export function clearSettingsPushPending(): void {
  dirty = false;
}

/** Called when this page's startup sync with the server has finished. */
export const SETTINGS_SYNCED_WITH_SERVER_EVENT = 'settings-synced-with-server';

export function markSettingsSyncedWithServer(): void {
  if (syncedWithServer) return;
  syncedWithServer = true;
  // Pushes held back until this page had pulled (#402) go now.
  const waiting = afterServerPull;
  afterServerPull = [];
  for (const run of waiting) {
    try {
      run();
    } catch {
      // one waiting push failing must not stop the others
    }
  }
  // Readers that hid "you haven't set this up" until the server copy arrived recheck now.
  if (typeof window !== 'undefined' && typeof window.dispatchEvent === 'function') {
    window.dispatchEvent(new Event(SETTINGS_SYNCED_WITH_SERVER_EVENT));
  }
}

/**
 * "Reset local data" put this page's copies back to defaults: until the next pull from the server,
 * nothing is pushed (the debounced push, the page-exit flush and this file's flush all wait for
 * the flag), so the reset never reaches the server's copy.
 */
export function markSettingsNotSyncedWithServer(): void {
  syncedWithServer = false;
  dirty = false;
}

/**
 * Whether this page has pulled the server's copy once — every push of durable data waits for it
 * (settings, studio-extras, the Gallery and its deletion list: #402). Before that pull, or when it
 * failed, this browser's copies may be stale or a fresh profile's defaults.
 */
export function isSettingsSyncedWithServer(): boolean {
  return syncedWithServer;
}

/**
 * Run `push` once this page has pulled from the server (now, if it has). A push held back before
 * the pull (a render finishing, a Gallery deletion) is sent then, from the pulled-and-merged copy.
 */
export function pushAfterServerPull(push: () => void): void {
  if (syncedWithServer) {
    push();
    return;
  }
  if (!afterServerPull.includes(push)) afterServerPull.push(push);
}

'use client';

import { useSyncExternalStore } from 'react';
import {
  BROWSER_STORAGE_HEALTH_EVENT,
  BROWSER_STORAGE_HEALTH_SERVER_SNAPSHOT,
  getBrowserStorageHealth,
  whenBrowserStorageReady,
  type BrowserStorageHealth,
} from '@/lib/storage/browser-storage';

let lastSnapshot: BrowserStorageHealth = BROWSER_STORAGE_HEALTH_SERVER_SNAPSHOT;

/** The same object while nothing changed (useSyncExternalStore compares snapshots by identity). */
function getSnapshot(): BrowserStorageHealth {
  const next = getBrowserStorageHealth();
  if (
    next.ready !== lastSnapshot.ready ||
    next.lastSavedAt !== lastSnapshot.lastSavedAt ||
    next.lastError !== lastSnapshot.lastError ||
    next.dirtyCount !== lastSnapshot.dirtyCount ||
    next.unread !== lastSnapshot.unread ||
    next.editsLeftOut !== lastSnapshot.editsLeftOut ||
    next.editsOlder !== lastSnapshot.editsOlder
  ) {
    lastSnapshot = next;
  }
  return lastSnapshot;
}

function subscribe(onChange: () => void): () => void {
  void whenBrowserStorageReady().then(onChange);
  window.addEventListener(BROWSER_STORAGE_HEALTH_EVENT, onChange);
  return () => window.removeEventListener(BROWSER_STORAGE_HEALTH_EVENT, onChange);
}

/**
 * Browser storage health for the page. The first render (the server's, and the client's
 * hydration render) is the server's view, storage not ready; the browser's own state follows
 * straight after. Reading the browser's state in the first render made the hydration render
 * differ from the server HTML whenever storage was ready by then ("Saving 1 change…" against
 * "Loading browser storage…"). React then threw the server HTML away and rendered the tree
 * again, dropping a click made on it in the meantime (#166: Settings' Heal & ready).
 */
export function useBrowserStorageHealth(): BrowserStorageHealth {
  return useSyncExternalStore(subscribe, getSnapshot, () => BROWSER_STORAGE_HEALTH_SERVER_SNAPSHOT);
}

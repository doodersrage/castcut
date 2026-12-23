/**
 * Whether this page has read the server's copy of what a Short is made of: the settings (the
 * board, its Scenes) and the scripts.
 *
 * A Short that is ahead of its script is written into it on any page (ShortScriptWatcher,
 * useDayShortSync). Done before the page had read the server's scripts, an old browser put its old
 * script over another browser's newer one, only because a page was opened. So that write waits
 * until both are read, the user's own edits too, and is worked out from what is stored then.
 * Until then an edit is kept with the board. A read that fails is tried again; when the page is
 * closed first, the next one writes it.
 */
import { startupPullDone, subscribeSyncStatus } from '../storage/sync-status';
import { syncSceneScriptsWithServer } from './scene-script-store-client';

/** The scripts are asked for again this long after a try that failed. */
export const SHORT_READ_RETRY_MS = 30_000;

let scriptsRead = false;
let started = false;
let reading = false;
let retry: ReturnType<typeof setTimeout> | null = null;
const listeners = new Set<() => void>();
let last = false;

/** Whether a Short may be written into its script now. */
export function shortServerRead(): boolean {
  return startupPullDone() && scriptsRead;
}

function tell(): void {
  const now = shortServerRead();
  if (now === last) return;
  last = now;
  for (const listener of [...listeners]) listener();
}

function readScripts(): void {
  if (reading || scriptsRead) return;
  retry = null;
  reading = true;
  void syncSceneScriptsWithServer().then(ok => {
    reading = false;
    scriptsRead = ok;
    if (!ok) {
      retry = setTimeout(readScripts, SHORT_READ_RETRY_MS);
      // Doesn't keep a test process open.
      (retry as { unref?: () => void }).unref?.();
    }
    tell();
  });
}

/** Starts reading (once per page) and tells `listener` when {@link shortServerRead} changes. */
export function subscribeShortServerRead(listener: () => void): () => void {
  listeners.add(listener);
  if (!started) {
    started = true;
    subscribeSyncStatus(tell);
    readScripts();
    tell();
  }
  return () => void listeners.delete(listener);
}

/** Test hook: as a page just opened. */
export function resetShortServerReadForTests(): void {
  if (retry) clearTimeout(retry);
  retry = null;
  scriptsRead = last = started = reading = false;
  listeners.clear();
}

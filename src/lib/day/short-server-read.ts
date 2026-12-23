/**
 * Whether this page has read the server's copy of what a Short is made of: the settings (the
 * board, its Scenes) and the scripts.
 *
 * The app writes a Short that is ahead of its script into it by itself, on any page
 * (ShortScriptWatcher, useDayShortSync). Done before the page had read the server's scripts, an
 * old browser put its old script over another browser's newer one, only because a page was
 * opened. So that write waits for 'read', and is worked out from what is stored then. When the
 * server can't be read it isn't made: the board stays ahead of its script, and the write follows
 * once a later try reads the server, on this page or the next.
 *
 * An edit made on the Short page isn't held up by a server out of reach: 'failed' lets it go in.
 */
import {
  startupPullState,
  subscribeSyncStatus,
  type StartupPullState,
} from '../storage/sync-status';
import { syncSceneScriptsWithServer } from './scene-script-store-client';

export type ShortServerRead = 'waiting' | 'read' | 'failed';

/** Settings still not read after this count as out of reach until they are. */
export const SHORT_READ_PATIENCE_MS = 30_000;
/** The scripts are asked for again this long after a try that failed. */
export const SHORT_READ_RETRY_MS = 30_000;

let scripts: 'waiting' | 'read' | 'failed' = 'waiting';
let slow = false;
let started = false;
let reading = false;
let retry: ReturnType<typeof setTimeout> | null = null;
const listeners = new Set<() => void>();
let last: ShortServerRead = 'waiting';

/**
 * 'read': both are. 'failed': the settings can't be read, or don't answer. Settings read but not
 * the scripts is still 'waiting': the server is there, and they are asked for again.
 */
export function combinedRead(
  settings: StartupPullState,
  scriptsRead: 'waiting' | 'read' | 'failed',
  tooSlow: boolean
): ShortServerRead {
  if (settings === 'done' && scriptsRead === 'read') return 'read';
  return settings === 'failed' || (settings === 'waiting' && tooSlow) ? 'failed' : 'waiting';
}

export function shortServerRead(): ShortServerRead {
  return combinedRead(startupPullState(), scripts, slow);
}

/** Whether a Short may be written into its script now. */
export function mayWriteShort(read: ShortServerRead, editedHere: boolean): boolean {
  return read === 'read' || (read === 'failed' && editedHere);
}

/** A wait that doesn't keep a test process open. */
function wait(run: () => void, ms: number): ReturnType<typeof setTimeout> {
  const timer = setTimeout(run, ms);
  (timer as { unref?: () => void }).unref?.();
  return timer;
}

function tell(): void {
  const now = shortServerRead();
  if (now === last) return;
  last = now;
  for (const listener of [...listeners]) listener();
}

function readScripts(): void {
  if (reading || scripts === 'read') return;
  if (retry) clearTimeout(retry);
  retry = null;
  reading = true;
  void syncSceneScriptsWithServer().then(ok => {
    reading = false;
    scripts = ok ? 'read' : 'failed';
    if (!ok) retry = wait(readScripts, SHORT_READ_RETRY_MS);
    tell();
  });
}

/** Starts reading (once per page) and tells `listener` when {@link shortServerRead} changes. */
export function subscribeShortServerRead(listener: () => void): () => void {
  listeners.add(listener);
  if (!started) {
    started = true;
    subscribeSyncStatus(tell);
    wait(() => {
      slow = true;
      tell();
    }, SHORT_READ_PATIENCE_MS);
    readScripts();
    tell();
  }
  return () => void listeners.delete(listener);
}

/** Test hook: as a page just opened. */
export function resetShortServerReadForTests(): void {
  if (retry) clearTimeout(retry);
  retry = null;
  scripts = 'waiting';
  last = 'waiting';
  slow = started = reading = false;
  listeners.clear();
}

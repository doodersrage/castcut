const CHANNEL = 'comfy-prompt-studio-sync-v1';

export type TabSyncMessage =
  | { type: 'gallery-updated' }
  | { type: 'history-updated' }
  | { type: 'settings-updated' }
  | { type: 'avoided-tokens-updated' }
  /** The scripts one tab changed or deleted, themselves (day/scene-script-store-client.ts). */
  | { type: 'scripts-updated'; changes: unknown };

let channel: BroadcastChannel | null = null;

function getChannel(): BroadcastChannel | null {
  // Node 22+ exposes BroadcastChannel globally; only wire cross-tab sync in browsers.
  if (
    typeof window === 'undefined' ||
    typeof document === 'undefined' ||
    typeof BroadcastChannel === 'undefined'
  ) {
    return null;
  }
  if (!channel) {
    channel = new BroadcastChannel(CHANNEL);
  }
  return channel;
}

export function broadcastTabSync(message: TabSyncMessage): void {
  getChannel()?.postMessage(message);
}

/** The longest anything here waits for storage: when it is blocked, a save or a read may never end. */
export const TAB_WAIT_MS = 4000;

/** Scripts not told yet, as they are still being saved; each tells its own. */
const scriptsWaiting = new Set<() => void>();
/** Set while settings wait for those scripts. */
let settingsWaiting: ReturnType<typeof setTimeout> | null = null;
let leavingWatched = false;

function tellWaiting(): void {
  for (const tell of [...scriptsWaiting]) tell();
}

/** Scripts changed here, told once they are saved, and then the settings that waited for them. */
export function broadcastScripts(saved: Promise<unknown>, changes: unknown): void {
  const tell = () => {
    if (!scriptsWaiting.delete(tell)) return;
    broadcastTabSync({ type: 'scripts-updated', changes });
    if (scriptsWaiting.size || !settingsWaiting) return;
    clearTimeout(settingsWaiting);
    settingsWaiting = null;
    broadcastTabSync({ type: 'settings-updated' });
  };
  scriptsWaiting.add(tell);
  saved.then(tell, tell);
  if (leavingWatched || typeof window === 'undefined') return;
  leavingWatched = true;
  // The page is closed or loaded again: what waits is told now, or never.
  window.addEventListener?.('pagehide', tellWaiting);
}

/**
 * Settings saved here: told at once, or right after the scripts being saved, never before them. A
 * Short's Shots are in the settings, and new Shots with the old script look like scenes removed on
 * Script. After a while the scripts are told as they are, saved or not.
 */
export function broadcastSettings(): void {
  if (scriptsWaiting.size) settingsWaiting ??= setTimeout(tellWaiting, TAB_WAIT_MS);
  else broadcastTabSync({ type: 'settings-updated' });
}

let scriptsTaker: ((changes: unknown) => Promise<void>) | undefined;
/** Takes in the scripts another tab told; Play's script store registers it as it loads. */
export function registerScriptsTaker(take: (changes: unknown) => Promise<void>): void {
  scriptsTaker = take;
}
export async function takeScripts(changes: unknown): Promise<void> {
  if (!scriptsTaker) throw new Error('Nothing here takes in scripts.');
  await scriptsTaker(changes);
}

export function subscribeTabSync(handler: (message: TabSyncMessage) => void): () => void {
  const ch = getChannel();
  if (!ch) {
    return () => undefined;
  }
  const listener = (event: MessageEvent<TabSyncMessage>) => {
    if (event.data?.type) {
      handler(event.data);
    }
  };
  ch.addEventListener('message', listener);
  return () => ch.removeEventListener('message', listener);
}

/**
 * Header / sidebar jobs chips open the SystemTray's jobs panel. On desktop the tray shows no
 * floating card until asked (it covered page content in every corner, UI review 2026-10-15).
 *
 * The tray loads after the page (a deferred chunk), and the chips show sooner. A press before
 * the tray listens is kept for a few seconds and opens the panel once it does; before, it was
 * lost (the "1 job" chip did nothing while a page was still loading).
 */
export const SYSTEM_TRAY_PANEL_EVENT = 'castcut:system-tray-panel';

export type SystemTrayPanelAnchor = 'top' | 'bottom';

/** How long a press made before the tray listens still opens it. */
export const SYSTEM_TRAY_PENDING_OPEN_MS = 10_000;

let listening = 0;
let pending: { anchor: SystemTrayPanelAnchor; at: number } | null = null;

export function openSystemTrayPanel(anchor: SystemTrayPanelAnchor, now = Date.now()): void {
  if (typeof window === 'undefined') return;
  if (listening === 0) {
    pending = { anchor, at: now };
    return;
  }
  window.dispatchEvent(new CustomEvent(SYSTEM_TRAY_PANEL_EVENT, { detail: { anchor } }));
}

/**
 * The tray listens for presses; one made before it listened (within a few seconds) is handed
 * over at once, with `waitMs` the time left of its few seconds (the tray may not have its jobs
 * yet: it opens the panel if they arrive within that time). A press while it listens has 0. Returns the way to stop listening.
 */
export function listenSystemTrayPanel(
  onOpen: (anchor: SystemTrayPanelAnchor, waitMs: number) => void,
  now = Date.now()
): () => void {
  if (typeof window === 'undefined') return () => {};
  const handler = (event: Event) => {
    const next = (event as CustomEvent<{ anchor?: SystemTrayPanelAnchor }>).detail?.anchor;
    onOpen(next === 'top' ? 'top' : 'bottom', 0);
  };
  window.addEventListener(SYSTEM_TRAY_PANEL_EVENT, handler);
  listening += 1;
  const asked = pending;
  pending = null;
  if (asked && now - asked.at <= SYSTEM_TRAY_PENDING_OPEN_MS) {
    onOpen(asked.anchor, Math.max(1, SYSTEM_TRAY_PENDING_OPEN_MS - (now - asked.at)));
  }
  return () => {
    listening = Math.max(0, listening - 1);
    window.removeEventListener(SYSTEM_TRAY_PANEL_EVENT, handler);
  };
}

/** The Queue page lists every job itself: the tray shows no jobs card there. */
export function isSystemTrayQueuePage(pathname: string | null | undefined): boolean {
  return pathname === '/queue' || pathname === '/m/queue';
}

/**
 * Whether the jobs panel can open: it lives in the tray's jobs card (SystemTrayActivityCard),
 * which shows only while something is going, with a job to name (`primary`), off the Queue
 * page. The one rule for both sides: a status press opens the panel only then, else it goes to
 * the Queue (AppStatusLine); the tray ignores a press otherwise and closes the panel when this
 * turns false (SystemTray), so it never opens by itself when the next job starts.
 */
export function systemTrayPanelCanOpen(state: {
  hasActivity: boolean;
  primary: unknown;
  pathname: string | null | undefined;
}): boolean {
  return state.hasActivity && state.primary != null && !isSystemTrayQueuePage(state.pathname);
}

/**
 * Whether the tray shows at all: activity, or a notice (its notices show without the panel).
 */
export function systemTrayHasContent(state: {
  hasActivity: boolean;
  trayMessages: readonly unknown[];
}): boolean {
  return state.hasActivity || state.trayMessages.length > 0;
}

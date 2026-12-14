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
 * over at once. Returns the way to stop listening.
 */
export function listenSystemTrayPanel(
  onOpen: (anchor: SystemTrayPanelAnchor) => void,
  now = Date.now()
): () => void {
  if (typeof window === 'undefined') return () => {};
  const handler = (event: Event) => {
    const next = (event as CustomEvent<{ anchor?: SystemTrayPanelAnchor }>).detail?.anchor;
    onOpen(next === 'top' ? 'top' : 'bottom');
  };
  window.addEventListener(SYSTEM_TRAY_PANEL_EVENT, handler);
  listening += 1;
  const asked = pending;
  pending = null;
  if (asked && now - asked.at <= SYSTEM_TRAY_PENDING_OPEN_MS) onOpen(asked.anchor);
  return () => {
    listening = Math.max(0, listening - 1);
    window.removeEventListener(SYSTEM_TRAY_PANEL_EVENT, handler);
  };
}

/**
 * Whether the tray has anything to show: activity, or a notice. The tray renders nothing
 * otherwise, so a press asking for its panel would do nothing: a status button then goes to the
 * Queue instead (AppStatusLine), and the tray ignores the press (SystemTray).
 */
export function systemTrayHasContent(state: {
  hasActivity: boolean;
  trayMessages: readonly unknown[];
}): boolean {
  return state.hasActivity || state.trayMessages.length > 0;
}

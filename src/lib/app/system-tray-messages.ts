import { readBrowserString, writeBrowserString } from '../storage/browser-storage';

/**
 * The one store for transient notices in the system tray. `app-toast.ts` is a set of
 * convenience wrappers over it — there used to be a second, parallel toast store and the tray
 * stacked both lists. The persistent inbox (`notification-center.ts`) also surfaces here.
 *
 * React reads it with `useSyncExternalStore(subscribeSystemTrayMessages,
 * getSystemTrayMessagesSnapshot, …)`; the window event stays for non-React listeners.
 */

export type SystemTrayMessageTone = 'neutral' | 'success' | 'warning' | 'danger' | 'info';

export type SystemTrayMessage = {
  id: string;
  text: string;
  tone: SystemTrayMessageTone;
  href?: string;
  /** Secondary CTA label (e.g. Retry). */
  actionLabel?: string;
  /** CustomEvent / window name dispatched on action click. */
  actionEvent?: string;
  /** Called on action click (an Undo) — in place of, or as well as, `actionEvent`. */
  onAction?: () => void;
  /** Buttons that run and leave the notice: whoever pushed it takes it away. */
  buttons?: Array<{ label: string; onClick: () => void }>;
  /** No auto-dismiss — stays until the user closes it (failures). */
  sticky?: boolean;
  /** Never replaced or pushed out by another notice: it has words that are nowhere else. */
  keep?: boolean;
  at: number;
};

export const SYSTEM_TRAY_MESSAGES_EVENT = 'system-tray-messages';

const MAX_VISIBLE = 4;
const DEFAULT_TTL_MS = 6500;
const EMPTY: readonly SystemTrayMessage[] = Object.freeze([]);

let messages: readonly SystemTrayMessage[] = EMPTY;
const listeners = new Set<() => void>();

/** A copy, newest first. */
export function getSystemTrayMessages(): SystemTrayMessage[] {
  return [...messages];
}

/** Stable reference until the list changes — for `useSyncExternalStore`. */
export function getSystemTrayMessagesSnapshot(): readonly SystemTrayMessage[] {
  return messages;
}

export function getSystemTrayMessagesServerSnapshot(): readonly SystemTrayMessage[] {
  return EMPTY;
}

export function subscribeSystemTrayMessages(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

function setMessages(next: readonly SystemTrayMessage[]): void {
  messages = next.length === 0 ? EMPTY : next;
  for (const listener of listeners) {
    listener();
  }
  if (typeof window === 'undefined') {
    return;
  }
  window.dispatchEvent(
    new CustomEvent(SYSTEM_TRAY_MESSAGES_EVENT, { detail: getSystemTrayMessages() })
  );
}

export function pushSystemTrayMessage(input: {
  text: string;
  tone?: SystemTrayMessageTone;
  href?: string;
  actionLabel?: string;
  actionEvent?: string;
  /** A button on the notice that runs `onClick` and dismisses it (an Undo). */
  action?: { label: string; onClick: () => void };
  /** Buttons that run and leave the notice. */
  buttons?: Array<{ label: string; onClick: () => void }>;
  /** 0 = sticky until dismissed. */
  ttlMs?: number;
  /** Shown with Activity notifications off too: work may be lost. */
  always?: boolean;
  /** Never replaced or pushed out by another notice: it has words that are nowhere else. */
  keep?: boolean;
}): string | null {
  const text = input.text.trim();
  if (!text || typeof window === 'undefined') {
    return null;
  }
  if (!input.always && !loadToastPreferenceEnabled()) {
    return null;
  }
  const tone = input.tone ?? 'neutral';
  const ttl = input.ttlMs ?? DEFAULT_TTL_MS;
  const id = crypto.randomUUID();
  const entry: SystemTrayMessage = {
    id,
    text,
    tone,
    href: input.href,
    // A link's own words (no button): "The run on Script" rather than a failure guide's label.
    ...(input.actionLabel?.trim() && !input.actionEvent?.trim() && input.href
      ? { actionLabel: input.actionLabel.trim() }
      : {}),
    ...(input.actionLabel?.trim() && input.actionEvent?.trim()
      ? { actionLabel: input.actionLabel.trim(), actionEvent: input.actionEvent.trim() }
      : {}),
    ...(input.action?.label.trim()
      ? { actionLabel: input.action.label.trim(), onAction: input.action.onClick }
      : {}),
    ...(input.buttons?.length ? { buttons: input.buttons } : {}),
    ...(ttl <= 0 ? { sticky: true } : {}),
    ...(input.keep ? { keep: true } : {}),
    at: Date.now(),
  };
  // The same notice again (a retry loop failing the same way) replaces the old one.
  const rest = messages.filter(
    message => message.keep || message.text !== text || message.tone !== tone
  );
  const next = [entry, ...rest];
  // Too many plain notices: the oldest plain notice goes. Notices with buttons (buttons, action
  // or actionEvent) and kept ones do not count toward the cap and stay until used, closed, or
  // taken away by the part that showed them (#963). The newest notice is never dropped.
  const hasButtons = (message: SystemTrayMessage) =>
    Boolean(message.buttons?.length || message.onAction || message.actionEvent);
  if (next.filter(message => !message.keep && !hasButtons(message)).length > MAX_VISIBLE) {
    const plain = next.findLastIndex(
      (message, index) => index > 0 && !message.keep && !hasButtons(message)
    );
    if (plain >= 0) next.splice(plain, 1);
  }
  setMessages(next);
  if (ttl > 0) {
    window.setTimeout(() => {
      expireSystemTrayMessage(id);
    }, ttl);
  }
  return id;
}

/** After a hold ends, a notice whose time ran out while held stays this much longer. */
export const SYSTEM_TRAY_RESUME_GRACE_MS = 2500;

let holds = 0;
const expiredWhileHeld = new Set<string>();

function expireSystemTrayMessage(id: string): void {
  if (holds > 0) {
    expiredWhileHeld.add(id);
    return;
  }
  dismissSystemTrayMessage(id);
}

/**
 * Notices don't fade while the pointer or keyboard focus is on one (TrayNotice holds them), so
 * an Undo someone is reaching for doesn't vanish under them. Returns the release; a notice whose
 * time ran out meanwhile fades `SYSTEM_TRAY_RESUME_GRACE_MS` after the last hold ends.
 */
export function holdSystemTrayMessages(): () => void {
  holds += 1;
  let released = false;
  return () => {
    if (released) return;
    released = true;
    holds = Math.max(0, holds - 1);
    if (holds > 0 || expiredWhileHeld.size === 0 || typeof window === 'undefined') return;
    const ids = [...expiredWhileHeld];
    expiredWhileHeld.clear();
    window.setTimeout(() => {
      for (const id of ids) expireSystemTrayMessage(id);
    }, SYSTEM_TRAY_RESUME_GRACE_MS);
  };
}

export function dismissSystemTrayMessage(id: string): void {
  const next = messages.filter(message => message.id !== id);
  if (next.length !== messages.length) {
    setMessages(next);
  }
}

export function clearSystemTrayMessages(): void {
  if (messages.length === 0) {
    return;
  }
  setMessages(EMPTY);
}

export function rememberToastPreference(enabled: boolean): void {
  writeBrowserString('comfy-app-toast-enabled-v1', enabled ? '1' : '0');
}

export function loadToastPreferenceEnabled(): boolean {
  const value = readBrowserString('comfy-app-toast-enabled-v1');
  return value !== '0';
}

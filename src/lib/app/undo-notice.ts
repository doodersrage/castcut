import { pushAppToast } from './toast';
import { dismissSystemTrayMessage, getSystemTrayMessagesSnapshot } from './system-tray-messages';

/**
 * The owner's delete rule (2026-12-11): a step that can be put back happens at once, with an
 * Undo notice. The Undo is the notice's own button, so it is there for exactly as long as the
 * notice is (and the notice doesn't fade while the pointer or focus is on it:
 * `holdSystemTrayMessages`).
 *
 * Keyboard: the Undo is a real button in the tray (Tab reaches it), and while any Undo notice is
 * up, Alt+Shift+Z (Option+Shift+Z on a Mac) runs the newest one's Undo from anywhere on the page
 * except a text field, select or contenteditable (there the key types).
 *
 * When notices are turned off nothing shows, so `undoNotice` returns false and the caller asks
 * first instead (`confirmLoss`).
 */

export const UNDO_NOTICE_LABEL = 'Undo';
/** For `aria-keyshortcuts` and the shortcuts list. */
export const UNDO_NOTICE_KEYS = 'Alt+Shift+Z';
/** How long an Undo notice stays (longer than a plain notice's 6.5 s). */
export const UNDO_NOTICE_TTL_MS = 10_000;

type KeyLike = Pick<KeyboardEvent, 'altKey' | 'shiftKey' | 'ctrlKey' | 'metaKey' | 'key' | 'code'>;

/** Alt+Shift+Z, by the key's place (Option+Shift+Z types "¸" on a Mac). */
export function isUndoNoticeKey(event: KeyLike): boolean {
  return (
    event.altKey &&
    event.shiftKey &&
    !event.ctrlKey &&
    !event.metaKey &&
    (event.code === 'KeyZ' || event.key.toLowerCase() === 'z')
  );
}

/** Runs the newest Undo notice still in the tray, and closes it. False when there is none. */
export function runNewestUndoNotice(): boolean {
  const notice = getSystemTrayMessagesSnapshot().find(
    message => message.actionLabel === UNDO_NOTICE_LABEL && message.onAction
  );
  if (!notice) return false;
  dismissSystemTrayMessage(notice.id);
  notice.onAction!();
  return true;
}

/** An input, textarea, select or contenteditable element (or inside one): keys there type. */
export function isEditableTarget(target: EventTarget | null | undefined): boolean {
  const el = target as {
    tagName?: unknown;
    isContentEditable?: unknown;
    closest?: (selector: string) => unknown;
  } | null;
  if (!el || typeof el !== 'object') return false;
  const tag = typeof el.tagName === 'string' ? el.tagName.toUpperCase() : '';
  if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return true;
  if (el.isContentEditable === true) return true;
  return (
    typeof el.closest === 'function' &&
    Boolean(el.closest('[contenteditable]:not([contenteditable="false"])'))
  );
}

type KeyTarget = Pick<Window, 'addEventListener'>;
const installed = new WeakSet<object>();

/** Listens for the Undo key once per window (undoNotice and TrayNotice both call it). */
export function installUndoNoticeKey(
  target: KeyTarget | undefined = typeof window === 'undefined' ? undefined : window
): void {
  if (!target || installed.has(target)) return;
  installed.add(target);
  target.addEventListener(
    'keydown',
    (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.repeat || !isUndoNoticeKey(event)) return;
      // Typing: Option+Shift+Z types "¸" on a Mac, so the key stays the field's.
      if (isEditableTarget(event.target)) return;
      if (runNewestUndoNotice()) {
        event.preventDefault();
        event.stopPropagation();
      }
    },
    // Before a page's own keys (Cut's history listens on window too).
    { capture: true }
  );
}

/**
 * Shows "<text>" with an Undo button for `ttlMs` (10 s). `undo` runs at most once. Returns false
 * when the notice could not show (notices off, no window): ask first instead.
 */
export function undoNotice(input: { text: string; undo: () => void; ttlMs?: number }): boolean {
  let done = false;
  const once = () => {
    if (done) return;
    done = true;
    input.undo();
  };
  const id = pushAppToast({
    text: input.text,
    tone: 'neutral',
    action: { label: UNDO_NOTICE_LABEL, onClick: once },
    ttlMs: input.ttlMs ?? UNDO_NOTICE_TTL_MS,
  });
  if (id === null) return false;
  installUndoNoticeKey();
  return true;
}

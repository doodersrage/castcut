import {
  BROWSER_STORAGE_HEALTH_EVENT,
  getBrowserStorageHealth,
  whenBrowserStorageReady,
} from '../storage/browser-storage';
import {
  dismissSystemTrayMessage,
  getSystemTrayMessagesSnapshot,
  pushSystemTrayMessage,
} from './system-tray-messages';

export const UNREAD_WORK_TEXT =
  'Castcut couldn’t read the work saved in this browser, so your Casts, Shots, Shorts, Story or Gallery may look empty. Castcut hasn’t deleted anything. Changes you make now can’t be saved, and new renders won’t start. Renders already running will show up after you reload. Reload the page to try again.';
export const UNREAD_CHANGE_TEXT =
  'Changes on this page aren’t being saved: Castcut couldn’t read the work saved in this browser. Castcut hasn’t deleted anything. Reload the page to try again.';
/** Reloaded, and still not read. */
export const UNREAD_AGAIN_TEXT =
  'Castcut still can’t read the work saved in this browser. Castcut hasn’t deleted anything, but changes you make now can’t be saved. Close every other Castcut tab, then restart the browser and open Castcut again. If it stays, check that this isn’t a private window, and that no browser setting blocks storage for this site.';
export const TROUBLESHOOTING_URL = 'https://doodersrage.github.io/castcut/troubleshooting/#storage';
export const SLOW_WORK_TEXT =
  'Your saved work is taking unusually long to load. Castcut hasn’t deleted anything. Changes you make now are saved once it has loaded. If this stays, reload the page.';
export const LEFT_OUT_TEXT =
  'Some changes that weren’t saved yet couldn’t be added to your saved work: what is stored for them doesn’t look as expected. Castcut hasn’t deleted anything, and keeps those changes to try again.';
/** An early edit and a later change of the same thing: the later one stays. */
export const OLDER_EDIT_TEXT =
  'Some changes made while Castcut was still loading weren’t added to your saved work: the same things may have been changed again later, so what is stored stays. Castcut hasn’t deleted anything, and keeps the earlier ones in this browser’s storage. If something isn’t as you want it, change it again.';

/** How long loading may take before the page says so. */
export const SLOW_WORK_MS = 15_000;
/** Closed by the user, the notice comes back with a later change that isn't saved, not sooner. */
export const UNREAD_AGAIN_MS = 60_000;

/** Set in this tab while its last page couldn't read the saved work: reloading didn't help, then. */
const UNREAD_BEFORE_KEY = 'castcut-unread-before-v1';

function unreadBefore(now: boolean): boolean {
  try {
    const before = window.sessionStorage.getItem(UNREAD_BEFORE_KEY) !== null;
    if (now) window.sessionStorage.setItem(UNREAD_BEFORE_KEY, '1');
    else window.sessionStorage.removeItem(UNREAD_BEFORE_KEY);
    return before;
  } catch {
    // No sessionStorage either: a setting blocks storage here.
    return true;
  }
}

/** Says when the saved work couldn't be read, or takes long to load (#715, #722). Returns the stop. */
export function startUnreadWorkNotice(): () => void {
  let noticeId: string | null = null;
  let shownAt = 0;
  let refusedThen = 0;
  let unreadShown = false;
  let saidLeftOut = 0;
  let saidOlder = 0;

  const show = (text: string) => {
    if (noticeId) dismissSystemTrayMessage(noticeId);
    noticeId = pushSystemTrayMessage({
      text,
      tone: 'danger',
      ttlMs: 0,
      always: true,
      buttons: [
        { label: 'Reload', onClick: () => window.location.reload() },
        ...(text === UNREAD_AGAIN_TEXT
          ? [
              {
                label: 'More help',
                onClick: () => void window.open(TROUBLESHOOTING_URL, '_blank', 'noopener'),
              },
            ]
          : []),
      ],
    });
    shownAt = Date.now();
  };
  const check = () => {
    const { ready, unread, refusedSaves, editsLeftOut, editsOlder } = getBrowserStorageHealth();
    if (!ready) return;
    if (editsLeftOut > saidLeftOut) {
      saidLeftOut = editsLeftOut;
      pushSystemTrayMessage({ text: LEFT_OUT_TEXT, tone: 'danger', ttlMs: 0, always: true });
    }
    if (editsOlder > saidOlder) {
      saidOlder = editsOlder;
      pushSystemTrayMessage({ text: OLDER_EDIT_TEXT, tone: 'danger', ttlMs: 0, always: true });
    }
    if (!unread) {
      unreadBefore(false);
      if (noticeId) dismissSystemTrayMessage(noticeId);
      noticeId = null;
      return;
    }
    if (!unreadShown) {
      unreadShown = true;
      refusedThen = refusedSaves;
      show(unreadBefore(true) ? UNREAD_AGAIN_TEXT : UNREAD_WORK_TEXT);
      return;
    }
    const open = getSystemTrayMessagesSnapshot().some(message => message.id === noticeId);
    if (open || refusedSaves === refusedThen || Date.now() - shownAt < UNREAD_AGAIN_MS) return;
    refusedThen = refusedSaves;
    show(UNREAD_CHANGE_TEXT);
  };

  const slow = setTimeout(() => {
    if (!getBrowserStorageHealth().ready) show(SLOW_WORK_TEXT);
  }, SLOW_WORK_MS);
  window.addEventListener(BROWSER_STORAGE_HEALTH_EVENT, check);
  void whenBrowserStorageReady().then(check);
  return () => {
    clearTimeout(slow);
    window.removeEventListener(BROWSER_STORAGE_HEALTH_EVENT, check);
  };
}

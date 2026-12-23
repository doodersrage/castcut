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
  'Castcut couldn’t read the work saved in this browser, so your Casts, Shots, Shorts, Story or Gallery may look empty. Nothing was deleted. Changes you make now, and renders that finish, can’t be saved, and new renders won’t start. Reload the page to try again.';
export const UNREAD_CHANGE_TEXT =
  'Changes on this page aren’t being saved: Castcut couldn’t read the work saved in this browser. Nothing was deleted. Reload the page to try again.';
export const SLOW_WORK_TEXT =
  'Your saved work is taking unusually long to load. Nothing was deleted. Changes you make now are saved once it has loaded. If this stays, reload the page.';
export const LEFT_OUT_TEXT =
  'Some changes that weren’t saved yet couldn’t be added to your saved work: what is stored for them doesn’t look as expected. Nothing was deleted.';

/** How long loading may take before the page says so. */
export const SLOW_WORK_MS = 15_000;
/** Closed by the user, the notice comes back with a later change that isn't saved, not sooner. */
export const UNREAD_AGAIN_MS = 60_000;

/** Says when the saved work couldn't be read, or takes long to load (#715, #722). Returns the stop. */
export function startUnreadWorkNotice(): () => void {
  let noticeId: string | null = null;
  let shownAt = 0;
  let refusedThen = 0;
  let unreadShown = false;
  let leftOutShown = false;

  const show = (text: string) => {
    if (noticeId) dismissSystemTrayMessage(noticeId);
    noticeId = pushSystemTrayMessage({
      text,
      tone: 'danger',
      ttlMs: 0,
      always: true,
      buttons: [{ label: 'Reload', onClick: () => window.location.reload() }],
    });
    shownAt = Date.now();
  };
  const check = () => {
    const { ready, unread, refusedSaves, editsLeftOut } = getBrowserStorageHealth();
    if (!ready) return;
    if (editsLeftOut > 0 && !leftOutShown) {
      leftOutShown = true;
      pushSystemTrayMessage({ text: LEFT_OUT_TEXT, tone: 'danger', ttlMs: 0, always: true });
    }
    if (!unread) {
      if (noticeId) dismissSystemTrayMessage(noticeId);
      noticeId = null;
      return;
    }
    if (!unreadShown) {
      unreadShown = true;
      refusedThen = refusedSaves;
      show(UNREAD_WORK_TEXT);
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

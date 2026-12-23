'use client';

import { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { SAVE_STILL_FAILED_TEXT } from '@/lib/app/save-failed-notice';
import { dismissSystemTrayMessage, pushSystemTrayMessage } from '@/lib/app/system-tray-messages';
import { pageIsHeld, subscribePageHold } from '@/lib/app/page-hold';
import {
  otherTabState,
  putOtherTabNoticeAway,
  subscribeOpenTabs,
  type OtherTabState,
} from '@/lib/storage/open-tabs';
import { reloadOnceSaved } from '@/lib/storage/reload-saved';

const OPEN_TITLE = 'Castcut is also open in another tab or window';
const OPEN_TEXT =
  'Changes you make in one can undo changes made in the other. Keep the one you’re working in, or the one that’s rendering, and close the rest. Then reload the one you kept before you go on.';
// Not "is closed": it may only be asleep.
const CLOSED_TITLE = 'Castcut was also open in another tab or window';
// Not "for the latest changes": what the other tab saved last may have replaced this tab's own.
const CLOSED_TEXT =
  'Reload this one before you go on. Then check the last things you changed here: some may be missing.';
/** While a run renders here: leaving the page would stop it (page-hold.ts). */
const HELD_TEXT =
  'A run is still going in this tab. Reload when it’s done, before you go on. Then check the last things you changed here: some may be missing.';

const TOAST_MS = 15_000;
/** The app's fixed headers cover this much of the page's top. */
const HEADER_PX = 80;

/** The tray needs crypto.randomUUID, which a plain http network address doesn't have. */
function sayInTray(input: Parameters<typeof pushSystemTrayMessage>[0]): string | null {
  try {
    return pushSystemTrayMessage(input);
  } catch {
    return null;
  }
}

/** What the tray has already said, across the shells this notice is shown in. */
let told: OtherTabState = null;

/** In the tray too, once, when the page is scrolled past the notice. Returns the clean-up. */
function useToldInView(
  state: OtherTabState,
  title: string,
  text: string,
  notice: React.RefObject<HTMLDivElement | null>
) {
  const words = useRef('');
  useEffect(() => {
    words.current = `${title}. ${text}`;
  }, [title, text]);
  useEffect(() => {
    if (!state) told = null;
    if (!state || told === state) return;
    let toast: string | null = null;
    const tell = () => {
      const box = notice.current?.getBoundingClientRect();
      // A hidden tab says it when it is looked at.
      if (!box || told === state || document.visibilityState !== 'visible') return;
      told = state;
      if (box.bottom > HEADER_PX) return;
      toast = sayInTray({
        text: words.current,
        tone: 'warning',
        ttlMs: TOAST_MS,
        always: true,
      });
    };
    tell();
    document.addEventListener('visibilitychange', tell);
    return () => {
      document.removeEventListener('visibilitychange', tell);
      if (toast) dismissSystemTrayMessage(toast);
    };
  }, [state, notice]);
}

/**
 * At the top of the page while Castcut is open in another tab or window of this browser, and once
 * the other one is closed, until this tab is reloaded (#723). In the page's flow, so it never lies
 * over a control.
 */
export default function OtherTabNotice() {
  const state = useSyncExternalStore(subscribeOpenTabs, otherTabState, () => null);
  const notice = useRef<HTMLDivElement>(null);
  const [saving, setSaving] = useState(false);
  const held = useSyncExternalStore(subscribePageHold, pageIsHeld, () => false);
  const title = state === 'open' ? OPEN_TITLE : CLOSED_TITLE;
  const text = state === 'open' ? OPEN_TEXT : held ? HELD_TEXT : CLOSED_TEXT;
  useToldInView(state, title, text, notice);
  if (!state) return null;

  const reload = async () => {
    setSaving(true);
    const outcome = await reloadOnceSaved();
    if (outcome === 'reloaded') return;
    setSaving(false);
    if (outcome === 'held') return;
    sayInTray({
      text: SAVE_STILL_FAILED_TEXT,
      tone: 'danger',
      ttlMs: 0,
      always: true,
    });
  };

  return (
    <div
      ref={notice}
      role="status"
      data-testid="other-tab-notice"
      data-state={state}
      className="mx-auto mb-3 mt-2 flex w-full max-w-5xl flex-wrap items-center gap-x-4 gap-y-2 rounded-[var(--radius-md)] border border-[var(--tint-warning-border)] bg-[var(--tint-warning-bg)] px-4 py-3"
    >
      <div className="min-w-0 flex-1 basis-64">
        <p className="type-body font-medium text-[var(--tint-warning-text)]">{title}</p>
        <p className="type-caption text-[var(--text-secondary)]">{text}</p>
      </div>
      <div className="flex shrink-0 items-center gap-2">
        {state === 'closed' && !held ? (
          <button
            type="button"
            className="ui-btn-secondary px-3 py-1.5 text-xs"
            data-testid="other-tab-notice-reload"
            disabled={saving}
            onClick={() => void reload()}
          >
            Reload
          </button>
        ) : null}
        <button
          type="button"
          className="ui-btn-ghost px-3 py-1.5 text-xs"
          data-testid="other-tab-notice-dismiss"
          aria-label="Dismiss the other tab notice"
          onClick={putOtherTabNoticeAway}
        >
          Dismiss
        </button>
      </div>
    </div>
  );
}

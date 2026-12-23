'use client';

import { useSyncExternalStore } from 'react';
import {
  otherTabNoticeShown,
  putOtherTabNoticeAway,
  subscribeOpenTabs,
} from '@/lib/storage/open-tabs';

/**
 * At the top of the page while Castcut is open in another tab or window of this browser (#723).
 * In the page's flow, so it never lies over a control.
 */
export default function OtherTabNotice() {
  const shown = useSyncExternalStore(subscribeOpenTabs, otherTabNoticeShown, () => false);
  if (!shown) return null;
  return (
    <div
      role="status"
      data-testid="other-tab-notice"
      className="mx-auto mb-3 mt-2 flex w-full max-w-5xl flex-wrap items-center gap-x-4 gap-y-2 rounded-[var(--radius-md)] border border-[var(--tint-warning-border)] bg-[var(--tint-warning-bg)] px-4 py-3"
    >
      <div className="min-w-0 flex-1 basis-64">
        <p className="type-body font-medium text-[var(--tint-warning-text)]">
          Castcut is also open in another tab or window
        </p>
        <p className="type-caption text-[var(--text-secondary)]">
          Changes you make in one can undo changes made in the other. Keep one and close the rest,
          then reload the one you kept before you go on.
        </p>
      </div>
      <button
        type="button"
        className="ui-btn-ghost shrink-0 px-3 py-1.5 text-xs"
        data-testid="other-tab-notice-dismiss"
        aria-label="Dismiss the other tab notice"
        onClick={putOtherTabNoticeAway}
      >
        Dismiss
      </button>
    </div>
  );
}

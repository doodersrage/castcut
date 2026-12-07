'use client';

import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { useEffect, useState } from 'react';
import {
  cutReadyCoverageLine,
  cutReadyHref,
  cutReadyMinutesText,
  type CutReadyMark,
} from '@/lib/film/cut-ready';
import { fetchCutReadyMarks } from '@/lib/film/ready-to-cut-client';
import { scheduleAfterCommit } from '@/lib/batch/schedule-after-commit';

/** How often a page asks again (and whenever it is shown again). */
const ASK_EVERY_MS = 60_000;
const DISMISS_KEY = 'castcut-ready-to-cut-dismissed-v1';

function readDismissed(): string[] {
  try {
    const raw = JSON.parse(window.sessionStorage.getItem(DISMISS_KEY) ?? '[]') as unknown;
    return Array.isArray(raw) ? raw.filter((id): id is string => typeof id === 'string') : [];
  } catch {
    return [];
  }
}

function writeDismissed(ids: string[]): void {
  try {
    window.sessionStorage.setItem(DISMISS_KEY, JSON.stringify(ids.slice(-50)));
  } catch {
    // Blocked storage: it comes back on the next page.
  }
}

/**
 * "Your episode is ready to cut" (stage 1, "then the cut", option B): a run done with "cut when
 * done", its lines read ahead by the server (cut-ready-server.ts). On any page but Cut, one click
 * — Cut it now — opens Cut with ?autocut=1 and the page's own cut runs, unchanged. Not now hides it
 * for this tab session; Cut keeping the film clears it for good.
 */
export default function ReadyToCutBanner() {
  const pathname = usePathname();
  const [marks, setMarks] = useState<CutReadyMark[]>([]);
  const [dismissed, setDismissed] = useState<string[]>([]);
  useEffect(() => {
    let stopped = false;
    const ask = async () => {
      const found = await fetchCutReadyMarks();
      if (!stopped) setMarks(found);
    };
    scheduleAfterCommit(() => setDismissed(readDismissed()));
    void ask();
    const timer = window.setInterval(() => void ask(), ASK_EVERY_MS);
    const onShown = () => {
      if (document.visibilityState === 'visible') void ask();
    };
    document.addEventListener('visibilitychange', onShown);
    return () => {
      stopped = true;
      window.clearInterval(timer);
      document.removeEventListener('visibilitychange', onShown);
    };
  }, []);
  // Cut cuts by itself (and its own status says how far): no offer there.
  if (pathname?.startsWith('/cut')) return null;
  const shown = marks.filter(mark => !dismissed.includes(mark.id));
  const mark = shown[0];
  if (!mark) return null;
  return (
    <div
      role="status"
      data-testid="ready-to-cut-banner"
      className="mx-auto mb-3 mt-2 flex w-full max-w-5xl flex-wrap items-center gap-x-4 gap-y-2 rounded-[var(--radius-md)] border border-[var(--tint-success-border)] bg-[var(--tint-success-bg)] px-4 py-3"
    >
      <div className="min-w-0 flex-1 basis-64">
        <p className="type-body font-medium text-[var(--tint-success-text)]">
          Your episode is ready to cut: {mark.label}
        </p>
        <p className="type-caption text-[var(--text-secondary)]" data-testid="ready-to-cut-detail">
          {[
            mark.coverage ? cutReadyCoverageLine(mark.coverage) : '',
            mark.estimate
              ? `the cut takes ${cutReadyMinutesText(mark.estimate.seconds)} with Cut open (an estimate)`
              : '',
          ]
            .filter(Boolean)
            .join(' — ')}
          {shown.length > 1 ? ` · ${shown.length - 1} more ready` : ''}
        </p>
      </div>
      <div className="flex shrink-0 items-center gap-2">
        <Link
          href={cutReadyHref(mark)}
          className="ui-btn-primary px-3 py-1.5 text-xs"
          data-testid="ready-to-cut-now"
        >
          Cut it now
        </Link>
        <button
          type="button"
          className="ui-btn-ghost px-3 py-1.5 text-xs"
          data-testid="ready-to-cut-dismiss"
          aria-label={`Not now: ${mark.label}`}
          onClick={() => {
            const next = [...dismissed, mark.id];
            writeDismissed(next);
            setDismissed(next);
          }}
        >
          Not now
        </button>
      </div>
    </div>
  );
}

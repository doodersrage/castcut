'use client';

import { useEffect, useState } from 'react';
import { usePathname } from 'next/navigation';
import { Button, ButtonLink } from '@/components/ui/Button';
import { whenBrowserStorageReady } from '@/lib/storage/browser-storage';
import { scheduleAfterCommit } from '@/lib/batch/schedule-after-commit';
import {
  dismissPlayHabitNudge,
  resolvePlayHabitNudge,
  type PlayHabitNudge,
} from '@/lib/play/habit-nudge';
import { PLAY_METRICS_UPDATED_EVENT } from '@/lib/play/metrics';
import { SETTINGS_CACHE_UPDATED_EVENT } from '@/lib/settings/cache';
import { isMobileStudioPath, toMobileStudioHref } from '@/lib/app/mobile-studio';

/**
 * Soft 24h habit prompt after the latest film cut. `solid`: its button is drawn solid — not on
 * the Film page, whose one solid button is its own pick (film-main-action.ts).
 */
export default function PlayHabitNudgeBanner({ solid = true }: { solid?: boolean } = {}) {
  const pathname = usePathname();
  const [nudge, setNudge] = useState<PlayHabitNudge | null>(null);

  useEffect(() => {
    let live = true;
    const refresh = () => {
      if (live) setNudge(resolvePlayHabitNudge());
    };
    scheduleAfterCommit(refresh);
    // The metrics live in IndexedDB: on a cold load the first read can come before they are
    // hydrated, and nothing else re-read them until the window was focused — the nudge was
    // missed on about one load in six.
    void whenBrowserStorageReady().then(refresh);
    window.addEventListener(PLAY_METRICS_UPDATED_EVENT, refresh);
    // "Guide me through the steps" turned off (or on) hides (or shows) it straight away.
    window.addEventListener(SETTINGS_CACHE_UPDATED_EVENT, refresh);
    window.addEventListener('focus', refresh);
    return () => {
      live = false;
      window.removeEventListener(PLAY_METRICS_UPDATED_EVENT, refresh);
      window.removeEventListener(SETTINGS_CACHE_UPDATED_EVENT, refresh);
      window.removeEventListener('focus', refresh);
    };
  }, []);

  if (!nudge) {
    return null;
  }

  const href = isMobileStudioPath(pathname) ? toMobileStudioHref(nudge.href) : nudge.href;

  return (
    <div
      className="rounded-[var(--radius-lg)] border border-[var(--accent-border)] bg-[var(--accent-muted)] px-4 py-3"
      data-testid="play-habit-nudge"
    >
      <p className="type-overline text-[var(--accent-text)]">Tomorrow’s short</p>
      <p className="type-heading mt-1 text-[var(--text-primary)]">
        Cut another short for {nudge.characterName}?
      </p>
      <p className="type-caption mt-1 text-[var(--text-muted)]">
        {nudge.fromStory
          ? `It’s been ${nudge.sinceCutLabel} since your Story cut — same look, fresh stills in Short.`
          : `It’s been ${nudge.sinceCutLabel} since your last cut — same look, fresh stills.`}
      </p>
      <div className="mt-3 flex flex-wrap gap-2">
        <ButtonLink
          href={href}
          size="sm"
          variant={solid ? 'primary' : 'secondary'}
          data-testid="play-habit-nudge-open"
        >
          Same look, new short
        </ButtonLink>
        <Button
          size="sm"
          variant="ghost"
          onClick={() => {
            dismissPlayHabitNudge();
            setNudge(null);
          }}
        >
          Not now
        </Button>
      </div>
    </div>
  );
}

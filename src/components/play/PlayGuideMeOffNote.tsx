'use client';

import { useEffect, useState } from 'react';
import { Button } from '@/components/ui/Button';
import { usePlayGuideMeSettings } from '@/hooks/usePlayGuideMe';
import {
  acceptGuideMeOffSuggestion,
  dismissGuideMeOffSuggestion,
  filmCutCount,
  shouldSuggestGuideMeOff,
} from '@/lib/play/guide-me';
import { loadPlayMetrics, PLAY_METRICS_UPDATED_EVENT } from '@/lib/play/metrics';
import { whenBrowserStorageReady } from '@/lib/storage/browser-storage';

/**
 * After a few films, offer once to turn "Guide me through the steps" off. Never turned off
 * without asking: only "Turn it off" changes the setting; either answer closes the note for good.
 */
export default function PlayGuideMeOffNote() {
  const settings = usePlayGuideMeSettings();
  const [filmCuts, setFilmCuts] = useState(0);

  useEffect(() => {
    let live = true;
    const refresh = () => {
      if (live) setFilmCuts(filmCutCount(loadPlayMetrics()));
    };
    // The metrics live in IndexedDB: read again once storage has hydrated.
    void whenBrowserStorageReady().then(refresh);
    window.addEventListener(PLAY_METRICS_UPDATED_EVENT, refresh);
    return () => {
      live = false;
      window.removeEventListener(PLAY_METRICS_UPDATED_EVENT, refresh);
    };
  }, []);

  if (!shouldSuggestGuideMeOff(settings, filmCuts)) {
    return null;
  }

  return (
    <div
      className="rounded-[var(--radius-lg)] border border-[var(--border-subtle)] bg-[var(--bg-muted)] px-4 py-3"
      data-testid="play-guide-me-off-note"
      role="note"
    >
      <p className="type-heading text-[var(--text-primary)]">
        {filmCuts} films cut — turn off the step-by-step guide?
      </p>
      <p className="type-caption mt-1 text-[var(--text-muted)]">
        No more reminders, countdowns or celebrations; the next step stays a button. You can turn it
        back on under Profile → Appearance.
      </p>
      <div className="mt-3 flex flex-wrap gap-2">
        <Button
          size="sm"
          variant="secondary"
          data-testid="play-guide-me-off-note-turn-off"
          onClick={() => acceptGuideMeOffSuggestion()}
        >
          Turn it off
        </Button>
        <Button
          size="sm"
          variant="ghost"
          data-testid="play-guide-me-off-note-keep"
          onClick={() => dismissGuideMeOffSuggestion()}
        >
          Keep it on
        </Button>
      </div>
    </div>
  );
}

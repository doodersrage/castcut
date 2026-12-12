'use client';

import { usePlayGuideMe } from '@/hooks/usePlayGuideMe';
import { setGuideMe } from '@/lib/play/guide-me';

/** Profile → Appearance: "Guide me through the steps" (stored with the settings, synced). */
export default function PlayGuideMeSetting() {
  const guided = usePlayGuideMe();
  return (
    <label
      className="mt-5 flex items-start gap-3 rounded-[var(--radius-lg)] border border-[var(--border-subtle)] bg-[var(--bg-elevated)] p-4 text-sm"
      data-testid="play-guide-me-setting"
    >
      <input
        type="checkbox"
        className="ui-checkbox mt-1"
        checked={guided}
        data-testid="play-guide-me-toggle"
        onChange={event => setGuideMe(event.target.checked)}
      />
      <span>
        <span className="block font-medium text-[var(--text-primary)]">
          Guide me through the steps
        </span>
        <span className="type-caption text-[var(--text-muted)]">
          On Film: a reminder to cut another short, a short countdown that moves you on to the next
          step, and a celebration after your first film. Off, the next step waits as a button.
          Follows you to your other devices.
        </span>
      </span>
    </label>
  );
}

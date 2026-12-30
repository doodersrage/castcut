'use client';

import { CardAction, StepButton } from '@/components/ui/clickables';
import { OTHER_COPY, type SetAsideDay } from '@/lib/day/episode-snapshot';

/**
 * After "Open this Day again" on the Cast page: the Day that was on the board is kept aside —
 * one tap brings it back (and sets the reopened one aside in turn).
 */
export default function DaySetAsideBanner({
  aside,
  castId,
  onBringBack,
  onDismiss,
}: {
  aside: SetAsideDay | null;
  castId?: string;
  onBringBack: () => void;
  onDismiss: () => void;
}) {
  if (!aside || !castId || aside.castId !== castId) return null;
  const count = aside.stills?.filter(still => still.status === 'completed').length ?? 0;
  return (
    <div
      className="flex flex-wrap items-center justify-between gap-2 rounded-[var(--radius-md)] border border-[var(--accent-border)] bg-[var(--accent-muted)] px-3 py-2"
      role="status"
      data-testid="day-set-aside"
    >
      <p className="type-caption text-[var(--text-primary)]">
        {aside.reason === OTHER_COPY
          ? 'This browser and the server had different shorts for this Cast. The other one'
          : `Opened ${aside.reason} again. The short you had`}{' '}
        ({count} still{count === 1 ? '' : 's'}) is kept aside.
      </p>
      <span className="flex gap-2">
        <StepButton
          size="sm"

          testId="day-set-aside-back"
          onClick={onBringBack}
        >
          Bring back the short you had
        </StepButton>
        <CardAction label="Keep this one" testId="day-set-aside-dismiss" onClick={onDismiss} />
      </span>
    </div>
  );
}

'use client';

import { CardAction } from '@/components/ui/clickables';
import { useServerHeldAnswer } from '@/hooks/gallery/useServerHeldAnswer';
import { useGalleryJobEntry } from '@/hooks/useGalleryJobEntry';
import {
  ADULT_GATE_WAITING_MESSAGE,
  WAITED_TAKE_NOT_OFFERED,
  WAITED_TAKE_PASSED_MESSAGE,
  adultGateWithheldMessage,
} from '@/lib/adult/adult-appearance-gate';
import { galleryEntryPrimaryViewUrl } from '@/lib/gallery/comfyui-gallery';
import { dayTakeWaits, type DaySlotStill } from '@/lib/day/planner';

/**
 * Why a slot shows no picture, under its card: withheld by the adult check, or waiting after no
 * answer. One that waited and passed since is offered here once the server doesn't hold it; it is
 * never put on the card by itself.
 */
export default function HeldTakeNote({
  still,
  className = '',
  onShow,
}: {
  still: DaySlotStill | undefined;
  className?: string;
  onShow?: (slotId: DaySlotStill['slotId']) => void;
}) {
  const waits = dayTakeWaits(still);
  const entry = useGalleryJobEntry(waits ? still?.promptId : null);
  const passed = entry?.adultCheck?.state === 'passed';
  const server = useServerHeldAnswer(passed ? (galleryEntryPrimaryViewUrl(entry) ?? '-') : null);
  if (!still || (!waits && still.adultHold !== 'withheld')) return null;
  if (waits && server === 'clear') {
    return (
      <div className={className}>
        <p
          className="type-caption text-[var(--text-muted)]"
          role="status"
          data-testid={`day-slot-waited-${still.slotId}`}
        >
          {WAITED_TAKE_PASSED_MESSAGE}
        </p>
        {onShow ? (
          <CardAction
            label="Put it on the card"
            testId={`day-slot-waited-show-${still.slotId}`}
            onClick={() => onShow(still.slotId)}
          />
        ) : null}
      </div>
    );
  }
  return (
    <p
      className={`type-caption text-[var(--tint-danger-text)] ${className}`}
      role="status"
      data-testid={`day-slot-withheld-${still.slotId}`}
    >
      {waits && server && server !== 'clear'
        ? WAITED_TAKE_NOT_OFFERED[server]
        : waits
          ? ADULT_GATE_WAITING_MESSAGE
          : adultGateWithheldMessage(still.adultHoldCause)}
    </p>
  );
}

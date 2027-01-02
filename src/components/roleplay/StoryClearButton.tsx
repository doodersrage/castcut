'use client';

import { useSyncExternalStore, type ComponentProps } from 'react';
import { Button } from '@/components/ui/Button';
import {
  storyClearLine,
  storyClearWaits,
  subscribeStoryClearWait,
} from '@/lib/story/may-clear-story';

/**
 * Start over and Undo last scene. Off while one of them waits for the server; `aria-disabled`, so
 * that the focus stays on it.
 */
export default function StoryClearButton({
  className = '',
  onClick,
  ...button
}: ComponentProps<typeof Button>) {
  const waits = useSyncExternalStore(subscribeStoryClearWait, storyClearWaits, storyClearWaits);
  return (
    <Button
      {...button}
      aria-disabled={waits || undefined}
      className={`${className} aria-disabled:cursor-not-allowed aria-disabled:opacity-45`.trim()}
      onClick={event => {
        if (!waits) onClick?.(event);
      }}
    />
  );
}

/** What they wait for, beside them. */
export function StoryClearNote() {
  const line = useSyncExternalStore(subscribeStoryClearWait, storyClearLine, storyClearLine);
  if (!line) return null;
  return (
    <p
      className="type-caption text-[var(--text-muted)]"
      role="status"
      data-testid="story-clear-waits"
    >
      {line}
    </p>
  );
}

'use client';

/**
 * Under the Short's mood picker (desk and phone), after you change the Short's Mood, Mix, Weather
 * or Partner: what its Shots did (mood plan step 3b, short-mood-follow.ts), and the once-only
 * question about Shots with their own mood and no record of it being set by hand.
 */
import { Button } from '@/components/ui/Button';
import {
  SHORT_FOLLOW_USE_LABEL,
  shortFollowKeepLabel,
  shortFollowQuestion,
  type ShortFollowField,
} from '@/lib/day/short-mood-follow';

export default function ShortFollowNote({
  follow,
  onAnswer,
  onDismiss,
}: {
  follow:
    { askCount: number; askFields?: ShortFollowField[]; line: string | null } | null | undefined;
  onAnswer: (answer: 'follow' | 'keep') => void;
  onDismiss: () => void;
}) {
  if (!follow || (!follow.askCount && !follow.line)) return null;
  return (
    <div
      className="flex flex-wrap items-center justify-between gap-2 rounded-[var(--radius-md)] border border-[var(--border-subtle)] px-3 py-2"
      role="status"
      data-testid="short-follow"
    >
      <div className="space-y-1">
        {follow.line ? (
          <p className="type-caption text-[var(--text-muted)]" data-testid="short-follow-line">
            {follow.line}
          </p>
        ) : null}
        {follow.askCount ? (
          <p className="type-caption text-[var(--text-primary)]" data-testid="short-follow-ask">
            {shortFollowQuestion(follow.askCount, follow.askFields ?? [])}
          </p>
        ) : null}
      </div>
      <span className="flex gap-2">
        {follow.askCount ? (
          <>
            <Button
              size="sm"
              variant="secondary"
              data-testid="short-follow-keep"
              onClick={() => onAnswer('keep')}
            >
              {shortFollowKeepLabel(follow.askCount)}
            </Button>
            <Button
              size="sm"
              variant="secondary"
              data-testid="short-follow-follow"
              onClick={() => onAnswer('follow')}
            >
              {SHORT_FOLLOW_USE_LABEL}
            </Button>
          </>
        ) : (
          <Button size="sm" variant="ghost" data-testid="short-follow-dismiss" onClick={onDismiss}>
            OK
          </Button>
        )}
      </span>
    </div>
  );
}

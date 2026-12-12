'use client';

import { useEffect, useState } from 'react';
import { useRouter } from 'next/navigation';
import { Button } from '@/components/ui/Button';
import { usePlayGuideMe } from '@/hooks/usePlayGuideMe';

export type PlaySoftAdvanceAlternative = {
  href: string;
  label: string;
  /** Optional side effect before navigation (e.g. bump campaign step). */
  onNavigate?: () => void;
};

export type PlaySoftAdvanceTarget = {
  href: string;
  label: string;
  /** Override countdown copy (defaults to “Continuing to {label}…”). */
  message?: string;
  /** Bump to restart the countdown for the same href. */
  nonce: number;
  /** Optional secondary destinations (e.g. Day when primary is Outfit). */
  alternatives?: PlaySoftAdvanceAlternative[];
};

const DELAY_SEC = 3;

type PlaySoftAdvanceBannerProps = {
  target: PlaySoftAdvanceTarget | null;
  onCancel: () => void;
};

/**
 * Cancellable countdown before navigating to the next film step. With "Guide me through the
 * steps" off there is no countdown: the next step waits as a button.
 */
export default function PlaySoftAdvanceBanner({ target, onCancel }: PlaySoftAdvanceBannerProps) {
  const router = useRouter();
  const guided = usePlayGuideMe();
  const [secondsLeft, setSecondsLeft] = useState(DELAY_SEC);

  useEffect(() => {
    if (!target?.href || !guided) {
      return;
    }
    const startedAt = Date.now();
    const timer = window.setInterval(() => {
      const elapsed = Math.floor((Date.now() - startedAt) / 1000);
      const left = Math.max(0, DELAY_SEC - elapsed);
      setSecondsLeft(left);
      if (left <= 0) {
        window.clearInterval(timer);
        router.push(target.href);
      }
    }, 200);
    return () => {
      window.clearInterval(timer);
    };
  }, [guided, router, target?.href, target?.label, target?.message, target?.nonce]);

  if (!target?.href) {
    return null;
  }

  const lead = target.message?.trim() || `Continuing to ${target.label}`;

  return (
    <div
      className="rounded-[var(--radius-md)] border border-[var(--accent-border)] bg-[var(--accent-muted)] px-3 py-2"
      data-testid="play-soft-advance"
      data-guided={guided ? 'true' : 'false'}
      role="status"
    >
      <p className="type-caption text-[var(--text-primary)]">
        {guided ? `${lead} in ${secondsLeft}s…` : `Next: ${target.label}`}
      </p>
      <div className="mt-2 flex flex-wrap gap-2">
        <Button
          size="sm"
          variant="primary"
          data-testid="play-soft-advance-go"
          onClick={() => {
            onCancel();
            router.push(target.href);
          }}
        >
          {guided ? 'Go now' : `Go to ${target.label}`}
        </Button>
        {(target.alternatives ?? []).map(alt => (
          <Button
            key={`${alt.href}:${alt.label}`}
            size="sm"
            variant="secondary"
            data-testid={`play-soft-advance-alt-${alt.label.toLowerCase().replace(/\s+/g, '-')}`}
            onClick={() => {
              alt.onNavigate?.();
              onCancel();
              router.push(alt.href);
            }}
          >
            {/* Callers pass the whole phrase ("Go to Day instead") — wrapping it again read
                "Go to Go to Day instead instead". */}
            {/^go to\b/i.test(alt.label) ? alt.label : `Go to ${alt.label} instead`}
          </Button>
        ))}
        <Button size="sm" variant="ghost" data-testid="play-soft-advance-cancel" onClick={onCancel}>
          Stay here
        </Button>
      </div>
    </div>
  );
}

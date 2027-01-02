'use client';

import dynamic from 'next/dynamic';
import { useEffect, useState } from 'react';
import { scheduleAfterCommit } from '@/lib/batch/schedule-after-commit';
import { StepButton } from '@/components/ui/clickables';

const CastStillBody = dynamic(() => import('@/components/character/CastStillBody'), {
  ssr: false,
  loading: () => (
    <div className="h-32 animate-pulse rounded-2xl bg-[var(--surface-muted)]/50" aria-hidden />
  ),
});

export type CastStillSectionProps = {
  /** Cast name when opened on a Cast's own page (no picker shown). */
  castName?: string;
  /** Show a Cast picker (including None) on the Cast list (/characters). */
  castPicker?: boolean;
  /** Start open (e.g. when URL has ?make=still). */
  defaultOpen?: boolean;
};

/**
 * Closed "Make a still" section shared by a Cast's Film & media tab and the Cast list.
 * Lazy-loads its body only when first opened and keeps it mounted afterwards so tab switches
 * never discard the written prompt (PLAN-character-into-cast.md section 5).
 */
export default function CastStillSection({
  castName,
  castPicker = false,
  defaultOpen = false,
}: CastStillSectionProps) {
  const [open, setOpen] = useState(defaultOpen);
  const [everOpened, setEverOpened] = useState(defaultOpen);

  useEffect(() => {
    if (typeof window === 'undefined') return;
    if (new URLSearchParams(window.location.search).get('make') === 'still') {
      scheduleAfterCommit(() => {
        setOpen(true);
        setEverOpened(true);
      });
    }
  }, []);

  const toggle = () => {
    setOpen(prev => {
      const next = !prev;
      if (next) setEverOpened(true);
      return next;
    });
  };

  return (
    <section
      className="rounded-[var(--radius-lg)] border border-[var(--border-subtle)] bg-[var(--surface-card)] p-4"
      data-testid="cast-still-section"
      data-open={open ? 'true' : 'false'}
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="min-w-0">
          <h2 className="type-label text-[var(--text-primary)]">Make a still</h2>
          <p className="type-caption text-[var(--text-muted)]">
            {castName
              ? `Write a prompt and queue a still for ${castName}.`
              : 'Write a prompt and queue a still from words.'}
          </p>
        </div>
        <StepButton size="sm" testId="cast-still-toggle" aria-expanded={open} onClick={toggle}>
          {open ? 'Hide' : 'Make a still'}
        </StepButton>
      </div>
      {everOpened ? (
        <div className={open ? 'mt-4' : 'hidden'}>
          <CastStillBody castName={castName} castPicker={castPicker} />
        </div>
      ) : null}
    </section>
  );
}

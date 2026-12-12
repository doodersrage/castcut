'use client';

import { Button } from '@/components/ui/Button';
/**
 * A file's details: where it is used (Gallery brief item 3, 2026-12-10) — each Shot, Cut
 * version, film, plate, room or reference, with a link to open it. The answer is the server's
 * (usage-client.ts); when it can't be had, it says so rather than "not used".
 */
import Link from 'next/link';
import { useGalleryUsageIndex, useGalleryUsageState } from '@/hooks/gallery/useGalleryUsage';
import type { GalleryMatchableEntry } from '@/lib/gallery/usage';
import { GALLERY_USE_KIND_LABELS } from '@/lib/gallery/usage';
import { refreshGalleryUsage } from '@/lib/gallery/usage-client';
import { useMemo } from 'react';

export default function GalleryWhereUsed({
  entry,
  compact = false,
}: {
  entry: GalleryMatchableEntry;
  /** On the dark lightbox chrome. */
  compact?: boolean;
}) {
  const state = useGalleryUsageState(true);
  const list = useMemo(() => [entry], [entry]);
  const index = useGalleryUsageIndex(list, state);
  if (state.status === 'unavailable' && state.absent) return null;
  const uses = index?.get(entry.id) ?? [];
  const muted = compact ? 'text-white/60' : 'text-[var(--text-muted)]';
  const body = compact ? 'text-white/85' : 'text-[var(--text-secondary)]';
  return (
    <div className="space-y-1" data-testid="gallery-where-used">
      <p className={`type-overline ${compact ? 'text-white/45' : 'text-[var(--text-tertiary)]'}`}>
        Where it’s used
      </p>
      {state.status === 'ready' ? (
        uses.length ? (
          <ul className={`space-y-0.5 text-[12px] ${body}`}>
            {uses.map(use => (
              <li
                key={`${use.kind}|${use.label}|${use.href ?? ''}`}
                data-testid="gallery-where-used-item"
              >
                <span className={muted}>{GALLERY_USE_KIND_LABELS[use.kind]} · </span>
                {use.href ? (
                  <Link href={use.href} className="underline hover:no-underline">
                    {use.label}
                  </Link>
                ) : (
                  use.label
                )}
              </li>
            ))}
          </ul>
        ) : (
          <p className={`text-[12px] ${body}`} data-testid="gallery-where-used-none">
            Not used anywhere
            {!state.complete || state.maybeBehind
              ? ' that the check could see (your latest changes may not have reached the server yet).'
              : '.'}
          </p>
        )
      ) : state.status === 'unavailable' ? (
        <p className={`text-[12px] ${body}`}>
          Couldn’t check: {state.reason}{' '}
          <Button variant="link" type="button" onClick={() => void refreshGalleryUsage()}>
            Check again
          </Button>
        </p>
      ) : (
        <p className={`text-[12px] ${muted}`}>Checking…</p>
      )}
    </div>
  );
}

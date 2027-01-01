'use client';

import dynamic from 'next/dynamic';
import { useEffect, useRef, useState } from 'react';

const PlayFilmMetricsCard = dynamic(() => import('@/components/PlayFilmMetricsCard'));
const GalleryGlanceCard = dynamic(() => import('@/components/GalleryGlanceCard'));

/** Low on Film, closed: the film numbers and the Gallery overview (they were the Dashboard's). */
export default function PlayFilmNumbers({ mapHref }: { mapHref: (href: string) => string }) {
  const [opened, setOpened] = useState(false);
  const ref = useRef<HTMLDetailsElement>(null);
  // Opened while the page was still loading: that `toggle` came before React listened.
  useEffect(() => {
    if (ref.current?.open) setOpened(true);
  }, []);
  return (
    <details
      ref={ref}
      className="rounded-[var(--radius-md)] border border-[var(--border-subtle)] px-3"
      data-testid="play-film-numbers"
      onToggle={event => {
        if (event.currentTarget.open) setOpened(true);
      }}
    >
      <summary className="ui-focus type-caption cursor-pointer py-3.5 text-[var(--text-muted)]">
        Film numbers &amp; Gallery overview
      </summary>
      {opened ? (
        <div className="space-y-6 pb-3">
          <PlayFilmMetricsCard mapHref={mapHref} />
          <GalleryGlanceCard href={mapHref('/gallery')} />
        </div>
      ) : null}
    </details>
  );
}

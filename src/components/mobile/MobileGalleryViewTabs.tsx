'use client';

import Link from 'next/link';

export type MobileGalleryView = 'stills' | 'film' | 'watch';

/**
 * The phone Gallery's three views: Stills (the grid), By film (film → scene → Shot → takes) and
 * Watch (finished films). The Cast stays in the address (`character`).
 */
export default function MobileGalleryViewTabs({
  active,
  characterId,
}: {
  active: MobileGalleryView;
  characterId?: string;
}) {
  const withCast = (params: Record<string, string>) => {
    const query = new URLSearchParams(params);
    if (characterId) query.set('character', characterId);
    const text = query.toString();
    return text ? `/m/gallery?${text}` : '/m/gallery';
  };
  const tabs: { id: MobileGalleryView; label: string; href: string }[] = [
    { id: 'stills', label: 'Stills', href: withCast({}) },
    { id: 'film', label: 'By film', href: withCast({ view: 'film' }) },
    { id: 'watch', label: 'Watch', href: withCast({ derivedKind: 'film' }) },
  ];
  return (
    <nav
      aria-label="Gallery views"
      className="flex gap-1 rounded-xl bg-[var(--surface-2)] p-1"
      data-testid="mobile-gallery-views"
    >
      {tabs.map(tab => (
        <Link
          key={tab.id}
          href={tab.href}
          aria-current={tab.id === active ? 'page' : undefined}
          className={[
            'min-h-11 flex-1 rounded-lg px-2 py-2 text-center text-sm font-medium',
            tab.id === active
              ? 'bg-[var(--surface-1)] text-[var(--text-primary)] shadow-sm'
              : 'text-[var(--text-secondary)]',
          ].join(' ')}
        >
          {tab.label}
        </Link>
      ))}
    </nav>
  );
}

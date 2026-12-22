'use client';

import { TabLinks } from '@/components/ui/clickables';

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
  return (
    <div className="mobile-gallery-views">
      <TabLinks
        aria-label="Gallery views"
        testId="mobile-gallery-views"
        links={[
          { href: withCast({}), label: 'Stills', current: active === 'stills' },
          { href: withCast({ view: 'film' }), label: 'By film', current: active === 'film' },
          { href: withCast({ derivedKind: 'film' }), label: 'Watch', current: active === 'watch' },
        ]}
      />
    </div>
  );
}

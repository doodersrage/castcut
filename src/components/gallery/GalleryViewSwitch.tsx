'use client';

import { usePathname, useRouter, useSearchParams } from 'next/navigation';
import { Tabs } from '@/components/ui/clickables';

/** Gallery: the picture grid, or By film (`?view=film`; other address parameters are kept). */
export default function GalleryViewSwitch({ byFilm }: { byFilm: boolean }) {
  const router = useRouter();
  const pathname = usePathname();
  const searchParams = useSearchParams();
  const go = (film: boolean) => {
    const params = new URLSearchParams(searchParams.toString());
    if (film) params.set('view', 'film');
    else params.delete('view');
    const query = params.toString();
    router.replace(query ? `${pathname}?${query}` : pathname, { scroll: false });
  };
  return (
    <Tabs
      aria-label="Gallery view"
      testId="gallery-view-switch"
      size="sm"
      value={byFilm ? 'film' : 'grid'}
      onChange={value => go(value === 'film')}
      options={[
        { value: 'grid', label: 'Grid' },
        { value: 'film', label: 'By film' },
      ]}
    />
  );
}

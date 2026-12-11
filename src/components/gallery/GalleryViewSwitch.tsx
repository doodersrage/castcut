'use client';

import { usePathname, useRouter, useSearchParams } from 'next/navigation';
import { Button } from '@/components/ui/Button';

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
    <div
      className="flex gap-1"
      role="group"
      aria-label="Gallery view"
      data-testid="gallery-view-switch"
    >
      <Button
        size="sm"
        variant={byFilm ? 'secondary' : 'primary'}
        aria-pressed={!byFilm}
        onClick={() => go(false)}
      >
        Grid
      </Button>
      <Button
        size="sm"
        variant={byFilm ? 'primary' : 'secondary'}
        aria-pressed={byFilm}
        onClick={() => go(true)}
      >
        By film
      </Button>
    </div>
  );
}

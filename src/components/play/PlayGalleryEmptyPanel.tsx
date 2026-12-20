'use client';

import { usePathname } from 'next/navigation';
import BrandBars from '@/components/BrandBars';
import BrandStudioIllustration from '@/components/BrandStudioIllustration';
import PlayContinueChip from '@/components/PlayContinueChip';
import { ButtonLink } from '@/components/ui/Button';
import { EmptyState } from '@/components/ui/ViewState';
import { useStudioEmptyCta } from '@/hooks/useEmptyCta';
import { isMobileStudioPath, toMobileStudioHref } from '@/lib/app/mobile-studio';
import { remixDayFilmHref } from '@/lib/play/starter';
import { startStarterFilmAsking } from '@/components/play/startStarterFilmAsking';

import type { GalleryEmptySlotProps } from '@/components/AppSlot';

/** Castcut's Gallery empty state (the 'gallery.empty' slot): start a film, remix a Day. */
export default function PlayGalleryEmptyPanel({
  filtered,
  onClearFilters,
  onUpload: _onUpload,
  derivedKind,
  characterId,
}: GalleryEmptySlotProps) {
  const pathname = usePathname();
  const filmCta = useStudioEmptyCta();
  const mobile = isMobileStudioPath(pathname);
  const href = (desk: string) => (mobile ? toMobileStudioHref(desk) : desk);
  const filmFilter = filtered && derivedKind === 'film';
  const castId = characterId?.trim() || '';

  if (filmFilter) {
    const primaryHref = castId ? href(remixDayFilmHref(castId)) : href('/day');
    const primaryLabel = castId ? 'Same look, new short' : 'Open Short';
    return (
      <div className="space-y-3" data-testid="gallery-film-empty">
        <EmptyState
          icon="inbox"
          title="No films yet"
          description={
            castId
              ? 'Cut a Short film for this cast, or remix the same look with fresh stills.'
              : 'Cut a Short film, then open Cast or Gallery to watch it.'
          }
          action={{
            label: primaryLabel,
            href: primaryHref,
          }}
        />
        <div className="flex flex-wrap gap-2">
          <button
            type="button"
            className="ui-btn-ghost ui-btn-sm"
            onClick={onClearFilters}
            data-testid="gallery-film-empty-clear"
          >
            Clear film filter
          </button>
          <PlayContinueChip variant="secondary" />
        </div>
      </div>
    );
  }

  if (filtered) {
    return (
      <EmptyState
        icon="search"
        title="No entries match these filters"
        description="Try clearing search, status, or project filters — or turn off semantic search."
        action={{
          label: 'Clear filters',
          onClick: onClearFilters,
        }}
      />
    );
  }

  return (
    <div className="ui-brand-empty relative space-y-4 overflow-hidden">
      <div className="ui-brand-watermark" aria-hidden>
        <BrandStudioIllustration size={200} />
      </div>
      <EmptyState
        branded
        icon="inbox"
        title="No gallery outputs yet"
        description="Start a film to queue Short stills, or upload your own pictures."
        // The film's next step, once (the header's button says it too): on the phone, Film's
        // starter film is started at once.
        action={
          mobile && filmCta.href === '/play'
            ? {
                label: filmCta.label,
                onClick: () => {
                  void startStarterFilmAsking().then(result => {
                    if (result) window.location.assign(toMobileStudioHref(result.href));
                  });
                },
              }
            : { label: filmCta.label, href: href(filmCta.href) }
        }
      />
      <div className="ui-panel-accent relative px-4 py-4">
        <p className="flex items-center gap-2 text-sm font-medium text-[var(--text-primary)]">
          <BrandBars size="md" />
          Getting started
        </p>
        <ul className="mt-2 space-y-1.5 text-[12px] leading-relaxed text-[var(--text-muted)]">
          <li>
            Open <strong className="font-medium text-[var(--text-secondary)]">Film</strong> and tap{' '}
            <strong className="font-medium text-[var(--text-secondary)]">
              Make a starter film
            </strong>{' '}
            — Short will queue morning → night stills.
          </li>
          <li>
            Use <strong className="font-medium text-[var(--text-secondary)]">Upload images</strong>{' '}
            to add stills from disk for Cast looks, Outfit, and identity lock.
          </li>
          <li>
            If Comfy is down, open Short and tap{' '}
            <strong className="font-medium text-[var(--text-secondary)]">Use demo stills</strong> to
            practice Cut film.
          </li>
        </ul>
        <div className="mt-4 flex flex-wrap gap-2">
          {/* Upload images is in the Gallery's own toolbar above. */}
          <ButtonLink href={href('/day')} variant="ghost" size="sm">
            Open Short
          </ButtonLink>
        </div>
      </div>
    </div>
  );
}

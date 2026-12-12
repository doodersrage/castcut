'use client';

import Link from 'next/link';
import StillImage from '@/components/ui/StillImage';
import MotionMedia from '@/components/ui/MotionMedia';
import { Button } from '@/components/ui/Button';
import {
  galleryEntryPrimaryThumbUrl,
  galleryEntryPrimaryViewUrl,
  type ComfyGalleryEntry,
} from '@/lib/gallery/comfyui-gallery';
import type { FilmTreeShot, PlacedFilm } from '@/lib/gallery/film-tree';
import { filmIsHeld, type ShotView, type TakeView } from '@/lib/gallery/film-view';

/** The pieces the phone's and the desk's By film views share (Gallery item 2). */
export type FilmLayout = 'phone' | 'desk';

const SIZES = {
  phone: { big: 'w-40', small: 'w-24', radius: 'rounded-xl', film: 'w-40' },
  desk: { big: 'w-44', small: 'w-28', radius: 'rounded-lg', film: 'w-48' },
} as const;

/** One take: its picture, kept / rejected / stars, its clip (under it on the phone, beside it on the desk). */
export function FilmTakeTile({
  view,
  big,
  layout,
  onPlay,
  playingUrl,
}: {
  view: TakeView;
  big: boolean;
  layout: FilmLayout;
  onPlay: (url: string, label: string) => void;
  /** The desk plays the kept take's clip in its tile: which clip plays now. */
  playingUrl?: string | null;
}) {
  const size = big ? SIZES[layout].big : SIZES[layout].small;
  const radius = SIZES[layout].radius;
  if (view.state === 'held') {
    return (
      <div
        className={`${size} shrink-0 ${radius} border border-[var(--border-subtle)] p-2 text-xs text-[var(--text-muted)]`}
        data-testid="by-film-held-take"
      >
        Held
      </div>
    );
  }
  if (view.state === 'missing') {
    return (
      <div
        className={`${size} shrink-0 ${radius} border border-dashed border-[var(--border-subtle)] p-2 text-xs text-[var(--text-muted)]`}
        data-testid="by-film-missing-take"
      >
        Picture not in the Gallery
      </div>
    );
  }
  const thumb = view.entry
    ? galleryEntryPrimaryThumbUrl(view.entry) || galleryEntryPrimaryViewUrl(view.entry)
    : null;
  const clipUrl =
    view.clip.state === 'entry'
      ? galleryEntryPrimaryViewUrl(view.clip.entry)
      : view.clip.state === 'url'
        ? view.clip.url
        : null;
  const beside = layout === 'desk' && big && clipUrl;
  const picture = (
    <div className={`${size} space-y-1`}>
      <div
        className={[
          `relative overflow-hidden ${radius} border`,
          view.kept
            ? 'border-[var(--accent-border)] ring-2 ring-[var(--accent-ring)]'
            : 'border-[var(--border-subtle)]',
          view.take.review === 'rejected' ? 'opacity-50' : '',
        ].join(' ')}
      >
        {thumb ? (
          <StillImage src={thumb} compact className="aspect-square w-full object-cover" />
        ) : null}
        {view.kept ? (
          <span className="absolute left-1 top-1 rounded bg-black/70 px-1.5 text-xs text-white">
            Kept ✓
          </span>
        ) : null}
        {view.take.review === 'rejected' ? (
          <span className="absolute bottom-1 left-1 rounded bg-black/70 px-1.5 text-xs text-white">
            Rejected
          </span>
        ) : null}
      </div>
      <p className="text-xs text-[var(--text-muted)]">
        {view.stars ? `${view.stars}★` : ' '}
        {view.take.review === 'approved' ? ' · approved' : ''}
      </p>
      {layout === 'phone' && clipUrl ? (
        <Button
          variant="secondary"
          className="w-full"
          style={{ minHeight: 44 }}
          onClick={() => onPlay(clipUrl, 'Clip')}
        >
          ▶ Clip
        </Button>
      ) : null}
      {layout === 'phone' && !clipUrl && view.clip.state === 'held' ? (
        <p className="text-xs text-[var(--text-muted)]" data-testid="by-film-held-clip">
          Clip held
        </p>
      ) : null}
    </div>
  );
  return (
    <div className="flex shrink-0 gap-2" data-testid="by-film-take">
      {picture}
      {beside ? (
        <div className="w-44 space-y-1" data-testid="by-film-clip">
          <MotionMedia
            src={clipUrl}
            className="aspect-square w-full rounded-lg object-cover"
            muted
            loop
            autoPlay={playingUrl === clipUrl}
            controls={false}
          />
          <Button size="sm" variant="secondary" onClick={() => onPlay(clipUrl, 'Clip')}>
            {playingUrl === clipUrl ? 'Pause clip' : '▶ Clip'}
          </Button>
        </div>
      ) : null}
      {layout === 'desk' && !beside && clipUrl ? (
        <Button size="sm" variant="secondary" onClick={() => onPlay(clipUrl, 'Clip')}>
          ▶
        </Button>
      ) : null}
      {layout === 'desk' && !clipUrl && view.clip.state === 'held' ? (
        <p className="text-xs text-[var(--text-muted)]" data-testid="by-film-held-clip">
          Clip held
        </p>
      ) : null}
    </div>
  );
}

/** One Shot: its header with the Shot link, the counts and the kept-hidden line, then the takes. */
export function FilmShotRow({
  shot,
  view,
  label,
  shotHref,
  layout,
  onPlay,
  playingUrl,
}: {
  shot: FilmTreeShot;
  view: ShotView;
  label?: string;
  shotHref: string;
  layout: FilmLayout;
  onPlay: (url: string, label: string) => void;
  playingUrl?: string | null;
}) {
  return (
    <div
      className={`space-y-2 ${layout === 'phone' ? 'rounded-2xl p-3' : 'rounded-xl p-3'} border border-[var(--border-subtle)]`}
      data-testid="by-film-shot"
    >
      <div className="flex items-center justify-between gap-2">
        <p className="min-w-0 truncate text-sm font-medium">
          {shot.name}
          {label ? <span className="ml-2 text-xs text-[var(--text-muted)]">{label}</span> : null}
        </p>
        <Link
          href={shotHref}
          className={`shrink-0 text-xs underline ${layout === 'phone' ? 'min-h-11 px-2 py-3' : ''}`}
        >
          Shot ›
        </Link>
      </div>
      <p className="text-xs text-[var(--text-muted)]">
        {view.filtered
          ? `${view.shown} of ${view.total} takes shown`
          : `${view.total} take${view.total === 1 ? '' : 's'}`}
        {view.notJudged ? ` · ${view.notJudged} held or missing not shown` : ''}
      </p>
      {view.keptHiddenByFilter ? (
        <p className="text-xs" data-testid="by-film-kept-hidden">
          Kept take hidden by filters
        </p>
      ) : null}
      <div className="flex gap-2 overflow-x-auto pb-1">
        {view.kept ? (
          <FilmTakeTile
            view={view.kept}
            big
            layout={layout}
            onPlay={onPlay}
            playingUrl={playingUrl}
          />
        ) : null}
        {view.others.map(other => (
          <FilmTakeTile
            key={other.take.id}
            view={other}
            big={false}
            layout={layout}
            onPlay={onPlay}
            playingUrl={playingUrl}
          />
        ))}
      </div>
    </div>
  );
}

/** A finished film's tile: held when any shot is, else play; "n shots not traced" when some are. */
export function FilmTile({
  film,
  held,
  info,
  layout,
  onPlay,
}: {
  film: ComfyGalleryEntry;
  held: ReadonlySet<string>;
  info?: PlacedFilm;
  layout: FilmLayout;
  onPlay: (url: string, label: string) => void;
}) {
  const thumb = galleryEntryPrimaryThumbUrl(film) || galleryEntryPrimaryViewUrl(film);
  const url = galleryEntryPrimaryViewUrl(film);
  const radius = SIZES[layout].radius;
  const title = film.cutRecipe?.titleCard?.title || 'Film';
  return (
    <div
      className={`${SIZES[layout].film} shrink-0 space-y-1`}
      data-testid={`by-film-film-${film.id}`}
    >
      {filmIsHeld(film, held) ? (
        <div
          className={`flex aspect-video items-center justify-center ${radius} border border-[var(--border-subtle)] text-xs text-[var(--text-muted)]`}
        >
          Held
        </div>
      ) : (
        <button
          type="button"
          className={`block w-full overflow-hidden ${radius} border border-[var(--border-subtle)]`}
          aria-label={`Play film ${film.cutRecipe?.titleCard?.title || ''}`.trim()}
          onClick={() => url && onPlay(url, title)}
        >
          {thumb ? (
            <StillImage src={thumb} compact className="aspect-video w-full object-cover" />
          ) : null}
        </button>
      )}
      {info && info.scripts.untraced > 0 ? (
        <p className="text-xs text-[var(--text-muted)]">
          {info.scripts.untraced} shot{info.scripts.untraced === 1 ? '' : 's'} not traced
        </p>
      ) : null}
    </div>
  );
}

'use client';

import { useMemo, type ReactNode } from 'react';
import FilmWatchPlayer from '@/components/FilmWatchPlayer';
import CastChip from '@/components/ui/CastChip';
import { Button, ButtonLink } from '@/components/ui/Button';
import { galleryEntryPrimaryViewUrl } from '@/lib/gallery/comfyui-gallery';
import type { ComfyGalleryEntry } from '@/lib/gallery/comfyui-gallery-entry';
import type { FilmPlaylistShot } from '@/lib/film/character-film';
import { clipJobProgressText } from '@/lib/clip/clip-jobs';
import WhatNextList from '@/components/production/WhatNextList';
import { useProductionNext, useProductionOverview } from '@/hooks/useProductionNext';
import type { TrackedClipJob } from '@/lib/clip/clip-jobs-tracker';
import type { CutReviewNote } from '@/lib/film/review-notes';

/** A film's name: what it was cut as, without the "Assembled film ·" boilerplate. */
export function filmTitle(entry: Pick<ComfyGalleryEntry, 'prompt'>): string {
  return entry.prompt?.replace(/^Assembled film\s*·\s*/i, '').trim() || 'Film';
}

function filmDate(entry: Pick<ComfyGalleryEntry, 'completedAt' | 'queuedAt'>): string {
  return new Date(entry.completedAt ?? entry.queuedAt).toLocaleDateString(undefined, {
    month: 'short',
    day: 'numeric',
  });
}

/**
 * The top of the Film page (2026-11-05): the film itself — the cut picked below, else the latest,
 * else its latest stills as a reel — beside who it's about, what's made and the next step.
 */
export function PlayFilmHero({
  who,
  film,
  reel,
  progress,
  actions,
  aside,
}: {
  /** The Cast chip (opens who / which look). */
  who: ReactNode;
  film: ComfyGalleryEntry | null;
  /** Stills to play in order when there's no film yet. */
  reel: readonly string[];
  progress: string;
  actions: ReactNode;
  /** What next (Film Director's next actions, running jobs, new comments). */
  aside?: ReactNode;
}) {
  const filmUrl = film ? galleryEntryPrimaryViewUrl(film) : null;
  const shots: FilmPlaylistShot[] =
    film && filmUrl
      ? [{ entryId: film.id, title: filmTitle(film), url: filmUrl, kind: 'clip' }]
      : reel.map((url, index) => ({
          key: `${index}-${url}`,
          title: 'Still',
          url,
          kind: 'still' as const,
          holdSec: 2,
        }));
  return (
    <section
      className="grid gap-4 rounded-[var(--radius-lg)] border border-[var(--border-subtle)] bg-[var(--bg-elevated)] p-4 lg:grid-cols-[minmax(0,1.4fr)_minmax(0,1fr)]"
      data-testid="play-film-hero"
    >
      <div className="min-w-0" data-testid="play-film-hero-player">
        {shots.length ? (
          <FilmWatchPlayer
            key={film?.id ?? 'stills'}
            compact
            shots={shots}
            watchVariant="secondary"
          />
        ) : (
          <div className="flex aspect-video items-center justify-center rounded-[var(--radius-md)] border border-dashed border-[var(--border-default)] bg-[var(--bg-muted)] px-6 text-center">
            <p className="type-caption text-[var(--text-muted)]">
              The film shows here — its stills as they render, then the cut.
            </p>
          </div>
        )}
        {film ? (
          <p
            className="type-caption mt-1 text-[var(--text-muted)]"
            data-testid="play-film-hero-caption"
          >
            {filmTitle(film)} · {filmDate(film)}
          </p>
        ) : null}
      </div>
      <div className="flex min-w-0 flex-col gap-3">
        {who}
        <p className="type-caption text-[var(--text-secondary)]" data-testid="play-film-progress">
          {progress}
        </p>
        {actions}
        {aside}
      </div>
    </section>
  );
}

/** The Cast and look as one chip — the picker opens in a sheet (the shared CastChip). */
export function PlayCastChip({
  name,
  look,
  plate,
  onOpen,
  testId = 'play-cast-chip',
}: {
  name: string;
  /** After the name: the look (Film) or the outfit (Story). */
  look?: string;
  plate?: string | null;
  onOpen: () => void;
  testId?: string;
}) {
  return <CastChip name={name} detail={look} plateUrl={plate} onOpen={onOpen} testId={testId} />;
}

/**
 * "What next" on the Film page (Film item 2; it was "Waiting for you"): the top three of Film
 * Director's next actions for this Cast — running clip jobs and open review notes among them —
 * then **Show all** opens Film Director, which keeps the full list. **Later** is the same here
 * and there (one store, per Cast).
 */
export function PlayFilmWhatNext({
  castId,
  jobs,
  notes,
  notesStatus,
  retryNotes,
  mapHref,
}: {
  castId: string;
  jobs: readonly TrackedClipJob[];
  notes: readonly CutReviewNote[];
  notesStatus: 'ready' | 'loading' | 'error';
  retryNotes: () => void;
  /** The phone's own pages on /m. */
  mapHref: (href: string) => string;
}) {
  const base = useProductionOverview(castId);
  const clipJobs = useMemo(
    () => jobs.map(entry => ({ label: entry.label, progress: clipJobProgressText(entry.job) })),
    [jobs]
  );
  const next = useProductionNext(base, {
    clipJobs,
    reviewNotes: notes,
    notesHref: '/cut?from=day',
  });
  return (
    <section
      aria-labelledby="play-film-next-title"
      className="space-y-1.5 rounded-[var(--radius-md)] border border-[var(--border-subtle)] bg-[var(--bg-subtle)] px-3 py-2"
      data-testid="play-film-next"
    >
      <h2 id="play-film-next-title" className="type-overline text-[var(--text-muted)]">
        What next
      </h2>
      {!base.mounted ? (
        <p
          role="status"
          className="type-caption text-[var(--text-muted)]"
          data-testid="play-film-next-loading"
        >
          Looking for what’s next…
        </p>
      ) : (
        <WhatNextList
          testId="play-film-next"
          listed={next.listed}
          total={next.actions.length}
          snoozed={next.snoozed}
          limit={3}
          allHref="/production"
          go={mapHref}
          onLater={next.later}
          onShowSnoozed={next.showSnoozed}
          notes={{ status: notesStatus, retry: retryNotes }}
          noShots={base.overview?.scenes.total === 0}
        />
      )}
    </section>
  );
}

/** Saved films, newest first: watch one up top, or open them all on Cast to re-cut or share. */
export function PlayFilmsShelf({
  films,
  selectedId,
  onWatch,
  allHref,
}: {
  films: readonly ComfyGalleryEntry[];
  selectedId?: string;
  onWatch: (id: string) => void;
  /** Where the rest live (Cast's films); none on Cast itself. */
  allHref?: string;
}) {
  if (!films.length) return null;
  return (
    <section className="space-y-2" data-testid="play-films-shelf">
      <div className="flex items-center justify-between gap-2">
        <h2 className="type-heading">Your films</h2>
        {allHref ? (
          <ButtonLink href={allHref} size="sm" variant="ghost" data-testid="play-films-all">
            Re-cut or share on Cast
          </ButtonLink>
        ) : null}
      </div>
      <ol className="flex gap-3 overflow-x-auto pb-1">
        {films.slice(0, 12).map(film => {
          const url = galleryEntryPrimaryViewUrl(film);
          const selected = film.id === selectedId;
          return (
            <li key={film.id} className="w-44 shrink-0">
              <Button
                variant="plain"
                aria-pressed={selected}
                aria-label={`Watch ${filmTitle(film)}`}
                data-testid={`play-films-shelf-${film.id}`}
                className={`block w-full overflow-hidden rounded-[var(--radius-md)] border-2 text-left ${
                  selected ? 'border-[var(--accent)]' : 'border-[var(--border-subtle)]'
                }`}
                onClick={() => onWatch(film.id)}
              >
                {url ? (
                  <video
                    src={`${url}#t=0.1`}
                    preload="metadata"
                    muted
                    playsInline
                    className="aspect-video w-full bg-black object-cover"
                  />
                ) : (
                  <span className="block aspect-video w-full bg-[var(--bg-muted)]" />
                )}
                <span className="block px-2 py-1">
                  <span className="type-label block truncate">{filmTitle(film)}</span>
                  <span className="type-caption text-[var(--text-muted)]">{filmDate(film)}</span>
                </span>
              </Button>
            </li>
          );
        })}
      </ol>
    </section>
  );
}

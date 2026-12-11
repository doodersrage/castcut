'use client';

import Link from 'next/link';
import { useSearchParams } from 'next/navigation';
import { useCallback, useEffect, useMemo, useState, useSyncExternalStore } from 'react';
import StillImage from '@/components/ui/StillImage';
import MotionMedia from '@/components/ui/MotionMedia';
import { ToolPageSkeleton } from '@/components/ui/ViewState';
import MobileGalleryViewTabs from '@/components/mobile/MobileGalleryViewTabs';
import { useComfyUiGallery } from '@/hooks/useComfyUiGallery';
import { useHeldGalleryPromptIds } from '@/hooks/gallery/useHeldGalleryPromptIds';
import { useClearedClipUrls } from '@/hooks/gallery/useClearedClipUrls';
import {
  getCharactersSnapshot,
  getServerCharactersSnapshot,
  subscribeCharacters,
} from '@/lib/character/os';
import {
  galleryEntryPrimaryThumbUrl,
  galleryEntryPrimaryViewUrl,
} from '@/lib/gallery/comfyui-gallery';
import { COMFYUI_GALLERY_UPDATED_EVENT } from '@/lib/gallery/comfyui-gallery-storage-meta';
import {
  FILM_TREE_NO_SCRIPT_LABEL,
  buildFilmTree,
  buildTakeIndex,
  placeFilms,
  readGalleryFilmSource,
  type FilmTreeShot,
} from '@/lib/gallery/film-tree';
import {
  castFilms,
  claimedKeys,
  filmEntryLookup,
  filmIsHeld,
  filmShotRefs,
  filmViewFilterActive,
  looseEntries,
  shotViewOf,
  shotVisible,
  type FilmViewFilter,
  type ShotView,
  type TakeView,
} from '@/lib/gallery/film-view';

const LOOSE_PAGE = 48;
const STAR_CHOICES: { label: string; value: FilmViewFilter['minStars'] }[] = [
  { label: 'Any stars', value: undefined },
  { label: '3★+', value: 3 },
  { label: '4★+', value: 4 },
];

const scenePath = (castId: string, sceneId: string) =>
  `/m/scene?character=${encodeURIComponent(castId)}&scene=${encodeURIComponent(sceneId)}`;
/** The phone keeps scripts on its Shot tab (#scene-scripts). */
const scriptPath = (castId: string, scriptId: string) =>
  `/m/scene?character=${encodeURIComponent(castId)}&script=${encodeURIComponent(scriptId)}#scene-scripts`;

export default function MobileGalleryByFilm() {
  const searchParams = useSearchParams();
  const castParam = searchParams.get('character')?.trim() || '';
  const characters = useSyncExternalStore(
    subscribeCharacters,
    getCharactersSnapshot,
    getServerCharactersSnapshot
  );
  const { storeReady, entries } = useComfyUiGallery({ status: 'completed' });
  const held = useHeldGalleryPromptIds();

  // The Shots and scripts are read again whenever the Gallery changes (a take landing).
  const [tick, setTick] = useState(0);
  useEffect(() => {
    const bump = () => setTick(value => value + 1);
    window.addEventListener(COMFYUI_GALLERY_UPDATED_EVENT, bump);
    window.addEventListener('storage', bump);
    return () => {
      window.removeEventListener(COMFYUI_GALLERY_UPDATED_EVENT, bump);
      window.removeEventListener('storage', bump);
    };
  }, []);
  const source = useMemo(() => {
    void tick;
    return readGalleryFilmSource();
  }, [tick]);
  const tree = useMemo(() => buildFilmTree(source.shots, source.scripts), [source]);
  const takeIndex = useMemo(() => buildTakeIndex(source.shots), [source]);

  const castIds = useMemo(() => {
    const ids = new Set<string>(tree.keys());
    for (const entry of entries)
      if (entry.characterId && entry.cutRecipe) ids.add(entry.characterId);
    return [...ids];
  }, [tree, entries]);
  const castId = castParam || castIds[0] || '';
  const castName = (id: string) => characters.find(c => c.id === id)?.name || 'Cast';

  const [filter, setFilter] = useState<FilmViewFilter>({});
  const [scriptId, setScriptId] = useState<string>('');
  const [opened, setOpened] = useState<Set<string>>(new Set());
  const [playing, setPlaying] = useState<{ url: string; label: string } | null>(null);
  const [looseShown, setLooseShown] = useState(LOOSE_PAGE);
  const [looseKind, setLooseKind] = useState<'all' | 'stills' | 'clips'>('all');

  const castTree = tree.get(castId);
  const lookup = useMemo(() => filmEntryLookup(entries, held), [entries, held]);
  const urlOnlyClips = useMemo(
    () =>
      (castTree
        ? [
            ...castTree.scripts.flatMap(n => n.scenes.flatMap(s => s.shots)),
            ...castTree.noScript.map(n => n.shot),
          ]
        : []
      ).flatMap(shot =>
        shot.takes.flatMap(take =>
          take.clipUrl && !(take.clipPromptId && lookup.byKey.has(take.clipPromptId))
            ? [take.clipUrl]
            : []
        )
      ),
    [castTree, lookup]
  );
  const cleared = useClearedClipUrls(urlOnlyClips);

  const selectedScript =
    castTree?.scripts.find(node => node.script.id === scriptId) ?? castTree?.scripts[0];
  const films = useMemo(() => castFilms(entries, castId), [entries, castId]);
  const placed = useMemo(
    () =>
      placeFilms(
        films.map(film => ({ id: film.id, shots: filmShotRefs(film) })),
        takeIndex,
        new Set(source.scripts.map(script => script.id))
      ),
    [films, takeIndex, source]
  );
  const filmById = useMemo(() => new Map(films.map(film => [film.id, film])), [films]);
  const claimed = useMemo(() => claimedKeys(source.shots), [source]);
  const loose = useMemo(() => looseEntries(entries, castId, claimed), [entries, castId, claimed]);
  const looseFiltered = useMemo(
    () =>
      loose.loose.filter(entry => {
        if (!(galleryEntryPrimaryThumbUrl(entry) || galleryEntryPrimaryViewUrl(entry)))
          return false;
        const isClip = Boolean(
          entry.derivedKind && ['i2v', 't2v', 'extend', 'film'].includes(entry.derivedKind)
        );
        return looseKind === 'all' || (looseKind === 'clips' ? isClip : !isClip);
      }),
    [loose, looseKind]
  );

  const toggle = useCallback((key: string) => {
    setOpened(previous => {
      const next = new Set(previous);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  }, []);

  if (!storeReady) return <ToolPageSkeleton label="Loading gallery" />;

  const shotView = (shot: FilmTreeShot): ShotView => shotViewOf(shot, lookup, filter, cleared);
  const filterOn = filmViewFilterActive(filter);

  const filmTile = (id: string) => {
    const film = filmById.get(id);
    if (!film) return null;
    const heldFilm = filmIsHeld(film, held);
    const thumb = galleryEntryPrimaryThumbUrl(film) || galleryEntryPrimaryViewUrl(film);
    const url = galleryEntryPrimaryViewUrl(film);
    const placedFilm = [
      ...placed.across,
      ...placed.none,
      ...[...placed.inScript.values()].flat(),
    ].find(item => item.id === id);
    return (
      <div key={id} className="w-40 shrink-0" data-testid={`by-film-film-${id}`}>
        {heldFilm ? (
          <div className="flex aspect-video items-center justify-center rounded-xl border border-[var(--border-subtle)] text-xs text-[var(--text-muted)]">
            Held
          </div>
        ) : (
          <button
            type="button"
            className="block w-full overflow-hidden rounded-xl border border-[var(--border-subtle)]"
            aria-label={`Play film ${film.cutRecipe?.titleCard?.title || ''}`.trim()}
            onClick={() =>
              url && setPlaying({ url, label: film.cutRecipe?.titleCard?.title || 'Film' })
            }
          >
            {thumb ? (
              <StillImage src={thumb} compact className="aspect-video w-full object-cover" />
            ) : null}
          </button>
        )}
        {placedFilm && placedFilm.scripts.untraced > 0 ? (
          <p className="mt-1 text-xs text-[var(--text-muted)]">
            {placedFilm.scripts.untraced} shot{placedFilm.scripts.untraced === 1 ? '' : 's'} not
            traced
          </p>
        ) : null}
      </div>
    );
  };

  const takeTile = (view: TakeView, big: boolean) => {
    const thumb = view.entry
      ? galleryEntryPrimaryThumbUrl(view.entry) || galleryEntryPrimaryViewUrl(view.entry)
      : null;
    const size = big ? 'w-40' : 'w-24';
    if (view.state === 'held') {
      return (
        <div
          key={view.take.id}
          className={`${size} shrink-0 rounded-xl border border-[var(--border-subtle)] p-2 text-xs text-[var(--text-muted)]`}
          data-testid="by-film-held-take"
        >
          Held
        </div>
      );
    }
    if (view.state === 'missing') {
      return (
        <div
          key={view.take.id}
          className={`${size} shrink-0 rounded-xl border border-dashed border-[var(--border-subtle)] p-2 text-xs text-[var(--text-muted)]`}
          data-testid="by-film-missing-take"
        >
          Picture not in the Gallery
        </div>
      );
    }
    const clipUrl =
      view.clip.state === 'entry'
        ? galleryEntryPrimaryViewUrl(view.clip.entry)
        : view.clip.state === 'url'
          ? view.clip.url
          : null;
    return (
      <div key={view.take.id} className={`${size} shrink-0 space-y-1`} data-testid="by-film-take">
        <div
          className={[
            'relative overflow-hidden rounded-xl border',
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
        {clipUrl ? (
          <button
            type="button"
            className="min-h-11 w-full rounded-lg border border-[var(--border-subtle)] text-xs"
            onClick={() => setPlaying({ url: clipUrl, label: 'Clip' })}
          >
            ▶ Clip
          </button>
        ) : view.clip.state === 'held' ? (
          <p className="text-xs text-[var(--text-muted)]" data-testid="by-film-held-clip">
            Clip held
          </p>
        ) : null}
      </div>
    );
  };

  const shotRow = (shot: FilmTreeShot, extra?: string) => {
    const view = shotView(shot);
    if (!shotVisible(view, filter)) return null;
    return (
      <div
        key={shot.id}
        className="space-y-2 rounded-2xl border border-[var(--border-subtle)] p-3"
        data-testid="by-film-shot"
      >
        <div className="flex items-center justify-between gap-2">
          <p className="min-w-0 truncate text-sm font-medium">
            {shot.name}
            {extra ? <span className="ml-2 text-xs text-[var(--text-muted)]">{extra}</span> : null}
          </p>
          <Link
            href={scenePath(shot.castId, shot.id)}
            className="min-h-11 shrink-0 px-2 py-3 text-xs underline"
          >
            Shot ›
          </Link>
        </div>
        <p className="text-xs text-[var(--text-muted)]">
          {filterOn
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
          {view.kept ? takeTile(view.kept, true) : null}
          {view.others.map(other => takeTile(other, false))}
        </div>
      </div>
    );
  };

  return (
    <div className="space-y-4" data-testid="mobile-gallery-by-film">
      <div className="space-y-1">
        <h1 className="type-display text-2xl tracking-tight">Gallery</h1>
        <p className="text-sm text-[var(--text-secondary)]">
          Takes by film, scene and Shot. The kept take comes first.
        </p>
      </div>
      <MobileGalleryViewTabs active="film" characterId={castId || undefined} />

      {source.failed ? (
        <p role="alert" className="rounded-xl border border-[var(--border-subtle)] p-3 text-sm">
          The Shots could not be read, so the films cannot be listed. Everything is still in Stills.
        </p>
      ) : null}

      {castIds.length > 1 ? (
        <div className="flex gap-2 overflow-x-auto" role="group" aria-label="Cast">
          {castIds.map(id => (
            <Link
              key={id}
              href={`/m/gallery?view=film&character=${encodeURIComponent(id)}`}
              aria-current={id === castId ? 'true' : undefined}
              className={[
                'min-h-11 shrink-0 rounded-full border px-3 py-2 text-sm',
                id === castId ? 'border-[var(--accent-border)]' : 'border-[var(--border-subtle)]',
              ].join(' ')}
            >
              {castName(id)}
            </Link>
          ))}
        </div>
      ) : null}

      <div className="flex flex-wrap gap-2" role="group" aria-label="Filters">
        {STAR_CHOICES.map(choice => (
          <button
            key={choice.label}
            type="button"
            aria-pressed={filter.minStars === choice.value}
            className="min-h-11 rounded-full border border-[var(--border-subtle)] px-3 text-sm aria-pressed:border-[var(--accent-border)]"
            onClick={() => setFilter(previous => ({ ...previous, minStars: choice.value }))}
          >
            {choice.label}
          </button>
        ))}
        <button
          type="button"
          aria-pressed={Boolean(filter.keptOnly)}
          className="min-h-11 rounded-full border border-[var(--border-subtle)] px-3 text-sm aria-pressed:border-[var(--accent-border)]"
          onClick={() =>
            setFilter(previous => ({ ...previous, keptOnly: !previous.keptOnly || undefined }))
          }
        >
          Kept only
        </button>
        <button
          type="button"
          aria-pressed={Boolean(filter.hasClip)}
          className="min-h-11 rounded-full border border-[var(--border-subtle)] px-3 text-sm aria-pressed:border-[var(--accent-border)]"
          onClick={() =>
            setFilter(previous => ({ ...previous, hasClip: !previous.hasClip || undefined }))
          }
        >
          Has clip
        </button>
        {filterOn ? (
          <button
            type="button"
            className="min-h-11 px-2 text-sm underline"
            onClick={() => setFilter({})}
          >
            Clear filters
          </button>
        ) : null}
      </div>

      {playing ? (
        <div
          className="overflow-hidden rounded-2xl border border-[var(--border-subtle)] bg-black"
          data-testid="by-film-player"
        >
          <MotionMedia
            src={playing.url}
            className="mx-auto max-h-80 w-full object-contain"
            controls
            autoPlay
          />
          <button
            type="button"
            className="min-h-11 w-full text-sm text-white"
            onClick={() => setPlaying(null)}
          >
            Close {playing.label}
          </button>
        </div>
      ) : null}

      {!castTree && films.length === 0 ? (
        <div
          className="rounded-2xl border border-[var(--border-subtle)] p-4 text-sm"
          data-testid="by-film-empty"
        >
          <p>No Shots yet. They appear here once a script is run.</p>
          <p className="mt-2">
            <Link href="/m/gallery" className="underline">
              Open Stills
            </Link>
          </p>
        </div>
      ) : null}

      {castTree && castTree.scripts.length > 0 ? (
        <div className="flex gap-2 overflow-x-auto" role="group" aria-label="Script">
          {castTree.scripts.map(node => (
            <button
              key={node.script.id}
              type="button"
              aria-pressed={selectedScript?.script.id === node.script.id}
              className="min-h-11 shrink-0 rounded-full border border-[var(--border-subtle)] px-3 text-sm aria-pressed:border-[var(--accent-border)]"
              onClick={() => setScriptId(node.script.id)}
            >
              {node.script.name}
            </button>
          ))}
        </div>
      ) : null}

      {selectedScript ? (
        <section className="space-y-3" aria-label={selectedScript.script.name}>
          {selectedScript.scenes.map(scene => {
            const key = `${selectedScript.script.id}|${scene.id}`;
            const visible = scene.shots.filter(shot => shotVisible(shotView(shot), filter));
            if (filterOn && visible.length === 0) return null;
            const open = opened.has(key);
            const takeCount = scene.shots.reduce((sum, shot) => sum + shot.takes.length, 0);
            return (
              <div key={key} className="space-y-2" data-testid="by-film-scene">
                <div className="flex items-center justify-between gap-2">
                  <button
                    type="button"
                    aria-expanded={open}
                    className="min-h-11 min-w-0 flex-1 text-left text-sm font-semibold"
                    onClick={() => toggle(key)}
                  >
                    {open ? '▾' : '▸'} {scene.heading}
                    <span className="ml-2 text-xs font-normal text-[var(--text-muted)]">
                      {scene.shots.length} Shot{scene.shots.length === 1 ? '' : 's'} · {takeCount}{' '}
                      take
                      {takeCount === 1 ? '' : 's'}
                      {scene.notMade ? ` · ${scene.notMade} not made yet` : ''}
                    </span>
                  </button>
                  <Link
                    href={scriptPath(selectedScript.script.castId, selectedScript.script.id)}
                    className="min-h-11 shrink-0 px-2 py-3 text-xs underline"
                  >
                    Script ›
                  </Link>
                </div>
                {open ? (
                  <div className="space-y-2">{scene.shots.map(shot => shotRow(shot))}</div>
                ) : null}
              </div>
            );
          })}
          {(placed.inScript.get(selectedScript.script.id) ?? []).length > 0 ||
          (placed.pointers.get(selectedScript.script.id) ?? []).length > 0 ? (
            <div className="space-y-2" data-testid="by-film-script-films">
              <p className="text-sm font-semibold">Finished films</p>
              <div className="flex gap-2 overflow-x-auto">
                {(placed.inScript.get(selectedScript.script.id) ?? []).map(item =>
                  filmTile(item.id)
                )}
              </div>
              {(placed.pointers.get(selectedScript.script.id) ?? []).map(item => (
                <p key={item.id} className="text-xs text-[var(--text-muted)]">
                  Also used by a film across scripts ({item.scripts.scriptIds.length} scripts)
                </p>
              ))}
            </div>
          ) : null}
        </section>
      ) : null}

      {castTree && castTree.noScript.length > 0 ? (
        <section className="space-y-2" data-testid="by-film-no-script">
          <button
            type="button"
            aria-expanded={opened.has('no-script')}
            className="min-h-11 text-left text-sm font-semibold"
            onClick={() => toggle('no-script')}
          >
            {opened.has('no-script') ? '▾' : '▸'} No script ({castTree.noScript.length} Shot
            {castTree.noScript.length === 1 ? '' : 's'})
          </button>
          {opened.has('no-script')
            ? castTree.noScript.map(item =>
                shotRow(item.shot, FILM_TREE_NO_SCRIPT_LABEL[item.reason])
              )
            : null}
        </section>
      ) : null}

      {placed.across.length > 0 ? (
        <section className="space-y-2" data-testid="by-film-across">
          <p className="text-sm font-semibold">Films across scripts</p>
          <div className="flex gap-3 overflow-x-auto">
            {placed.across.map(item => (
              <div key={item.id} className="space-y-1">
                {filmTile(item.id)}
                <div className="flex flex-wrap gap-1">
                  {item.scripts.scriptIds.map(id => (
                    <button
                      key={id}
                      type="button"
                      className="min-h-11 rounded-full border border-[var(--border-subtle)] px-2 text-xs"
                      onClick={() => setScriptId(id)}
                    >
                      {source.scripts.find(script => script.id === id)?.name ?? 'Script'}
                    </button>
                  ))}
                </div>
              </div>
            ))}
          </div>
        </section>
      ) : null}

      {placed.none.length > 0 ? (
        <section className="space-y-2" data-testid="by-film-films-no-script">
          <p className="text-sm font-semibold">Finished films, no script</p>
          <div className="flex gap-2 overflow-x-auto">
            {placed.none.map(item => filmTile(item.id))}
          </div>
        </section>
      ) : null}

      <section className="space-y-2" data-testid="by-film-loose">
        <button
          type="button"
          aria-expanded={opened.has('loose')}
          className="min-h-11 text-left text-sm font-semibold"
          onClick={() => toggle('loose')}
        >
          {opened.has('loose') ? '▾' : '▸'} Loose files ({loose.loose.length})
        </button>
        {opened.has('loose') ? (
          <>
            <div className="flex gap-2" role="group" aria-label="Loose files">
              {(['all', 'stills', 'clips'] as const).map(kind => (
                <button
                  key={kind}
                  type="button"
                  aria-pressed={looseKind === kind}
                  className="min-h-11 rounded-full border border-[var(--border-subtle)] px-3 text-sm aria-pressed:border-[var(--accent-border)]"
                  onClick={() => setLooseKind(kind)}
                >
                  {kind === 'all' ? 'All' : kind === 'stills' ? 'Stills' : 'Clips'}
                </button>
              ))}
            </div>
            <div className="grid grid-cols-2 gap-2">
              {looseFiltered.slice(0, looseShown).map(entry => {
                const thumb =
                  galleryEntryPrimaryThumbUrl(entry) || galleryEntryPrimaryViewUrl(entry);
                return thumb ? (
                  <StillImage
                    key={entry.id}
                    src={thumb}
                    compact
                    className="aspect-square w-full rounded-2xl object-cover"
                  />
                ) : null;
              })}
            </div>
            {looseFiltered.length > looseShown ? (
              <button
                type="button"
                className="min-h-11 w-full rounded-xl border border-[var(--border-subtle)] text-sm"
                onClick={() => setLooseShown(count => count + LOOSE_PAGE)}
              >
                Show more ({looseFiltered.length - looseShown} left)
              </button>
            ) : null}
          </>
        ) : null}
      </section>
    </div>
  );
}

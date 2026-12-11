'use client';

import Link from 'next/link';
import { useEffect, useMemo, useState } from 'react';
import StillImage from '@/components/ui/StillImage';
import MotionMedia from '@/components/ui/MotionMedia';
import { Button } from '@/components/ui/Button';
import { useHeldGalleryPromptIds } from '@/hooks/gallery/useHeldGalleryPromptIds';
import { useClearedClipUrls } from '@/hooks/gallery/useClearedClipUrls';
import { loadCharacters } from '@/lib/character/os';
import {
  galleryEntryPrimaryThumbUrl,
  galleryEntryPrimaryViewUrl,
  type ComfyGalleryEntry,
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
  looseEntries,
  shotViewOf,
  shotVisible,
  type TakeView,
} from '@/lib/gallery/film-view';

const LOOSE_PAGE = 60;
const shotPath = (castId: string, sceneId: string) =>
  `/scene?character=${encodeURIComponent(castId)}&scene=${encodeURIComponent(sceneId)}`;
const scriptPath = (castId: string, scriptId: string) =>
  `/script?character=${encodeURIComponent(castId)}&script=${encodeURIComponent(scriptId)}`;

type Props = {
  /** Every entry (a take's picture is looked up here, filtered out or not). */
  entries: ComfyGalleryEntry[];
  /** The entries that pass the Gallery's filters, all pages. */
  filteredEntries: ComfyGalleryEntry[];
  /** The Gallery's Cast filter, when set. */
  characterId?: string;
  setCharacterId: (castId: string | undefined) => void;
};

/**
 * The desk's By film view (Gallery item 2): a Cast's script tree on the left, its scenes and Shots
 * on the right, each Shot a strip of takes — the kept take first with its clip beside it. The
 * Gallery's filters apply (a take shows only if its entry passes), the holds are the phone's
 * (film-view.ts), and Loose files are the entries no Shot claims.
 */
export default function GalleryByFilmSection({
  entries,
  filteredEntries,
  characterId,
  setCharacterId,
}: Props) {
  const held = useHeldGalleryPromptIds();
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
  const castId = characterId || castIds[0] || '';
  const castName = (id: string) => loadCharacters().find(c => c.id === id)?.name || 'Cast';
  const castTree = tree.get(castId);

  const [scriptId, setScriptId] = useState('');
  const [playing, setPlaying] = useState<string | null>(null);
  const [looseShown, setLooseShown] = useState(LOOSE_PAGE);
  const [closed, setClosed] = useState<Set<string>>(new Set());

  const lookup = useMemo(() => filmEntryLookup(entries, held), [entries, held]);
  const galleryPass = useMemo(
    () =>
      filteredEntries.length < entries.length
        ? new Set(filteredEntries.map(entry => entry.id))
        : undefined,
    [filteredEntries, entries]
  );
  const urlOnly = useMemo(
    () =>
      source.shots
        .filter(shot => shot.castId === castId)
        .flatMap(shot =>
          shot.takes.flatMap(take =>
            take.clipUrl && !(take.clipPromptId && lookup.byKey.has(take.clipPromptId))
              ? [take.clipUrl]
              : []
          )
        ),
    [source, castId, lookup]
  );
  const cleared = useClearedClipUrls(urlOnly);

  const films = useMemo(() => castFilms(filteredEntries, castId), [filteredEntries, castId]);
  const filmById = useMemo(() => new Map(films.map(film => [film.id, film])), [films]);
  const placed = useMemo(
    () =>
      placeFilms(
        films.map(film => ({ id: film.id, shots: filmShotRefs(film) })),
        takeIndex,
        new Set(source.scripts.map(script => script.id))
      ),
    [films, takeIndex, source]
  );
  const claimed = useMemo(() => claimedKeys(source.shots), [source]);
  const loose = useMemo(
    () => looseEntries(filteredEntries, castId, claimed),
    [filteredEntries, castId, claimed]
  );

  const selected =
    castTree?.scripts.find(node => node.script.id === scriptId) ?? castTree?.scripts[0];
  const toggle = (key: string) =>
    setClosed(previous => {
      const next = new Set(previous);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });

  const tile = (view: TakeView, big: boolean) => {
    const size = big ? 'w-44' : 'w-28';
    if (view.state === 'held') {
      return (
        <div
          key={view.take.id}
          className={`${size} shrink-0 rounded-lg border border-[var(--border-subtle)] p-2 text-xs text-[var(--text-muted)]`}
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
          className={`${size} shrink-0 rounded-lg border border-dashed border-[var(--border-subtle)] p-2 text-xs text-[var(--text-muted)]`}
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
    return (
      <div key={view.take.id} className="flex shrink-0 gap-2" data-testid="by-film-take">
        <div className={`${size} space-y-1`}>
          <div
            className={[
              'relative overflow-hidden rounded-lg border',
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
            {view.stars ? `${view.stars}★` : ''}
            {view.take.review === 'approved' ? ' · approved' : ''}
          </p>
        </div>
        {big && clipUrl ? (
          <div className="w-44 space-y-1" data-testid="by-film-clip">
            <MotionMedia
              src={clipUrl}
              className="aspect-square w-full rounded-lg object-cover"
              muted
              loop
              autoPlay={playing === clipUrl}
              controls={false}
            />
            <Button
              size="sm"
              variant="secondary"
              onClick={() => setPlaying(playing === clipUrl ? null : clipUrl)}
            >
              {playing === clipUrl ? 'Pause clip' : '▶ Clip'}
            </Button>
          </div>
        ) : clipUrl ? (
          <Button
            size="sm"
            variant="secondary"
            onClick={() => setPlaying(playing === clipUrl ? null : clipUrl)}
          >
            ▶
          </Button>
        ) : view.clip.state === 'held' ? (
          <p className="text-xs text-[var(--text-muted)]" data-testid="by-film-held-clip">
            Clip held
          </p>
        ) : null}
      </div>
    );
  };

  const shotRow = (shot: FilmTreeShot, label?: string) => {
    const view = shotViewOf(shot, lookup, {}, cleared, galleryPass);
    if (!shotVisible(view)) return null;
    return (
      <div
        key={shot.id}
        className="space-y-2 rounded-xl border border-[var(--border-subtle)] p-3"
        data-testid="by-film-shot"
      >
        <div className="flex items-center justify-between gap-3">
          <p className="min-w-0 truncate text-sm font-medium">
            {shot.name}
            {label ? <span className="ml-2 text-xs text-[var(--text-muted)]">{label}</span> : null}
          </p>
          <Link href={shotPath(shot.castId, shot.id)} className="shrink-0 text-xs underline">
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
        <div className="flex gap-3 overflow-x-auto pb-1">
          {view.kept ? tile(view.kept, true) : null}
          {view.others.map(other => tile(other, false))}
        </div>
      </div>
    );
  };

  const filmTile = (id: string) => {
    const film = filmById.get(id);
    if (!film) return null;
    const thumb = galleryEntryPrimaryThumbUrl(film) || galleryEntryPrimaryViewUrl(film);
    const url = galleryEntryPrimaryViewUrl(film);
    const info = [...placed.across, ...placed.none, ...[...placed.inScript.values()].flat()].find(
      item => item.id === id
    );
    return (
      <div key={id} className="w-48 shrink-0 space-y-1" data-testid={`by-film-film-${id}`}>
        {filmIsHeld(film, held) ? (
          <div className="flex aspect-video items-center justify-center rounded-lg border border-[var(--border-subtle)] text-xs text-[var(--text-muted)]">
            Held
          </div>
        ) : (
          <button
            type="button"
            className="block w-full overflow-hidden rounded-lg border border-[var(--border-subtle)]"
            aria-label="Play film"
            onClick={() => url && setPlaying(url)}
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
  };

  if (!castTree && films.length === 0) {
    return (
      <div
        className="rounded-xl border border-[var(--border-subtle)] p-4 text-sm"
        data-testid="by-film-empty"
      >
        {source.failed
          ? 'The Shots could not be read, so the films cannot be listed.'
          : 'No Shots yet. They appear here once a script is run.'}
      </div>
    );
  }

  return (
    <div className="grid gap-4 lg:grid-cols-[14rem_1fr]" data-testid="gallery-by-film">
      <nav aria-label="Films" className="space-y-3">
        {castIds.length > 1 ? (
          <div className="flex flex-wrap gap-1" role="group" aria-label="Cast">
            {castIds.map(id => (
              <Button
                key={id}
                size="sm"
                variant={id === castId ? 'primary' : 'secondary'}
                aria-pressed={id === castId}
                onClick={() => setCharacterId(id)}
              >
                {castName(id)}
              </Button>
            ))}
          </div>
        ) : null}
        <ul className="space-y-1">
          {castTree?.scripts.map(node => (
            <li key={node.script.id}>
              <button
                type="button"
                aria-current={selected?.script.id === node.script.id ? 'true' : undefined}
                className="w-full rounded-lg px-2 py-1 text-left text-sm aria-[current=true]:bg-[var(--surface-2)]"
                onClick={() => setScriptId(node.script.id)}
              >
                {node.script.name}
                <span className="ml-1 text-xs text-[var(--text-muted)]">
                  {node.scenes.reduce((sum, scene) => sum + scene.shots.length, 0)} Shots
                </span>
              </button>
            </li>
          ))}
          {castTree && castTree.noScript.length > 0 ? (
            <li>
              <a href="#by-film-no-script" className="block rounded-lg px-2 py-1 text-sm">
                No script ({castTree.noScript.length})
              </a>
            </li>
          ) : null}
          {placed.across.length > 0 ? (
            <li>
              <a href="#by-film-across" className="block rounded-lg px-2 py-1 text-sm">
                Films across scripts
              </a>
            </li>
          ) : null}
          <li>
            <a href="#by-film-loose" className="block rounded-lg px-2 py-1 text-sm">
              Loose files ({loose.loose.length})
            </a>
          </li>
        </ul>
      </nav>

      <div className="min-w-0 space-y-5">
        {playing ? (
          <div
            className="overflow-hidden rounded-xl border border-[var(--border-subtle)] bg-black"
            data-testid="by-film-player"
          >
            <MotionMedia
              src={playing}
              className="mx-auto max-h-96 w-full object-contain"
              controls
              autoPlay
            />
            <Button variant="ghost" onClick={() => setPlaying(null)}>
              Close
            </Button>
          </div>
        ) : null}

        {selected ? (
          <section className="space-y-3" aria-label={selected.script.name}>
            {selected.scenes.map(scene => {
              const key = `${selected.script.id}|${scene.id}`;
              const visible = scene.shots.filter(shot =>
                shotVisible(shotViewOf(shot, lookup, {}, cleared, galleryPass))
              );
              if (galleryPass && visible.length === 0) return null;
              const open = !closed.has(key);
              const takeCount = scene.shots.reduce((sum, shot) => sum + shot.takes.length, 0);
              return (
                <div key={key} className="space-y-2" data-testid="by-film-scene">
                  <div className="flex items-center justify-between gap-3">
                    <button
                      type="button"
                      aria-expanded={open}
                      className="text-left text-sm font-semibold"
                      onClick={() => toggle(key)}
                    >
                      {open ? '▾' : '▸'} {scene.heading}
                      <span className="ml-2 text-xs font-normal text-[var(--text-muted)]">
                        {scene.shots.length} Shot{scene.shots.length === 1 ? '' : 's'} · {takeCount}{' '}
                        take{takeCount === 1 ? '' : 's'}
                        {scene.notMade ? ` · ${scene.notMade} not made yet` : ''}
                      </span>
                    </button>
                    <Link
                      href={scriptPath(selected.script.castId, selected.script.id)}
                      className="shrink-0 text-xs underline"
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
            {(placed.inScript.get(selected.script.id) ?? []).length > 0 ? (
              <div className="space-y-2" data-testid="by-film-script-films">
                <p className="text-sm font-semibold">Finished films</p>
                <div className="flex gap-3 overflow-x-auto">
                  {(placed.inScript.get(selected.script.id) ?? []).map(item => filmTile(item.id))}
                </div>
              </div>
            ) : null}
            {(placed.pointers.get(selected.script.id) ?? []).map(item => (
              <p key={item.id} className="text-xs text-[var(--text-muted)]">
                Also used by a film across scripts ({item.scripts.scriptIds.length} scripts)
              </p>
            ))}
          </section>
        ) : null}

        {castTree && castTree.noScript.length > 0 ? (
          <section id="by-film-no-script" className="space-y-2" data-testid="by-film-no-script">
            <p className="text-sm font-semibold">No script ({castTree.noScript.length})</p>
            {castTree.noScript.map(item =>
              shotRow(item.shot, FILM_TREE_NO_SCRIPT_LABEL[item.reason])
            )}
          </section>
        ) : null}

        {placed.across.length > 0 ? (
          <section id="by-film-across" className="space-y-2" data-testid="by-film-across">
            <p className="text-sm font-semibold">Films across scripts</p>
            <div className="flex gap-4 overflow-x-auto">
              {placed.across.map(item => (
                <div key={item.id} className="space-y-1">
                  {filmTile(item.id)}
                  <div className="flex flex-wrap gap-1">
                    {item.scripts.scriptIds.map(id => (
                      <Button
                        key={id}
                        size="sm"
                        variant="secondary"
                        onClick={() => setScriptId(id)}
                      >
                        {source.scripts.find(script => script.id === id)?.name ?? 'Script'}
                      </Button>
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
            <div className="flex gap-3 overflow-x-auto">
              {placed.none.map(item => filmTile(item.id))}
            </div>
          </section>
        ) : null}

        <section id="by-film-loose" className="space-y-2" data-testid="by-film-loose">
          <p className="text-sm font-semibold">Loose files ({loose.loose.length})</p>
          <div className="grid grid-cols-3 gap-2 md:grid-cols-5 xl:grid-cols-6">
            {loose.loose.slice(0, looseShown).map(entry => {
              const thumb = galleryEntryPrimaryThumbUrl(entry) || galleryEntryPrimaryViewUrl(entry);
              return thumb ? (
                <StillImage
                  key={entry.id}
                  src={thumb}
                  compact
                  className="aspect-square w-full rounded-lg object-cover"
                />
              ) : null;
            })}
          </div>
          {loose.loose.length > looseShown ? (
            <Button variant="secondary" onClick={() => setLooseShown(count => count + LOOSE_PAGE)}>
              Show more ({loose.loose.length - looseShown} left)
            </Button>
          ) : null}
        </section>
      </div>
    </div>
  );
}

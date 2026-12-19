'use client';

import Link from 'next/link';
import { useEffect, useMemo, useState } from 'react';
import StillImage from '@/components/ui/StillImage';
import MotionMedia from '@/components/ui/MotionMedia';
import { Button } from '@/components/ui/Button';
import { JumpLink } from '@/components/ui/clickables';
import { FilmShotRow, FilmTile } from '@/components/gallery/GalleryFilmParts';
import { useByFilmData } from '@/hooks/gallery/useByFilmData';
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
  const {
    held,
    source,
    castIds,
    castId,
    castTree,
    lookup,
    galleryPass,
    cleared,
    films,
    filmById,
    placed,
    loose,
  } = useByFilmData({ entries, filteredEntries, castParam: characterId });
  const castName = (id: string) => loadCharacters().find(c => c.id === id)?.name || 'Cast';

  const [scriptId, setScriptId] = useState('');
  const [playing, setPlaying] = useState<string | null>(null);
  const [looseShown, setLooseShown] = useState(LOOSE_PAGE);
  const [closed, setClosed] = useState<Set<string>>(new Set());

  const selected =
    castTree?.scripts.find(node => node.script.id === scriptId) ?? castTree?.scripts[0];
  const toggle = (key: string) =>
    setClosed(previous => {
      const next = new Set(previous);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });

  const play = (url: string) => setPlaying(current => (current === url ? null : url));
  const allPlaced = [...placed.across, ...placed.none, ...[...placed.inScript.values()].flat()];

  const shotRow = (shot: FilmTreeShot, label?: string) => {
    const view = shotViewOf(shot, lookup, {}, cleared, galleryPass);
    if (!shotVisible(view)) return null;
    return (
      <FilmShotRow
        key={shot.id}
        shot={shot}
        view={view}
        label={label}
        shotHref={shotPath(shot.castId, shot.id)}
        layout="desk"
        onPlay={play}
        playingUrl={playing}
      />
    );
  };

  const filmTile = (id: string) => {
    const film = filmById.get(id);
    return film ? (
      <FilmTile
        key={id}
        film={film}
        held={held}
        info={allPlaced.find(item => item.id === id)}
        layout="desk"
        onPlay={play}
      />
    ) : null;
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
            <li className="px-2 py-1">
              <JumpLink to="by-film-no-script" className="block">
                No script ({castTree.noScript.length})
              </JumpLink>
            </li>
          ) : null}
          {placed.across.length > 0 ? (
            <li className="px-2 py-1">
              <JumpLink to="by-film-across" className="block">
                Films across scripts
              </JumpLink>
            </li>
          ) : null}
          <li className="px-2 py-1">
            <JumpLink to="by-film-loose" className="block">
              Loose files ({loose.loose.length})
            </JumpLink>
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

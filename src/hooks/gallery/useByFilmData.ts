'use client';

import { useEffect, useMemo, useState } from 'react';
import { useHeldGalleryPromptIds } from '@/hooks/gallery/useHeldGalleryPromptIds';
import { useClearedClipUrls } from '@/hooks/gallery/useClearedClipUrls';
import type { ComfyGalleryEntry } from '@/lib/gallery/comfyui-gallery';
import { COMFYUI_GALLERY_UPDATED_EVENT } from '@/lib/gallery/comfyui-gallery-storage-meta';
import {
  buildFilmTree,
  buildTakeIndex,
  placeFilms,
  readGalleryFilmSource,
} from '@/lib/gallery/film-tree';
import {
  castFilms,
  claimedKeys,
  filmEntryLookup,
  filmShotRefs,
  looseEntries,
} from '@/lib/gallery/film-view';

/**
 * What the phone's and the desk's By film views both draw from (Gallery item 2): the Shots and
 * scripts read again whenever the Gallery changes, the Cast's tree, each take's entry, the held
 * set, the clip addresses the server cleared, its finished films placed, and its loose files.
 *
 * `filteredEntries` (the desk): the entries that pass the Gallery's filters, stacks not applied;
 * a take shows only if its entry is among them. Omit it (the phone) for no Gallery filter.
 */
export function useByFilmData({
  entries,
  filteredEntries,
  castParam,
}: {
  entries: ComfyGalleryEntry[];
  filteredEntries?: ComfyGalleryEntry[];
  castParam?: string;
}) {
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
    for (const entry of entries) {
      if (entry.characterId && entry.cutRecipe) ids.add(entry.characterId);
    }
    return [...ids];
  }, [tree, entries]);
  const castId = castParam || castIds[0] || '';
  const castTree = tree.get(castId);
  const lookup = useMemo(() => filmEntryLookup(entries, held), [entries, held]);
  const shown = filteredEntries ?? entries;
  const galleryPass = useMemo(
    () => (shown.length < entries.length ? new Set(shown.map(entry => entry.id)) : undefined),
    [shown, entries]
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
  const films = useMemo(() => castFilms(shown, castId), [shown, castId]);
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
  const loose = useMemo(() => looseEntries(shown, castId, claimed), [shown, castId, claimed]);
  return {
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
  };
}

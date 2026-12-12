'use client';

import { applyCutShotEdits, cutPosterPick, type KeyedShot } from '@/lib/film/cut-plan';
import {
  DEFAULT_FILM_CUT_OPTIONS,
  type FilmCutOptionsValue,
} from '@/components/FilmCutOptionsControls';
import { useCallback, useRef, useState, type MutableRefObject } from 'react';
import {
  downloadFilmBlob,
  shareFilmBlob,
  stampAssembledFilm,
} from '@/lib/film/character-film-assemble-lazy';
import { roleplayWatchPlaylist } from '@/lib/film/character-film';
import { applyCharacterRecord, getCharacter } from '@/lib/character/os';
import { upsertCharacterFromRoleplaySession } from '@/lib/play/cast';
import { persistRoleplayLibraryFromCache } from '@/lib/story/roleplay-library';
import { loadSettingsCache, saveSharedSettings } from '@/lib/settings/cache';
import { type RoleplayToolCache } from '@/lib/play/settings';
import type { RoleplayStoryBeat } from '@/lib/story/roleplay';
import { filmResolutionForCutOptions } from '@/lib/video/resolution';
import { exportFilmPoster, pickPosterShotUrl } from '@/lib/film/poster';

/**
 * Story's film actions that are still on the page: Save poster, Save to Cast, Share cut.
 * The film itself is cut in Cut (Story's "Open Cut →", since e46cccb7).
 */
export function useRoleplayFilmActions(input: {
  toolSettings: RoleplayToolCache;
  storyRef: MutableRefObject<RoleplayStoryBeat[]>;
  bioName?: string;
}) {
  // Story no longer cuts (Cut does, since e46cccb7): nothing assembles a film here.
  const assemblingFilm = false;
  const [filmStatus, setFilmStatus] = useState<string | null>(null);
  const [filmNeedsCast, setFilmNeedsCast] = useState(false);
  const [filmCharacterId, setFilmCharacterId] = useState<string | null>(null);
  const [filmCutOptions, setFilmCutOptions] =
    useState<FilmCutOptionsValue>(DEFAULT_FILM_CUT_OPTIONS);
  const assembledFilmRef = useRef<{ filename: string; data: Uint8Array } | null>(null);
  const [posterBusy, setPosterBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [filmGuideHref, setFilmGuideHref] = useState<string | null>(null);

  const saveFilmToCast = useCallback(() => {
    const persisted = persistRoleplayLibraryFromCache(input.toolSettings);
    if (!persisted) {
      setError('Name the character and add a beat before saving to Cast.');
      return;
    }
    const created =
      getCharacter(
        persisted.session.id.startsWith('char-')
          ? persisted.session.id
          : `char-rp-${persisted.session.id}`
      ) ?? upsertCharacterFromRoleplaySession(persisted.session);
    if (!created) {
      setError('Name the character before saving to Cast.');
      return;
    }
    saveSharedSettings({
      ...loadSettingsCache().shared,
      ...applyCharacterRecord(created),
    });
    setFilmCharacterId(created.id);
    void import('@/lib/server/local-observability').then(({ noteSaveToCastMetric }) => {
      noteSaveToCastMetric();
    });
    const film = assembledFilmRef.current;
    if (!film) {
      setFilmNeedsCast(false);
      setFilmStatus(`Saved ${created.name} to Cast.`);
      return;
    }
    void (async () => {
      const stamped = await stampAssembledFilm({
        blob: new Blob([film.data.slice()]),
        filename: film.filename,
        characterId: created.id,
        characterName: created.name,
        lookId: created.activeLookId,
      });
      setFilmNeedsCast(false);
      setFilmStatus(
        stamped.persisted
          ? `Saved ${created.name} to Cast and stamped ${film.filename}.`
          : `Saved ${created.name} to Cast. Studio storage could not keep the film.`
      );
    })();
  }, [input.toolSettings]);

  const shareLastCut = useCallback(async () => {
    const film = assembledFilmRef.current;
    if (!film) {
      setError('Cut a film first, then share or download.');
      return;
    }
    const bytes = new Uint8Array(film.data);
    const blob = new Blob([bytes], { type: 'video/mp4' });
    try {
      const shared = await shareFilmBlob(blob, film.filename);
      setFilmStatus(shared ? `Shared ${film.filename}.` : `Downloaded ${film.filename}.`);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not share the film.');
    }
  }, []);

  /** Save a poster frame from the first completed Story still, matching the cut's aspect. */
  const saveFilmPoster = useCallback(async () => {
    // The shot picked as poster in the shot list (a clip: one of its frames), else a still.
    const playlist = roleplayWatchPlaylist(input.storyRef.current) as KeyedShot[];
    const picked = cutPosterPick(
      applyCutShotEdits(playlist, filmCutOptions.shotEdits),
      filmCutOptions.shotEdits
    );
    const posterUrl =
      picked && 'imageUrl' in picked ? picked.imageUrl : pickPosterShotUrl(playlist);
    if (!posterUrl && !picked) {
      setError('Queue and wait for a completed still before saving a poster.');
      return;
    }
    const name = input.toolSettings.characterName?.trim() || input.bioName?.trim() || 'roleplay';
    setPosterBusy(true);
    setError(null);
    setFilmStatus('Rendering poster…');
    try {
      const poster = await exportFilmPoster({
        ...(picked && 'videoUrl' in picked
          ? { videoFrame: { url: picked.videoUrl, timeSec: picked.timeSec } }
          : { imageUrl: posterUrl ?? undefined }),
        characterName: name,
        characterId: filmCharacterId ?? undefined,
        resolution: filmResolutionForCutOptions(filmCutOptions),
        titleCard: filmCutOptions.titles ? { title: name, subtitle: 'A Castcut story' } : null,
      });
      downloadFilmBlob(poster.blob, poster.filename);
      setFilmStatus(
        poster.persisted
          ? `Saved ${poster.filename} (${poster.width}×${poster.height}) to Gallery and started the download.`
          : `Downloaded ${poster.filename} (${poster.width}×${poster.height}). Studio storage could not keep a copy.`
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not save the poster.');
      setFilmStatus(null);
    } finally {
      setPosterBusy(false);
    }
  }, [
    filmCharacterId,
    filmCutOptions,
    input.bioName,
    input.storyRef,
    input.toolSettings.characterName,
  ]);

  return {
    assemblingFilm,
    saveFilmPoster,
    posterBusy,
    filmStatus,
    filmNeedsCast,
    filmCharacterId,
    saveFilmToCast,
    shareLastCut,
    filmError: error,
    filmGuideHref,
    assembledFilmRef,
    filmCutOptions,
    setFilmCutOptions,
    clearFilmError: () => {
      setError(null);
      setFilmGuideHref(null);
    },
  };
}

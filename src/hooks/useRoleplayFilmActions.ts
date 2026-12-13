'use client';

import { applyCutShotEdits, cutPosterPick, type KeyedShot } from '@/lib/film/cut-plan';
import {
  DEFAULT_FILM_CUT_OPTIONS,
  type FilmCutOptionsValue,
} from '@/components/FilmCutOptionsControls';
import { useCallback, useRef, useState, type MutableRefObject } from 'react';
import { downloadFilmBlob } from '@/lib/film/character-film-assemble-lazy';
import { roleplayWatchPlaylist } from '@/lib/film/character-film';
import { type RoleplayToolCache } from '@/lib/play/settings';
import type { RoleplayStoryBeat } from '@/lib/story/roleplay';
import { filmResolutionForCutOptions } from '@/lib/video/resolution';
import { exportFilmPoster, pickPosterShotUrl } from '@/lib/film/poster';

/**
 * Story's film action that is still on the page: Save poster.
 * Sharing a film is on Cast → Films → "Share for review". Story saves its lead to Cast by
 * itself (useRoleplayLibraryPersist on desk, the library save in the phone's orchestration),
 * and a cut film opens from Cast → Films.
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
  // Only "Save to Cast" set this (removed with the buttons it fed): no film is stamped here.
  const filmCharacterId = null as string | null;
  const [filmCutOptions, setFilmCutOptions] =
    useState<FilmCutOptionsValue>(DEFAULT_FILM_CUT_OPTIONS);
  const assembledFilmRef = useRef<{ filename: string; data: Uint8Array } | null>(null);
  const [posterBusy, setPosterBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [filmGuideHref, setFilmGuideHref] = useState<string | null>(null);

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
    filmCharacterId,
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

'use client';

import { useMemo, useState } from 'react';
import dynamic from 'next/dynamic';
import { Button, ButtonLink } from '@/components/ui/Button';
import { CardAction, DangerAction, MainButton, StepButton } from '@/components/ui/clickables';
import { loseWithUndo } from '@/components/ui/confirm-loss';
import { castUndoLoss } from '@/lib/character/cast-loss';
import { FieldError, FieldLabel } from '@/components/ui/Field';
import { ToolActionRow, ToolSection } from '@/components/ui/ToolPageShell';
import type { ImageLightboxState } from '@/components/ui/ImageLightbox';
import FilmWatchPlayer from '@/components/FilmWatchPlayer';
import CharacterEpisodeCut from '@/components/CharacterEpisodeCut';
import FilmCutOptionsControls, {
  type FilmCutOptionsValue,
  DEFAULT_FILM_CUT_OPTIONS,
} from '@/components/FilmCutOptionsControls';
import {
  addStillToFilmCut,
  clampStillHoldSec,
  defaultFilmCut,
  filmShotKind,
  isAssembledFilmEntry,
  isFilmSourceStill,
  moveFilmCutItem,
  normalizeFilmCut,
  resolveFilmPlaylist,
  setFilmCutHoldSec,
  setFilmCutIncluded,
  type CharacterFilmCut,
  type FilmMediaRef,
} from '@/lib/film/character-film';
import { assembleAndStampFilm, downloadFilmBlob } from '@/lib/film/character-film-assemble-lazy';
import { saveCharacterFilmCut } from '@/lib/play/cast';
import { filmResolutionForCutOptions, filmShapeOf } from '@/lib/video/resolution';
import { exportFilmPoster, pickPosterShotUrl } from '@/lib/film/poster';
import { remixDayFilmHref } from '@/lib/play/starter';
import {
  buildGalleryLightboxPlaylist,
  galleryEntryHeroPreviewUrl,
  galleryEntryPrimaryMediaKind,
  galleryEntryPrimaryViewUrl,
  resolveGalleryLightboxOpenIndex,
  type ComfyGalleryEntry,
} from '@/lib/gallery/comfyui-gallery';
import { buildLightboxStateFromPlaylist } from '@/lib/gallery/lightbox-state';
import GalleryEntryPreview from '@/components/ui/GalleryEntryPreview';
import { filmEncodeLabel } from '@/lib/video/encode-label';

const ImageLightbox = dynamic(() => import('@/components/ui/ImageLightbox'), {
  ssr: false,
});

function toMediaRef(entry: ComfyGalleryEntry): FilmMediaRef {
  return {
    id: entry.id,
    status: entry.status,
    derivedKind: entry.derivedKind,
    tool: entry.tool,
    queuedAt: entry.queuedAt,
    completedAt: entry.completedAt,
    adultCheck: entry.adultCheck,
    prompt: entry.prompt,
    mediaKind: galleryEntryPrimaryMediaKind(entry),
    viewUrl: galleryEntryPrimaryViewUrl(entry),
    sourceImageUrl: entry.sourceImageUrl,
    images: entry.images,
  };
}

export default function CharacterFilmStudio({
  characterId,
  characterName,
  lookId,
  filmCut,
  entries,
}: {
  characterId: string;
  characterName: string;
  lookId?: string;
  filmCut?: CharacterFilmCut;
  entries: ComfyGalleryEntry[];
}) {
  const refs = useMemo(() => entries.map(toMediaRef), [entries]);
  const byId = useMemo(() => new Map(refs.map(entry => [entry.id, entry])), [refs]);
  const cut = useMemo(() => normalizeFilmCut(filmCut, refs), [filmCut, refs]);
  const playlist = useMemo(() => resolveFilmPlaylist(cut, refs), [cut, refs]);
  const films = useMemo(
    () => entries.filter(entry => entry.status === 'completed' && isAssembledFilmEntry(entry)),
    [entries]
  );
  const unusedStills = useMemo(
    () =>
      refs.filter(
        entry => isFilmSourceStill(entry) && !cut.items.some(item => item.entryId === entry.id)
      ),
    [cut.items, refs]
  );
  const [stillPick, setStillPick] = useState('');
  const [status, setStatus] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [assembling, setAssembling] = useState(false);
  const [posterBusy, setPosterBusy] = useState(false);
  // Gallery entry of the most recent stamped cut — the poster hangs off it.
  const [lastFilmEntryId, setLastFilmEntryId] = useState<string | undefined>(undefined);
  const [resolution, setResolution] = useState<'720p' | '1080p'>('720p');
  const [filmCutOptions, setFilmCutOptions] =
    useState<FilmCutOptionsValue>(DEFAULT_FILM_CUT_OPTIONS);
  const [lightbox, setLightbox] = useState<ImageLightboxState | null>(null);

  const persistCut = (next: CharacterFilmCut) => {
    saveCharacterFilmCut(characterId, normalizeFilmCut(next, refs));
  };

  const openCutShot = (entryId: string) => {
    const cutEntries = cut.items
      .map(item => entries.find(entry => entry.id === item.entryId))
      .filter((entry): entry is ComfyGalleryEntry =>
        Boolean(entry && galleryEntryHeroPreviewUrl(entry))
      );
    const playlist = buildGalleryLightboxPlaylist(cutEntries);
    const index = resolveGalleryLightboxOpenIndex(cutEntries, entryId);
    const next = buildLightboxStateFromPlaylist(playlist, index);
    if (next) {
      setLightbox(next);
    }
  };

  const latestFilm = films[0];
  const latestFilmUrl = latestFilm ? galleryEntryPrimaryViewUrl(latestFilm) : null;
  const emptyCut = cut.items.length === 0 && playlist.length === 0;
  const cutOptionsSummary = [
    filmShapeOf(filmCutOptions) === 'wide'
      ? resolution
      : `${resolution} ${filmShapeOf(filmCutOptions)}`,
    `stills ${cut.stillHoldSec}s`,
    filmCutOptions.crossfadeSec > 0 ? `crossfade ${filmCutOptions.crossfadeSec}s` : '',
    filmCutOptions.stillMotion !== false ? 'slow zoom' : '',
    filmCutOptions.titles ? 'titles' : '',
    filmCutOptions.audioBedUrl.trim() ? 'audio bed' : '',
  ]
    .filter(Boolean)
    .join(' · ');

  return (
    <ToolSection
      id="character-film-studio"
      title="Film"
      description="Watch the reel in order, cut keepers, then assemble one movie stamped on this character."
      data-testid="character-film-studio"
    >
      <FilmWatchPlayer
        shots={playlist}
        emptyLabel="Queue clips or add stills to the cut, then watch them in order."
        onWatchStart={() => {
          void import('@/lib/app/onboarding-hooks').then(({ markOnboardingWatchFirstFilm }) => {
            markOnboardingWatchFirstFilm();
          });
        }}
      />

      {emptyCut && films.length === 0 ? (
        <div
          className="rounded-[var(--radius-md)] border border-[var(--border-subtle)] bg-[var(--bg-muted)] px-3 py-3"
          data-testid="character-film-studio-empty"
        >
          <p className="type-caption text-[var(--text-muted)]">
            No film cut yet. Queue moments in Short or Story scenes, or open Short / Story and Cut
            film.
          </p>
          <ToolActionRow>
            <ButtonLink
              href={remixDayFilmHref(characterId)}
              size="sm"
              variant="primary"
              data-testid="character-film-empty-remix"
            >
              Same look, new short
            </ButtonLink>
            <ButtonLink
              href={`/day?character=${encodeURIComponent(characterId)}`}
              size="sm"
              variant="secondary"
            >
              Open Short
            </ButtonLink>
            <ButtonLink
              href={`/story?character=${encodeURIComponent(characterId)}`}
              size="sm"
              variant="ghost"
            >
              Open Story
            </ButtonLink>
          </ToolActionRow>
        </div>
      ) : null}

      {films.length > 0 ? (
        <div className="space-y-2">
          <p className="type-caption text-[var(--text-muted)]">
            {films.length} assembled film{films.length === 1 ? '' : 's'} on this character.
          </p>
          <ToolActionRow>
            {latestFilmUrl ? (
              <Button
                size="sm"
                variant="secondary"
                onClick={() => {
                  const url = latestFilmUrl;
                  const name = latestFilm.images[0]?.filename || 'film.webm';
                  void fetch(url)
                    .then(response => {
                      if (!response.ok) {
                        throw new Error('Could not download that film.');
                      }
                      return response.blob();
                    })
                    .then(blob => downloadFilmBlob(blob, name))
                    .catch(err => {
                      setError(
                        err instanceof Error ? err.message : 'Could not download that film.'
                      );
                    });
                }}
              >
                Download film
              </Button>
            ) : null}
            <ButtonLink
              href={`/gallery?character=${encodeURIComponent(characterId)}&derivedKind=film`}
              size="sm"
              variant="ghost"
              data-testid="character-film-gallery-link"
            >
              Open films in Gallery
            </ButtonLink>
            <ButtonLink
              href={remixDayFilmHref(characterId)}
              size="sm"
              variant="secondary"
              data-testid="character-film-cut-another"
            >
              Same look, new short
            </ButtonLink>
            <ButtonLink
              href="/play"
              size="sm"
              variant="ghost"
              data-testid="character-film-new-campaign"
            >
              New film
            </ButtonLink>
          </ToolActionRow>
        </div>
      ) : null}

      {cut.items.length === 0 ? (
        <p className="type-caption text-[var(--text-muted)]">
          No shots in the cut yet. Animate stills in Short or Story, or add a still as a title card.
        </p>
      ) : (
        <ol className="ui-list">
          {cut.items.map((item, index) => {
            const entry = byId.get(item.entryId);
            const gallery = entries.find(candidate => candidate.id === item.entryId);
            const kind = entry ? filmShotKind(entry) : 'still';
            return (
              <li key={item.entryId} className="ui-list-row items-center gap-3">
                {gallery && galleryEntryHeroPreviewUrl(gallery) ? (
                  <Button
                    variant="plain"
                    type="button"
                    className="shrink-0 cursor-zoom-in border-0 bg-transparent p-0"
                    aria-label={`Open shot ${index + 1} in lightbox`}
                    data-testid="character-film-shot-open"
                    onClick={() => openCutShot(item.entryId)}
                  >
                    <GalleryEntryPreview
                      entry={gallery}
                      className="h-12 w-12 rounded-[var(--radius-sm)] object-cover"
                    />
                  </Button>
                ) : (
                  <div className="flex h-12 w-12 shrink-0 items-center justify-center rounded-[var(--radius-sm)] bg-[var(--bg-muted)] type-caption">
                    {index + 1}
                  </div>
                )}
                <div className="ui-list-primary min-w-0">
                  <p className="type-heading truncate">
                    {index + 1}. {kind === 'clip' ? 'Clip' : 'Still'}
                    {item.included ? '' : ' · skipped'}
                  </p>
                  <p className="type-caption truncate text-[var(--text-muted)]">
                    {entry?.prompt?.trim() || item.entryId}
                  </p>
                </div>
                <div className="flex flex-wrap items-center gap-2">
                  {kind === 'still' ? (
                    <input
                      type="number"
                      min={0.5}
                      max={12}
                      step={0.5}
                      value={item.holdSec ?? cut.stillHoldSec}
                      aria-label={`Hold for shot ${index + 1}`}
                      className="ui-input w-16 px-[var(--input-padding-x)] py-[var(--input-padding-y)] type-caption"
                      onChange={event => {
                        persistCut(
                          setFilmCutHoldSec(cut, item.entryId, Number(event.target.value))
                        );
                      }}
                    />
                  ) : null}
                  <Button
                    size="sm"
                    variant="ghost"
                    onClick={() =>
                      persistCut(setFilmCutIncluded(cut, item.entryId, !item.included))
                    }
                  >
                    {item.included ? 'Skip' : 'Keep'}
                  </Button>
                  <CardAction
                    label="Up"
                    disabledReason={index === 0 ? 'Already first.' : null}
                    onClick={() => persistCut(moveFilmCutItem(cut, item.entryId, -1))}
                  >
                    Up
                  </CardAction>
                  <CardAction
                    label="Down"
                    disabledReason={index === cut.items.length - 1 ? 'Already last.' : null}
                    onClick={() => persistCut(moveFilmCutItem(cut, item.entryId, 1))}
                  >
                    Down
                  </CardAction>
                </div>
              </li>
            );
          })}
        </ol>
      )}

      <div className="flex flex-wrap gap-2">
        {unusedStills.length > 0 ? (
          <>
            <select
              className="ui-input min-w-[10rem] flex-1 px-[var(--input-padding-x)] py-[var(--input-padding-y)] type-body"
              value={stillPick}
              aria-label="Still to add as a title card"
              onChange={event => setStillPick(event.target.value)}
            >
              <option value="">Add a still as a hold…</option>
              {unusedStills.map(entry => (
                <option key={entry.id} value={entry.id}>
                  {entry.prompt?.trim().slice(0, 60) || entry.id}
                </option>
              ))}
            </select>
            <StepButton
              size="sm"
              disabledReason={!stillPick ? 'Choose a still to add.' : null}
              onClick={() => {
                const entry = unusedStills.find(candidate => candidate.id === stillPick);
                if (!entry) {
                  return;
                }
                persistCut(addStillToFilmCut(cut, entry));
                setStillPick('');
              }}
            >
              Add still
            </StepButton>
          </>
        ) : null}
        <DangerAction
          // Acts with Undo via loseWithUndo.
          confirm={null}
          onClick={() => {
            const previous = structuredClone(cut);
            const fallback = defaultFilmCut(refs);
            void loseWithUndo({
              act: () => persistCut(fallback),
              undo: () => persistCut(previous),
              ...castUndoLoss({
                text: 'Reset film cut to clips',
                what: 'Reset',
                lost: 'your hand-edited film cut order and added stills',
                kept: 'The clips and stills themselves stay.',
                confirmLabel: 'Reset',
                testId: 'cast-film-cut-reset-question',
              }),
            });
          }}
        >
          Reset to clips
        </DangerAction>
      </div>

      {/* Encode settings are set-once: keep them one click away, with a summary on the fold. */}
      <details
        className="rounded-[var(--radius-md)] border border-[var(--border-subtle)] px-3 py-2"
        data-testid="character-film-cut-options"
      >
        <summary className="type-caption cursor-pointer text-[var(--text-secondary)]">
          Cut options · {cutOptionsSummary}
        </summary>
        <div className="mt-3 space-y-3">
          <div className="space-y-2">
            <FieldLabel>Still hold (seconds)</FieldLabel>
            <input
              type="number"
              min={0.5}
              max={12}
              step={0.5}
              value={cut.stillHoldSec}
              aria-label="Default still hold in seconds"
              className="ui-input w-28 px-[var(--input-padding-x)] py-[var(--input-padding-y)] type-body"
              onChange={event => {
                persistCut({
                  ...cut,
                  stillHoldSec: clampStillHoldSec(event.target.value),
                  updatedAt: Date.now(),
                });
              }}
            />
          </div>
          <ToolActionRow>
            <label className="flex items-center gap-2 type-caption text-[var(--text-muted)]">
              <span>Encode</span>
              <select
                className="rounded-[var(--radius-sm)] border border-[var(--border-subtle)] bg-[var(--bg-base)] px-2 py-1 text-[var(--text-primary)]"
                value={resolution}
                onChange={event => setResolution(event.target.value === '1080p' ? '1080p' : '720p')}
                data-testid="character-film-resolution"
              >
                <option value="720p">720p MP4</option>
                <option value="1080p">1080p MP4</option>
              </select>
            </label>
          </ToolActionRow>
          <div className="mt-2">
            <FilmCutOptionsControls
              value={filmCutOptions}
              onChange={setFilmCutOptions}
              disabled={assembling}
              testIdPrefix="character-film"
            />
          </div>
        </div>
      </details>

      <ToolActionRow>
        <MainButton
          size="sm"
          loading={assembling}
          loadingLabel="Assembling"
          disabledReason={
            playlist.length === 0 ? 'Include at least one shot to assemble the film.' : null
          }
          testId="character-film-assemble"
          onClick={() => {
            setAssembling(true);
            setError(null);
            setStatus('Encoding the cut…');
            void assembleAndStampFilm({
              source: 'cast',
              shots: playlist,
              characterId,
              characterName,
              lookId,
              resolution: filmResolutionForCutOptions({
                vertical: filmCutOptions.vertical,
                shape: filmCutOptions.shape,
                quality: resolution,
              }),
              crossfadeSec: filmCutOptions.crossfadeSec,
              audioBedUrl: filmCutOptions.audioBedUrl.trim() || undefined,
              musicLevel: filmCutOptions.musicLevel,
              voiceLevel: filmCutOptions.voiceLevel,
              stillMotion: filmCutOptions.stillMotion !== false,
              captions: filmCutOptions.titles === true,
              titleCard: filmCutOptions.titles ? { title: characterName } : null,
              length: filmCutOptions.length,
              beatSnap: filmCutOptions.beatSnap,
              onProgress: progress => setStatus(progress.label),
            })
              .then(result => {
                downloadFilmBlob(result.blob, result.filename);
                setLastFilmEntryId(result.entryId);
                setStatus(
                  result.persisted
                    ? `Saved ${result.filename} to this character (${filmEncodeLabel(result.encodePath)}) and started the download.`
                    : `Downloaded ${result.filename} (${filmEncodeLabel(result.encodePath)}). Studio storage could not keep a copy.`
                );
              })
              .catch(err => {
                setStatus(null);
                setError(err instanceof Error ? err.message : 'Could not assemble the film.');
              })
              .finally(() => setAssembling(false));
          }}
        >
          Assemble film
        </MainButton>
        <StepButton
          size="sm"
          loading={posterBusy}
          loadingLabel="Saving"
          disabledReason={
            playlist.length === 0
              ? 'Include at least one shot to save a poster.'
              : assembling
                ? 'Wait for the film to finish assembling.'
                : null
          }
          testId="character-film-poster"
          title="Save a poster frame from the first still in this cut"
          onClick={() => {
            const posterUrl = pickPosterShotUrl(playlist);
            if (!posterUrl) {
              setError('Add a still to the cut before saving a poster.');
              return;
            }
            setPosterBusy(true);
            setError(null);
            setStatus('Rendering poster…');
            void exportFilmPoster({
              imageUrl: posterUrl,
              characterName,
              characterId,
              lookId,
              parentGalleryEntryId: lastFilmEntryId,
              resolution: filmResolutionForCutOptions({
                vertical: filmCutOptions.vertical,
                shape: filmCutOptions.shape,
                quality: resolution,
              }),
              titleCard: filmCutOptions.titles ? { title: characterName } : null,
            })
              .then(poster => {
                downloadFilmBlob(poster.blob, poster.filename);
                setStatus(
                  poster.persisted
                    ? `Saved ${poster.filename} (${poster.width}×${poster.height}) to Gallery and started the download.`
                    : `Downloaded ${poster.filename} (${poster.width}×${poster.height}). Studio storage could not keep a copy.`
                );
              })
              .catch(err => {
                setStatus(null);
                setError(err instanceof Error ? err.message : 'Could not save the poster.');
              })
              .finally(() => setPosterBusy(false));
          }}
        >
          Save poster
        </StepButton>
      </ToolActionRow>
      {status ? (
        <p className="type-caption text-[var(--text-muted)]" data-testid="character-film-status">
          {status}
        </p>
      ) : null}
      {error ? (
        <div data-testid="character-film-error">
          <FieldError>{error}</FieldError>
        </div>
      ) : null}
      <CharacterEpisodeCut
        characterId={characterId}
        characterName={characterName}
        lookId={lookId}
      />
      <ImageLightbox
        state={lightbox}
        onClose={() => setLightbox(null)}
        onIndexChange={index =>
          setLightbox(previous => (previous ? { ...previous, index } : previous))
        }
      />
    </ToolSection>
  );
}

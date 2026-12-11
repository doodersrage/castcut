'use client';

import StillImage from '@/components/ui/StillImage';
import { useRouter, useSearchParams } from 'next/navigation';
import { useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { Button, ButtonLink } from '@/components/ui/Button';
import { galleryCardCaption } from '@/lib/gallery/card-caption';
import GalleryEmptyPanel from '@/components/gallery/GalleryEmptyPanel';
import GalleryUploadButton from '@/components/gallery/GalleryUploadButton';
import MotionMedia from '@/components/ui/MotionMedia';
import Dialog from '@/components/ui/Dialog';
import GalleryClipCompare, { galleryCompareClipUrl } from '@/components/gallery/GalleryClipCompare';
import { useComfyUiGallery } from '@/hooks/useComfyUiGallery';
import { recordCatalogBiasFromPrompt } from '@/lib/search/catalog-rating-bias';
import { galleryRatingTeaches } from '@/lib/gallery/take-marks';
import { loadComfyUiSettings } from '@/lib/comfyui/settings';
import {
  getCharacter,
  getCharactersSnapshot,
  getServerCharactersSnapshot,
  subscribeCharacters,
} from '@/lib/character/os';
import {
  filterComfyGalleryEntries,
  galleryEntryPrimaryThumbUrl,
  galleryEntryPrimaryViewUrl,
  type ComfyGalleryEntry,
} from '@/lib/gallery/comfyui-gallery';
import { buildGalleryHandoff, saveGalleryHandoff } from '@/lib/gallery/handoff';
import {
  newCharacterPlateId,
  roleplayPatchFromPlate,
  toMobileStudioHref,
  upsertCharacterPlate,
  withCharacterQuery,
} from '@/lib/app/mobile-studio';
import { remixDayFilmHref } from '@/lib/play/starter';
import {
  DEFAULT_MOBILE_STUDIO_TOOL_CACHE,
  loadToolSettings,
  saveToolSettings,
} from '@/lib/settings/cache';
import { DEFAULT_ROLEPLAY_TOOL_CACHE } from '@/lib/play/settings';
import { ToolPageSkeleton } from '@/components/ui/ViewState';
import GalleryWhereUsed from '@/components/gallery/GalleryWhereUsed';
import { confirmGalleryRemove } from '@/components/gallery/galleryRemoveCheck';
import { useGalleryUsageState } from '@/hooks/gallery/useGalleryUsage';
import {
  GALLERY_USAGE_UNTRACED_NOTE,
  galleryNotUsedEntries,
  galleryUnusedFilterNote,
  galleryUsageListsUnused,
} from '@/lib/gallery/usage-client';

const RATINGS = [1, 2, 3, 4, 5] as const;

export default function MobileGalleryTool() {
  const router = useRouter();
  const searchParams = useSearchParams();
  const characterId = searchParams.get('character')?.trim() || '';
  /** One look of that Cast (`look=`), as on the desk Gallery. */
  const lookId = (characterId && searchParams.get('look')?.trim()) || '';
  const derivedKind = searchParams.get('derivedKind')?.trim() || '';
  const filmMode = derivedKind === 'film';
  const characters = useSyncExternalStore(
    subscribeCharacters,
    getCharactersSnapshot,
    getServerCharactersSnapshot
  );
  const watchCharacter =
    (characterId ? characters.find(entry => entry.id === characterId) : null) ??
    (characterId ? getCharacter(characterId) : null) ??
    null;

  const {
    storeReady,
    entries: allEntries,
    setReviewRating,
    setFilter,
    removeEntry,
  } = useComfyUiGallery({
    status: 'completed',
    ...(filmMode ? { derivedKind: 'film' as const } : {}),
    ...(characterId ? { characterId } : {}),
    ...(lookId ? { lookId } : {}),
  });
  const [selectedId, setSelectedId] = useState<string | null>(null);
  // "Not used anywhere" (Gallery item 3): the server's answer; nothing is unused until it's in.
  const [unusedOnly, setUnusedOnly] = useState(false);
  const usageState = useGalleryUsageState(unusedOnly);
  // The panel for the tapped still sits under the whole grid — bring it into view, or a tap
  // looked like it did nothing.
  const selectedPanelRef = useRef<HTMLDivElement | null>(null);
  useEffect(() => {
    if (selectedId) {
      selectedPanelRef.current?.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
    }
  }, [selectedId]);

  useEffect(() => {
    setFilter(previous => ({
      ...previous,
      status: 'completed',
      derivedKind: filmMode ? 'film' : undefined,
      characterId: characterId || undefined,
      lookId: lookId || undefined,
    }));
  }, [characterId, lookId, filmMode, setFilter]);

  const matching = useMemo(() => {
    const filtered = filterComfyGalleryEntries(allEntries, {
      status: 'completed',
      ...(filmMode ? { derivedKind: 'film' as const } : {}),
      ...(characterId ? { characterId } : {}),
      ...(lookId ? { lookId } : {}),
    }).filter(entry => galleryEntryPrimaryThumbUrl(entry) || galleryEntryPrimaryViewUrl(entry));
    return filtered;
  }, [allEntries, characterId, lookId, filmMode]);
  const entries = useMemo(() => {
    const shown = unusedOnly && !filmMode ? galleryNotUsedEntries(matching, usageState) : matching;
    return shown.slice(0, filmMode ? 24 : 48);
  }, [matching, unusedOnly, usageState, filmMode]);

  // Compare clips in sync (Gallery item 6): pick 2–4 clips, then play them together.
  const [comparePicking, setComparePicking] = useState(false);
  const [comparePicks, setComparePicks] = useState<string[]>([]);
  const [compareOpen, setCompareOpen] = useState(false);
  const clipIds = useMemo(
    () => new Set(entries.filter(entry => galleryCompareClipUrl(entry)).map(entry => entry.id)),
    [entries]
  );
  const compareEntries = useMemo(
    () =>
      comparePicks
        .map(id => entries.find(entry => entry.id === id))
        .filter((entry): entry is ComfyGalleryEntry => Boolean(entry)),
    [comparePicks, entries]
  );
  const toggleComparePick = (id: string) =>
    setComparePicks(picks =>
      picks.includes(id)
        ? picks.filter(pick => pick !== id)
        : picks.length >= 4
          ? picks
          : [...picks, id]
    );
  const stopComparePicking = () => {
    setComparePicking(false);
    setComparePicks([]);
  };

  const selected = entries.find(entry => entry.id === selectedId) ?? entries[0] ?? null;
  const selectedUrl = selected
    ? galleryEntryPrimaryViewUrl(selected) || galleryEntryPrimaryThumbUrl(selected)
    : null;

  useEffect(() => {
    if (!filmMode || entries.length === 0 || !selectedUrl) {
      return;
    }
    // Honest Watch step — only when a film is actually on screen autoplaying.
    void import('@/lib/app/onboarding-hooks').then(({ markOnboardingWatchFirstFilm }) => {
      markOnboardingWatchFirstFilm();
    });
  }, [entries.length, filmMode, selectedUrl]);

  const openInPlay = (entry: ComfyGalleryEntry) => {
    const url = galleryEntryPrimaryViewUrl(entry) || galleryEntryPrimaryThumbUrl(entry);
    if (!url) {
      return;
    }
    const plate = {
      id: newCharacterPlateId(),
      name: (entry.tool || 'Gallery still').replace(/-/g, ' '),
      createdAt: Date.now(),
      originalUrl: url,
      isolatedUrl: url,
      isolated: false,
    };
    const mobile = loadToolSettings('mobileStudio', DEFAULT_MOBILE_STUDIO_TOOL_CACHE);
    saveToolSettings('mobileStudio', {
      ...mobile,
      plates: upsertCharacterPlate(mobile.plates, plate),
      activePlateId: plate.id,
    });
    const roleplay = loadToolSettings('roleplay', DEFAULT_ROLEPLAY_TOOL_CACHE);
    saveToolSettings('roleplay', { ...roleplay, ...roleplayPatchFromPlate(plate) });
    router.push('/m/story');
  };

  const openInCompose = (entry: ComfyGalleryEntry) => {
    saveGalleryHandoff(buildGalleryHandoff(entry, 'compose'));
    router.push('/compose?from=gallery');
  };

  if (!storeReady) {
    return <ToolPageSkeleton label="Loading gallery" />;
  }

  return (
    <div className="space-y-4" data-testid={filmMode ? 'mobile-gallery-films' : 'mobile-gallery'}>
      <div className="space-y-1">
        <h1 className="type-display text-2xl tracking-tight">{filmMode ? 'Watch' : 'Gallery'}</h1>
        <p className="text-sm text-[var(--text-secondary)]">
          {filmMode
            ? watchCharacter
              ? `${watchCharacter.name} — play Short films, then jump back into the reel.`
              : 'Your shorts, cut.'
            : 'Everything you’ve made. Tap a picture to rate it.'}
        </p>
        {!filmMode ? (
          <GalleryUploadButton className="ui-btn-secondary mt-2 px-3 py-2 text-xs" />
        ) : null}
        {!filmMode && !(usageState.status === 'unavailable' && usageState.absent) ? (
          <div className="mt-2 space-y-1">
            <Button
              size="sm"
              variant={unusedOnly ? 'primary' : 'secondary'}
              aria-pressed={unusedOnly}
              onClick={() => setUnusedOnly(on => !on)}
              data-testid="mobile-gallery-filter-unused"
            >
              Not used anywhere
            </Button>
            {unusedOnly ? (
              <p
                className="type-caption text-[var(--text-muted)]"
                role="status"
                data-testid="mobile-gallery-unused-note"
              >
                {galleryUnusedFilterNote(usageState)} {GALLERY_USAGE_UNTRACED_NOTE}
              </p>
            ) : null}
          </div>
        ) : null}
        {filmMode ? (
          <div className="mt-2 space-y-2" data-testid="mobile-watch-cast-strip">
            {watchCharacter ? (
              <p
                className="type-caption text-[var(--text-muted)]"
                data-testid="mobile-watch-cast-name"
              >
                Cast · {watchCharacter.name}
              </p>
            ) : null}
            <div className="flex flex-wrap gap-2">
              {characterId ? (
                <ButtonLink
                  href={toMobileStudioHref(remixDayFilmHref(characterId))}
                  size="sm"
                  variant="secondary"
                  data-testid="mobile-gallery-remix-day"
                >
                  Same look, new short
                </ButtonLink>
              ) : (
                <ButtonLink
                  href={withCharacterQuery('/m/day', characterId)}
                  size="sm"
                  variant="secondary"
                >
                  Open Short
                </ButtonLink>
              )}
              {characterId ? (
                <>
                  <ButtonLink
                    href={withCharacterQuery('/m/story', characterId)}
                    size="sm"
                    variant="secondary"
                    data-testid="mobile-watch-open-story"
                  >
                    Open Story
                  </ButtonLink>
                  <ButtonLink
                    href={withCharacterQuery('/m/fitting', characterId)}
                    size="sm"
                    variant="ghost"
                    data-testid="mobile-watch-open-outfit"
                  >
                    Outfit
                  </ButtonLink>
                </>
              ) : null}
              <ButtonLink href="/m/gallery" size="sm" variant="ghost">
                All stills
              </ButtonLink>
            </div>
          </div>
        ) : null}
      </div>

      {entries.length === 0 ? (
        filmMode ? (
          <GalleryEmptyPanel
            filtered
            derivedKind="film"
            characterId={characterId || null}
            onClearFilters={() => router.push('/m/gallery')}
          />
        ) : unusedOnly && matching.length > 0 ? (
          <p
            className="text-sm text-[var(--text-secondary)]"
            data-testid="mobile-gallery-unused-empty"
          >
            {galleryUsageListsUnused(usageState)
              ? 'Every file here is used somewhere, or is a finished film.'
              : 'No files to show until the check answers.'}
          </p>
        ) : (
          <GalleryEmptyPanel
            filtered={false}
            onClearFilters={() => undefined}
            onUpload={() => undefined}
          />
        )
      ) : (
        <>
          {filmMode && selectedUrl ? (
            <div
              className="overflow-hidden rounded-2xl border border-[var(--border-subtle)] bg-black"
              data-testid="mobile-gallery-film-player"
            >
              <MotionMedia
                src={selectedUrl}
                className="mx-auto max-h-80 w-full object-contain"
                controls
                autoPlay
              />
            </div>
          ) : null}
          {!filmMode && clipIds.size >= 2 ? (
            <div
              className="sticky top-0 z-10 flex flex-wrap items-center gap-2 rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-base)] p-2"
              data-testid="mobile-gallery-compare-bar"
            >
              {comparePicking ? (
                <>
                  <span className="text-sm text-[var(--text-secondary)]">
                    {comparePicks.length < 2
                      ? `Tap ${2 - comparePicks.length} more clip${comparePicks.length === 1 ? '' : 's'}`
                      : `${comparePicks.length} clips picked`}
                  </span>
                  <Button
                    size="sm"
                    variant="primary"
                    disabled={comparePicks.length < 2}
                    data-testid="mobile-gallery-compare-open"
                    onClick={() => setCompareOpen(true)}
                  >
                    Compare {comparePicks.length >= 2 ? comparePicks.length : ''}
                  </Button>
                  <Button size="sm" variant="ghost" onClick={stopComparePicking}>
                    Cancel
                  </Button>
                </>
              ) : (
                <Button
                  size="sm"
                  variant="secondary"
                  data-testid="mobile-gallery-compare-start"
                  onClick={() => setComparePicking(true)}
                >
                  Compare clips
                </Button>
              )}
            </div>
          ) : null}
          <div className="grid grid-cols-2 gap-2">
            {entries.map(entry => {
              const thumb = galleryEntryPrimaryThumbUrl(entry) || galleryEntryPrimaryViewUrl(entry);
              const isClip = clipIds.has(entry.id);
              const picked = comparePicks.indexOf(entry.id);
              const active = comparePicking
                ? picked >= 0
                : (selected?.id ?? selectedId) === entry.id;
              return (
                <button
                  key={entry.id}
                  type="button"
                  aria-label={galleryCardCaption(entry.prompt) || 'Gallery still'}
                  aria-pressed={active}
                  disabled={comparePicking && !isClip}
                  data-gallery-entry={entry.id}
                  onClick={() =>
                    comparePicking ? toggleComparePick(entry.id) : setSelectedId(entry.id)
                  }
                  className={[
                    'relative overflow-hidden rounded-2xl border text-left disabled:opacity-40',
                    active
                      ? 'border-[var(--accent-border)] ring-2 ring-[var(--accent-ring)]'
                      : 'border-[var(--border-subtle)]',
                  ].join(' ')}
                >
                  {thumb ? (
                    <StillImage
                      src={thumb}
                      compact
                      className={
                        filmMode
                          ? 'aspect-video w-full object-cover'
                          : 'aspect-square w-full object-cover'
                      }
                    />
                  ) : null}
                  {comparePicking && picked >= 0 ? (
                    <span
                      className="ui-badge absolute left-1 top-1"
                      data-tone="accent"
                      data-size="xs"
                      data-on-media="true"
                    >
                      #{picked + 1}
                    </span>
                  ) : null}
                  {entry.reviewRating ? (
                    <p className="px-2 py-1 text-xs text-[var(--text-muted)]">
                      {entry.reviewRating}★
                    </p>
                  ) : null}
                </button>
              );
            })}
          </div>
        </>
      )}

      <Dialog
        open={compareOpen && compareEntries.length >= 2}
        onClose={() => setCompareOpen(false)}
        title="Compare clips"
        size="full"
        align="top"
        testId="mobile-gallery-compare"
        bodyClassName="min-h-0 flex-1 overflow-y-auto overscroll-contain py-2"
      >
        <GalleryClipCompare entries={compareEntries} layout="phone" />
      </Dialog>

      {selected && !filmMode && !comparePicking ? (
        <div
          ref={selectedPanelRef}
          className="space-y-3 rounded-2xl border border-[var(--border-subtle)] p-3"
        >
          <p className="type-caption text-[var(--text-muted)]">Selected</p>
          <div className="flex flex-wrap gap-1">
            {RATINGS.map(rating => (
              <Button
                key={rating}
                size="sm"
                variant={selected.reviewRating === rating ? 'primary' : 'secondary'}
                onClick={() => {
                  setReviewRating(selected.id, rating);
                  if (galleryRatingTeaches(selected, loadComfyUiSettings())) {
                    recordCatalogBiasFromPrompt(selected.prompt || '', rating);
                  }
                }}
              >
                {rating}★
              </Button>
            ))}
          </div>
          <div className="grid grid-cols-2 gap-2">
            <Button variant="secondary" onClick={() => openInPlay(selected)}>
              Open in Story
            </Button>
            <Button variant="secondary" onClick={() => openInCompose(selected)}>
              Open in Compose
            </Button>
          </div>
          <GalleryWhereUsed entry={selected} />
          <Button
            variant="ghost"
            className="text-[var(--tint-danger-text)]"
            data-testid="mobile-gallery-remove"
            onClick={() => {
              const entry = selected;
              // A used file is named with every place it's used in, then Remove anyway or Cancel.
              void confirmGalleryRemove([entry], {
                title: 'Remove this from the Gallery?',
                confirmLabel: 'Remove',
              }).then(ok => {
                if (!ok) return;
                removeEntry(entry.id);
                setSelectedId(null);
              });
            }}
          >
            Remove from Gallery
          </Button>
        </div>
      ) : null}
    </div>
  );
}

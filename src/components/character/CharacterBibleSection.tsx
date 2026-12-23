'use client';

import { UI_LABELS } from '@/lib/app/ui-labels';
import CastMoodBoard from '@/components/character/CastMoodBoard';
import CastCharacterSection from '@/components/character/CastCharacterSection';
import { FILM_STYLES, normalizeFilmStyle } from '@/lib/character/film-style';
import dynamic from 'next/dynamic';
import { castBibleWriterAppearance, clearCharacterBio } from '@/lib/play/cast';
import { useState } from 'react';
import RoleplayBibleEditor from '@/components/RoleplayBibleEditor';
import { Button } from '@/components/ui/Button';
import { DangerAction } from '@/components/ui/clickables';
import { loseWithUndo } from '@/components/ui/confirm-loss';
import { castBibleClearLoss } from '@/lib/character/cast-loss';
import type { ImageLightboxState } from '@/components/ui/ImageLightbox';
import { ToolSection, accentFocusClass } from '@/components/ui/ToolPageShell';
import { isRolledAppearanceDescriptor } from '@/lib/character/appearance';
import { resolveLocalImageFile, scanStillWithVision } from '@/lib/vision/still-scan-client';
import {
  activeLook,
  getCharacter,
  upsertCharacter,
  type CharacterRecord,
} from '@/lib/character/os';
import { castNameKeptNote, saveCharacterBio } from '@/lib/play/cast';
import { personalityLoss } from '@/lib/cast/character-profile';
import { confirmAction } from '@/components/ui/ConfirmDialog';
import { dayPartnerNoun } from '@/lib/day/partner';
import { FieldLabel, SelectInput, TextInput } from '@/components/ui/Field';
import { buildRoleplayRequestBody, type RoleplayApiPayload } from '@/lib/story/roleplay-play-core';
import {
  clearRoleplayLibraryBioFromCharacter,
  clearStorySessionBioForCast,
  restoreStoryBioForCast,
  snapshotStoryBioForCast,
  syncRoleplayLibraryBioFromCharacter,
} from '@/lib/story/roleplay-library';
import {
  formatRoleplayBio,
  isRoleplayAdultContent,
  normalizeRoleplayContent,
  ROLEPLAY_CONTENT,
  normalizeRoleplayTone,
  type RoleplayBio,
} from '@/lib/story/roleplay';
import { loadSettingsCache } from '@/lib/settings/cache';

const ACCENT = 'sky' as const;

const ImageLightbox = dynamic(() => import('@/components/ui/ImageLightbox'), { ssr: false });

const CastBibleGenderSwapButton = dynamic(
  () => import('@/components/character/CastBibleGenderSwapButton'),
  { ssr: false }
);
const CastBiblePictureButton = dynamic(
  () => import('@/components/character/CastBiblePictureButton'),
  { ssr: false, loading: () => null }
);

type CharacterBibleSectionProps = {
  character: CharacterRecord;
  onUpdated?: (character: CharacterRecord) => void;
};

/** The Cast's own picture: its face lock, else its reference photo. */
function castReferenceImage(character: CharacterRecord): { filename: string; imageUrl: string } {
  const look = activeLook(character);
  return {
    filename:
      look.ipAdapter?.imageFilename?.trim() ||
      character.ipAdapter?.imageFilename?.trim() ||
      look.reference?.isolatedFilename?.trim() ||
      look.reference?.originalFilename?.trim() ||
      character.reference?.isolatedFilename?.trim() ||
      character.reference?.originalFilename?.trim() ||
      '',
    imageUrl:
      look.ipAdapter?.imageUrl?.trim() ||
      character.ipAdapter?.imageUrl?.trim() ||
      look.reference?.isolatedUrl?.trim() ||
      look.reference?.originalUrl?.trim() ||
      character.reference?.isolatedUrl?.trim() ||
      character.reference?.originalUrl?.trim() ||
      '',
  };
}

/**
 * Character bible on Cast — rewrite, edit, and clear live here.
 * Story continues this bio when you open Continue in Story.
 */
export default function CharacterBibleSection({
  character,
  onUpdated,
}: CharacterBibleSectionProps) {
  const [editorOpen, setEditorOpen] = useState(!character.bio);
  const [status, setStatus] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [rewriting, setRewriting] = useState(false);
  const [describing, setDescribing] = useState(false);
  const [pictureError, setPictureError] = useState<string | null>(null);
  const [lightbox, setLightbox] = useState<ImageLightboxState | null>(null);
  /** Optimistic preview so a successful save is visible even if the parent re-renders late. */
  const [savedBio, setSavedBio] = useState<RoleplayBio | undefined>(character.bio);
  const [syncedKey, setSyncedKey] = useState(`${character.id}:${character.updatedAt}`);
  const nextKey = `${character.id}:${character.updatedAt}`;
  if (nextKey !== syncedKey) {
    setSyncedKey(nextKey);
    setSavedBio(character.bio);
  }
  const bio = savedBio ?? character.bio;

  /**
   * `replace`: the personality is the user's own edit, or they said yes to replacing theirs.
   * Otherwise a personality the Cast has is kept (owner, Cast Q1).
   */
  const persistBio = (nextBio: RoleplayBio, personality: 'replace' | 'keep' = 'keep') => {
    setError(null);
    const saved = saveCharacterBio(character.id, nextBio, { personality });
    if (!saved?.bio) {
      setError('Could not save the bible on Cast — try again.');
      return;
    }
    syncRoleplayLibraryBioFromCharacter(saved);
    setSavedBio(saved.bio);
    onUpdated?.(saved);
    setEditorOpen(false);
    setStatus(
      `${UI_LABELS.castBibleTab} saved on Cast — Story will continue from this.${castNameKeptNote(character.id)}`
    );
  };

  const castPicture = castReferenceImage(character);
  const photoUrl = castPicture.imageUrl;
  const hasPicture = Boolean(castPicture.filename || castPicture.imageUrl);
  const biblePictureUrl = character.biblePicture?.imageUrl;
  const swappedUrl = character.biblePicture?.swapped?.imageUrl;
  // Gender swap needs to know who the picture shows (Appearance / hints say woman or man).
  const leadNoun = dayPartnerNoun({
    descriptor: activeLook(character).descriptor?.trim() || character.descriptor,
    hints: character.hints,
    traits: character.traits,
  });
  // A bible look still holding the rolled description a photo Cast was given before 2.3.
  const lookIsMadeUp = Boolean(photoUrl && isRolledAppearanceDescriptor(bio?.look));

  const describeFromPhoto = async () => {
    if (!bio || !photoUrl) return;
    setError(null);
    setStatus(null);
    setDescribing(true);
    try {
      const image = await resolveLocalImageFile(null, photoUrl, `${character.id}-face.png`);
      const look = await scanStillWithVision({
        image,
        purpose: 'cast-face',
        shared: loadSettingsCache().shared,
      });
      persistBio({ ...bio, look: look.replace(/\.\s*$/, '') });
      setStatus(
        `Look described from the photo — Story uses it from now on.${castNameKeptNote(character.id)}`
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not read the photo.');
    } finally {
      setDescribing(false);
    }
  };

  const clearBible = async () => {
    const previousBio = bio ? structuredClone(bio) : undefined;
    if (!previousBio) return;
    // A personality is never lost without asking (Cast Q1): the question quotes it first, and
    // Undo still puts the whole bible back.
    const lost = personalityLoss(getCharacter(character.id)?.bio?.personality, '');
    if (
      lost &&
      !(await confirmAction({
        title: 'Clear the bible?',
        body: (
          <div className="space-y-2">
            <p>This also deletes the personality:</p>
            <p className="italic" data-testid="cast-bible-clear-personality">
              “{lost}”
            </p>
          </div>
        ),
        confirmLabel: 'Clear bible',
        tone: 'danger',
        testId: 'cast-bible-clear-confirm',
      }))
    ) {
      return;
    }
    const storySnapshot = snapshotStoryBioForCast(character.id);
    const castId = character.id;
    const reel = storySnapshot.activeCache;
    let cleared = false;
    void loseWithUndo({
      act: () => {
        setError(null);
        setStatus(null);
        cleared = false;
        const record = clearCharacterBio(castId, { personalityLost: Boolean(lost) });
        if (!record) {
          setError('Could not clear the bible — try again.');
          return;
        }
        cleared = true;
        clearRoleplayLibraryBioFromCharacter(record);
        clearStorySessionBioForCast(record.id);
        setSavedBio(undefined);
        setEditorOpen(true);
        onUpdated?.(record);
        setStatus(`${UI_LABELS.castBibleTab} cleared on Cast.`);
      },
      // Nothing was cleared (the error shows): no Undo notice.
      succeeded: () => cleared,
      undo: () => {
        // Putting back what was there, the personality included: the user's own.
        const saved = saveCharacterBio(castId, previousBio, { personality: 'replace' });
        restoreStoryBioForCast(storySnapshot);
        if (saved?.bio) {
          setSavedBio(saved.bio);
          onUpdated?.(saved);
        }
        setStatus(`${UI_LABELS.castBibleTab} put back.`);
      },
      ...castBibleClearLoss({
        name: character.name,
        bibleLabel: UI_LABELS.castBibleTab,
        storyReel: reel
          ? { story: reel.story?.length ?? 0, rejected: reel.rejectedScenes?.length ?? 0 }
          : null,
      }),
    });
  };

  const rewriteBible = async () => {
    setError(null);
    setStatus(null);
    setRewriting(true);
    try {
      const shared = loadSettingsCache().shared;
      const look = activeLook(character);
      const { filename, imageUrl } = castReferenceImage(character);
      const hasReferenceImage = Boolean(filename || imageUrl);
      const response = await fetch('/api/roleplay', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(
          buildRoleplayRequestBody({
            action: 'bio',
            shared,
            // No Part: an original character built from the name and notes. 'custom' with no
            // text meant "an unexpected character with a secret inner life", which the writer
            // dressed in corsets and thigh-high boots even at PG-13.
            personaId: character.personaId?.trim() || '',
            customPersona: character.customPersona,
            characterName: character.characterName || character.name,
            // Appearance (the traits) is who this person is: the bible's look agrees with it.
            extraHints: [castBibleWriterAppearance(character), character.notes?.trim()]
              .filter(Boolean)
              .join('\n'),
            setting: character.setting,
            tone: normalizeRoleplayTone(character.tone),
            content: normalizeRoleplayContent(character.content),
            allowGore: false,
            hasReferenceImage,
            isolatedSubject: Boolean(look.reference?.isolated || character.reference?.isolated),
            bio: character.bio,
            lead: character,
          })
        ),
      });
      const data = (await response.json()) as RoleplayApiPayload;
      if (!response.ok || !data.bio) {
        throw new Error(data.error ?? 'Could not rewrite the bible.');
      }
      // The built-in bible is the same text every time: never saved over the Cast's as a rewrite.
      if (data.provider === 'template') {
        throw new Error(
          'The writer (LLM) gave no bible — it is off, busy, or its answer was incomplete. The bible was not changed; try Rewrite again.'
        );
      }
      const lost = personalityLoss(
        getCharacter(character.id)?.bio?.personality,
        data.bio.personality
      );
      const replace =
        !lost ||
        (await confirmAction({
          title: 'Replace the personality?',
          body: (
            <div className="space-y-2">
              <p>The rewrite has a new personality. Yours:</p>
              <p className="italic" data-testid="cast-bible-rewrite-personality">
                “{lost}”
              </p>
              <p>Keep yours to take only the rest of the rewrite.</p>
            </div>
          ),
          confirmLabel: 'Replace',
          cancelLabel: 'Keep mine',
          tone: 'danger',
          testId: 'cast-bible-rewrite-confirm',
        }));
      persistBio(data.bio, replace ? 'replace' : 'keep');
      setStatus(
        `${UI_LABELS.castBibleTab} rewritten on Cast — Story will continue from this.${castNameKeptNote(character.id)}`
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not rewrite the bible.');
    } finally {
      setRewriting(false);
    }
  };

  return (
    <ToolSection
      title={bio ? `${bio.name} · character bible` : 'Character bible'}
      description="Name, look, and personality for Story. Rewrite, edit, or clear here on Cast — Story continues whatever you save."
      data-testid="cast-bible-section"
    >
      {/* The rating the bible is written at — the Cast's Story rating. Set by a Story and never
          shown here, an Explicit Story left every rewrite adult with no way to see why. */}
      <div className="mb-3 flex flex-wrap items-end gap-3" data-testid="cast-bible-rating">
        <label className="block space-y-1.5">
          <FieldLabel htmlFor="cast-bible-rating-select">Story rating</FieldLabel>
          <SelectInput
            id="cast-bible-rating-select"
            data-testid="cast-bible-rating-select"
            value={normalizeRoleplayContent(character.content)}
            onChange={event => {
              const fresh = getCharacter(character.id);
              if (!fresh) return;
              upsertCharacter({ ...fresh, content: normalizeRoleplayContent(event.target.value) });
              const saved = getCharacter(character.id);
              if (saved) onUpdated?.(saved);
            }}
          >
            {ROLEPLAY_CONTENT.map(option => (
              <option key={option.id} value={option.id}>
                {option.label} — {option.hint}
              </option>
            ))}
          </SelectInput>
        </label>
        <p className="type-caption max-w-md text-[var(--text-muted)]">
          {isRoleplayAdultContent(normalizeRoleplayContent(character.content))
            ? 'Adult: the bible and Story are written uncensored at this rating.'
            : 'The bible and this character’s Story are written at this rating.'}
        </p>
        <CastFilmStyleControl character={character} onUpdated={onUpdated} />
      </div>
      <div className="mb-3">
        <CastMoodBoard character={character} onUpdated={onUpdated} />
      </div>
      {bio && !editorOpen ? (
        <>
          <p
            className="text-sm whitespace-pre-wrap text-[var(--text-secondary)]"
            data-testid="cast-bible-preview"
          >
            {formatRoleplayBio(bio)}
          </p>
          {lookIsMadeUp ? (
            <p
              className="mt-2 text-sm text-[var(--tint-warning-text)]"
              data-testid="cast-bible-look-made-up"
            >
              Story&apos;s look still holds the description made up when the Cast was created.{' '}
              <em>Describe from photo</em> replaces it with what the picture shows (the body in
              every picture comes from Appearance above).
            </p>
          ) : null}
          {/* Who they are, in this card under the bible text (owner: layout A, 2026-12-15). */}
          <CastCharacterSection
            key={`who-${character.id}`}
            character={character}
            onUpdated={onUpdated}
          />
          <div
            className="mt-4 flex flex-wrap gap-2 border-t border-[var(--border-subtle)] pt-4"
            data-testid="cast-bible-actions"
          >
            <Button
              type="button"
              variant="primary"
              size="sm"
              loading={rewriting}
              loadingLabel="Rewriting bible"
              data-testid="cast-bible-rewrite"
              onClick={() => void rewriteBible()}
            >
              Rewrite bible
            </Button>
            {photoUrl ? (
              <Button
                type="button"
                variant={lookIsMadeUp ? 'primary' : 'secondary'}
                size="sm"
                disabled={rewriting}
                loading={describing}
                loadingLabel="Reading the photo"
                data-testid="cast-bible-describe-photo"
                onClick={() => void describeFromPhoto()}
              >
                Describe from photo
              </Button>
            ) : null}
            <Button
              type="button"
              variant="secondary"
              size="sm"
              disabled={rewriting}
              data-testid="cast-bible-edit"
              onClick={() => {
                setStatus(null);
                setError(null);
                setEditorOpen(true);
              }}
            >
              Edit bible
            </Button>
            <DangerAction
              // Asks first when a personality would go, then acts with Undo (clearBible).
              confirm={null}
              busy={rewriting}
              testId="cast-bible-clear"
              onClick={() => void clearBible()}
            >
              Clear bible
            </DangerAction>
          </div>
          <div className="mt-4" data-testid="character-bible-picture-block">
            {hasPicture ? (
              <div className="flex flex-wrap items-center gap-2">
                <CastBiblePictureButton
                  character={character}
                  bio={bio}
                  pictureUrl={castPicture}
                  onPictured={next => {
                    onUpdated?.(next);
                    setStatus('Pictured — the still is in the gallery too.');
                  }}
                  onError={setPictureError}
                />
                {biblePictureUrl && leadNoun !== 'person' ? (
                  <CastBibleGenderSwapButton
                    character={character}
                    pictureUrl={biblePictureUrl}
                    from={leadNoun}
                    onSwapped={next => {
                      onUpdated?.(next);
                      setStatus('Swapped — the picture is in the gallery too.');
                    }}
                    onError={setPictureError}
                  />
                ) : null}
              </div>
            ) : (
              <p
                className="type-caption text-[var(--text-muted)]"
                data-testid="character-bible-picture-hint"
              >
                Add a plate on Overview first to picture this bible — the picture keeps the face
                from it.
              </p>
            )}
            {pictureError ? (
              <p
                className="type-caption mt-2 text-[var(--tint-danger-text)]"
                data-testid="character-bible-picture-error"
              >
                {pictureError}
              </p>
            ) : null}
            {biblePictureUrl ? (
              <div className="mt-3 flex flex-wrap items-start gap-3">
                <Button
                  variant="plain"
                  type="button"
                  className="block max-w-full cursor-zoom-in rounded-[var(--radius-md)] border-0 bg-transparent p-0 transition hover:brightness-105 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent-ring)]"
                  aria-label="Open the bible picture full size"
                  title="View larger"
                  data-testid="character-bible-picture-open"
                  onClick={() =>
                    setLightbox({
                      images: [biblePictureUrl],
                      index: 0,
                      title: `${bio.name} · bible picture`,
                    })
                  }
                >
                  {/* eslint-disable-next-line @next/next/no-img-element -- ComfyUI / gallery media URL */}
                  <img
                    src={biblePictureUrl}
                    alt={`${bio.name} as the bible describes them`}
                    className="max-h-[28rem] max-w-full rounded-[var(--radius-md)] border border-[var(--border-subtle)] object-contain"
                    data-testid="character-bible-picture-image"
                  />
                </Button>
                {swappedUrl ? (
                  <Button
                    variant="plain"
                    type="button"
                    className="block max-w-full cursor-zoom-in rounded-[var(--radius-md)] border-0 bg-transparent p-0 transition hover:brightness-105 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent-ring)]"
                    aria-label="Open the gender-swapped picture full size"
                    title="View larger"
                    data-testid="character-bible-swap-open"
                    onClick={() =>
                      setLightbox({
                        images: [biblePictureUrl, swappedUrl],
                        index: 1,
                        title: `${bio.name} · bible picture and gender swap`,
                      })
                    }
                  >
                    {/* eslint-disable-next-line @next/next/no-img-element -- ComfyUI / gallery media URL */}
                    <img
                      src={swappedUrl}
                      alt={`${bio.name} as a ${character.biblePicture?.swapped?.as ?? 'swap'}`}
                      className="max-h-[28rem] max-w-full rounded-[var(--radius-md)] border border-[var(--border-subtle)] object-contain"
                      data-testid="character-bible-swap-image"
                    />
                  </Button>
                ) : null}
              </div>
            ) : null}
          </div>
        </>
      ) : (
        <>
          <div className="mb-3 flex flex-wrap gap-2">
            <Button
              type="button"
              variant="primary"
              size="sm"
              loading={rewriting}
              loadingLabel="Rewriting bible"
              data-testid="cast-bible-rewrite"
              onClick={() => void rewriteBible()}
            >
              {bio ? 'Rewrite bible' : 'Write bible'}
            </Button>
            {bio ? (
              <DangerAction
                // Asks first when a personality would go, then acts with Undo (clearBible).
                confirm={null}
                busy={rewriting}
                testId="cast-bible-clear"
                onClick={() => void clearBible()}
              >
                Clear bible
              </DangerAction>
            ) : null}
          </div>
          <RoleplayBibleEditor
            // Not keyed on the bible: a change while it is open (Suggest) would drop what is typed.
            key={character.id}
            initial={bio}
            characterName={character.characterName || character.name}
            accentClass={accentFocusClass(ACCENT)}
            applyLabel={bio ? 'Update bible' : 'Save bible on Cast'}
            // Typed in the editor, which shows the personality: the user's own edit.
            onApply={nextBio => persistBio(nextBio, 'replace')}
            disabled={rewriting}
          />
          <CastCharacterSection
            key={`who-${character.id}`}
            character={character}
            onUpdated={onUpdated}
          />
        </>
      )}
      {bio && editorOpen ? (
        <div className="mt-2">
          <Button
            type="button"
            variant="ghost"
            size="sm"
            disabled={rewriting}
            data-testid="cast-bible-cancel"
            onClick={() => setEditorOpen(false)}
          >
            Cancel
          </Button>
        </div>
      ) : null}
      {error ? (
        <p
          className="type-caption mt-2 text-[var(--tint-danger-text)]"
          data-testid="cast-bible-error"
        >
          {error}
        </p>
      ) : null}
      {status ? (
        <p className="type-caption mt-2 text-[var(--text-muted)]" data-testid="cast-bible-status">
          {status}
        </p>
      ) : null}
      {lightbox ? (
        <ImageLightbox
          state={lightbox}
          onClose={() => setLightbox(null)}
          onIndexChange={() => {}}
        />
      ) : null}
    </ToolSection>
  );
}

/**
 * The look of everything this Cast's films render (character/film-style.ts): a ready style and /
 * or words of their own, a STYLE line on every still of Day, Scene and Story. Unset: as before.
 */
function CastFilmStyleControl({
  character,
  onUpdated,
}: {
  character: CharacterRecord;
  onUpdated?: (character: CharacterRecord) => void;
}) {
  const style = normalizeFilmStyle(character.filmStyle);
  const save = (next: { preset?: string; words?: string }) => {
    const fresh = getCharacter(character.id);
    if (!fresh) return;
    const normalized = normalizeFilmStyle(next);
    const { filmStyle: _old, ...rest } = fresh;
    void _old;
    upsertCharacter(normalized ? { ...rest, filmStyle: normalized } : rest);
    const saved = getCharacter(character.id);
    if (saved) onUpdated?.(saved);
  };
  return (
    <div className="flex flex-wrap items-end gap-2" data-testid="cast-film-style">
      <label className="block space-y-1.5">
        <FieldLabel htmlFor="cast-film-style-select">Film style</FieldLabel>
        <SelectInput
          id="cast-film-style-select"
          data-testid="cast-film-style-select"
          title="The look of every still this Cast's films render — Short, Shot and Story"
          value={style?.preset ?? ''}
          onChange={event => save({ ...style, preset: event.target.value || undefined })}
        >
          <option value="">As rendered (no style)</option>
          {FILM_STYLES.map(entry => (
            <option key={entry.id} value={entry.id}>
              {entry.label}
            </option>
          ))}
        </SelectInput>
      </label>
      <TextInput
        key={style?.words ?? ''}
        defaultValue={style?.words ?? ''}
        maxLength={200}
        placeholder="Or in words — warm, hazy, a 90s camcorder…"
        aria-label="Film style in your own words"
        className="!w-72"
        data-testid="cast-film-style-words"
        onBlur={event => {
          if (event.target.value.trim() !== (style?.words ?? '')) {
            save({ ...style, words: event.target.value });
          }
        }}
      />
    </div>
  );
}

'use client';

import { useId, useRef, useState } from 'react';
import AppearanceSentence from '@/components/character/AppearanceSentence';
import AppearanceTraitPicker from '@/components/character/AppearanceTraitPicker';
import { StepButton, StepOrMain } from '@/components/ui/clickables';
import StillImage from '@/components/ui/StillImage';
import { ToolSection } from '@/components/ui/ToolPageShell';
import {
  changeableTraits,
  descriptionAfterSave,
  pickTrait,
  type TraitKey,
} from '@/lib/cast/appearance-sentence';
import {
  LITTLE_PERSON_PHOTO_HINT,
  plateTraitEdit,
  isRolledAppearanceDescriptor,
  normalizeCharacterTraits,
  type CharacterTraits,
} from '@/lib/character/appearance';
import { resolveLookPlate } from '@/lib/character/plate';
import { isIdentityMediaUrl } from '@/lib/gallery/media-client';
import { requestCastPlateTraitEdit } from '@/lib/cast/plate-trait-edit';
import {
  activeLook,
  castHasPicture,
  castIdentityTraitsLocked,
  getCharacter,
  clearCharacterDescription,
  saveCharacterTraits,
  setCastPlateTraits,
  type CharacterRecord,
} from '@/lib/character/os';
import { useNsfwGeneratorEnabled } from '@/hooks/useNsfwGeneratorEnabled';
import { confirmAction } from '@/components/ui/ConfirmDialog';

/** No reason given: a file that is gone, held back or not reachable look the same from here. */
const CANT_SHOW = "The picture can't be shown here.";

/**
 * The Cast's body: the traits picked when it was made. They are the physical description every
 * reads (Short stills, new plates); the bible below is for Story. They read as one sentence beside
 * the plate, and changing one is a draft until Save appearance. Once the first plate is rendered
 * from them, who the person is (age, build, face, eyes…) is read-only — the plate shows it — and
 * Start over makes a new first plate. Hair, beard, makeup and the like stay editable: saving one
 * edits the plate on Edit 2511 so the plate and the words agree.
 */
export default function CharacterAppearanceSection({
  character,
  onUpdated,
}: {
  character: CharacterRecord;
  onUpdated?: (character: CharacterRecord) => void;
}) {
  const hasPicture = castHasPicture(character);
  const identityLocked = castIdentityTraitsLocked(character);
  const [startingOver, setStartingOver] = useState(false);
  const intimateEnabled = useNsfwGeneratorEnabled();
  const [draft, setDraft] = useState<CharacterTraits>(() => character.traits ?? {});
  const [syncedKey, setSyncedKey] = useState(`${character.id}:${character.updatedAt}`);
  const nextKey = `${character.id}:${character.updatedAt}`;
  if (nextKey !== syncedKey) {
    setSyncedKey(nextKey);
    setDraft(character.traits ?? {});
  }
  const pickerId = useId();
  const traitsRef = useRef<HTMLDivElement>(null);
  const [opened, setOpened] = useState<{ castId: string; key: TraitKey } | null>(null);
  const rules = { identityLocked, intimate: intimateEnabled };
  // Not on another Cast's page, nor once the first plate has set the trait.
  const openTrait =
    opened?.castId === character.id && changeableTraits(draft, rules).includes(opened.key)
      ? opened.key
      : null;
  const closePicker = () => {
    setOpened(null);
    // Back to the trait's word, or its chip: by name, since a pick turns one into the other.
    traitsRef.current?.querySelector<HTMLElement>(`[data-trait-opener="${openTrait}"]`)?.focus();
  };
  const change = (next: (previous: CharacterTraits) => CharacterTraits) => {
    setStatus(null);
    setDraft(next);
  };
  const [status, setStatus] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const saved = normalizeCharacterTraits(character.traits) ?? {};
  const changed = JSON.stringify(normalizeCharacterTraits(draft) ?? {}) !== JSON.stringify(saved);
  // Casts made from a photo before 2.3: every trait was rolled at random into the description.
  const madeUp =
    hasPicture && !character.traits && isRolledAppearanceDescriptor(character.descriptor);
  // Before 2.3 saving the Story bible overwrote the description with the bible's look.
  const fromBible =
    !madeUp &&
    !character.traits &&
    Boolean(character.descriptor?.trim()) &&
    character.descriptor?.trim() === character.bio?.look?.trim();

  // A description no trait made (none are set): Short stills and new plates read it, e.g. a copy of
  // an old Story bible's look. With a picture it can be cleared (the picture shows the person);
  // without one, Save appearance replaces it with the traits (unset ones picked once at random).
  const loneDescription = !character.traits && Boolean(character.descriptor?.trim());
  const clearable = loneDescription && hasPicture;
  const canSave = changed || madeUp || fromBible || (loneDescription && !hasPicture);
  // In use now: the stored description, as the stills read it. After a save: what the same
  // function would store for the draft.
  const wordsNow = character.descriptor?.trim() ?? '';
  const afterSave = canSave ? descriptionAfterSave(draft, { hasPicture }) : null;
  // The look's own picture, never the shared face-lock file: that holds whichever face was locked
  // last, maybe another Cast's (as castPlateTiles).
  const lookPicture = resolveLookPlate(activeLook(character));
  const picture = lookPicture?.imageUrl?.trim() ?? '';
  const plateUrl = isIdentityMediaUrl(picture) ? '' : picture;
  const clearDescription = async () => {
    if (
      !(await confirmAction({
        title: 'Clear this description?',
        body: 'Short stills and new plates stop using it. Set traits above, or leave them not set to let the picture decide. The Character bible stays.',
        confirmLabel: 'Clear description',
        tone: 'danger',
      }))
    ) {
      return;
    }
    setError(null);
    const next = clearCharacterDescription(character.id);
    if (!next || next.descriptor?.trim()) {
      setError('Could not clear the description — try again.');
      return;
    }
    onUpdated?.(next);
    setStatus('Description cleared.');
  };

  const save = () => {
    setError(null);
    const before = normalizeCharacterTraits(character.traits);
    const next = saveCharacterTraits(character.id, normalizeCharacterTraits(draft));
    if (!next) {
      setError('Could not save the appearance — try again.');
      return;
    }
    onUpdated?.(next);
    const edit = hasPicture ? plateTraitEdit(before, normalizeCharacterTraits(next.traits)) : null;
    if (edit && (edit.changes.length || edit.shave)) {
      requestCastPlateTraitEdit({
        characterId: next.id,
        lookId: activeLook(next).id,
        options: {
          stand: false,
          baseLayer: false,
          whiteBackground: false,
          shave: edit.shave,
          traits: { changes: edit.changes, hair: edit.hair, body: edit.body },
        },
      });
      setStatus(
        'Saved — editing the plate to match (about a minute; it lands on its own). Other looks keep their plates.'
      );
      return;
    }
    setStatus('Saved. The next Short still or new plate uses it.');
  };

  const startOver = async () => {
    if (
      !(await confirmAction({
        title: `Start ${character.name} over from scratch?`,
        body: "Every look's plate is cleared (they stay in Earlier plates) and the next plate is rendered fresh from the traits — a new face, so Short and Story pictures will look different.",
        confirmLabel: 'Start over',
        tone: 'danger',
      }))
    ) {
      return;
    }
    setStartingOver(true);
    setError(null);
    try {
      const { clearCharacterLookPlate } = await import('@/lib/look/outfit-plate');
      clearCharacterLookPlate(character.id);
      const next = setCastPlateTraits(character.id, undefined) ?? getCharacter(character.id);
      if (next) onUpdated?.(next);
      setStatus(
        'Plates cleared — change any trait, save, then Generate plate on Looks makes the new first plate.'
      );
    } catch {
      setError('Could not clear the plates — try again.');
    } finally {
      setStartingOver(false);
    }
  };

  return (
    <ToolSection
      title="Appearance"
      description={
        hasPicture
          ? 'How this person looks. A trait that is not set is left to the picture. The Character bible below is for Story.'
          : 'How this person looks. A trait that is not set is picked once at random when you save. The Character bible below is for Story.'
      }
      data-testid="cast-appearance-section"
    >
      {madeUp ? (
        <p
          className="mb-3 text-sm text-[var(--tint-warning-text)]"
          data-testid="cast-appearance-made-up"
        >
          This description was made up at random when the Cast was created and may not match the
          picture. Pick the traits that match it (or leave them not set) and save.
        </p>
      ) : null}
      {identityLocked ? (
        <div
          className="mb-3 flex flex-wrap items-center gap-2 text-sm text-[var(--text-muted)]"
          data-testid="cast-appearance-identity-locked"
        >
          <span className="min-w-[14rem] flex-1">
            Who {character.name} is — age, build, skin, face, eyes, brows, lips, figure — was set by
            the first plate and every picture follows it. Hair, facial hair, makeup, muscle and body
            hair can change: saving edits the plate to match.
          </span>
          <StepButton
            size="sm"
            busy={startingOver}
            testId="cast-appearance-start-over"
            onClick={() => void startOver()}
          >
            Start over from scratch
          </StepButton>
        </div>
      ) : null}
      {fromBible ? (
        <p
          className="mb-3 text-sm text-[var(--tint-warning-text)]"
          data-testid="cast-appearance-from-bible"
        >
          This description is the Character bible&apos;s look (an older version copied it here), so
          story details can end up in Short stills and new plates. Pick the traits and save to
          describe only the body.
        </p>
      ) : null}
      <div
        ref={traitsRef}
        className={hasPicture ? 'grid gap-4 md:grid-cols-[11rem_minmax(0,1fr)]' : undefined}
        data-testid="cast-appearance-traits"
      >
        {hasPicture ? (
          <div className="mx-auto w-36 md:mx-0 md:w-full" data-testid="cast-appearance-plate">
            {plateUrl ? (
              <StillImage
                src={plateUrl}
                alt={`${character.name}'s plate`}
                missingNote={CANT_SHOW}
                className="aspect-[3/4] w-full rounded-[var(--radius-md)] border border-[var(--border-subtle)] object-cover object-top"
              />
            ) : (
              <p className="type-caption rounded-[var(--radius-md)] border border-[var(--border-subtle)] bg-[var(--bg-muted)] p-3 text-center">
                {lookPicture ? CANT_SHOW : 'This look has no picture yet.'}
              </p>
            )}
          </div>
        ) : null}
        <div className="min-w-0 space-y-4">
          <AppearanceSentence
            draft={draft}
            rules={rules}
            hasPicture={hasPicture}
            openTrait={openTrait}
            pickerId={pickerId}
            onToggle={key => setOpened(openTrait === key ? null : { castId: character.id, key })}
          />
          {openTrait ? (
            <AppearanceTraitPicker
              id={pickerId}
              trait={openTrait}
              draft={draft}
              hasPicture={hasPicture}
              onPick={value => change(previous => pickTrait(previous, openTrait, value))}
              onCustomHairColour={words =>
                change(previous => ({ ...previous, hairColorCustom: words }))
              }
              onClose={closePicker}
            />
          ) : null}
        </div>
      </div>
      {draft.height === 'little-person' && !hasPicture ? (
        <p
          className="mt-2 type-caption text-[var(--tint-warning-text)]"
          data-testid="cast-appearance-little-person"
        >
          {LITTLE_PERSON_PHOTO_HINT}
        </p>
      ) : null}
      {!draft.sex ? (
        <p className="mt-2 type-caption text-[var(--text-muted)]">
          Set Sex so Short and Story say “he” or “she” — the picture alone can&apos;t tell the
          wording.
        </p>
      ) : null}
      <div className="mt-3 space-y-1 text-sm text-[var(--text-secondary)]">
        <p data-testid="cast-appearance-description">
          {wordsNow ? (
            <>
              <strong>What Short stills and new plates are told:</strong> {wordsNow}
            </>
          ) : hasPicture ? (
            'No description — the picture alone shows this person.'
          ) : (
            'No description yet.'
          )}
        </p>
        {afterSave ? (
          <p data-testid="cast-appearance-after-save">
            <strong>After you save (not in use yet):</strong>{' '}
            {!afterSave.certain
              ? 'what is set above; whatever is not set is picked once at random when you save.'
              : afterSave.words === wordsNow
                ? 'the same words.'
                : afterSave.words || 'no description — the picture alone shows this person.'}
          </p>
        ) : null}
        <p className="type-caption">
          Each still adds words of its own, such as the place, pose and marks, and a few shorten
          these or leave them out. An Outfit try-on goes by the plate. Story writes most of its
          stills from the Character bible.
        </p>
      </div>
      {clearable ? (
        <div className="mt-2">
          <StepButton
            size="sm"
            testId="cast-appearance-clear-description"
            onClick={() => void clearDescription()}
          >
            Clear description
          </StepButton>
        </div>
      ) : null}
      <div className="mt-3 flex flex-wrap items-center gap-2">
        <StepOrMain
          main={canSave}
          size="sm"
          disabledReason={canSave ? null : 'No changes to save.'}
          testId="cast-appearance-save"
          onClick={save}
        >
          Save appearance
        </StepOrMain>
        {status ? (
          <span className="type-caption text-[var(--text-muted)]" role="status">
            {status}
          </span>
        ) : null}
        {error ? (
          <span className="type-caption text-[var(--tint-danger-text)]" role="alert">
            {error}
          </span>
        ) : null}
      </div>
    </ToolSection>
  );
}

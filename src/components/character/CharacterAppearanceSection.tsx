'use client';

import { useState } from 'react';
import { Button } from '@/components/ui/Button';
import { MainButton, StepButton } from '@/components/ui/clickables';
import { FieldLabel, SelectInput, TextInput } from '@/components/ui/Field';
import { ToolSection } from '@/components/ui/ToolPageShell';
import {
  CHARACTER_AGE_BAND_OPTIONS,
  CHARACTER_BODY_BUILD_OPTIONS,
  CHARACTER_BODY_HAIR_OPTIONS,
  CHARACTER_BUST_OPTIONS,
  CHARACTER_ETHNICITY_OPTIONS,
  CHARACTER_EYEBROWS_OPTIONS,
  CHARACTER_EYE_COLOR_OPTIONS,
  CHARACTER_FACE_SHAPE_OPTIONS,
  CHARACTER_FACIAL_HAIR_OPTIONS,
  CHARACTER_HAIR_COLOR_OPTIONS,
  CHARACTER_HAIR_LENGTH_OPTIONS,
  CHARACTER_HAIR_STYLE_OPTIONS,
  CHARACTER_HEIGHT_OPTIONS,
  CHARACTER_HIPS_OPTIONS,
  CHARACTER_LIPS_OPTIONS,
  CHARACTER_MAKEUP_OPTIONS,
  CHARACTER_MUSCLE_TONE_OPTIONS,
  CHARACTER_PUBIC_HAIR_OPTIONS,
  CHARACTER_SEX_OPTIONS,
  CHARACTER_SKIN_TONE_OPTIONS,
  CHARACTER_TRAIT_GROUPS,
  LITTLE_PERSON_PHOTO_HINT,
  isIdentityTrait,
  plateTraitEdit,
  traitAppliesToSex,
  isRolledAppearanceDescriptor,
  normalizeCharacterTraits,
  type CharacterTraits,
} from '@/lib/character/appearance';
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

const FIELDS: Array<{
  key: keyof CharacterTraits;
  label: string;
  options: ReadonlyArray<{ value: string; label: string }>;
}> = [
  { key: 'sex', label: 'Sex', options: CHARACTER_SEX_OPTIONS },
  { key: 'ethnicity', label: 'Ethnicity', options: CHARACTER_ETHNICITY_OPTIONS },
  { key: 'ageBand', label: 'Age', options: CHARACTER_AGE_BAND_OPTIONS },
  { key: 'height', label: 'Height', options: CHARACTER_HEIGHT_OPTIONS },
  { key: 'bodyBuild', label: 'Body type', options: CHARACTER_BODY_BUILD_OPTIONS },
  { key: 'hairColor', label: 'Hair colour', options: CHARACTER_HAIR_COLOR_OPTIONS },
  { key: 'hairLength', label: 'Hair length', options: CHARACTER_HAIR_LENGTH_OPTIONS },
  { key: 'hairStyle', label: 'Hair style', options: CHARACTER_HAIR_STYLE_OPTIONS },
  { key: 'facialHair', label: 'Facial hair', options: CHARACTER_FACIAL_HAIR_OPTIONS },
  { key: 'skinTone', label: 'Skin tone', options: CHARACTER_SKIN_TONE_OPTIONS },
  { key: 'faceShape', label: 'Face shape', options: CHARACTER_FACE_SHAPE_OPTIONS },
  { key: 'eyeColor', label: 'Eye colour', options: CHARACTER_EYE_COLOR_OPTIONS },
  { key: 'bust', label: 'Bust', options: CHARACTER_BUST_OPTIONS },
  { key: 'hips', label: 'Hips', options: CHARACTER_HIPS_OPTIONS },
  { key: 'eyebrows', label: 'Eyebrows', options: CHARACTER_EYEBROWS_OPTIONS },
  { key: 'lips', label: 'Lips', options: CHARACTER_LIPS_OPTIONS },
  { key: 'makeup', label: 'Makeup', options: CHARACTER_MAKEUP_OPTIONS },
  { key: 'muscleTone', label: 'Muscle tone', options: CHARACTER_MUSCLE_TONE_OPTIONS },
  { key: 'bodyHair', label: 'Body hair', options: CHARACTER_BODY_HAIR_OPTIONS },
  // Said on nude Intimate / Raunchy Day stills only; shown when Intimate is on.
  { key: 'pubicHair', label: 'Pubic hair', options: CHARACTER_PUBIC_HAIR_OPTIONS },
];

/**
 * The Cast's body: the traits picked when it was made. They are the physical description every
 * picture uses (Day, Look, Outfit); the bible below is for Story. Once the first plate is rendered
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

  // A description no trait made (none are set): Short, Look and Outfit read it — e.g. a copy of
  // an old Story bible's look. With a picture it can be cleared (the picture shows the person);
  // without one, Save appearance replaces it with the traits (unset ones picked once at random).
  const loneDescription = !character.traits && Boolean(character.descriptor?.trim());
  const clearable = loneDescription && hasPicture;
  const clearDescription = async () => {
    if (
      !(await confirmAction({
        title: 'Clear this description?',
        body: 'Short, Look and Outfit stop using it. Set traits above, or leave them unset to let the picture decide. The Character bible stays.',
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
    setStatus('Saved — Short, Look and Outfit use this from the next still.');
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
          ? 'How this person looks in every picture — Short, Look, Outfit. Leave a trait unset to let the picture decide. The bible below is for Story.'
          : 'How this person looks in every picture — Short, Look, Outfit. Unset traits are picked once at random. The bible below is for Story.'
      }
      data-testid="cast-appearance-section"
    >
      {madeUp ? (
        <p
          className="mb-3 text-sm text-[var(--tint-warning-text)]"
          data-testid="cast-appearance-made-up"
        >
          This description was made up at random when the Cast was created and may not match the
          picture. Pick the traits that match it (or leave them unset) and save.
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
          <Button
            type="button"
            size="sm"
            variant="secondary"
            disabled={startingOver}
            data-testid="cast-appearance-start-over"
            onClick={() => void startOver()}
          >
            Start over from scratch
          </Button>
        </div>
      ) : null}
      {fromBible ? (
        <p
          className="mb-3 text-sm text-[var(--tint-warning-text)]"
          data-testid="cast-appearance-from-bible"
        >
          This description is the Character bible&apos;s look (an older version copied it here), so
          story details can end up in Short and Look pictures. Pick the traits and save to describe
          only the body.
        </p>
      ) : null}
      <div className="space-y-4" data-testid="cast-appearance-traits">
        {CHARACTER_TRAIT_GROUPS.map(group => {
          const fields = group.keys
            .filter(key => key !== 'pubicHair' || intimateEnabled)
            .map(key => FIELDS.find(field => field.key === key)!)
            .filter(Boolean);
          return (
            <fieldset
              key={group.id}
              className="space-y-2"
              data-testid={`cast-appearance-group-${group.id}`}
            >
              <legend className="type-overline text-[var(--text-muted)]">{group.label}</legend>
              <div className="grid gap-3 sm:grid-cols-3">
                {fields.map(field => {
                  // Bald (hair colour) means no hair: length and style don't apply. Facial hair is for men
                  // and nonbinary Casts, bust for women and nonbinary Casts.
                  const noHair =
                    draft.hairColor === 'bald' &&
                    (field.key === 'hairLength' || field.key === 'hairStyle');
                  const notForSex =
                    (field.key === 'facialHair' || field.key === 'bust') &&
                    !traitAppliesToSex(field.key, draft.sex);
                  const locked = identityLocked && isIdentityTrait(field.key);
                  const off = noHair || notForSex;
                  return (
                    <label key={field.key} className="block space-y-1.5">
                      <FieldLabel htmlFor={`cast-trait-${field.key}`}>{field.label}</FieldLabel>
                      <SelectInput
                        id={`cast-trait-${field.key}`}
                        data-testid={`cast-trait-${field.key}`}
                        value={off ? '' : (draft[field.key] ?? '')}
                        disabled={off || locked}
                        title={
                          locked
                            ? 'Set by the first plate — Start over from scratch to change it'
                            : noHair
                              ? 'Bald — no hair length or style'
                              : notForSex
                                ? `Not for a ${draft.sex}`
                                : undefined
                        }
                        onChange={event => {
                          setStatus(null);
                          const value = event.target.value;
                          setDraft(previous => {
                            const next = { ...previous } as Record<string, string | undefined>;
                            if (value) next[field.key] = value;
                            else delete next[field.key];
                            if (field.key === 'hairColor' && value === 'bald') {
                              delete next.hairLength;
                              delete next.hairStyle;
                            }
                            return next as CharacterTraits;
                          });
                        }}
                      >
                        <option value="">
                          {hasPicture ? 'Not set — the picture decides' : 'Not set'}
                        </option>
                        {field.options.map(option => (
                          <option key={option.value} value={option.value}>
                            {option.label}
                          </option>
                        ))}
                      </SelectInput>
                    </label>
                  );
                })}
              </div>
              {group.id === 'hair' && draft.hairColor === 'custom' ? (
                <label className="block space-y-1.5">
                  <FieldLabel htmlFor="cast-trait-hairColorCustom">Custom hair colour</FieldLabel>
                  <TextInput
                    id="cast-trait-hairColorCustom"
                    data-testid="cast-trait-hairColorCustom"
                    value={draft.hairColorCustom ?? ''}
                    maxLength={48}
                    placeholder="e.g. copper with blonde streaks"
                    onChange={event => {
                      setStatus(null);
                      const value = event.target.value;
                      setDraft(previous => ({ ...previous, hairColorCustom: value }));
                    }}
                  />
                </label>
              ) : null}
            </fieldset>
          );
        })}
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
      <p
        className="mt-3 text-sm text-[var(--text-muted)]"
        data-testid="cast-appearance-description"
      >
        {character.descriptor?.trim()
          ? `Description: ${character.descriptor.trim()}`
          : 'No description — the picture alone shows this person.'}
      </p>
      {clearable ? (
        <div className="mt-2">
          <Button
            type="button"
            size="sm"
            variant="secondary"
            data-testid="cast-appearance-clear-description"
            onClick={() => void clearDescription()}
          >
            Clear description
          </Button>
        </div>
      ) : null}
      <div className="mt-3 flex flex-wrap items-center gap-2">
        {changed || madeUp || fromBible || (loneDescription && !hasPicture) ? (
          <MainButton size="sm" data-testid="cast-appearance-save" onClick={save}>
            Save appearance
          </MainButton>
        ) : (
          <StepButton
            size="sm"
            disabledReason="Change the appearance first."
            data-testid="cast-appearance-save"
            onClick={save}
          >
            Save appearance
          </StepButton>
        )}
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

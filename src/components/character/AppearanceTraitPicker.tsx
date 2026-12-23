'use client';

import { useEffect, useId, useRef, type ReactNode } from 'react';
import { FieldLabel, TextInput } from '@/components/ui/Field';
import { Choice, StepButton, ToggleChip } from '@/components/ui/clickables';
import {
  HAIR_COLOUR_BUTTONS,
  STEP_TRAITS,
  TRAIT_FIELDS,
  TRAIT_SWATCHES,
  unusedTraits,
  type TraitKey,
} from '@/lib/cast/appearance-sentence';
import type { CharacterTraits } from '@/lib/character/appearance';

/**
 * An option with a picture over its name: a colour's swatch today. Drawings for the shape traits
 * (body type, hair style, face shape, eyebrows, lips) go in `picture` too, once a style is chosen;
 * until then those are named buttons.
 */
function PicturedOption({ picture, name }: { picture: ReactNode; name: string }) {
  return (
    <span className="flex w-16 flex-col items-center gap-1 self-start whitespace-normal py-1.5 text-center leading-tight">
      {picture}
      {name}
    </span>
  );
}

function Swatch({ colour }: { colour: string }) {
  return (
    <span
      aria-hidden
      className="h-8 w-8 rounded-full border border-[var(--border-strong)]"
      style={{ backgroundColor: colour }}
    />
  );
}

/** The one open picker under the sentence: "Not set", then the trait's options. */
export default function AppearanceTraitPicker({
  id,
  trait,
  draft,
  hasPicture,
  onPick,
  onCustomHairColour,
  onClose,
}: {
  id: string;
  trait: TraitKey;
  draft: CharacterTraits;
  hasPicture: boolean;
  onPick: (value: string) => void;
  onCustomHairColour: (words: string) => void;
  onClose: () => void;
}) {
  const headingId = useId();
  const panel = useRef<HTMLDivElement>(null);
  // Into the picker when it opens, on what is picked: its name is read out, and the arrow keys work.
  useEffect(() => {
    const target =
      panel.current?.querySelector<HTMLElement>('[aria-checked="true"], [aria-pressed="true"]') ??
      panel.current?.querySelector<HTMLElement>('[role="radio"]');
    target?.focus();
  }, [trait]);

  const { label, options } = TRAIT_FIELDS[trait];
  const swatches = TRAIT_SWATCHES[trait];
  const value = draft[trait] ?? '';
  const ownButtons =
    trait === 'hairColor' ? options.filter(option => HAIR_COLOUR_BUTTONS.has(option.value)) : [];
  const testId = (option: string) => `cast-trait-${trait}-${option}`;

  return (
    <div
      ref={panel}
      id={id}
      role="group"
      aria-labelledby={headingId}
      className="space-y-3 rounded-[var(--radius-md)] border border-[var(--border-default)] bg-[var(--bg-elevated)] p-2 sm:p-3"
      data-testid="cast-appearance-picker"
      onKeyDown={event => {
        if (event.key !== 'Escape') return;
        event.stopPropagation();
        onClose();
      }}
    >
      <div className="flex items-center justify-between gap-2">
        <p id={headingId} className="type-heading">
          {label}
        </p>
        <StepButton size="sm" testId="cast-appearance-picker-done" onClick={onClose}>
          Done
        </StepButton>
      </div>
      <div>
        <ToggleChip selected={!value} testId={testId('unset')} onChange={() => onPick('')}>
          {hasPicture ? 'Not set — the picture decides' : 'Not set'}
        </ToggleChip>
      </div>
      <Choice
        aria-label={`${label} choices`}
        className="flex-wrap"
        steps={STEP_TRAITS.has(trait)}
        value={value}
        onChange={onPick}
        options={options
          .filter(option => !ownButtons.includes(option))
          .map(option => {
            const colour = swatches?.[option.value];
            return {
              value: option.value as string,
              label: colour ? (
                <PicturedOption picture={<Swatch colour={colour} />} name={option.label} />
              ) : (
                option.label
              ),
              testId: testId(option.value),
            };
          })}
      />
      {ownButtons.length ? (
        <div className="flex flex-wrap gap-2">
          {ownButtons.map(option => (
            <ToggleChip
              key={option.value}
              selected={value === option.value}
              testId={testId(option.value)}
              onChange={on => onPick(on ? option.value : '')}
            >
              {option.label}
            </ToggleChip>
          ))}
        </div>
      ) : null}
      {trait === 'hairColor' && value === 'custom' ? (
        <label className="block space-y-1.5">
          <FieldLabel htmlFor="cast-trait-hairColorCustom">Custom hair colour</FieldLabel>
          <TextInput
            id="cast-trait-hairColorCustom"
            data-testid="cast-trait-hairColorCustom"
            value={draft.hairColorCustom ?? ''}
            maxLength={48}
            placeholder="e.g. copper with blonde streaks"
            onChange={event => onCustomHairColour(event.target.value)}
          />
        </label>
      ) : null}
      {trait === 'hairColor' && value === 'bald' ? (
        <p className="type-caption">Bald — no hair length or style.</p>
      ) : null}
      {unusedTraits(draft).some(unused => unused.key === trait) ? (
        <p className="type-caption" data-testid="cast-appearance-picker-unused">
          Not used with a shaved head. Pick another hair length to use it.
        </p>
      ) : null}
      {trait === 'pubicHair' ? (
        <p className="type-caption">Said only on nude Intimate and Raunchy stills.</p>
      ) : null}
    </div>
  );
}

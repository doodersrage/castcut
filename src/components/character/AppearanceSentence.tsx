'use client';

import { CardAction, ToggleChip } from '@/components/ui/clickables';
import {
  appearanceSentence,
  changeableTraits,
  TRAIT_FIELDS,
  traitsThatCannotApply,
  traitValueLabel,
  unsetTraits,
  unusedTraits,
  type TraitKey,
  type TraitRules,
} from '@/lib/cast/appearance-sentence';
import type { CharacterTraits } from '@/lib/character/appearance';

/**
 * A Cast's traits as one sentence. A set trait is a word to click, one the first plate fixed is
 * plain text, and one not set yet is a "+ Trait" chip after the sentence. Each opens that trait's
 * picker (AppearanceTraitPicker), one at a time. A set trait a shaved head leaves unused is a chip
 * too; one that can't apply is named in the line under the chips, with the reason.
 */
export default function AppearanceSentence({
  draft,
  rules,
  hasPicture,
  openTrait,
  pickerId,
  onToggle,
}: {
  draft: CharacterTraits;
  rules: TraitRules;
  hasPicture: boolean;
  openTrait: TraitKey | null;
  pickerId: string;
  onToggle: (key: TraitKey) => void;
}) {
  const parts = appearanceSentence(draft, rules.intimate);
  const changeable = new Set(changeableTraits(draft, rules));
  const unset = unsetTraits(draft, rules);
  const chips = [
    ...unusedTraits(draft).map(key => ({
      key,
      name: `${TRAIT_FIELDS[key].label}: ${traitValueLabel(draft, key)} (not used)`,
    })),
    ...unset.map(key => ({ key, name: `+ ${TRAIT_FIELDS[key].label}` })),
  ];
  const notUsed = traitsThatCannotApply(draft);
  const opens = (key: TraitKey) => ({
    testId: `cast-trait-${key}`,
    'data-trait-opener': key,
    'aria-expanded': openTrait === key,
    'aria-controls': openTrait === key ? pickerId : undefined,
  });

  return (
    <div className="space-y-3">
      <p
        className="type-body-lg leading-8 text-[var(--text-primary)] pointer-coarse:leading-[2.75rem]"
        data-testid="cast-appearance-sentence"
      >
        {parts.length === 0
          ? hasPicture
            ? 'Nothing set — the picture decides.'
            : 'Nothing set yet.'
          : parts.map((part, index) => {
              const { key, text } = part;
              if (!key) return text;
              if (!changeable.has(key)) {
                return (
                  <span key={index} data-testid={`cast-trait-${key}`} data-locked="true">
                    {text}
                  </span>
                );
              }
              return (
                <CardAction
                  key={index}
                  label={`${TRAIT_FIELDS[key].label}: ${text}`}
                  on="text"
                  onClick={() => onToggle(key)}
                  {...opens(key)}
                >
                  {text}
                </CardAction>
              );
            })}
      </p>
      {chips.length ? (
        <div
          role="group"
          aria-label="Traits not in the sentence"
          className="flex flex-wrap gap-2 pointer-coarse:gap-y-4"
          data-testid="cast-appearance-unset"
        >
          {chips.map(({ key, name }) => (
            <ToggleChip
              key={key}
              selected={openTrait === key}
              onChange={() => onToggle(key)}
              // It opens a picker (aria-expanded); it isn't a value that is on or off.
              aria-pressed={undefined}
              {...opens(key)}
            >
              {name}
            </ToggleChip>
          ))}
        </div>
      ) : null}
      {notUsed.length ? (
        <p className="text-sm text-[var(--text-primary)]" data-testid="cast-appearance-not-used">
          Not used: {notUsed.map(({ words, reason }) => `${words} (${reason})`).join(', ')}.
        </p>
      ) : null}
    </div>
  );
}

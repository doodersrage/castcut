'use client';

export type QualityPresetOption<T extends string> = { id: T; label: string; hint?: string };

/**
 * One "Quality" control: a few named presets (Fast / Balanced / Best) as a pick-one group. When
 * the underlying switches match none of them, a read-only "Custom" segment shows as the pick —
 * picking a preset again rewrites the switches. Day uses it; Outfit and Story can share it.
 */
export default function QualityPresetSegments<T extends string>({
  label = 'Quality',
  options,
  value,
  onChange,
  disabled = false,
  testId,
  customHint = 'Set by hand under Advanced — pick a preset to go back.',
  look = 'segmented',
}: {
  label?: string;
  options: Array<QualityPresetOption<T>>;
  /** A preset id, or `custom` when the switches match none. */
  value: T | 'custom';
  onChange: (next: T) => void;
  disabled?: boolean;
  testId: string;
  customHint?: string;
  /**
   * `choice`: the value-picker look of the clickable rule (docs/ui-clickables.md; the picked
   * preset raised, not a solid fill), with its focus ring and phone hit area. Pages that follow
   * the rule pass it; the rest keep the segmented look until their turn.
   */
  look?: 'segmented' | 'choice';
}) {
  const track = look === 'choice' ? 'ui-pick' : 'ui-segmented';
  const item =
    look === 'choice' ? 'ui-pick-item ui-clickable ui-focus ui-hit' : 'ui-segmented-item';
  return (
    <div className={track} role="radiogroup" aria-label={label} data-testid={testId}>
      {options.map(option => (
        <button
          key={option.id}
          type="button"
          role="radio"
          className={item}
          aria-checked={value === option.id}
          data-active={value === option.id ? 'true' : 'false'}
          disabled={disabled}
          title={option.hint}
          data-testid={`${testId}-${option.id}`}
          onClick={() => onChange(option.id)}
        >
          {option.label}
        </button>
      ))}
      {value === 'custom' ? (
        <span
          role="radio"
          aria-checked="true"
          aria-disabled="true"
          className={`${item} cursor-default`}
          data-active="true"
          title={customHint}
          data-testid={`${testId}-custom`}
        >
          Custom
        </span>
      ) : null}
    </div>
  );
}

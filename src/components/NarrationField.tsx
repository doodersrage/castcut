'use client';

import { useState } from 'react';
import { CardAction } from '@/components/ui/clickables';
import { FieldLabel, TextArea } from '@/components/ui/Field';

/**
 * Voice-over for a shot in the film (a Day slot, a Story scene) — not said on screen, recorded when the film is
 * cut (film-narration.ts), in the Cast's kept voice when they have one. Saved on blur.
 */
export default function NarrationField({
  value,
  onSave,
  onSuggest,
  testId = 'day-slot-narration',
}: {
  value: string;
  testId?: string;
  /** `suggested`: an answer that took a while; false = it came too late to be used. */
  onSave: (next: string, suggested?: boolean) => boolean | void;
  /** Ask the LLM for voice-over that fits this shot and follows the Day's narration so far. */
  onSuggest?: () => Promise<string>;
}) {
  const [draft, setDraft] = useState(value);
  // Changed from outside (another Cast's Short, an answer that landed): shown, unless something
  // typed here is still waiting to be saved. Kept as it was, leaving the box saved the old words.
  const [typing, setTyping] = useState(false);
  const [shown, setShown] = useState(value);
  if (value !== shown) {
    setShown(value);
    if (!typing) setDraft(value);
  }
  const [asking, setAsking] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const suggest = async () => {
    if (!onSuggest) return;
    setAsking(true);
    setError(null);
    try {
      const next = await onSuggest();
      if (onSave(next, true) === false) return;
      setDraft(next);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not suggest narration.');
    } finally {
      setAsking(false);
    }
  };
  return (
    <div className="space-y-1.5">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <FieldLabel htmlFor={testId}>Narration</FieldLabel>
        {onSuggest ? (
          <CardAction
            label={draft.trim() ? 'Another narration' : 'Suggest a narration'}
            busy={asking}
            loading={asking}
            loadingLabel="Writing…"
            testId={`${testId}-suggest`}
            onClick={() => void suggest()}
          />
        ) : null}
      </div>
      <TextArea
        id={testId}
        rows={2}
        maxLength={140}
        data-testid={testId}
        value={draft}
        disabled={asking}
        className="min-h-[3.5rem] max-w-full [field-sizing:content]"
        placeholder="Voice-over for the film, e.g. Some mornings the city feels like it was made for me."
        onChange={event => {
          setTyping(true);
          setDraft(event.target.value);
        }}
        onBlur={() => {
          const next = draft.replace(/\s+/g, ' ').trim();
          setTyping(false);
          setDraft(next);
          if (next !== value) onSave(next);
        }}
      />
      <span className="type-caption text-[var(--text-muted)]">
        Heard over this shot when the film is cut, not said on screen — in the Cast&apos;s voice
        when one is kept.
      </span>
      {error ? (
        <span className="type-caption block ui-status-danger" role="alert">
          {error}
        </span>
      ) : null}
    </div>
  );
}

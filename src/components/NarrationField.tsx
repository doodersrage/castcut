'use client';

import { useEffect, useRef, useState } from 'react';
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
  onSave: (next: string) => void;
  /** Ask the LLM for voice-over that fits this shot and follows the Day's narration so far. */
  onSuggest?: () => Promise<string>;
}) {
  const [draft, setDraft] = useState(value);
  const [shownValue, setShownValue] = useState(value);
  if (value !== shownValue) {
    setShownValue(value);
    if (draft === shownValue) setDraft(value);
  }
  const mountedRef = useRef(true);
  const latestDraftRef = useRef(draft);
  const latestValueRef = useRef(value);
  useEffect(() => {
    latestDraftRef.current = draft;
    latestValueRef.current = value;
  });
  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);
  const [asking, setAsking] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const suggest = async () => {
    if (!onSuggest) return;
    const before = draft;
    const beforeProp = value;
    setAsking(true);
    setError(null);
    try {
      const next = await onSuggest();
      if (
        !mountedRef.current ||
        latestDraftRef.current !== before ||
        latestValueRef.current !== beforeProp
      ) {
        if (mountedRef.current) setError('Narration changed while writing — suggestion not used.');
        return;
      }
      setDraft(next);
      onSave(next);
    } catch (err) {
      if (mountedRef.current) {
        setError(err instanceof Error ? err.message : 'Could not suggest narration.');
      }
    } finally {
      if (mountedRef.current) setAsking(false);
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
        data-unsaved-text={draft !== value || undefined}
        value={draft}
        className="min-h-[3.5rem] max-w-full [field-sizing:content]"
        placeholder="Voice-over for the film, e.g. Some mornings the city feels like it was made for me."
        onChange={event => setDraft(event.target.value)}
        onBlur={() => {
          const next = draft.replace(/\s+/g, ' ').trim();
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

'use client';

import { useId } from 'react';
import { FieldLabel } from '@/components/ui/Field';
import {
  BIBLE_HAPPENED_ITEM_MAX,
  BIBLE_OPEN_MAX,
  BIBLE_PEOPLE_LABEL,
  BIBLE_PEOPLE_LABEL_HINT,
  BIBLE_PEOPLE_MAX,
  BIBLE_PROMPT_MAX,
  SCRIPT_BIBLE_TITLE,
  SCRIPT_BIBLE_TITLE_HINT,
  scriptBibleForPrompt,
  type ScriptBible,
} from '@/lib/day/script-bible';

const AREA =
  'w-full rounded-[var(--radius-sm)] border border-[var(--border-subtle)] bg-[var(--bg-base)] px-2 py-1.5 text-sm';

/**
 * A script's story bible, to read and edit (script-bible.ts, Script brief item 1): who each person
 * is and how they talk, what has happened (one line each), what is still unresolved. The writer
 * reads it before every scene — at most BIBLE_PROMPT_MAX characters of it; past that, the oldest of
 * what has happened goes first, then what is unresolved is cut, the people last. Said here.
 */
export default function ScriptBibleFields({
  bible,
  onChange,
  disabled,
  testId,
  open: startOpen = false,
}: {
  bible: ScriptBible;
  onChange: (next: ScriptBible) => void;
  disabled?: boolean;
  testId: string;
  /** Opened at first (Script's panel opens closed; the writer's, open while it writes). */
  open?: boolean;
}) {
  const id = useId();
  const full = scriptBibleForPrompt(bible, Number.MAX_SAFE_INTEGER).length;
  const over = full > BIBLE_PROMPT_MAX;
  return (
    <details className="space-y-2" data-testid={testId} open={startOpen || undefined}>
      <summary className="type-caption cursor-pointer font-medium">
        {SCRIPT_BIBLE_TITLE} — {SCRIPT_BIBLE_TITLE_HINT}
      </summary>
      <div className="space-y-1">
        <FieldLabel htmlFor={`${id}-people`}>
          {BIBLE_PEOPLE_LABEL} — {BIBLE_PEOPLE_LABEL_HINT}
        </FieldLabel>
        <textarea
          id={`${id}-people`}
          className={`${AREA} h-24`}
          maxLength={BIBLE_PEOPLE_MAX}
          value={bible.people}
          disabled={disabled}
          data-testid={`${testId}-people`}
          onChange={event => onChange({ ...bible, people: event.target.value })}
        />
      </div>
      <div className="space-y-1">
        <FieldLabel htmlFor={`${id}-happened`}>What has happened — one line each</FieldLabel>
        <textarea
          id={`${id}-happened`}
          className={`${AREA} h-28`}
          value={bible.happened.join('\n')}
          disabled={disabled}
          data-testid={`${testId}-happened`}
          onChange={event =>
            onChange({
              ...bible,
              happened: event.target.value
                .split('\n')
                .map(line => line.slice(0, BIBLE_HAPPENED_ITEM_MAX)),
            })
          }
        />
      </div>
      <div className="space-y-1">
        <FieldLabel htmlFor={`${id}-open`}>
          Unresolved — what the story still has to answer
        </FieldLabel>
        <textarea
          id={`${id}-open`}
          className={`${AREA} h-20`}
          maxLength={BIBLE_OPEN_MAX}
          value={bible.open}
          disabled={disabled}
          data-testid={`${testId}-open`}
          onChange={event => onChange({ ...bible, open: event.target.value })}
        />
      </div>
      <p className="type-caption text-[var(--text-muted)]" data-testid={`${testId}-size`}>
        {full.toLocaleString()} of {BIBLE_PROMPT_MAX.toLocaleString()} characters a scene has room
        for
        {over
          ? ' — past that, the oldest of what has happened is left out first, then the end of what is unresolved; the people last.'
          : '.'}
      </p>
    </details>
  );
}

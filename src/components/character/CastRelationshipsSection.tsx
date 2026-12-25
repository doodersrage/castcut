'use client';

import { useState, useSyncExternalStore } from 'react';
import { SelectInput } from '@/components/ui/Field';
import { ToolSection } from '@/components/ui/ToolPageShell';
import {
  CAST_RELATION_KINDS,
  CAST_RELATION_NOTE_MAX,
  castRelationNoteOf,
  castRelationOf,
  saveCastRelationship,
  type CastRelationKind,
} from '@/lib/cast/relationships';
import { loadCharacters, subscribeCharacters, type CharacterRecord } from '@/lib/character/os';

const EMPTY: CharacterRecord[] = [];
let snapshot: CharacterRecord[] = EMPTY;
let snapshotKey = '';

function castListSnapshot(): CharacterRecord[] {
  const list = loadCharacters();
  const key = list.map(item => `${item.id}:${item.updatedAt}`).join('|');
  if (key !== snapshotKey) {
    snapshotKey = key;
    snapshot = list;
  }
  return snapshot;
}

/**
 * The pair's one-line note: saved (on both Casts) when the field is left or Enter is pressed. It
 * wraps and grows with its words, so all of a 140-character note shows on a phone too.
 */
function RelationNoteInput({
  stored,
  label,
  testId,
  onSave,
}: {
  stored: string;
  label: string;
  testId: string;
  onSave: (note: string) => void;
}) {
  const [draft, setDraft] = useState(stored);
  const save = () => {
    if (draft.trim() !== stored) onSave(draft);
  };
  return (
    <textarea
      aria-label={label}
      // TextInput's look; a textarea so the note wraps instead of scrolling sideways.
      className="ui-input px-(--input-padding-x) py-(--input-padding-y) type-body min-w-[12rem] flex-1 resize-none [field-sizing:content]"
      rows={1}
      maxLength={CAST_RELATION_NOTE_MAX}
      placeholder="A line about them (optional)"
      value={draft}
      data-testid={testId}
      // One line: a pasted line break reads as a space (as it is stored).
      onChange={event => setDraft(event.target.value.replace(/[\r\n]+/g, ' '))}
      onBlur={save}
      onKeyDown={event => {
        if (event.key === 'Enter') {
          event.preventDefault();
          save();
        }
      }}
    />
  );
}

/**
 * Cast → People in their life (cast-relationships.ts): what each other Cast is to them. Two-person
 * Day stills say it (siblings aren't a couple), and family never plays the partner in Suggestive,
 * Date night or the adult moods. Set on one, the other Cast gets the mirror, and the optional
 * one-line note about the pair is kept on both.
 */
export default function CastRelationshipsSection({
  character,
  onUpdated,
}: {
  character: CharacterRecord;
  onUpdated?: (character: CharacterRecord) => void;
}) {
  const all = useSyncExternalStore(subscribeCharacters, castListSnapshot, () => EMPTY);
  const others = all.filter(item => item.id !== character.id);
  if (!others.length) return null;
  return (
    <ToolSection
      title="People in their life"
      description="Who the rest of your Cast are to them, and a line about the two if you like (shown on both pages). Two-person Short stills say it, so a sister isn't drawn as a date — and family never plays the partner in Suggestive, Date night or the adult moods."
      data-testid="cast-relationships-section"
    >
      <div className="space-y-2">
        {others.map(other => {
          const kind = castRelationOf(character, other.id);
          const note = castRelationNoteOf(character, other.id) ?? '';
          return (
            <div
              key={other.id}
              className="flex flex-wrap items-center gap-3 text-sm"
              data-testid={`cast-relationship-${other.id}`}
            >
              <span className="w-40 truncate text-[var(--text-primary)]">{other.name}</span>
              <SelectInput
                aria-label={`What ${other.name} is to ${character.name}`}
                value={kind ?? ''}
                onChange={event => {
                  const next = saveCastRelationship(
                    character.id,
                    other.id,
                    (event.target.value || null) as CastRelationKind | null
                  );
                  if (next) onUpdated?.(next);
                }}
              >
                <option value="">—</option>
                {CAST_RELATION_KINDS.map(item => (
                  <option key={item.id} value={item.id}>
                    {item.label}
                  </option>
                ))}
              </SelectInput>
              {kind ? (
                <RelationNoteInput
                  key={note}
                  stored={note}
                  label={`A line about ${character.name} and ${other.name}`}
                  testId={`cast-relationship-note-${other.id}`}
                  onSave={value => {
                    const next = saveCastRelationship(character.id, other.id, kind, value);
                    if (next) onUpdated?.(next);
                  }}
                />
              ) : null}
            </div>
          );
        })}
      </div>
    </ToolSection>
  );
}

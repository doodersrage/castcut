'use client';

import { useState } from 'react';
import { Button } from '@/components/ui/Button';
import { confirmAction } from '@/components/ui/ConfirmDialog';
import { FieldLabel, TextArea, TextInput } from '@/components/ui/Field';
import { ToolSection } from '@/components/ui/ToolPageShell';
import {
  CAST_CHARACTER_LABELS,
  CHARACTER_HISTORY_MAX,
  CHARACTER_MANNER_MAX,
  CHARACTER_NEVER_MAX,
  CHARACTER_PERSONALITY_MAX,
  CHARACTER_SAMPLE_LINE_CHARS,
  CHARACTER_SAMPLE_LINES_MAX,
  CHARACTER_WANTS_MAX,
  castCharacterDraft,
  fillEmptyCharacterParts,
  normalizeCastCharacterDraft,
  normalizeCastCharacterProfile,
  withReplaced,
  type CastCharacterDraft,
  type CastCharacterProfile,
} from '@/lib/cast/character-profile';
import { normalizeCastSpeech, saveCastSpeech } from '@/lib/cast/speech';
import { getCharacter, type CharacterRecord } from '@/lib/character/os';
import {
  castBibleWriterAppearance,
  saveCastCharacterProfile,
  saveCastPersonality,
} from '@/lib/play/cast';
import { buildRoleplayRequestBody } from '@/lib/story/roleplay-play-core';
import { normalizeRoleplayContent, normalizeRoleplayTone } from '@/lib/story/roleplay';
import { loadSettingsCache } from '@/lib/settings/cache';

type ProfileText = 'history' | 'wants' | 'never';

const TEXT_PARTS: Array<{ key: ProfileText; max: number; rows: number; placeholder: string }> = [
  {
    key: 'history',
    max: CHARACTER_HISTORY_MAX,
    rows: 3,
    placeholder: 'Grew up over her parents’ bakery; left home at seventeen',
  },
  { key: 'wants', max: CHARACTER_WANTS_MAX, rows: 2, placeholder: 'To be taken seriously' },
  { key: 'never', max: CHARACTER_NEVER_MAX, rows: 2, placeholder: 'Lie to a child' },
];

/** The Character's parts as text, for the question that names what would be lost. */
function partText(draft: CastCharacterDraft, key: keyof CastCharacterDraft): string {
  const value = draft[key];
  return (Array.isArray(value) ? value.join(' / ') : (value ?? '')).trim();
}

/**
 * Cast → Bible → Character (Cast item 1): who they are, for the script, Short and Story writers —
 * personality (the bible's), how they talk (How they talk's manner), sample lines, history, wants
 * and what they would never do or say. Never read by still or clip prompts. Each part saves when
 * it loses focus. Suggest fills empty parts only; anything written is replaced only after a yes.
 */
export default function CastCharacterSection({
  character,
  onUpdated,
}: {
  character: CharacterRecord;
  onUpdated?: (character: CharacterRecord) => void;
}) {
  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const draft = castCharacterDraft(character);
  const profile = normalizeCastCharacterProfile(character.characterProfile) ?? {};
  const lines = Array.from(
    { length: CHARACTER_SAMPLE_LINES_MAX },
    (_, index) => profile.sampleLines?.[index] ?? ''
  );

  const done = (saved: CharacterRecord | undefined) => {
    if (saved) onUpdated?.(saved);
  };

  const saveProfile = (patch: CastCharacterProfile) => {
    const fresh = getCharacter(character.id);
    if (!fresh) return;
    const current = normalizeCastCharacterProfile(fresh.characterProfile) ?? {};
    done(saveCastCharacterProfile(character.id, { ...current, ...patch }));
  };

  const saveManner = (manner: string) => {
    const fresh = getCharacter(character.id);
    if (!fresh) return;
    done(saveCastSpeech(character.id, { ...(normalizeCastSpeech(fresh.speech) ?? {}), manner }));
  };

  /** Writes every part of `next` that differs from what the Cast has now. */
  const saveDraft = (next: CastCharacterDraft) => {
    const fresh = getCharacter(character.id);
    if (!fresh) return;
    const now = castCharacterDraft(fresh);
    if ((next.personality ?? '') !== (now.personality ?? '')) {
      done(saveCastPersonality(character.id, next.personality ?? ''));
    }
    if ((next.manner ?? '') !== (now.manner ?? '')) saveManner(next.manner ?? '');
    done(
      saveCastCharacterProfile(character.id, {
        sampleLines: next.sampleLines,
        history: next.history,
        wants: next.wants,
        never: next.never,
      })
    );
  };

  const suggest = async () => {
    setError(null);
    setStatus(null);
    setBusy(true);
    try {
      const fresh = getCharacter(character.id) ?? character;
      const current = castCharacterDraft(fresh);
      const body = buildRoleplayRequestBody({
        action: 'bio',
        shared: loadSettingsCache().shared,
        personaId: fresh.personaId?.trim() || '',
        customPersona: fresh.customPersona,
        characterName: fresh.characterName || fresh.name,
        extraHints: [castBibleWriterAppearance(fresh), fresh.notes?.trim()]
          .filter(Boolean)
          .join('\n'),
        setting: fresh.setting,
        tone: normalizeRoleplayTone(fresh.tone),
        content: normalizeRoleplayContent(fresh.content),
        allowGore: false,
        hasReferenceImage: false,
        isolatedSubject: false,
        lead: fresh,
      });
      const response = await fetch('/api/roleplay', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ ...body, action: 'character', characterDraft: current }),
      });
      const data = (await response.json()) as {
        character?: unknown;
        provider?: string;
        error?: string;
      };
      if (!response.ok) throw new Error(data.error ?? 'Could not suggest anything.');
      const suggestion = normalizeCastCharacterDraft(data.character);
      if (data.provider !== 'llm' || Object.keys(suggestion).length === 0) {
        throw new Error(
          'The writer (LLM) gave no answer — it is off or busy. Nothing was changed; try Suggest again.'
        );
      }
      const { filled, wouldReplace } = fillEmptyCharacterParts(current, suggestion);
      saveDraft(filled);
      if (wouldReplace.length === 0) {
        setStatus('Suggested — the empty parts are filled in.');
        return;
      }
      const replace = await confirmAction({
        title: 'Replace what you wrote?',
        body: (
          <div className="space-y-2">
            <p>The empty parts are filled in. Suggest also has new words for these:</p>
            <ul className="list-disc space-y-1 pl-5" data-testid="cast-character-replace-list">
              {wouldReplace.map(key => (
                <li key={key}>
                  <strong>{CAST_CHARACTER_LABELS[key]}</strong> — yours: “{partText(current, key)}”
                </li>
              ))}
            </ul>
          </div>
        ),
        confirmLabel: 'Replace',
        cancelLabel: 'Keep mine',
        tone: 'danger',
        testId: 'cast-character-replace',
      });
      if (replace) {
        saveDraft(withReplaced(filled, suggestion, wouldReplace));
        setStatus('Suggested — your parts were replaced.');
      } else {
        setStatus('Suggested — the empty parts are filled in; yours are kept.');
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not suggest anything.');
    } finally {
      setBusy(false);
    }
  };

  const clear = async () => {
    setError(null);
    setStatus(null);
    const written = (['sampleLines', 'history', 'wants', 'never'] as const).filter(key =>
      partText(draft, key)
    );
    if (written.length === 0) return;
    const yes = await confirmAction({
      title: 'Clear Who they are?',
      body: (
        <div className="space-y-2">
          <p>This deletes:</p>
          <ul className="list-disc space-y-1 pl-5" data-testid="cast-character-clear-list">
            {written.map(key => (
              <li key={key}>
                <strong>{CAST_CHARACTER_LABELS[key]}</strong>: “{partText(draft, key)}”
              </li>
            ))}
          </ul>
          <p>Personality and How they talk stay.</p>
        </div>
      ),
      confirmLabel: 'Clear',
      tone: 'danger',
      testId: 'cast-character-clear-confirm',
    });
    if (!yes) return;
    done(saveCastCharacterProfile(character.id, {}));
    setStatus('Cleared.');
  };

  return (
    <ToolSection
      title="Who they are"
      description="For the script, Short and Story writers. Pictures and clips never use it."
      data-testid="cast-character-section"
    >
      <div className="space-y-3">
        <label className="block space-y-1.5">
          <FieldLabel htmlFor="cast-character-personality">Personality</FieldLabel>
          <TextArea
            id="cast-character-personality"
            key={`personality:${draft.personality ?? ''}`}
            defaultValue={draft.personality ?? ''}
            rows={3}
            maxLength={CHARACTER_PERSONALITY_MAX}
            data-testid="cast-character-personality"
            onBlur={event => {
              if (event.target.value.trim() !== (draft.personality ?? '')) {
                done(saveCastPersonality(character.id, event.target.value));
              }
            }}
          />
          {/* One home (owner, 2026-12-15): this is bio.personality, the Character bible's own
              text — never a copy. */}
          <p className="type-caption text-[var(--text-muted)]">
            The Character bible&apos;s personality: a change here changes it there.
          </p>
        </label>
        <label className="block space-y-1.5">
          <FieldLabel htmlFor="cast-character-manner">How they talk</FieldLabel>
          <TextInput
            id="cast-character-manner"
            key={`manner:${draft.manner ?? ''}`}
            defaultValue={draft.manner ?? ''}
            maxLength={CHARACTER_MANNER_MAX}
            placeholder="says little, jokes when nervous"
            data-testid="cast-character-manner"
            onBlur={event => {
              if (event.target.value.trim() !== (draft.manner ?? '')) {
                saveManner(event.target.value);
              }
            }}
          />
          {/* One home: speech.manner, How they talk's "For the writer" — never a copy. */}
          <p className="type-caption text-[var(--text-muted)]">
            The same as How they talk → For the writer: a change here changes it there.
          </p>
        </label>
        <div className="space-y-1.5">
          <FieldLabel>Sample lines</FieldLabel>
          {lines.map((line, index) => (
            <TextInput
              key={`line-${index}:${line}`}
              defaultValue={line}
              maxLength={CHARACTER_SAMPLE_LINE_CHARS}
              aria-label={`Sample line ${index + 1}`}
              data-testid={`cast-character-line-${index}`}
              onBlur={event => {
                if (event.target.value.trim() === line) return;
                const next = [...lines];
                next[index] = event.target.value;
                saveProfile({ sampleLines: next });
              }}
            />
          ))}
        </div>
        {TEXT_PARTS.map(part => (
          <label key={part.key} className="block space-y-1.5">
            <FieldLabel htmlFor={`cast-character-${part.key}`}>
              {CAST_CHARACTER_LABELS[part.key]}
            </FieldLabel>
            <TextArea
              id={`cast-character-${part.key}`}
              key={`${part.key}:${profile[part.key] ?? ''}`}
              defaultValue={profile[part.key] ?? ''}
              rows={part.rows}
              maxLength={part.max}
              placeholder={part.placeholder}
              data-testid={`cast-character-${part.key}`}
              onBlur={event => {
                if (event.target.value.trim() !== (profile[part.key] ?? '')) {
                  saveProfile({ [part.key]: event.target.value });
                }
              }}
            />
          </label>
        ))}
        <div className="flex flex-wrap gap-2">
          <Button
            type="button"
            variant="primary"
            size="sm"
            loading={busy}
            loadingLabel="Suggesting"
            data-testid="cast-character-suggest"
            onClick={() => void suggest()}
          >
            Suggest
          </Button>
          <Button
            type="button"
            variant="ghost"
            size="sm"
            disabled={busy}
            data-testid="cast-character-clear"
            onClick={() => void clear()}
          >
            Clear
          </Button>
        </div>
        {error ? (
          <p
            className="type-caption text-[var(--tint-danger-text)]"
            data-testid="cast-character-error"
          >
            {error}
          </p>
        ) : null}
        {status ? (
          <p className="type-caption text-[var(--text-muted)]" data-testid="cast-character-status">
            {status}
          </p>
        ) : null}
      </div>
    </ToolSection>
  );
}

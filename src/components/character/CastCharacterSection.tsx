'use client';

import { useEffect, useRef, useState } from 'react';
import { Button } from '@/components/ui/Button';
import { confirmAction } from '@/components/ui/ConfirmDialog';
import { FieldLabel, TextArea, TextInput } from '@/components/ui/Field';
import {
  CAST_CHARACTER_LABELS,
  CHARACTER_HISTORY_MAX,
  CHARACTER_NEVER_MAX,
  CHARACTER_SAMPLE_LINE_CHARS,
  CHARACTER_WANTS_MAX,
  castCharacterDraft,
  cleanSampleLine,
  normalizeCastCharacterDraft,
  normalizeCastCharacterProfile,
  sameCharacterPart,
  sampleLineSlots,
  shownSampleLines,
  type CastCharacterDraft,
  type CastCharacterProfile,
} from '@/lib/cast/character-profile';
import { getCharacter, type CharacterRecord } from '@/lib/character/os';
import {
  castBibleWriterAppearance,
  fillCastCharacterFromSuggestion,
  replaceCastCharacterParts,
  saveCastCharacterProfile,
} from '@/lib/play/cast';
import { buildRoleplayRequestBody } from '@/lib/story/roleplay-play-core';
import { normalizeRoleplayContent, normalizeRoleplayTone } from '@/lib/story/roleplay';
import { loadSettingsCache } from '@/lib/settings/cache';

type ProfileText = 'history' | 'wants' | 'never';

/** What is typed and not saved yet, by field (a sample line by its number). */
type Typed = Partial<Record<ProfileText | number, string>>;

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
 * Saves the typed parts over what the Cast has now. Writes nothing when they say the same.
 * `arranged` is the sample lines by field after it: as typed, with the gaps the Cast doesn't keep.
 */
function saveTypedParts(
  castId: string,
  typed: Typed,
  arranged: readonly string[]
): { saved?: CharacterRecord; arranged: string[] } {
  const fresh = getCharacter(castId);
  const current = normalizeCastCharacterProfile(fresh?.characterProfile) ?? {};
  const lines = shownSampleLines(arranged, current.sampleLines).map((line, index) =>
    typed[index] === undefined ? line : cleanSampleLine(typed[index])
  );
  if (!fresh) return { arranged: lines };
  const next: CastCharacterProfile = { ...current, sampleLines: lines };
  for (const { key } of TEXT_PARTS) if (typed[key] !== undefined) next[key] = typed[key];
  const tidy = normalizeCastCharacterProfile(next) ?? {};
  const changed = (['sampleLines', 'history', 'wants', 'never'] as const).some(
    key => !sameCharacterPart(tidy[key], current[key])
  );
  return { saved: changed ? saveCastCharacterProfile(castId, next) : undefined, arranged: lines };
}

/**
 * Cast → Bible → Who they are (Cast item 1), inside the Character bible card under the bible text
 * (owner, 2026-12-15: layout A, one card): sample lines, history, wants and what they would never
 * do or say, for the script, Short and Story writers. The personality is the bible text's own
 * (changed with Edit bible) and the manner is How they talk's: Suggest reads both, and fills the
 * personality only when it is empty. Never read by still or clip prompts. Each part saves when it
 * loses focus. Suggest fills empty parts only; anything written is replaced only after a yes.
 *
 * What is being typed is the user's before it is saved (2026-12-22): a field shows it as typed
 * whatever the Cast gets meanwhile (Suggest, a sync), and it is saved before Suggest's answer is
 * filled in, and when the section goes away with the caret still in a field.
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
  const [typed, setTyped] = useState<Typed>({});
  const [arranged, setArranged] = useState(() => sampleLineSlots(profile.sampleLines));
  const lines = shownSampleLines(arranged, profile.sampleLines);
  // The same, for what runs outside a render: Suggest's answer and leaving the page.
  const typedRef = useRef<Typed>({});
  const arrangedRef = useRef(arranged);
  const shownRef = useRef(true);

  const done = (saved: CharacterRecord | undefined) => {
    if (saved) onUpdated?.(saved);
  };

  const type = (key: ProfileText | number, value: string | undefined) => {
    const next = { ...typedRef.current };
    if (value === undefined) delete next[key];
    else next[key] = value;
    typedRef.current = next;
    setTyped(next);
  };

  /** Saves what is typed and not saved yet; the record when that changed it. */
  const saveTyped = () => {
    const { saved, arranged: next } = saveTypedParts(
      character.id,
      typedRef.current,
      arrangedRef.current
    );
    arrangedRef.current = next;
    setArranged(next);
    return saved;
  };

  const leave = (key: ProfileText | number) => {
    if (typedRef.current[key] === undefined) return;
    const saved = saveTyped();
    type(key, undefined);
    done(saved);
  };

  const castId = character.id;
  useEffect(() => {
    shownRef.current = true;
    return () => {
      shownRef.current = false;
      saveTypedParts(castId, typedRef.current, arrangedRef.current);
    };
  }, [castId]);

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
        body: JSON.stringify({
          ...body,
          action: 'character',
          characterDraft: current,
          // With no bible there is no personality to fill (Suggest never makes a bible).
          askPersonality: Boolean(fresh.bio),
        }),
      });
      const data = (await response.json()) as {
        character?: unknown;
        provider?: string;
        error?: string;
      };
      if (!response.ok) throw new Error(data.error ?? 'Could not suggest anything.');
      const suggestion = normalizeCastCharacterDraft(data.character);
      if (!getCharacter(character.id)?.bio) delete suggestion.personality;
      if (data.provider !== 'llm' || Object.keys(suggestion).length === 0) {
        throw new Error(
          'The writer (LLM) gave no answer — it is off or busy. Nothing was changed; try Suggest again.'
        );
      }
      // Read again now (review: the Suggest race): only parts still empty are filled, and the
      // question shows what the user has now, the text still being typed included.
      if (shownRef.current) saveTyped();
      const result = fillCastCharacterFromSuggestion(character.id, suggestion);
      // Left meanwhile: the empty parts are filled, and nothing is asked on another page.
      if (!result || !shownRef.current) return;
      done(result.character);
      const { wouldReplace, shown } = result;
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
                  <strong>{CAST_CHARACTER_LABELS[key]}</strong> — yours: “{partText(shown, key)}”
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
        // Checked again: a part changed while the question was open is kept.
        const replaced = replaceCastCharacterParts(character.id, suggestion, wouldReplace, shown);
        if (replaced) done(replaced.character);
        setStatus(
          replaced?.skipped.length
            ? 'Suggested — replaced, except what you changed meanwhile.'
            : 'Suggested — your parts were replaced.'
        );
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
          <p>The personality stays.</p>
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
    <div
      id="cast-bible-character"
      className="mt-4 scroll-mt-32"
      data-testid="cast-character-section"
    >
      <h3 className="text-sm font-semibold text-[var(--text-primary)]">Who they are</h3>
      <p className="type-caption mb-2 text-[var(--text-muted)]">
        For the script, Short and Story writers. Pictures and clips never use it.
      </p>
      <div className="space-y-3">
        <div className="space-y-1.5">
          <FieldLabel>Sample lines</FieldLabel>
          {lines.map((line, index) => (
            <TextInput
              key={index}
              value={typed[index] ?? line}
              maxLength={CHARACTER_SAMPLE_LINE_CHARS}
              aria-label={`Sample line ${index + 1}`}
              data-testid={`cast-character-line-${index}`}
              onChange={event => type(index, event.target.value)}
              onBlur={() => leave(index)}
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
              value={typed[part.key] ?? profile[part.key] ?? ''}
              rows={part.rows}
              maxLength={part.max}
              placeholder={part.placeholder}
              data-testid={`cast-character-${part.key}`}
              onChange={event => type(part.key, event.target.value)}
              onBlur={() => leave(part.key)}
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
    </div>
  );
}

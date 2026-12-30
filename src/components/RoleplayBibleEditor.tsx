'use client';

import { UI_LABELS } from '@/lib/app/ui-labels';
import { useState } from 'react';
import { Button } from '@/components/ui/Button';
import { TextArea, TextInput } from '@/components/ui/Field';
import {
  isRoleplayBioComplete,
  readPastedRoleplayBio,
  roleplayBioFromFields,
  type RoleplayBio,
} from '@/lib/story/roleplay';

export default function RoleplayBibleEditor({
  initial,
  characterName,
  disabled,
  accentClass,
  applyLabel = 'Use this bible',
  onApply,
  onLeftOut,
}: {
  initial?: RoleplayBio | null;
  characterName?: string;
  disabled?: boolean;
  accentClass?: string;
  applyLabel?: string;
  onApply: (bio: RoleplayBio) => void;
  /** Each save: the pasted lines that found no field, none when every line was kept (#650). */
  onLeftOut?: (lines: string[]) => void;
}) {
  const [name, setName] = useState(initial?.name ?? characterName ?? '');
  const [look, setLook] = useState(initial?.look ?? '');
  const [personality, setPersonality] = useState(initial?.personality ?? '');
  const [catchphrase, setCatchphrase] = useState(initial?.catchphrase ?? '');
  const [paste, setPaste] = useState('');
  const [error, setError] = useState<string | null>(null);
  // The bible changed while the editor is open (Suggest filled the personality, a sync): the
  // fields still as they were opened follow it; what was typed stays.
  const [shown, setShown] = useState(initial);
  if (
    shown?.name !== initial?.name ||
    shown?.look !== initial?.look ||
    shown?.personality !== initial?.personality ||
    shown?.catchphrase !== initial?.catchphrase
  ) {
    setShown(initial);
    if (name === (shown?.name ?? characterName ?? '')) {
      setName(initial?.name ?? characterName ?? '');
    }
    if (look === (shown?.look ?? '')) setLook(initial?.look ?? '');
    if (personality === (shown?.personality ?? '')) setPersonality(initial?.personality ?? '');
    if (catchphrase === (shown?.catchphrase ?? '')) setCatchphrase(initial?.catchphrase ?? '');
  }

  const applyFromFields = () => {
    const bio = roleplayBioFromFields(
      { name, look, personality, catchphrase },
      initial,
      characterName
    );
    if (!bio) {
      setError('Need a name, look, and personality.');
      return;
    }
    setError(null);
    onApply(bio);
    onLeftOut?.([]);
  };

  const applyFromPaste = () => {
    const read = readPastedRoleplayBio(paste, name || characterName);
    if (!read || !isRoleplayBioComplete(read.bio)) {
      setError(
        'Paste a bible with a name, look, and personality — labeled lines or three paragraphs.'
      );
      return;
    }
    const { bio, leftOut } = read;
    setName(bio.name);
    setLook(bio.look);
    setPersonality(bio.personality);
    setCatchphrase(bio.catchphrase ?? '');
    setError(null);
    onApply(bio);
    onLeftOut?.(leftOut);
  };

  return (
    <div className="space-y-3">
      <div className="grid gap-3 sm:grid-cols-2">
        <label className="block space-y-1.5 text-sm sm:col-span-2">
          <span className="type-caption text-[var(--text-muted)]">Name</span>
          <TextInput
            name="roleplay-bible-name"
            autoComplete="off"
            autoCorrect="off"
            spellCheck={false}
            value={name}
            disabled={disabled}
            maxLength={40}
            placeholder="Your character’s name"
            onChange={event => setName(event.target.value)}
            className={accentClass}
          />
        </label>
        <label className="block space-y-1.5 text-sm sm:col-span-2">
          <span className="type-caption text-[var(--text-muted)]">{UI_LABELS.bibleLook}</span>
          <TextArea
            value={look}
            disabled={disabled}
            rows={2}
            placeholder="One visual sentence: body, clothes, colors, props"
            onChange={event => setLook(event.target.value)}
            className={accentClass}
          />
        </label>
        <label className="block space-y-1.5 text-sm sm:col-span-2">
          <span className="type-caption text-[var(--text-muted)]">Personality</span>
          <TextArea
            value={personality}
            disabled={disabled}
            rows={2}
            placeholder="How they talk and what they want"
            onChange={event => setPersonality(event.target.value)}
            className={accentClass}
          />
        </label>
        <label className="block space-y-1.5 text-sm sm:col-span-2">
          <span className="type-caption text-[var(--text-muted)]">Catchphrase (optional)</span>
          <TextArea
            value={catchphrase}
            disabled={disabled}
            rows={2}
            maxLength={160}
            placeholder="A line they keep saying"
            onChange={event => setCatchphrase(event.target.value)}
            className={accentClass}
          />
        </label>
      </div>
      <Button type="button" variant="secondary" disabled={disabled} onClick={applyFromFields}>
        {applyLabel}
      </Button>
      {/* Pasting is the rarer path — keep it folded under the fields. */}
      <details className="space-y-2" data-testid="bible-paste">
        <summary className="type-caption cursor-pointer text-[var(--text-muted)] hover:text-[var(--text-primary)]">
          Or paste a whole bible…
        </summary>
        <div className="mt-2 space-y-2">
          <label className="block space-y-1.5 text-sm">
            <span className="sr-only">Paste a bible</span>
            <TextArea
              value={paste}
              disabled={disabled}
              rows={4}
              placeholder={
                'Name: Mara Quill\nLook: ink-stained coat, satchel, gold-rim glasses\nPersonality: dry, loyal, always late\nCatchphrase: notes first'
              }
              onChange={event => setPaste(event.target.value)}
              className={accentClass}
            />
          </label>
          <Button
            type="button"
            variant="ghost"
            disabled={disabled || !paste.trim()}
            onClick={applyFromPaste}
          >
            Use pasted bible
          </Button>
        </div>
      </details>
      {error ? <p className="text-xs text-[var(--tint-danger-text)]">{error}</p> : null}
    </div>
  );
}

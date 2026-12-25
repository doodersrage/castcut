'use client';

import { useState } from 'react';
import { Button } from '@/components/ui/Button';
import { DangerAction } from '@/components/ui/clickables';
import { loseWithUndo } from '@/components/ui/confirm-loss';
import { castUndoLoss, listFullUndoText, restoreListItem } from '@/lib/character/cast-loss';
import { pushAppToast } from '@/lib/app/toast';
import { TextInput } from '@/components/ui/Field';
import { ToolSection } from '@/components/ui/ToolPageShell';
import {
  CAST_CATCHPHRASES_MAX,
  CAST_MANNER_MAX,
  CAST_PRONUNCIATIONS_MAX,
  normalizeCastSpeech,
  pronounceLine,
  saveCastSpeech,
  type CastSpeech,
} from '@/lib/cast/speech';
import { getCharacter, type CharacterRecord } from '@/lib/character/os';

/**
 * Cast → How they talk (cast-speech.ts): sounds-like spellings for words the clip voice gets
 * wrong (only the clip prompt changes; the line and captions keep the real spelling), and
 * their own lines, offered as one tap beside a clip's line.
 */
export default function CastSpeechSection({
  character,
  onUpdated,
}: {
  character: CharacterRecord;
  onUpdated?: (character: CharacterRecord) => void;
}) {
  const speech = normalizeCastSpeech(character.speech) ?? {};
  const pronunciations = speech.pronunciations ?? [];
  const catchphrases = speech.catchphrases ?? [];
  const [word, setWord] = useState('');
  const [sayAs, setSayAs] = useState('');
  const [phrase, setPhrase] = useState('');
  // Only what was typed: the box follows the stored text otherwise, so clicking in and out after
  // a sync can't put older text back (#644).
  const [typedManner, setTypedManner] = useState<string | null>(null);
  const manner = typedManner ?? speech.manner ?? '';
  const saveManner = () => {
    if (typedManner === null) return;
    setTypedManner(null);
    if (typedManner.trim() === (speech.manner ?? '')) return;
    save({ ...speech, manner: typedManner });
  };
  const save = (next: CastSpeech) => {
    const saved = saveCastSpeech(character.id, next);
    if (saved) onUpdated?.(saved);
  };
  // Speech as stored now, for Undo: a click-time copy would bring back items removed since.
  const castId = character.id;
  const currentSpeech = (): CastSpeech => normalizeCastSpeech(getCharacter(castId)?.speech) ?? {};
  const addPronunciation = () => {
    if (!word.trim() || !sayAs.trim()) return;
    save({ ...speech, pronunciations: [...pronunciations, { word, sayAs }] });
    setWord('');
    setSayAs('');
  };
  const addPhrase = () => {
    if (!phrase.trim()) return;
    save({ ...speech, catchphrases: [...catchphrases, phrase] });
    setPhrase('');
  };
  const example = pronunciations.length
    ? `“${pronunciations[0]!.word} is here” is said as “${pronounceLine(`${pronunciations[0]!.word} is here`, pronunciations)}”.`
    : '';

  return (
    <ToolSection
      title="How they talk"
      description="Words the clip voice says wrong, spelled the way they sound — only what the voice reads changes, the line and captions keep the real spelling. Their own lines show as one tap beside a clip's line."
      data-testid="cast-speech-section"
    >
      <div className="space-y-4">
        <div className="space-y-2">
          <p className="text-sm font-medium text-[var(--text-primary)]">Say it like</p>
          {pronunciations.map(item => (
            <div key={item.word} className="flex flex-wrap items-center gap-2 text-sm">
              <span className="text-[var(--text-primary)]">{item.word}</span>
              <span className="text-[var(--text-muted)]">→</span>
              <span className="text-[var(--text-secondary)]">{item.sayAs}</span>
              <DangerAction
                // Acts with Undo via loseWithUndo.
                confirm={null}
                onClick={() => {
                  const snapshot = { ...item };
                  const index = pronunciations.findIndex(other => other.word === item.word);
                  void loseWithUndo({
                    act: () => {
                      const now = currentSpeech();
                      save({
                        ...now,
                        pronunciations: (now.pronunciations ?? []).filter(
                          other => other.word !== snapshot.word
                        ),
                      });
                    },
                    undo: () => {
                      const now = currentSpeech();
                      const { list, outcome } = restoreListItem(
                        now.pronunciations ?? [],
                        snapshot,
                        Math.max(0, index),
                        (a, b) => a.word === b.word,
                        CAST_PRONUNCIATIONS_MAX
                      );
                      if (outcome === 'full') {
                        pushAppToast({
                          text: listFullUndoText(
                            `the pronunciation for “${snapshot.word}”`,
                            CAST_PRONUNCIATIONS_MAX,
                            'pronunciations'
                          ),
                          tone: 'danger',
                        });
                      }
                      if (outcome === 'restored') save({ ...now, pronunciations: list });
                    },
                    ...castUndoLoss({
                      text: `Removed pronunciation for “${item.word}”`,
                      what: 'Remove',
                      lost: `the pronunciation for “${item.word}”`,
                      confirmLabel: 'Remove',
                      testId: 'cast-pronunciation-remove-question',
                    }),
                  });
                }}
              >
                Remove
              </DangerAction>
            </div>
          ))}
          {pronunciations.length < CAST_PRONUNCIATIONS_MAX ? (
            <div className="grid grid-cols-1 items-center gap-2 sm:grid-cols-[minmax(0,1fr)_minmax(0,1fr)_auto]">
              <TextInput
                className="min-w-0"
                aria-label="Word"
                placeholder="Siobhan"
                value={word}
                onChange={event => setWord(event.target.value)}
              />
              <TextInput
                className="min-w-0"
                aria-label="Say it as"
                placeholder="Shiv-awn"
                value={sayAs}
                onChange={event => setSayAs(event.target.value)}
                onKeyDown={event => {
                  if (event.key === 'Enter') addPronunciation();
                }}
              />
              <Button
                size="sm"
                variant="secondary"
                disabled={!word.trim() || !sayAs.trim()}
                onClick={addPronunciation}
              >
                Add
              </Button>
            </div>
          ) : null}
          {example ? <p className="type-caption text-[var(--text-muted)]">{example}</p> : null}
        </div>
        <div className="space-y-2">
          <p className="text-sm font-medium text-[var(--text-primary)]">For the writer</p>
          <TextInput
            aria-label="How they talk, for the writer"
            placeholder="says little, jokes when nervous, never finishes a sentence"
            maxLength={CAST_MANNER_MAX}
            value={manner}
            data-testid="cast-speech-manner"
            onChange={event => setTypedManner(event.target.value)}
            onBlur={saveManner}
            onKeyDown={event => {
              if (event.key === 'Enter') saveManner();
            }}
          />
          <p className="type-caption text-[var(--text-muted)]">
            A manner in a few words — the script writer writes their lines that way. Leave out
            accents and phrases to repeat: it overdoes them.
          </p>
        </div>
        <div className="space-y-2">
          <p className="text-sm font-medium text-[var(--text-primary)]">Their lines</p>
          {catchphrases.map(item => (
            <div key={item} className="flex flex-wrap items-center gap-2 text-sm">
              <span className="text-[var(--text-secondary)]">“{item}”</span>
              <DangerAction
                // Acts with Undo via loseWithUndo.
                confirm={null}
                onClick={() => {
                  const index = catchphrases.indexOf(item);
                  void loseWithUndo({
                    act: () => {
                      const now = currentSpeech();
                      save({
                        ...now,
                        catchphrases: (now.catchphrases ?? []).filter(other => other !== item),
                      });
                    },
                    undo: () => {
                      const now = currentSpeech();
                      const { list, outcome } = restoreListItem(
                        now.catchphrases ?? [],
                        item,
                        Math.max(0, index),
                        (a, b) => a === b,
                        CAST_CATCHPHRASES_MAX
                      );
                      if (outcome === 'full') {
                        pushAppToast({
                          text: listFullUndoText(
                            `the line “${item}”`,
                            CAST_CATCHPHRASES_MAX,
                            'lines'
                          ),
                          tone: 'danger',
                        });
                      }
                      if (outcome === 'restored') save({ ...now, catchphrases: list });
                    },
                    ...castUndoLoss({
                      text: `Removed line “${item}”`,
                      what: 'Remove',
                      lost: `the line “${item}”`,
                      confirmLabel: 'Remove',
                      testId: 'cast-catchphrase-remove-question',
                    }),
                  });
                }}
              >
                Remove
              </DangerAction>
            </div>
          ))}
          {catchphrases.length < CAST_CATCHPHRASES_MAX ? (
            <div className="grid grid-cols-1 items-center gap-2 sm:grid-cols-[minmax(0,1fr)_auto]">
              <TextInput
                className="min-w-0"
                aria-label="A line they'd say"
                placeholder="Okay, but hear me out."
                value={phrase}
                onChange={event => setPhrase(event.target.value)}
                onKeyDown={event => {
                  if (event.key === 'Enter') addPhrase();
                }}
              />
              <Button size="sm" variant="secondary" disabled={!phrase.trim()} onClick={addPhrase}>
                Add
              </Button>
            </div>
          ) : null}
        </div>
      </div>
    </ToolSection>
  );
}

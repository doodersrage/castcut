'use client';

import { UI_LABELS } from '@/lib/app/ui-labels';
import { useEffect, useState } from 'react';
import { fetchComfyLoraInventory } from '@/lib/comfyui/object-info-cache';
import { LTX25_ID_LORA } from '@/lib/video/ltx25-renderer';
import { Button } from '@/components/ui/Button';
import { DangerAction } from '@/components/ui/clickables';
import { loseWithUndo } from '@/components/ui/confirm-loss';
import { castUndoLoss } from '@/lib/character/cast-loss';
import { ToolSection } from '@/components/ui/ToolPageShell';
import { castVoiceOf, saveCastVoice, setCastVoiceSteer, shiftCastVoice } from '@/lib/cast/voice';
import { CAST_ACCENTS, normalizeCastSpeech, saveCastSpeech } from '@/lib/cast/speech';
import { voiceGivenNoteText } from '@/lib/cast/voice-given';
import { getCharacter, type CharacterRecord } from '@/lib/character/os';
import {
  CastVoiceAuditionButton,
  CastVoiceAuditions,
  CastVoiceNote,
  CastVoiceOwnRecording,
  castVoiceSampleSrc,
  useCastVoiceChoices,
} from '@/components/character/CastVoiceChoices';

/**
 * Cast → Voice: hear the Cast in four kinds of voice (short LTX-2.5 clips of them saying hello),
 * keep one, nudge it deeper or higher. Talking clips speak in the kept voice: MiniMax-H3 from its
 * voice clip, LTX-2.5 from its sample as reference tokens (M11 T16–T17); Steer adds the ID-LoRA.
 */
export default function CastVoiceSection({
  character,
  onUpdated,
}: {
  character: CharacterRecord;
  onUpdated?: (character: CharacterRecord) => void;
}) {
  const voice = castVoiceOf(character.id);
  const choices = useCastVoiceChoices(character, onUpdated);
  const { accent, busy, setBusy, setNote, refresh } = choices;
  const givenNote = character.voiceGivenNote;
  // Without the ID-LoRA a kept voice changes nothing (the clips skip it) — say so.
  const [idLora, setIdLora] = useState<boolean | null>(null);
  useEffect(() => {
    let cancelled = false;
    void fetchComfyLoraInventory()
      .then(loras => {
        if (!cancelled && loras) {
          setIdLora(loras.some(name => name.split(/[\\/]/).pop() === LTX25_ID_LORA));
        }
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, []);

  const shift = async (direction: 'deeper' | 'higher') => {
    setBusy(true);
    const error = await shiftCastVoice(character.id, direction);
    setBusy(false);
    setNote(error ?? (direction === 'deeper' ? 'A little deeper.' : 'A little higher.'));
    refresh();
  };

  return (
    <ToolSection
      title={UI_LABELS.castVoiceSection}
      description="What they sound like in talking clips (a line on a moment in Short or a Story scene). Hear four voices and keep one — every later talking clip speaks in it."
      data-testid="cast-voice-section"
    >
      <div className="space-y-3">
        {idLora === false && voice?.steer ? (
          <p
            className="type-caption text-[var(--tint-warning-text)]"
            data-testid="cast-voice-needs-lora"
          >
            Steer needs the LTX ID-LoRA — install “LTX ID-LoRA (Cast voices)” under Settings →
            ComfyUI → Models. Without it, clips still speak in this voice.
          </p>
        ) : null}
        {givenNote ? (
          <p
            className="type-caption text-[var(--tint-warning-text)]"
            data-testid="cast-voice-given-note"
          >
            {voiceGivenNoteText(givenNote)}
          </p>
        ) : null}
        {voice?.fromFile ? (
          <p className="type-caption text-[var(--text-muted)]">
            From your recording: {voice.fromFile}
          </p>
        ) : null}
        {voice ? (
          <div className="flex flex-wrap items-center gap-2" data-testid="cast-voice-current">
            <audio
              controls
              preload="none"
              className="h-9 max-w-full"
              src={castVoiceSampleSrc(voice.sample)}
            />
            <Button size="sm" variant="ghost" disabled={busy} onClick={() => void shift('deeper')}>
              Deeper
            </Button>
            <Button size="sm" variant="ghost" disabled={busy} onClick={() => void shift('higher')}>
              Higher
            </Button>
            <label className="type-caption flex items-center gap-2 text-[var(--text-secondary)]">
              <input
                type="checkbox"
                checked={voice.steer === true}
                data-testid="cast-voice-steer"
                onChange={event => {
                  setCastVoiceSteer(character.id, event.target.checked);
                  refresh();
                }}
              />
              Steer harder on LTX-2.5 (the ID-LoRA — can warp a face)
            </label>
            <DangerAction
              // Acts with Undo via loseWithUndo.
              confirm={null}
              busy={busy}
              testId="cast-voice-remove"
              onClick={() => {
                const previous = structuredClone(voice);
                const castId = character.id;
                void loseWithUndo({
                  act: () => {
                    saveCastVoice(castId, null);
                    setNote('Voice removed — each talking clip picks its own.');
                    refresh();
                  },
                  undo: () => {
                    saveCastVoice(castId, previous);
                    setNote('Voice put back.');
                    refresh();
                  },
                  ...castUndoLoss({
                    text: 'Removed voice',
                    what: 'Remove',
                    lost: `${character.name}’s kept voice`,
                    kept: 'Each talking clip will pick its own.',
                    confirmLabel: 'Remove',
                    testId: 'cast-voice-remove-question',
                  }),
                });
              }}
            >
              Remove
            </DangerAction>
          </div>
        ) : (
          <p className="type-caption text-[var(--text-muted)]">
            No voice kept yet — each talking clip picks its own.
          </p>
        )}
        <label className="type-caption flex flex-wrap items-center gap-2 text-[var(--text-secondary)]">
          Accent
          <select
            className="ui-select h-8 text-sm"
            value={accent ?? ''}
            data-testid="cast-voice-accent"
            onChange={event => {
              const next = event.target.value || undefined;
              saveCastSpeech(character.id, {
                ...normalizeCastSpeech(getCharacter(character.id)?.speech),
                accent: next,
              });
              setNote(
                next
                  ? `${next} accent — auditions use it, and Short and Story talking clips are told it.${voice ? ' Hear other voices to keep one that has it.' : ''}`
                  : 'No accent — each voice speaks as it comes.'
              );
              refresh();
            }}
          >
            <option value="">None</option>
            {CAST_ACCENTS.map(name => (
              <option key={name} value={name}>
                {name}
              </option>
            ))}
          </select>
        </label>
        <CastVoiceAuditionButton choices={choices} />
        <CastVoiceOwnRecording choices={choices} />
        <CastVoiceAuditions choices={choices} />
        <CastVoiceNote choices={choices} />
      </div>
    </ToolSection>
  );
}

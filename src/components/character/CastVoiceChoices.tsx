'use client';

import { useRef, useState } from 'react';
import { Button } from '@/components/ui/Button';
import { CardAction, MainButton, StepButton } from '@/components/ui/clickables';
import {
  CAST_VOICE_AUDITION_COUNT,
  CAST_VOICE_AUDITIONS,
  castVoiceOf,
  requestCastVoiceAudition,
  takeCastVoiceFromClip,
  takeCastVoiceFromFile,
} from '@/lib/cast/voice';
import { castAccent } from '@/lib/cast/speech';
import { getCharacter, type CharacterRecord } from '@/lib/character/os';
import { resolveFittingPlateFromCharacter } from '@/lib/character/plate';

type Audition = { index: number; url?: string; error?: string };

/**
 * Choosing a Cast member's voice: four auditions to hear and keep one of, or their own recording
 * (uploaded or recorded here). Cast → Voice (CastVoiceSection) and the voices given before an
 * episode run (GivenVoicesList) both use it — one copy of the flow.
 */
export function useCastVoiceChoices(
  character: CharacterRecord,
  onUpdated?: (character: CharacterRecord) => void
) {
  const accent = castAccent(character.id);
  const lead: 'woman' | 'man' = character.traits?.sex === 'man' ? 'man' : 'woman';
  const plate = resolveFittingPlateFromCharacter(character);
  const plateUrl = plate?.originalUrl?.trim() || plate?.imageUrl?.trim() || '';
  const [auditions, setAuditions] = useState<Audition[]>([]);
  const [running, setRunning] = useState(false);
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState<string | null>(null);
  const [recording, setRecording] = useState(false);

  const refresh = () => {
    const next = getCharacter(character.id);
    if (next) onUpdated?.(next);
  };
  const audition = async () => {
    setRunning(true);
    setNote(null);
    setAuditions([]);
    for (let index = 0; index < CAST_VOICE_AUDITION_COUNT; index += 1) {
      setAuditions(previous => [...previous, { index }]);
      try {
        const url = await requestCastVoiceAudition({
          plateUrl,
          name: character.name,
          lead,
          index,
          accent,
        });
        setAuditions(previous =>
          previous.map(item => (item.index === index ? { index, url } : item))
        );
      } catch (error) {
        const message = error instanceof Error ? error.message : 'The audition did not render.';
        setAuditions(previous =>
          previous.map(item => (item.index === index ? { index, error: message } : item))
        );
        break;
      }
    }
    setRunning(false);
  };
  const keep = async (url: string) => {
    setBusy(true);
    const error = await takeCastVoiceFromClip({ castId: character.id, clipUrl: url });
    setBusy(false);
    setNote(error ?? 'Voice kept — their talking clips speak in it from now on.');
    refresh();
  };
  const keepRecording = async (file: File) => {
    setBusy(true);
    setNote(null);
    const error = await takeCastVoiceFromFile({ castId: character.id, file });
    setBusy(false);
    setNote(error ?? 'Your recording is kept — their talking clips speak in it from now on.');
    refresh();
  };
  // Record in the browser (needs a microphone and https or localhost).
  const canRecord =
    typeof window !== 'undefined' &&
    typeof MediaRecorder !== 'undefined' &&
    Boolean(navigator.mediaDevices?.getUserMedia);
  const record = async () => {
    setNote(null);
    let stream: MediaStream;
    try {
      stream = await navigator.mediaDevices.getUserMedia({ audio: true });
    } catch {
      setNote('No microphone — allow it in the browser, or upload a recording instead.');
      return;
    }
    const recorder = new MediaRecorder(stream);
    const chunks: Blob[] = [];
    recorder.ondataavailable = event => chunks.push(event.data);
    recorder.onstop = () => {
      stream.getTracks().forEach(track => track.stop());
      setRecording(false);
      const blob = new Blob(chunks, { type: recorder.mimeType || 'audio/webm' });
      void keepRecording(new File([blob], 'my-voice.webm', { type: blob.type }));
    };
    setRecording(true);
    recorder.start();
    // A little over the 5 s sample, so the first words' lead-in can be trimmed.
    window.setTimeout(() => recorder.state !== 'inactive' && recorder.stop(), 6500);
  };

  return {
    character,
    accent,
    lead,
    plateUrl,
    auditions,
    running,
    busy,
    setBusy,
    note,
    setNote,
    recording,
    canRecord,
    refresh,
    audition,
    keep,
    keepRecording,
    record,
  };
}

export type CastVoiceChoicesState = ReturnType<typeof useCastVoiceChoices>;

/** The kept voice's sample, to play (ComfyUI's input folder). */
export function castVoiceSampleSrc(sample: string): string {
  return `/api/comfyui/view?${new URLSearchParams({ filename: sample, type: 'input' }).toString()}`;
}

/** The audition button; without a picture of them it can't run, and says why beside it. */
export function CastVoiceAuditionButton({ choices }: { choices: CastVoiceChoicesState }) {
  const voice = castVoiceOf(choices.character.id);
  const noPicture = !choices.plateUrl;
  return (
    <div className="flex flex-wrap items-center gap-2">
      {voice ? (
        <StepButton
          size="sm"
          loading={choices.running}
          loadingLabel="Rendering auditions"
          busy={choices.busy}
          disabledReason={noPicture ? 'Give this Cast a picture first.' : undefined}
          aria-describedby={
            noPicture ? `cast-voice-needs-picture-${choices.character.id}` : undefined
          }
          testId="cast-voice-audition"
          onClick={() => void choices.audition()}
        >
          Hear other voices
        </StepButton>
      ) : (
        <MainButton
          size="sm"
          loading={choices.running}
          loadingLabel="Rendering auditions"
          busy={choices.busy}
          disabledReason={noPicture ? 'Give this Cast a picture first.' : undefined}
          aria-describedby={
            noPicture ? `cast-voice-needs-picture-${choices.character.id}` : undefined
          }
          testId="cast-voice-audition"
          onClick={() => void choices.audition()}
        >
          Audition voices
        </MainButton>
      )}
      {noPicture ? (
        <span
          id={`cast-voice-needs-picture-${choices.character.id}`}
          className="type-caption text-[var(--text-muted)]"
          data-testid="cast-voice-needs-picture"
        >
          Needs a picture of them first
        </span>
      ) : null}
    </div>
  );
}

/** "Use my own recording" (a file) or Record (the microphone), with what makes a good one. */
export function CastVoiceOwnRecording({ choices }: { choices: CastVoiceChoicesState }) {
  const fileRef = useRef<HTMLInputElement>(null);
  return (
    <div className="space-y-1" data-testid="cast-voice-own">
      <div className="flex flex-wrap items-center gap-2">
        <StepButton
          size="sm"
          busy={choices.busy || choices.recording}
          testId="cast-voice-upload"
          onClick={() => fileRef.current?.click()}
        >
          Use my own recording
        </StepButton>
        {choices.canRecord ? (
          <CardAction
            label="Record"
            loading={choices.recording}
            loadingLabel="Recording — talk for 6 seconds"
            busy={choices.busy}
            testId="cast-voice-record"
            onClick={() => void choices.record()}
          />
        ) : null}
        <input
          ref={fileRef}
          type="file"
          accept="audio/*,video/*"
          className="hidden"
          data-testid="cast-voice-file"
          onChange={event => {
            const file = event.target.files?.[0];
            event.target.value = '';
            if (file) void choices.keepRecording(file);
          }}
        />
      </div>
      <p className="type-caption text-[var(--text-muted)]">
        About 5 seconds of one person talking, no music — the first 5 s of speech is used. Use your
        own voice, or one you have permission to use.
      </p>
    </div>
  );
}

/** The four auditions as they render, each with Use this voice. */
export function CastVoiceAuditions({ choices }: { choices: CastVoiceChoicesState }) {
  if (!choices.auditions.length) return null;
  return (
    <ul className="grid grid-cols-2 gap-3 md:grid-cols-4" data-testid="cast-voice-auditions">
      {choices.auditions.map(item => (
        <li key={item.index} className="space-y-1.5">
          <p className="type-caption text-[var(--text-muted)]">
            {CAST_VOICE_AUDITIONS[choices.lead][item.index]}
            {choices.accent ? `, ${choices.accent}` : ''}
          </p>
          {item.url ? (
            <>
              <video
                controls
                playsInline
                preload="metadata"
                // #t: show the first frame instead of a black box before it plays.
                src={`${item.url}#t=0.1`}
                className="aspect-[3/4] max-h-72 w-full rounded-[var(--radius-md)] bg-black object-contain"
              />
              <Button
                size="sm"
                variant="secondary"
                disabled={choices.busy}
                title={choices.busy ? 'Wait for the voice step to finish.' : undefined}
                data-testid={`cast-voice-keep-${item.index}`}
                onClick={() => void choices.keep(item.url!)}
              >
                Use this voice
              </Button>
            </>
          ) : item.error ? (
            <p className="type-caption text-[var(--tint-danger-text)]" role="alert">
              {item.error}
            </p>
          ) : (
            <p className="type-caption text-[var(--text-muted)]">Rendering… (about a minute)</p>
          )}
        </li>
      ))}
    </ul>
  );
}

/** What the last choice did. */
export function CastVoiceNote({ choices }: { choices: CastVoiceChoicesState }) {
  return choices.note ? (
    <p
      className="type-caption text-[var(--text-muted)]"
      role="status"
      data-testid="cast-voice-note"
    >
      {choices.note}
    </p>
  ) : null;
}

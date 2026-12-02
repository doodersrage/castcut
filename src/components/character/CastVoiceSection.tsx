'use client';

import { useEffect, useRef, useState } from 'react';
import { fetchComfyLoraInventory } from '@/lib/comfyui/object-info-cache';
import { LTX25_ID_LORA } from '@/lib/video/ltx25-renderer';
import { Button } from '@/components/ui/Button';
import { ToolSection } from '@/components/ui/ToolPageShell';
import {
  CAST_VOICE_AUDITION_COUNT,
  CAST_VOICE_AUDITIONS,
  castVoiceOf,
  requestCastVoiceAudition,
  saveCastVoice,
  setCastVoiceSteer,
  shiftCastVoice,
  takeCastVoiceFromClip,
  takeCastVoiceFromFile,
} from '@/lib/cast/voice';
import { CAST_ACCENTS, castAccent, normalizeCastSpeech, saveCastSpeech } from '@/lib/cast/speech';
import { getCharacter, type CharacterRecord } from '@/lib/character/os';
import { resolveFittingPlateFromCharacter } from '@/lib/character/plate';

type Audition = { index: number; url?: string; error?: string };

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
  const accent = castAccent(character.id);
  const lead = character.traits?.sex === 'man' ? 'man' : 'woman';
  const plate = resolveFittingPlateFromCharacter(character);
  const plateUrl = plate?.originalUrl?.trim() || plate?.imageUrl?.trim() || '';
  const [auditions, setAuditions] = useState<Audition[]>([]);
  const [running, setRunning] = useState(false);
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState<string | null>(null);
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
  const fileRef = useRef<HTMLInputElement>(null);
  const keepRecording = async (file: File) => {
    setBusy(true);
    setNote(null);
    const error = await takeCastVoiceFromFile({ castId: character.id, file });
    setBusy(false);
    setNote(error ?? 'Your recording is kept — their talking clips speak in it from now on.');
    refresh();
  };
  // Record in the browser (needs a microphone and https or localhost).
  const [recording, setRecording] = useState(false);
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
  const shift = async (direction: 'deeper' | 'higher') => {
    setBusy(true);
    const error = await shiftCastVoice(character.id, direction);
    setBusy(false);
    setNote(error ?? (direction === 'deeper' ? 'A little deeper.' : 'A little higher.'));
    refresh();
  };

  return (
    <ToolSection
      title="Voice"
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
              src={`/api/comfyui/view?${new URLSearchParams({ filename: voice.sample, type: 'input' }).toString()}`}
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
            <Button
              size="sm"
              variant="ghost"
              disabled={busy}
              data-testid="cast-voice-remove"
              onClick={() => {
                saveCastVoice(character.id, null);
                setNote('Voice removed — each talking clip picks its own.');
                refresh();
              }}
            >
              Remove
            </Button>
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
        <Button
          size="sm"
          variant={voice ? 'secondary' : 'primary'}
          loading={running}
          loadingLabel="Rendering auditions"
          disabled={running || busy || !plateUrl}
          title={plateUrl ? undefined : 'Give this Cast a picture first.'}
          data-testid="cast-voice-audition"
          onClick={() => void audition()}
        >
          {voice ? 'Hear other voices' : 'Audition voices'}
        </Button>
        <div className="space-y-1" data-testid="cast-voice-own">
          <div className="flex flex-wrap items-center gap-2">
            <Button
              size="sm"
              variant="secondary"
              disabled={busy || recording}
              data-testid="cast-voice-upload"
              onClick={() => fileRef.current?.click()}
            >
              Use my own recording
            </Button>
            {canRecord ? (
              <Button
                size="sm"
                variant="ghost"
                loading={recording}
                loadingLabel="Recording — talk for 6 seconds"
                disabled={busy || recording}
                data-testid="cast-voice-record"
                onClick={() => void record()}
              >
                Record
              </Button>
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
                if (file) void keepRecording(file);
              }}
            />
          </div>
          <p className="type-caption text-[var(--text-muted)]">
            About 5 seconds of one person talking, no music — the first 5 s of speech is used. Use
            your own voice, or one you have permission to use.
          </p>
        </div>
        {auditions.length > 0 ? (
          <ul className="grid grid-cols-2 gap-3 md:grid-cols-4" data-testid="cast-voice-auditions">
            {auditions.map(item => (
              <li key={item.index} className="space-y-1.5">
                <p className="type-caption text-[var(--text-muted)]">
                  {CAST_VOICE_AUDITIONS[lead][item.index]}
                  {accent ? `, ${accent}` : ''}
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
                      disabled={busy}
                      data-testid={`cast-voice-keep-${item.index}`}
                      onClick={() => void keep(item.url!)}
                    >
                      Use this voice
                    </Button>
                  </>
                ) : item.error ? (
                  <p className="type-caption text-[var(--tint-danger-text)]" role="alert">
                    {item.error}
                  </p>
                ) : (
                  <p className="type-caption text-[var(--text-muted)]">
                    Rendering… (about a minute)
                  </p>
                )}
              </li>
            ))}
          </ul>
        ) : null}
        {note ? (
          <p
            className="type-caption text-[var(--text-muted)]"
            role="status"
            data-testid="cast-voice-note"
          >
            {note}
          </p>
        ) : null}
      </div>
    </ToolSection>
  );
}

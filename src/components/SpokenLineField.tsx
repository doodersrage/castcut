'use client';

import { useEffect, useRef, useState } from 'react';
import { CardAction } from '@/components/ui/clickables';
import { TextInput } from '@/components/ui/Field';
import {
  normalizeSpokenLine,
  ROOM_SOUND_UNDER_TALKING,
  SPOKEN_LINE_MAX_CHARS,
  SPOKEN_LINE_TONES,
  type SpokenLineTone,
} from '@/lib/video/ltx25-renderer';
import { DEFAULT_VIDEO_TOOL_CACHE, loadToolSettings, saveToolSettings } from '@/lib/settings/cache';

/**
 * What the lead says in a clip (Story scene / Day slot). A line makes Animate render a talking
 * clip on LTX-2.5 — the words spoken to the camera, lip-synced, saved with sound. Saves on blur
 * or Enter. A suggestion (the Story writer's, or "Suggest a line" from the LLM) is one tap — a
 * clip only talks when the player puts a line in.
 */
export default function SpokenLineField({
  line,
  disabled = false,
  onSave,
  testId = 'spoken-line',
  hasVoice = false,
  suggestion,
  onSuggest,
  note,
  fullFrame = false,
  onFullFrameChange,
  reply,
  onReplySave,
  onSuggestReply,
  tone,
  onToneChange,
  catchphrases,
}: {
  line?: string;
  disabled?: boolean;
  onSave: (line: string) => void;
  testId?: string;
  /** The Cast has a voice sample — say the line will use it. */
  hasVoice?: boolean;
  /** A line already written for this scene (Story's writer). */
  suggestion?: string;
  /** Ask for a fresh line (LLM). Rejects with a message to show. */
  onSuggest?: () => Promise<string>;
  /** A caveat under the field (e.g. clips here render without sound). */
  note?: string;
  /** Keep the whole still for the talking clip (else it starts chest-up when the face is small). */
  fullFrame?: boolean;
  onFullFrameChange?: (fullFrame: boolean) => void;
  /** Two-person stills: what the other person answers (a one-shot conversation). */
  reply?: string;
  onReplySave?: (reply: string) => void;
  /** Ask for the other person's answer to the line (LLM). */
  onSuggestReply?: (line: string) => Promise<string>;
  /** How the line is said (unset = natural). */
  tone?: SpokenLineTone;
  onToneChange?: (tone: SpokenLineTone) => void;
  /** The Cast's own lines (Cast → Voice), each one tap (cast-speech.ts). */
  catchphrases?: string[];
}) {
  const [value, setValue] = useState(line ?? '');
  // The line changed from outside (its Scene's shot put back on the card, saved on another page):
  // shown — unless something typed here is still waiting to be saved. Kept as it was, a blur
  // saved the old words back over the new line (Scene revisions, 2026-12-07).
  const [shownLine, setShownLine] = useState(line ?? '');
  if ((line ?? '') !== shownLine) {
    setShownLine(line ?? '');
    if (value === shownLine) setValue(line ?? '');
  }
  const [roomSound, setRoomSound] = useState(
    () => loadToolSettings('video', DEFAULT_VIDEO_TOOL_CACHE).talkAmbience !== false
  );
  const inputRef = useRef<HTMLInputElement>(null);
  const replyRef = useRef<HTMLInputElement>(null);
  const [replyValue, setReplyValue] = useState(reply ?? '');
  const [shownReply, setShownReply] = useState(reply ?? '');
  if ((reply ?? '') !== shownReply) {
    setShownReply(reply ?? '');
    if (replyValue === shownReply) setReplyValue(reply ?? '');
  }
  const mountedRef = useRef(true);
  const latestValueRef = useRef(value);
  const latestLineRef = useRef(line ?? '');
  const latestReplyRef = useRef(replyValue);
  const latestReplyPropRef = useRef(reply ?? '');
  useEffect(() => {
    latestValueRef.current = value;
    latestLineRef.current = line ?? '';
    latestReplyRef.current = replyValue;
    latestReplyPropRef.current = reply ?? '';
  });
  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);
  const commitReply = (raw = replyValue) => {
    const next = normalizeSpokenLine(raw);
    setReplyValue(next);
    if (next !== (reply ?? '')) onReplySave?.(next);
  };
  const askReply = async () => {
    if (!onSuggestReply || !value.trim()) return;
    const before = replyValue;
    const beforeProp = reply ?? '';
    setAsking(true);
    setError(null);
    try {
      const next = await onSuggestReply(value.trim());
      if (
        !mountedRef.current ||
        latestReplyRef.current !== before ||
        latestReplyPropRef.current !== beforeProp
      ) {
        if (mountedRef.current) setError('Reply changed while writing — suggestion not used.');
        return;
      }
      commitReply(next);
    } catch (err) {
      if (mountedRef.current) {
        setError(err instanceof Error ? err.message : 'Could not suggest a reply.');
      }
    } finally {
      if (mountedRef.current) {
        refocusRef.current = replyRef;
        setAsking(false);
      }
    }
  };
  const [asking, setAsking] = useState(false);
  // Focus to restore after writing: done after the re-render that enables the field (a
  // requestAnimationFrame could run first and focus a still-disabled input).
  const refocusRef = useRef<typeof inputRef | null>(null);
  useEffect(() => {
    if (asking || !refocusRef.current) return;
    refocusRef.current.current?.focus();
    refocusRef.current = null;
  }, [asking]);
  const [error, setError] = useState<string | null>(null);
  const commit = (raw = value) => {
    const next = normalizeSpokenLine(raw);
    setValue(next);
    if (next !== (line ?? '')) onSave(next);
  };
  const offered = suggestion?.trim() && suggestion.trim() !== value.trim() ? suggestion.trim() : '';
  const ask = async () => {
    if (!onSuggest) return;
    const before = value;
    const beforeProp = line ?? '';
    setAsking(true);
    setError(null);
    try {
      const next = await onSuggest();
      if (
        !mountedRef.current ||
        latestValueRef.current !== before ||
        latestLineRef.current !== beforeProp
      ) {
        if (mountedRef.current) setError('Line changed while writing — suggestion not used.');
        return;
      }
      commit(next);
    } catch (err) {
      if (mountedRef.current) {
        setError(err instanceof Error ? err.message : 'Could not suggest a line.');
      }
    } finally {
      if (mountedRef.current) {
        // The tapped button was disabled while writing, which drops focus out of the sheet (and
        // Escape stops closing it) — put it back in the field once it is enabled again.
        refocusRef.current = inputRef;
        setAsking(false);
      }
    }
  };
  return (
    <div className="space-y-1" data-testid={testId}>
      <label className="type-caption block text-[var(--text-muted)]" htmlFor={`${testId}-input`}>
        Line in the clip (optional)
      </label>
      <TextInput
        ref={inputRef}
        id={`${testId}-input`}
        value={value}
        disabled={disabled || asking}
        maxLength={SPOKEN_LINE_MAX_CHARS + 10}
        placeholder="Honestly? Best part of my day."
        data-testid={`${testId}-input`}
        data-unsaved-text={value !== (line ?? '') || undefined}
        onChange={event => setValue(event.target.value)}
        onBlur={() => commit()}
        onKeyDown={event => {
          if (event.key === 'Enter') {
            event.preventDefault();
            commit();
          }
        }}
      />
      {catchphrases?.some(phrase => phrase.trim() && phrase.trim() !== value.trim()) ? (
        <div className="flex flex-wrap items-center gap-2" data-testid={`${testId}-catchphrases`}>
          {catchphrases
            .filter(phrase => phrase.trim() && phrase.trim() !== value.trim())
            .map(phrase => (
              <CardAction
                key={phrase}
                label={`“${phrase}”`}
                busy={disabled || asking}
                title="One of their lines"
                className="max-w-full"
                onClick={() => commit(phrase)}
              />
            ))}
        </div>
      ) : null}
      {offered || onSuggest ? (
        <div className="flex flex-wrap items-center gap-2">
          {offered ? (
            <CardAction
              label={`Use “${offered}”`}
              busy={disabled || asking}
              title="Use this line"
              className="max-w-full"
              testId={`${testId}-use-suggestion`}
              onClick={() => commit(offered)}
            />
          ) : null}
          {onSuggest ? (
            <CardAction
              label={value.trim() ? 'Another line' : 'Suggest a line'}
              busy={disabled || asking}
              loading={asking}
              loadingLabel="Writing a line…"
              testId={`${testId}-suggest`}
              onClick={() => void ask()}
            />
          ) : null}
          {value.trim() ? (
            <CardAction
              label="No line"
              busy={disabled || asking}
              testId={`${testId}-clear`}
              onClick={() => commit('')}
            />
          ) : null}
        </div>
      ) : null}
      {error ? (
        <p className="type-caption text-[var(--tint-danger-text)]" role="alert">
          {error}
        </p>
      ) : null}
      {note ? <p className="type-caption text-[var(--text-muted)]">{note}</p> : null}
      {onToneChange && value.trim() ? (
        <label
          className="flex items-center gap-2 type-caption text-[var(--text-muted)]"
          data-testid={`${testId}-tone`}
        >
          How it&apos;s said
          <select
            disabled={disabled || asking}
            className="rounded-[var(--radius-sm)] border border-[var(--border-subtle)] bg-[var(--bg-base)] px-2 py-1 text-[var(--text-primary)]"
            value={tone ?? 'natural'}
            data-testid={`${testId}-tone-select`}
            onChange={event => onToneChange(event.target.value as SpokenLineTone)}
          >
            {SPOKEN_LINE_TONES.map(option => (
              <option key={option.id} value={option.id}>
                {option.label}
              </option>
            ))}
          </select>
        </label>
      ) : null}
      {onReplySave && value.trim() ? (
        <div className="space-y-1">
          <label
            className="type-caption block text-[var(--text-muted)]"
            htmlFor={`${testId}-reply-input`}
          >
            Their reply (two-person stills — a conversation in one shot)
          </label>
          <TextInput
            ref={replyRef}
            id={`${testId}-reply-input`}
            value={replyValue}
            disabled={disabled || asking}
            maxLength={SPOKEN_LINE_MAX_CHARS + 10}
            placeholder="Only because you were snoring."
            data-testid={`${testId}-reply-input`}
            data-unsaved-text={replyValue !== (reply ?? '') || undefined}
            onChange={event => setReplyValue(event.target.value)}
            onBlur={() => commitReply()}
            onKeyDown={event => {
              if (event.key === 'Enter') {
                event.preventDefault();
                commitReply();
              }
            }}
          />
          {onSuggestReply ? (
            <CardAction
              label={replyValue.trim() ? 'Another reply' : 'Suggest a reply'}
              busy={disabled || asking}
              loading={asking}
              loadingLabel="Writing…"
              testId={`${testId}-suggest-reply`}
              onClick={() => void askReply()}
            />
          ) : null}
        </div>
      ) : null}
      {onFullFrameChange && value.trim() ? (
        <label className="type-caption flex items-center gap-2 text-[var(--text-secondary)]">
          <input
            type="checkbox"
            checked={fullFrame}
            disabled={disabled}
            data-testid={`${testId}-full-frame`}
            onChange={event => onFullFrameChange(event.target.checked)}
          />
          Keep the full frame (a small face lip-syncs less clearly)
        </label>
      ) : null}
      {ROOM_SOUND_UNDER_TALKING && value.trim() ? (
        <label className="type-caption flex items-center gap-2 text-[var(--text-secondary)]">
          <input
            type="checkbox"
            checked={roomSound}
            disabled={disabled}
            data-testid={`${testId}-room-sound`}
            onChange={event => {
              const next = event.target.checked;
              setRoomSound(next);
              // One setting for every talking clip (Video talkAmbience).
              saveToolSettings('video', {
                ...loadToolSettings('video', DEFAULT_VIDEO_TOOL_CACHE),
                talkAmbience: next,
              });
            }}
          />
          Room sound under the voice (the place&rsquo;s sounds, quietly — all talking clips)
        </label>
      ) : null}
      <p className="type-caption text-[var(--text-muted)]">
        {value.trim()
          ? `Animate makes a talking clip: they say this to the camera, with sound (LTX-2.5, about 5 s)${hasVoice ? ', in their voice' : ''}. ${fullFrame ? 'Starts from the whole still.' : 'Starts chest-up when the face is small in the still, so the lips can be read.'}`
          : 'Add a few words and Animate makes a talking clip with sound.'}
      </p>
    </div>
  );
}

'use client';

import { useState } from 'react';
import { Button } from '@/components/ui/Button';
import {
  CastVoiceAuditionButton,
  CastVoiceAuditions,
  CastVoiceNote,
  CastVoiceOwnRecording,
  castVoiceSampleSrc,
  useCastVoiceChoices,
} from '@/components/character/CastVoiceChoices';
import { castVoiceOf } from '@/lib/cast/voice';
import { getCharacter, type CharacterRecord } from '@/lib/character/os';

/** One member given a voice: hear it, or hear others / use a recording as on Cast → Voice. */
function GivenVoice({ member }: { member: CharacterRecord }) {
  const [record, setRecord] = useState(member);
  const choices = useCastVoiceChoices(record, setRecord);
  const voice = castVoiceOf(record.id);
  return (
    <li
      className="space-y-1.5 rounded-[var(--radius-sm)] border border-[var(--border-subtle)] p-2"
      data-testid={`script-autopilot-voice-${record.id}`}
    >
      <div className="flex flex-wrap items-center gap-2">
        <span className="type-caption font-medium">{record.name}</span>
        {voice ? (
          <audio
            controls
            preload="none"
            className="h-9 max-w-full"
            aria-label={`${record.name}’s voice`}
            src={castVoiceSampleSrc(voice.sample)}
          />
        ) : (
          <span className="type-caption text-[var(--text-muted)]">
            No voice kept — their lines are read in a new voice each time.
          </span>
        )}
      </div>
      {record.voiceGivenNote ? (
        <p className="type-caption text-[var(--text-muted)]">
          They had talking clips made without a voice: their Cast page says those may sound
          different.
        </p>
      ) : null}
      <div className="flex flex-wrap items-start gap-2">
        <CastVoiceAuditionButton choices={choices} />
        <CastVoiceOwnRecording choices={choices} />
      </div>
      <CastVoiceAuditions choices={choices} />
      <CastVoiceNote choices={choices} />
    </li>
  );
}

/**
 * The episode autopilot: who was just given a voice (the base voice Cut would give them,
 * cast/voice-given.ts), each to hear — or change, as on the Cast page. `waiting` (the run makes
 * talking clips): before the run, and Start the run accepts the voices as they are then. Else on
 * the started run (stills only), until Done: a voice changed before the cut is read again.
 */
export function GivenVoicesList({
  memberIds,
  waiting,
  onStart,
  onStop,
}: {
  memberIds: readonly string[];
  waiting: boolean;
  onStart: () => void;
  /** Don't render it (waiting), or Done. */
  onStop: () => void;
}) {
  const members = memberIds
    .map(id => getCharacter(id))
    .filter((member): member is CharacterRecord => Boolean(member));
  return (
    <div className="space-y-1.5" data-testid="script-autopilot-voices">
      <p className="type-caption font-medium">
        {members.length === 1 ? 'One Cast member was' : `${members.length} Cast members were`} given
        a voice for this episode — their talking clips and read lines will speak in it.{' '}
        {waiting
          ? `Hear ${members.length === 1 ? 'it' : 'them'}, change any, then start the run.`
          : `The run has started (stills only): change any before the cut and their lines are read again in the new voice.`}
      </p>
      <ul className="space-y-1.5">
        {members.map(member => (
          <GivenVoice key={member.id} member={member} />
        ))}
      </ul>
      <div className="flex flex-wrap gap-2">
        {waiting ? (
          <>
            <Button
              size="sm"
              variant="primary"
              data-testid="script-autopilot-voices-start"
              onClick={onStart}
            >
              Start the run
            </Button>
            <Button
              size="sm"
              variant="ghost"
              data-testid="script-autopilot-voices-stop"
              onClick={onStop}
            >
              Don’t render it
            </Button>
          </>
        ) : (
          <Button
            size="sm"
            variant="ghost"
            data-testid="script-autopilot-voices-done"
            onClick={onStop}
          >
            Done
          </Button>
        )}
      </div>
    </div>
  );
}

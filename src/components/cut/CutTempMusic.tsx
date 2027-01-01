'use client';

import { useMemo, useState } from 'react';
import { Button } from '@/components/ui/Button';
import { formatCutTime, type CutPreviewLoaded } from '@/hooks/useCutPreview';
import {
  cutTempMusicCues,
  makeTempMusic,
  TEMP_MUSIC_CUE_PREFIX,
} from '@/lib/film/temp-music-client';
import {
  CUT_EFFECTS_MAX,
  cutEffectsBatchFits,
  type CutEffect,
  type CutSoundOptions,
} from '@/lib/video/cut-sound';

/**
 * Cut → Music by scene (temp-music.ts): where the film's feeling turns — happy, then sad, then
 * tense — a cue in that style for each stretch (ACE-Step, about 10 s to render each), a long
 * stretch in two-minute pieces, placed at its start as music: each fades in and ducks under the
 * lines like the music track (Part 19 G4). For one feeling over a short film, Score this film.
 */
export default function CutTempMusic({
  loaded,
  feelingOf,
  sound,
  disabled,
  onAdd,
  onReplace,
}: {
  loaded: CutPreviewLoaded | null;
  /** A shot's feeling in words: its story state's emotion, else its beat. */
  feelingOf: (key: string) => string;
  sound?: CutSoundOptions | null;
  disabled?: boolean;
  onAdd: (id: string, effect: Partial<CutEffect>) => void;
  /** The cues made before taken off, once the first new one is ready. */
  onReplace?: () => void;
}) {
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const cues = useMemo(
    () => (loaded ? cutTempMusicCues(loaded, feelingOf) : []),
    [feelingOf, loaded]
  );
  if (!loaded || !cues.length) return null;
  const makeAll = async () => {
    setError(null);
    const keptCount = (sound?.effects ?? []).filter(
      effect => !effect.id.startsWith(TEMP_MUSIC_CUE_PREFIX)
    ).length;
    const { fit, skipped } = cutEffectsBatchFits(keptCount, cues.length);
    if (fit === 0) {
      setError(
        `This cut already has ${CUT_EFFECTS_MAX} other sounds, the limit. Remove one before making music cues.`
      );
      return;
    }
    const result = await makeTempMusic(cues.slice(0, fit), onAdd, setBusy, onReplace);
    if (result.error) setError(result.error);
    else if (skipped > 0)
      setError(
        `${skipped} music cue${skipped === 1 ? '' : 's'} didn’t fit within the ${CUT_EFFECTS_MAX}-sound limit and ${skipped === 1 ? 'was' : 'were'} not made.`
      );
    setBusy(null);
  };
  return (
    <section className="mt-3 space-y-1.5" data-testid="cut-temp-music">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="type-caption font-medium">Music by scene · {cues.length} cues</p>
        <Button
          size="sm"
          variant="secondary"
          disabled={disabled || busy !== null}
          data-testid="cut-temp-music-make"
          title="A cue in each stretch's style (ACE-Step), placed at its start — each fades in and ducks under the lines like the music track"
          onClick={() => void makeAll()}
        >
          {busy ?? 'Make the cues'}
        </Button>
      </div>
      <ol className="space-y-0.5">
        {cues.map(cue => (
          <li
            key={`${cue.tone}-${cue.atSec}`}
            className="type-caption text-[var(--text-secondary)]"
          >
            <span className="tabular-nums text-[var(--text-muted)]">
              {formatCutTime(cue.atSec)}
            </span>{' '}
            {cue.tone} · {Math.round(cue.seconds)} s ·{' '}
            {cue.shots.length ? cue.shots.join(', ') : 'carries on'}
          </li>
        ))}
      </ol>
      {error ? <p className="type-caption text-[var(--tint-danger-text)]">{error}</p> : null}
    </section>
  );
}

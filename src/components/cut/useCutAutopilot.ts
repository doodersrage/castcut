'use client';

import { useEffect, useRef, useState } from 'react';
import { usePathname, useRouter, useSearchParams } from 'next/navigation';
import type { CutPreviewLoaded } from '@/hooks/useCutPreview';
import type { useCutRoom } from '@/hooks/useCutRoom';
import {
  cutTempMusicCues,
  makeTempMusic,
  TEMP_MUSIC_CUE_PREFIX,
} from '@/lib/film/temp-music-client';
import { cutEffectsBatchFits } from '@/lib/video/cut-sound';
import { filmShapeOf } from '@/lib/video/resolution';

type CutRoomView = ReturnType<typeof useCutRoom>;

/**
 * The episode autopilot's cut (episode-autopilot.ts): a run that finished with "cut the film when
 * it's done" opens Cut with ?autocut=1, and this cuts it as the guide says — the lines read on the
 * stills, the stills widened for a wide film, music by scene, then Cut film (shots its checks
 * flagged are cut anyway: the run listed them to look at). Once: the URL forgets autocut, so a
 * reload doesn't cut again. Returns what it is doing, for the status line.
 */
export function useCutAutopilot(input: {
  vm: CutRoomView;
  loaded: CutPreviewLoaded | null;
  feelingOf: (key: string) => string;
}): string | null {
  const { vm, loaded, feelingOf } = input;
  const params = useSearchParams();
  const router = useRouter();
  const pathname = usePathname();
  const stage = useRef<'idle' | 'options' | 'music' | 'cut' | 'done'>('idle');
  const [note, setNote] = useState<string | null>(null);
  /** Skipped / limit / stopped music note kept through cutting and the final message (#838). */
  const [musicNote, setMusicNote] = useState<string | null>(null);
  /** Cut film was asked for (the last step). */
  const [cutting, setCutting] = useState(false);
  /** The music is in: cut on the next render, whose cutFilm has it. */
  const [readyToCut, setReadyToCut] = useState(false);
  const wanted = params.get('autocut') === '1';

  // 1. The episode's options, and the URL without autocut.
  const { mounted, shots, options, setOptions } = vm;
  useEffect(() => {
    if (!wanted || !mounted || stage.current !== 'idle' || !shots.length) return;
    stage.current = 'options';
    setOptions({
      ...options,
      readLines: true,
      ...(filmShapeOf(options) === 'wide' ? { widen: true } : {}),
    });
    setNote('Autopilot: laying out the episode…');
    const next = new URLSearchParams(params.toString());
    next.delete('autocut');
    router.replace(`${pathname}?${next.toString()}`);
  }, [mounted, options, params, pathname, router, setOptions, shots.length, wanted]);

  // 2. Music by scene once the monitor has the cut laid out, then Cut film.
  const { setEffect, clearTempMusicCues, cutFilm } = vm;
  const { otherWords } = vm.shortCheck;
  useEffect(() => {
    if (stage.current !== 'options' || !loaded) return;
    stage.current = 'music';
    void (async () => {
      const cues = cutTempMusicCues(loaded, feelingOf);
      const keptCount = (options.sound?.effects ?? []).filter(
        effect => !effect.id.startsWith(TEMP_MUSIC_CUE_PREFIX)
      ).length;
      const { fit, skipped } = cutEffectsBatchFits(keptCount, cues.length);
      if (cues.length && fit === 0) {
        const msg = `This cut already has ${keptCount} other sounds, the limit — cutting without music by scene.`;
        setMusicNote(msg);
        setNote(`Autopilot: ${msg}`);
      } else if (fit > 0) {
        const made = await makeTempMusic(
          cues.slice(0, fit),
          (id, effect) => setEffect(id, effect, true),
          label => setNote(`Autopilot: music by scene — ${label}`),
          clearTempMusicCues
        );
        if (made.error) {
          const msg = `Music stopped (${made.error}) — cutting without the rest.`;
          setMusicNote(msg);
          setNote(`Autopilot: ${msg}`);
        } else if (skipped > 0) {
          const msg = `${skipped} music cue${skipped === 1 ? '' : 's'} didn’t fit within the 60-sound limit and ${skipped === 1 ? 'was' : 'were'} not made.`;
          setMusicNote(msg);
          setNote(`Autopilot: ${msg}`);
        }
      }
      setReadyToCut(true);
    })();
  }, [clearTempMusicCues, feelingOf, loaded, setEffect]);

  // 2a. Nobody may be here to answer Cut film's question: it waits for the button, and says so.
  useEffect(() => {
    if (readyToCut && otherWords && stage.current === 'music') stage.current = 'done';
  }, [otherWords, readyToCut]);

  // 2b. Cut film — from the render after the music: the cutFilm this effect started with had
  // the options from before the cues (the film went out with no music, CI 2026-11-07).
  useEffect(() => {
    if (!readyToCut || stage.current !== 'music') return;
    stage.current = 'cut';
    setNote(
      `Autopilot: cutting the film — reading the lines, widening the stills…${musicNote ? ` ${musicNote}` : ''}`
    );
    setCutting(true);
    void cutFilm();
  }, [cutFilm, musicNote, readyToCut]);

  // 3. The pre-cut check found shots to look at: the run listed them already — cut anyway.
  const { problems, resolveProblems, cutDone, error } = vm;
  useEffect(() => {
    if (stage.current === 'cut' && problems?.length) void resolveProblems('cut-anyway');
  }, [problems, resolveProblems]);

  // 4. Done (or not).
  const tail = musicNote ? ` ${musicNote}` : '';
  if (cutting && cutDone) return `Autopilot: the episode is cut — it is in Your films.${tail}`;
  if (cutting && error) return `Autopilot: the cut stopped — ${error}${tail}`;
  if (readyToCut && !cutting)
    return otherWords && !cutDone
      ? `Autopilot: the film isn’t made. ${otherWords} Press Cut film to decide.`
      : null;
  return note;
}

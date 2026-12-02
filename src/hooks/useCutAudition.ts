'use client';

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { useCutPreview } from '@/hooks/useCutPreview';
import type { useCutRoom } from '@/hooks/useCutRoom';
import { auditionCutShot, cutAuditionStep, cutAuditionTrimNote } from '@/lib/film/cut-audition';
import { probeMediaDurationSec } from '@/lib/film/cut-media';
import type { RelinkMedia } from '@/lib/film/cut-missing';
import { cutShotRange } from '@/lib/film/cut-transport';

type CutRoomVm = ReturnType<typeof useCutRoom>;
type CutPreview = ReturnType<typeof useCutPreview>;
type Loop = { from: number; to: number } | null;

type AuditionState = {
  key: string;
  takes: RelinkMedia[];
  /** The take on trial; 0 is the one the shot started on. */
  index: number;
  /** Each clip's length (null: unknown), read before it is tried — its trim is fitted to it. */
  durations: Record<string, number | null>;
  /** The monitor as it was, put back when the audition ends. */
  before: { loop: Loop; playing: boolean };
};

/**
 * Audition takes in place (cut-audition.ts): T tries the shot's next take (Shift+T the one
 * before) while the monitor loops it with a second either side; Enter keeps it, Escape goes back
 * to the take it started on. Nothing is saved until a take is kept — then as one Undo step.
 */
export function useCutAudition(
  vm: Pick<CutRoomVm, 'auditionTakesFor' | 'relink' | 'previewShots' | 'options'>
) {
  const [state, setState] = useState<AuditionState | null>(null);
  const stateRef = useRef<AuditionState | null>(null);
  useEffect(() => {
    stateRef.current = state;
  }, [state]);
  const { auditionTakesFor, relink, previewShots, options } = vm;
  // The take each press asks for, ahead of a clip's length being read (quick presses add up).
  const wantRef = useRef(0);

  const take = state ? state.takes[state.index] : undefined;
  const trial = useMemo(() => {
    if (!state || state.index === 0 || !take) return null;
    return auditionCutShot({
      shots: previewShots,
      edits: options.shotEdits,
      key: state.key,
      media: take,
      durationSec: state.durations[take.url] ?? null,
    });
  }, [options.shotEdits, previewShots, state, take]);

  const goTo = useCallback(async (index: number) => {
    const now = stateRef.current;
    if (!now) return;
    wantRef.current = index;
    const media = now.takes[index];
    let sec: number | null | undefined;
    if (media?.kind === 'clip' && !(media.url in now.durations)) {
      sec = await probeMediaDurationSec(media.url, 'video').catch(() => null);
    }
    setState(previous => {
      if (!previous || previous.key !== now.key || wantRef.current !== index) return previous;
      return {
        ...previous,
        index,
        ...(sec !== undefined && media
          ? { durations: { ...previous.durations, [media.url]: sec } }
          : {}),
      };
    });
  }, []);

  /**
   * Try the take `delta` away on shot `key`: starts an audition there (the monitor's loop and
   * play state are kept to put back), or moves along the one running. False when the shot has
   * no other take.
   */
  const step = useCallback(
    (key: string, delta: -1 | 1, monitor: { loop: Loop; playing: boolean }): boolean => {
      const now = stateRef.current;
      if (now && now.key === key) {
        void goTo(cutAuditionStep(wantRef.current, now.takes.length, delta));
        return true;
      }
      const takes = auditionTakesFor(key);
      if (takes.length < 2) return false;
      const next: AuditionState = {
        key,
        takes,
        index: 0,
        durations: {},
        before: now ? now.before : monitor,
      };
      stateRef.current = next;
      wantRef.current = 0;
      setState(next);
      void goTo(cutAuditionStep(0, takes.length, delta));
      return true;
    },
    [auditionTakesFor, goTo]
  );

  /** Back to the take the shot started on: nothing changes. */
  const cancel = useCallback(() => {
    stateRef.current = null;
    setState(null);
  }, []);

  /** Keep the take on trial (one Undo step; the one it started on: nothing changes). */
  const keep = useCallback(async () => {
    const now = stateRef.current;
    if (!now) return;
    const media = now.takes[now.index];
    if (now.index > 0 && media) {
      const note = trial ? cutAuditionTrimNote(trial.trim) : '';
      await relink(
        now.key,
        media,
        `Take ${now.index + 1} of ${now.takes.length} is used here${note ? ` — ${note}` : ''}. ` +
          'Undo puts the earlier take back.'
      );
    }
    if (stateRef.current?.key === now.key) {
      stateRef.current = null;
      setState(null);
    }
  }, [relink, trial]);

  return {
    /** The shot being auditioned, or null. */
    key: state?.key ?? null,
    index: state?.index ?? 0,
    count: state?.takes.length ?? 0,
    take,
    before: state?.before ?? null,
    /** What trying this take did to the shot's trim ('' when nothing). */
    trimNote: trial ? cutAuditionTrimNote(trial.trim) : '',
    /** The monitor's shots and options while a take is on trial (null: the cut as it is). */
    trial,
    step,
    cancel,
    keep,
  };
}

export type CutAudition = ReturnType<typeof useCutAudition>;

/**
 * The monitor during an audition: it loops the shot with a second either side and plays; when
 * the audition ends, the loop and play state it had come back.
 */
export function useCutAuditionMonitor(audition: CutAudition, preview: CutPreview) {
  const { key, before } = audition;
  const { loaded, total, setLoop, seek, play, pause } = preview;
  const range = loaded && key ? cutShotRange(loaded, key) : null;
  const from = range ? Math.max(0, range.from - 1) : null;
  const to = range ? Math.min(total, range.to + 1) : null;
  const started = useRef<string | null>(null);
  const restore = useRef(before);
  useEffect(() => {
    if (before) restore.current = before;
  }, [before]);
  useEffect(() => {
    if (!key || from === null || to === null) return;
    setLoop({ from, to });
    if (started.current !== key) {
      started.current = key;
      seek(from);
      play();
    }
  }, [from, key, play, seek, setLoop, to]);
  useEffect(() => {
    if (key || started.current === null) return;
    started.current = null;
    const was = restore.current;
    setLoop(was?.loop ?? null);
    if (!was?.playing) pause();
  }, [key, pause, setLoop]);
}

'use client';

import { useCallback, useState } from 'react';
import { withCutShotEdit } from '@/lib/film/cut-plan';
import type { FilmCutOptionsValue } from '@/components/FilmCutOptionsControls';

/**
 * The Cut room's picked shots: Shift- / Ctrl-click adds or removes one (the shot under the
 * playhead joins the first pick), a plain click clears them, Delete or "Leave them out" leaves
 * them all out, Escape clears.
 */
export function useCutSelection(input: {
  options: FilmCutOptionsValue;
  setOptions: (next: FilmCutOptionsValue) => void;
  /** The shot list keys in their shown order. */
  order: string[];
}) {
  const { options, setOptions, order } = input;
  const [selected, setSelected] = useState<string[]>([]);
  /** A click on a shot: with `add`, it joins (or leaves) the picked shots; without, they clear. */
  const toggle = useCallback(
    (key: string, add: boolean, activeKey: string | null) =>
      setSelected(list =>
        add
          ? list.includes(key)
            ? list.filter(entry => entry !== key)
            : [...(list.length ? list : activeKey ? [activeKey] : []), key]
          : []
      ),
    []
  );
  const clear = useCallback(() => setSelected([]), []);
  /** Leave every picked shot out of the cut, then clear the pick (one Undo step). */
  const leaveOut = useCallback(() => {
    let shotEdits = options.shotEdits;
    for (const key of selected) {
      shotEdits = withCutShotEdit(shotEdits, order, key, { include: false });
    }
    setOptions({ ...options, shotEdits });
    setSelected([]);
  }, [options, order, selected, setOptions]);
  return { selected, toggle, clear, leaveOut };
}

export type CutSelection = ReturnType<typeof useCutSelection>;

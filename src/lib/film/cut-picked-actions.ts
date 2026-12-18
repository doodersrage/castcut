/**
 * Why each of Cut's picked-shot actions can't apply right now (null: it can). The toolbar shows
 * the reason in a tooltip on the disabled action (CutPickedToolbar). The wording is the one the
 * page used before: the hint under the tools, the Try takes title, and the errors the New take and
 * Bridge handlers in useCutRoom set after a click (those stay as a backstop).
 */

export const CUT_PICKED_ACTIONS = [
  'tryTakes',
  'newTake',
  'duplicate',
  'bridge',
  'split',
  'speed',
  'freeze',
  'extend',
  'generate',
] as const;

export type CutPickedAction = (typeof CUT_PICKED_ACTIONS)[number];

export type CutPickedActionReasons = Record<CutPickedAction, string | null>;

export const CUT_PICKED_REASONS = {
  busy: 'Waiting for the cut to finish.',
  pick: 'Pick a shot in the list or on the timeline to use these.',
  still: 'Split, speed, freeze and longer work on a clip — this shot is a still.',
  playhead:
    'Move the playhead into the clip (not its first or last moment) to split or change speed there.',
  noTakes: 'This shot has no other take to try (its shot’s takes and the ones it had before)',
  notRendered: 'Only a shot rendered here (Short, Story or Generate) can take a new take.',
  lastShot: 'A bridge needs a shot after this one in the film.',
} as const;

export type CutPickedActionState = {
  /** The cut is being assembled or checked. */
  busy: boolean;
  /** The picked shot (under the playhead), or null. */
  activeKey: string | null;
  /** The picked shot is a clip (not a still). */
  activeIsClip: boolean;
  /** The playhead is inside the clip, clear of its ends (cutSplitPoint is not null). */
  canSplit: boolean;
  /** Takes the picked shot can try (its own included); Try takes needs 2. */
  takeCount: number;
  /** An included shot follows the picked one in the prepared cut (cutHasShotAfter). */
  hasShotAfter: boolean;
  /** The picked shot was rendered here (it has a gallery entry id). */
  renderable: boolean;
};

export function cutPickedActionReasons(state: CutPickedActionState): CutPickedActionReasons {
  const { busy, activeKey } = state;
  if (busy) {
    return Object.fromEntries(
      CUT_PICKED_ACTIONS.map(action => [action, CUT_PICKED_REASONS.busy])
    ) as CutPickedActionReasons;
  }
  const picked = activeKey ? null : CUT_PICKED_REASONS.pick;
  const onClip = picked ?? (state.activeIsClip ? null : CUT_PICKED_REASONS.still);
  const atSplit = onClip ?? (state.canSplit ? null : CUT_PICKED_REASONS.playhead);
  return {
    tryTakes: picked ?? (state.takeCount < 2 ? CUT_PICKED_REASONS.noTakes : null),
    newTake: picked ?? (state.renderable ? null : CUT_PICKED_REASONS.notRendered),
    duplicate: picked,
    bridge: picked ?? (state.hasShotAfter ? null : CUT_PICKED_REASONS.lastShot),
    split: atSplit,
    speed: atSplit,
    freeze: onClip,
    extend: onClip,
    // No picked shot: the new one goes at the end of the film.
    generate: null,
  };
}

/**
 * Whether a shot follows `key` in the prepared cut's shot keys (left-out shots are not in it).
 * Null keys (the title card) and keys `skip` names (a bridge already there) don't count.
 */
export function cutHasShotAfter(
  keys: ReadonlyArray<string | null>,
  key: string | null,
  skip: (key: string) => boolean = () => false
): boolean {
  if (!key) return false;
  const index = keys.indexOf(key);
  if (index < 0) return false;
  return keys.slice(index + 1).some(next => next !== null && next !== key && !skip(next));
}

/**
 * A plan the LLM writes for a Short (a short from an idea, the next short, one event, dialogue)
 * goes on the Short that asked for it, or on none: another Cast's, or a new one, can be on the
 * board by then. Decided here from the Short as stored now. Pure; the saving is
 * late-take-client.ts.
 */
import type { DayToolCache } from '../play/settings';
import { boardIsTheirs, ownScript } from './board-owner';
import { normalizeDaySlots, type DaySlot, type DaySlotId } from './planner';

type Day = Partial<DayToolCache>;

/** Whose Short a job is for: taken when it starts, and kept with it. */
type ShortTarget = {
  /** '' when no Cast was picked. */
  castId: string;
  /** Their own saved short then. */
  scriptId?: string;
};

/**
 * `mixed-up`: its Cast is open, on a board with another Cast's mark or link (board-owner.ts).
 * `unreadable`: the settings can't be read or saved just now, which says nothing about the Short
 * (#719).
 */
export type LateRefusal = 'other-cast' | 'mixed-up' | 'take-changed' | 'unreadable';
export type LateAnswer = 'written' | LateRefusal;

const text = (value: string | undefined | null) => value?.trim() ?? '';

/** Null while the target's Short is the one on the board. */
export function shortRefusal(
  day: Day,
  activeCast: string | undefined,
  target: ShortTarget
): LateRefusal | null {
  if (!boardIsTheirs(day, activeCast, target.castId))
    return target.castId && text(activeCast) === target.castId ? 'mixed-up' : 'other-cast';
  // None then and one now is the same Short, saved since.
  return target.scriptId && target.scriptId !== ownScript(day, target.castId)
    ? 'take-changed'
    : null;
}

const WHY: Record<LateRefusal, string> = {
  'other-cast': "isn't open any more",
  'mixed-up': "is mixed up with another Cast's",
  'take-changed': 'has changed since',
  unreadable: "couldn't be updated just now",
};

/** A plan's Short, with the words each of its moments had when it was asked for. */
export type PlanTarget = ShortTarget & { words: Map<DaySlotId, string> };

/** (White space alone isn't an edit.) */
const wordsOf = (slot: DaySlot) =>
  [slot.location, slot.sceneHints].map(words => text(words).replace(/\s+/g, ' ')).join('\n');

export function planTarget(day: Day, castId: string | undefined): PlanTarget {
  const cast = text(castId);
  return {
    castId: cast,
    scriptId: ownScript(day, cast),
    words: new Map(
      normalizeDaySlots(day.slots, day.dayLength).map(slot => [slot.id, wordsOf(slot)])
    ),
  };
}

/** From the Short as it is now: all there is to save. */
export type PlanChange = (now: { day: Day; slots: DaySlot[] }) => Day;

/**
 * The late plan on the Short as stored now, or why nothing of it is. `replaces`: the moments it
 * writes, all of them when left out. One of those edited, added or removed since stops the whole
 * plan: two Shorts of a Cast can share moments, so the others being the same says too little.
 */
export function landPlanOn(
  day: Day,
  activeCast: string | undefined,
  target: PlanTarget,
  change: PlanChange,
  replaces?: readonly DaySlotId[]
): { answer: LateAnswer; patch?: Day } {
  const refusal = shortRefusal(day, activeCast, target);
  if (refusal) return { answer: refusal };
  const slots = normalizeDaySlots(day.slots, day.dayLength);
  const now = new Map(slots.map(slot => [slot.id, wordsOf(slot)]));
  const written = replaces ?? [...target.words.keys(), ...now.keys()];
  if (written.some(id => !now.has(id) || now.get(id) !== target.words.get(id)))
    return { answer: 'take-changed' };
  return { answer: 'written', patch: change({ day, slots }) };
}

/** "Mia's Short isn't open any more, so the short from your idea wasn't kept." */
export function planNoticeText(
  castName: string | undefined,
  refusal: LateRefusal,
  what: string
): string {
  return `${text(castName) || 'This Cast'}'s Short ${WHY[refusal]}, so ${what}.`;
}

/** A plan's words, a moment a paragraph, to copy. */
export function planWords(
  moments: ReadonlyArray<{ title?: string; setting: string; beat: string }>
): string {
  return moments
    .map(({ title, setting, beat }) => [title, setting, beat].filter(Boolean).join('\n'))
    .join('\n\n');
}

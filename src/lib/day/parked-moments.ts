/**
 * What a put-away Short writes into its saved short (short-write-through.ts), when its board and
 * its Shots differ: what was changed on the board since both last matched (the last words typed
 * before another Cast was opened) is the board's, the rest is the Shot's. Told by the link: its
 * fingerprint holds the moments as they last matched. The same thing changed on both: the Shot's
 * stays and the board's moment waits on it, to be chosen on Shot. Pure.
 */
import type { DayToolCache } from '../play/settings';
import { dayMomentsFromShort, sceneMoodOf, syncedSlotOf } from './day-as-short';
import { isSlimSlot } from './day-board-merge';
import { normalizeDaySlots, type DaySlot } from './planner';
import type { DayShortLink } from './scene-links';
import { sceneFromDaySlot, sceneRevOf, withPendingEdit, type SavedScene } from './scenes';
import type { ShortCardsCleared } from './short-cards';

type Field = keyof DaySlot;

/** Fields that belong together: one side's are never mixed with the other's. Any other is alone. */
const GROUPS: readonly (readonly Field[])[] = [
  ['location', 'locationId', 'timeOfDay', 'label'],
  ['sceneHints', 'sceneHintsTyped'],
  [
    'line',
    'lineTone',
    'lineFullFrame',
    'replyLine',
    'partnerLine',
    'lineLanguage',
    'lineOriginal',
    'replyOriginal',
    'lineClearedByApp',
  ],
  ['poseLayout', 'poseVariant', 'posePhoto', 'poseLead', 'poseLook', 'poseLookSide'],
  ['wardrobeId', 'wardrobeAuto', 'outfitByHand', 'lookId'],
  ['thirdCastId', 'fourthCastId'],
];

/** A value as compared: whatever the order its parts were stored in. */
const valueKey = (value: unknown): string =>
  JSON.stringify(value, (_key, part: unknown) =>
    part && typeof part === 'object' && !Array.isArray(part)
      ? Object.fromEntries(Object.entries(part).sort(([a], [b]) => a.localeCompare(b)))
      : part
  ) ?? '';

const differ = (a: DaySlot, b: DaySlot, fields: readonly Field[]) =>
  fields.filter(field => valueKey(a[field]) !== valueKey(b[field]));

const fieldsOf = (...slots: DaySlot[]) =>
  [...new Set(slots.flatMap(slot => Object.keys(slot)))] as Field[];

/** The groups of fields in which a moment differs from another: what was changed on it since. */
export function momentGroupsChanged(slot: DaySlot, was: DaySlot): (readonly Field[])[] {
  const groups = differ(slot, was, fieldsOf(slot, was)).map(
    field => GROUPS.find(group => group.includes(field)) ?? [field]
  );
  return groups.filter((group, at) => groups.findIndex(other => other[0] === group[0]) === at);
}

const hasWords = (slot: DaySlot) =>
  Boolean(slot.location?.trim() || slot.sceneHints?.trim() || slot.line?.trim());

/** The moments with words as the board last matched its short; `words`: from before 2026-11-08. */
type Matched = { whole: DaySlot[]; words: Map<string, string> };

const wordsOf = (words: readonly unknown[]) =>
  JSON.stringify(words.map(text => String(text ?? '').trim()));

function lastMatched(link: DayShortLink, dayLength: DayToolCache['dayLength']): Matched {
  const { fingerprint } = link;
  let rows: unknown[][] = [];
  try {
    // The moments, then the mood.
    rows = JSON.parse(fingerprint.slice(0, fingerprint.lastIndexOf(']') + 1));
  } catch {
    /* not known */
  }
  const slots = rows
    .map(row => row?.[0] as DaySlot)
    .filter((slot): slot is DaySlot => Boolean(slot?.id) && !isSlimSlot(slot));
  const ids = new Set(slots.map(slot => slot.id));
  return {
    whole: normalizeDaySlots(slots, dayLength).filter(slot => ids.has(slot.id)),
    words: new Map(
      rows
        .filter(row => typeof row?.[0] === 'string')
        .map(row => [row[0] as string, wordsOf(row.slice(1, 4))])
    ),
  };
}

export type ParkedMoments = {
  /** The board's moments to write into its short. */
  slots: DayToolCache['slots'];
  /** The board's own of a moment changed on its Shot too: waits there to be chosen. */
  waiting: DaySlot[];
};

export function parkedMoments(input: {
  board: DayToolCache;
  scenes: readonly SavedScene[];
  link: DayShortLink;
  /** Its moments whose scene was removed on Script (shortCardsOfRemovedScenes). */
  removed: ShortCardsCleared | null;
}): ParkedMoments {
  const { board, link, removed } = input;
  const waiting: DaySlot[] = [];
  const held = dayMomentsFromShort(board, input.scenes, link);
  if (!held && !removed) return { slots: board.slots, waiting };
  const own = normalizeDaySlots(board.slots, board.dayLength);
  // The Shots as the script last took them: a board edit Short wrote into one isn't the Shot's.
  const taken = input.scenes.map(scene => ({ ...scene, slot: syncedSlotOf(scene)! }));
  const synced = dayMomentsFromShort(board, taken, link) ?? own;
  const matched = lastMatched(link, board.dayLength);
  const slim = new Set((board.slots ?? []).filter(isSlimSlot).map(slot => slot.id));
  const byId = (slots: readonly DaySlot[], id: string) => slots.find(slot => slot.id === id);
  const slots = (held ?? own).map(shot => {
    const slot = byId(own, shot.id) ?? shot;
    const was = byId(matched.whole, shot.id);
    if (removed?.cleared.includes(shot.id)) {
      if (!slim.has(shot.id) && was && momentGroupsChanged(slot, was).length) waiting.push(slot);
      return byId(removed.slots ?? [], shot.id) ?? shot;
    }
    // Emptied on the board: filled from its Shot, as while its Cast is open.
    if (slim.has(shot.id) || !hasWords(slot) || !momentGroupsChanged(slot, shot).length)
      return shot;
    if (!was) {
      const same =
        matched.words.get(slot.id) === wordsOf([slot.location, slot.sceneHints, slot.line]);
      if (!same) waiting.push(slot);
      return shot;
    }
    const last = byId(synced, shot.id) ?? shot;
    const merged = { ...shot } as Record<string, unknown>;
    let both = false;
    for (const group of momentGroupsChanged(slot, was)) {
      if (!differ(last, was, group).length) for (const field of group) merged[field] = slot[field];
      else if (differ(slot, last, group).length) both = true;
    }
    if (both) waiting.push(slot);
    return merged as DaySlot;
  });
  return { slots, waiting };
}

/** The Shots with what waits on them (withPendingEdit: an edit waiting there already is kept). */
export function withParkedEditsWaiting(input: {
  board: DayToolCache;
  scenes: readonly SavedScene[];
  link: DayShortLink;
  waiting: readonly DaySlot[];
  now?: number;
}): SavedScene[] {
  const { board, link, now = Date.now() } = input;
  const waiting = [...input.waiting];
  return input.scenes.flatMap(scene => {
    // A moment's first Shot, as the board reads it.
    const own = scene.fromScript?.scriptId === link.scriptId && scene.castId === link.castId;
    const at = own ? waiting.findIndex(entry => entry.id === scene.fromDaySlot) : -1;
    const slot = at < 0 ? undefined : waiting.splice(at, 1)[0];
    const card =
      slot &&
      sceneFromDaySlot({
        day: { ...board, slots: [slot] },
        slotId: slot.id,
        castId: link.castId,
        name: scene.name,
        id: scene.id,
        now,
      });
    if (!card) return [scene];
    const edit = {
      ...sceneMoodOf(scene),
      ...(scene.outfit ? { outfit: scene.outfit } : {}),
      slot: card.slot,
      baseRev: sceneRevOf(scene),
      at: now,
      from: 'short' as const,
    };
    const { scene: next, extra } = withPendingEdit(scene, edit, { now, keepBoth: true });
    return extra ? [next, extra] : [next];
  });
}

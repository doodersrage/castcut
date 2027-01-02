/**
 * What a put-away Short writes into its saved short (short-write-through.ts), when its board and
 * its Shots differ: what was changed on the board since both last matched (the last words typed
 * before another Cast was opened) is the board's, the rest is the Shot's. Told by the link: its
 * fingerprint holds the moments as they last matched. The same thing changed on both: the Shot's
 * stays and the board's moment waits on it, to be chosen on Shot. Pure.
 */
import type { DayToolCache } from '../play/settings';
import { dayMomentsFromShort, momentRewritten, sceneMoodOf, syncedSlotOf } from './day-as-short';
import { isSlimSlot } from './day-board-merge';
import { normalizeDaySlots, type DaySlot, type DaySlotId } from './planner';
import type { DayShortLink } from './scene-links';
import {
  sceneFromDaySlot,
  sceneOfPendingEdit,
  sceneRevOf,
  sceneShotFingerprint,
  withPendingEdit,
  type SavedScene,
} from './scenes';
import type { SavedScript } from './scene-scripts';
import type { ShortCardsCleared } from './short-cards-removed';
import { shortMomentsOf } from './short-moments';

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
  /** The moments with a take kept on a Shot since: no Shot of theirs lets go of its kept take. */
  keepTakes: DaySlotId[];
};

export function parkedMoments(input: {
  board: DayToolCache;
  /** When it was put away: Short writes no Shot of it from then on. */
  putAwayAt: number | undefined;
  scenes: readonly SavedScene[];
  link: DayShortLink;
  /** Its short. */
  script: SavedScript;
  /** Its moments whose scene was removed on Script (shortCardsOfRemovedScenes). */
  removed: ShortCardsCleared | null;
}): ParkedMoments {
  const { board, link, removed, putAwayAt } = input;
  const waiting: DaySlot[] = [];
  const held = dayMomentsFromShort(board, input.scenes, link);
  // A take kept on a Shot of the moment, the Shot changed since the board was put away (not known
  // when: taken as so): chosen knowing the Shot, not these words.
  const keptSince = new Set(
    input.scenes.filter(scene => scene.keptTakeId && scene.updatedAt > (putAwayAt ?? 0))
  );
  const keepTakes = (keptSince.size ? shortMomentsOf(input.script, input.scenes) : []).flatMap(
    ({ daySlot, shots, loose }) =>
      daySlot &&
      [...shots.map(entry => entry.scene), ...loose].some(scene => scene && keptSince.has(scene))
        ? [daySlot]
        : []
  );
  if (!held && !removed) return { slots: board.slots, waiting, keepTakes };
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
    // Emptied on the board: filled from its Shot, as while its Cast is open.
    const apart =
      !slim.has(shot.id) && hasWords(slot) && momentGroupsChanged(slot, shot).length > 0;
    const edited = was
      ? momentGroupsChanged(slot, was).length > 0
      : matched.words.get(slot.id) !== wordsOf([slot.location, slot.sceneHints, slot.line]);
    if (removed?.cleared.includes(shot.id)) {
      // Its Shot stays, no longer in the script: what was typed waits there.
      if (apart && edited) waiting.push(slot);
      return byId(removed.slots ?? [], shot.id) ?? shot;
    }
    if (!apart) return shot;
    if (!was) {
      if (edited) waiting.push(slot);
      return shot;
    }
    // Changed since it was put away (not known when: taken as so): not by Short, so what is on the
    // Shot isn't an earlier edit of it.
    const scene = momentShot(input.scenes, link, shot.id);
    const byShort = (scene?.updatedAt ?? 0) <= (putAwayAt ?? 0);
    const last = (byShort && byId(synced, shot.id)) || shot;
    const merged = { ...shot } as Record<string, unknown>;
    let both = false;
    for (const group of momentGroupsChanged(slot, was)) {
      if (!differ(last, was, group).length) for (const field of group) merged[field] = slot[field];
      else if (differ(slot, last, group).length) both = true;
    }
    // Written anew it would let go of that kept take: the board's waits whole instead.
    const letsGo =
      keepTakes.includes(shot.id) &&
      momentRewritten(syncedSlotOf(scene) ?? shot, merged as DaySlot);
    if (both || letsGo) waiting.push(slot);
    return letsGo ? shot : (merged as DaySlot);
  });
  return { slots, waiting, keepTakes };
}

/**
 * The open board's moments to write into its short once Short is left (#907): what was changed on
 * a card's Shot since both last matched, and not on the card, is the Shot's. Changed on both: the
 * card's, as Short writes it. A card without words, or not known as it last matched, as it is.
 */
export function momentsWithShotChanges(
  board: DayToolCache,
  scenes: readonly SavedScene[],
  link: DayShortLink
): DayToolCache['slots'] {
  const held = dayMomentsFromShort(board, scenes, link);
  const { whole } = lastMatched(link, board.dayLength);
  if (!held || !whole.length) return board.slots;
  return normalizeDaySlots(board.slots, board.dayLength).map(card => {
    const was = whole.find(slot => slot.id === card.id);
    const shot = held.find(slot => slot.id === card.id);
    if (!was || !shot || !hasWords(card)) return card;
    const merged = { ...card } as Record<string, unknown>;
    for (const group of momentGroupsChanged(shot, was))
      if (!differ(card, was, group).length) for (const field of group) merged[field] = shot[field];
    return merged as DaySlot;
  });
}

/**
 * The cards Short is left with that are back, in part, as they last matched the short (`inStep`)
 * while their Shot still holds what Short itself wrote there before: each Shot's moment with that
 * put back too. Else it reads as changed on the Shot (momentsWithShotChanges). The rest of the
 * card still waits. Empty when none.
 */
export function momentsPutBack(
  board: DayToolCache,
  inStep: DayToolCache,
  scenes: readonly SavedScene[],
  link: DayShortLink
): DaySlot[] {
  const matched = normalizeDaySlots(inStep.slots, inStep.dayLength);
  return normalizeDaySlots(board.slots, board.dayLength).flatMap(card => {
    const was = matched.find(slot => slot.id === card.id);
    const scene = momentShot(scenes, link, card.id);
    // Only a Shot with an edit of Short's its script hasn't taken yet.
    if (!was || !scene?.shortSynced || !hasWords(card)) return [];
    const back = momentGroupsChanged(scene.slot, scene.shortSynced).filter(
      group => !differ(card, was, group).length
    );
    if (!back.length) return [];
    const next = { ...scene.slot, id: card.id } as Record<string, unknown>;
    for (const group of back) for (const field of group) next[field] = card[field];
    return [next as DaySlot];
  });
}

/** A moment's first Shot, as the board reads it. */
const momentShot = (scenes: readonly SavedScene[], link: DayShortLink, id: string) =>
  scenes.find(
    scene =>
      scene.fromScript?.scriptId === link.scriptId &&
      scene.castId === link.castId &&
      scene.fromDaySlot === id
  );

/**
 * The Shots with what waits on them. An edit waiting there already stays, and the board's is a
 * Shot beside it, once: written again after a failed save it is there already.
 */
export function withParkedEditsWaiting(input: {
  board: DayToolCache;
  scenes: readonly SavedScene[];
  link: DayShortLink;
  waiting: readonly DaySlot[];
  now?: number;
}): SavedScene[] {
  const { board, link, now = Date.now() } = input;
  return input.waiting.reduce<SavedScene[]>(
    (scenes, slot) => {
      const scene = momentShot(scenes, link, slot.id);
      const card =
        scene &&
        sceneFromDaySlot({
          day: { ...board, slots: [slot] },
          slotId: slot.id,
          castId: link.castId,
          name: scene.name,
          id: scene.id,
          now,
        });
      if (!card) return scenes;
      const edit = {
        ...sceneMoodOf(scene),
        ...(scene.outfit ? { outfit: scene.outfit } : {}),
        slot: card.slot,
        baseRev: sceneRevOf(scene),
        at: now,
        from: 'short' as const,
      };
      if (!scene.pendingEdit) {
        const { scene: next } = withPendingEdit(scene, edit, { now });
        return scenes.map(entry => (entry === scene ? next : entry));
      }
      // On this Shot, or a loose one as "Keep both" makes: an equal Shot of another script or
      // moment isn't seen from here. The moments alone: the mood and outfit are the Shot's.
      const beside = sceneOfPendingEdit(scene, edit, now);
      const shot = sceneShotFingerprint({ slot: beside.slot });
      const held = scenes.some(
        entry =>
          (entry === scene ||
            (entry.castId === scene.castId && !entry.fromScript && !entry.fromDaySlot)) &&
          [entry.slot, entry.pendingEdit?.slot].some(
            slot => slot && sceneShotFingerprint({ slot }) === shot
          )
      );
      return held ? scenes : [...scenes, beside];
    },
    [...input.scenes]
  );
}

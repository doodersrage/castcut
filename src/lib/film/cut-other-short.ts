/**
 * Whether a cut's pinned pictures come from another Short than the open one (#852): the pictures
 * are the pins', the words the open Short's. Nothing is stored; what can't be told is said so. Pure.
 */
import { reopenEpisodeDayPatch, type EpisodeDay } from '../day/episode-snapshot';
import type { DaySlot, DaySlotStill } from '../day/planner';
import type { DayShortLink } from '../day/scene-links';
import type { SavedScene } from '../day/scenes';
import type { DayToolCache } from '../play/settings';
import { takeOfferedCutMedia } from './cut-pins';
import type { CutShotEdit, CutShotEdits, CutShotPin, KeyedShot } from './cut-plan';
import { splitCutRoomKey } from './cut-room';

/** A Short: its moments and pictures, and the short it is linked to. */
export type ShortRecord = {
  castId?: string;
  slots?: readonly DaySlot[];
  stills?: readonly DaySlotStill[];
  shortLink?: Pick<DayShortLink, 'scriptId'>;
};
/** One that isn't open, and what it is called. */
export type OtherShort = ShortRecord & { name: string; way?: ShortWay };
/** The way to a Short that isn't open, or why it can't be opened now. */
export type ShortWay = { label: string; href: string } | { why: string };

export type CutShortCheck = {
  /** The pictures aren't the open Short's: said above the list, and asked before a film. */
  otherWords?: string;
  /** The same for the question: whose pictures the film would show, and whose not. */
  pictures?: { from: string; those: string; open: string };
  /** Shots of the cut that the open Short has no place for. */
  missing?: string;
  /** None of the cut can play. */
  nothingPlays?: string;
  /** The way to the Short the pictures are from. */
  way?: ShortWay;
  /** For "Use the open Short's pictures": the stored keys of the shots whose pictures aren't its. */
  notOpen?: string[];
  /** …and of those that can't play. */
  cantPlay?: string[];
};

const present = (values: readonly (string | undefined)[]): string[] =>
  values.flatMap(value => (value?.trim() ? [value.trim()] : []));

/** What each moment of a Short shows or showed: addresses, and render ids. */
function shortPictures(
  short: ShortRecord,
  scenes: readonly SavedScene[]
): (moment: string) => Set<string> {
  const seen = new Map<string, Set<string>>();
  const add = (moment: string, values: readonly (string | undefined)[]) => {
    const all = seen.get(moment) ?? new Set();
    present(values).forEach(value => all.add(value));
    seen.set(moment, all);
  };
  for (const still of short.stills ?? []) {
    add(still.slotId, [
      still.imageUrl,
      still.promptId,
      still.clipUrl,
      still.clipPromptId,
      still.clipRenderPromptId,
      still.finishedUrl,
      still.finishedFor,
      still.framedUrl,
      ...(still.angles ?? []).flatMap(angle => [angle.imageUrl, angle.for]),
      ...[still.previousTake, still.twoTakes, ...(still.fixHistory ?? [])].flatMap(take => [
        take?.imageUrl,
        take?.promptId,
      ]),
    ]);
  }
  const { scriptId } = short.shortLink ?? {};
  for (const scene of scriptId ? scenes : []) {
    if (scene.fromScript?.scriptId !== scriptId || !scene.fromDaySlot) continue;
    add(scene.fromDaySlot, scene.removedTakeIds ?? []);
    for (const take of scene.takes)
      add(scene.fromDaySlot, [
        take.id,
        take.promptId,
        take.imageUrl,
        take.rawUrl,
        take.framedUrl,
        take.clipUrl,
        take.clipPromptId,
        take.clipRenderPromptId,
      ]);
  }
  return moment => seen.get(moment) ?? new Set();
}

/** A pin's own picture: its address, its still's, and its render's id unless one stands in for it. */
const pinPictures = (pin: CutShotPin, moment: string): string[] =>
  present([pin.url, pin.thumbUrl, pin.entryId]).filter(
    value => value !== moment && !/^-(clip|face|detail)$/.test(value.replace(moment, ''))
  );

/** What a moment says; empty for one nobody has filled in, whatever it is called. */
const wordsOf = (slot: DaySlot): string => {
  const said = [slot.sceneHints, slot.line, slot.replyLine, slot.narration].map(
    value => value?.trim() ?? ''
  );
  return said.some(Boolean) ? [slot.label.trim(), ...said].join('\n') : '';
};

/** An earlier state of the open Short: most of the moments both have, and one fills in, say the same. */
function sameWords(open: ShortRecord, other: ShortRecord): boolean {
  const now = new Map((open.slots ?? []).map(slot => [slot.id, wordsOf(slot)]));
  const both = (other.slots ?? []).filter(
    slot => now.has(slot.id) && (now.get(slot.id) || wordsOf(slot))
  );
  const same = both.filter(slot => now.get(slot.id) === wordsOf(slot));
  return !both.length || same.length > both.length / 2;
}

const listed = (names: readonly string[]): string =>
  names.length > 1 ? `${names.slice(0, -1).join(', ')} and ${names.at(-1)}` : (names[0] ?? '');

export function cutShortCheck(input: {
  /** The cut's edits under their stored keys: today's no longer say which moment it was. */
  edits: Record<string, CutShotEdit> | undefined;
  /** The pin a stored key's shot plays now; null when that shot is not in the cut. */
  playing: (key: string) => CutShotPin | null | undefined;
  /** `cast`: the name of the Cast whose Short is open. */
  open: ShortRecord & { cast?: string };
  others: readonly OtherShort[];
  scenes: readonly SavedScene[];
  /** Short is among the cut's sources, or none is picked. */
  shortPicked: boolean;
  /** Whether the film has any shot at all. */
  plays: boolean;
  /** The open Short has pictures that aren't in the cut. */
  canUseOpen?: boolean;
}): CutShortCheck {
  const openHas = shortPictures(input.open, input.scenes);
  // A linked Short's shot goes by its Scene's key once the cut has been edited.
  const { scriptId } = input.open.shortLink ?? {};
  const momentOf = new Map(
    input.scenes.flatMap(scene =>
      scriptId && scene.fromScript?.scriptId === scriptId && scene.fromDaySlot
        ? [[scene.id, scene.fromDaySlot] as const]
        : []
    )
  );
  const otherShortSceneIds = new Set(
    input.scenes.flatMap(scene => (scene.fromDaySlot && !momentOf.has(scene.id) ? [scene.id] : []))
  );
  const missing: string[] = [];
  const cantPlay: string[] = [];
  /** A linked Short's shots that aren't in the cut: as like as not its script was taken out. */
  const takenOut: string[] = [];
  /** A shot that can't play is the open Short's own: it isn't another Short that is missing. */
  let ownMissing = false;
  const pinned: Array<{ stored: string; moment: string; pictures: string[] }> = [];
  for (const [stored, edit] of Object.entries(input.edits ?? {})) {
    const { source, key } = splitCutRoomKey(stored);
    const base = key.replace(/[#~].*$/, '');
    const moment = source === 'day' ? base : source === 'scenes' ? momentOf.get(base) : undefined;
    if (!edit.pin?.url || edit.include === false) continue;
    if (!moment) {
      if (source === 'scenes' && otherShortSceneIds.has(base) && input.playing(stored) === null)
        takenOut.push(stored);
      continue;
    }
    const now = input.playing(stored);
    if (now === null) {
      if (source === 'day' && !input.shortPicked) continue;
      if (source === 'day') {
        missing.push(edit.pin.title || moment);
        cantPlay.push(stored);
      } else takenOut.push(stored);
      ownMissing ||= pinPictures(edit.pin, moment).some(picture => openHas(moment).has(picture));
    }
    // Its place has another edit now: this one isn't in the film.
    else if (now?.url === edit.pin.url)
      pinned.push({ stored, moment, pictures: pinPictures(edit.pin, moment) });
  }
  if (!input.plays && (missing.length || takenOut.length) && !ownMissing)
    return {
      nothingPlays: `None of this cut’s shots can play with the Short that is open. Open the Short it was made from${
        input.canUseOpen ? ', or use the open Short’s pictures' : ''
      }.`,
      ...(input.canUseOpen ? { notOpen: [], cantPlay: [...cantPlay, ...takenOut] } : {}),
    };
  const has = (pictures: ReturnType<typeof shortPictures>) => (pin: (typeof pinned)[number]) =>
    pin.pictures.some(picture => pictures(pin.moment).has(picture));
  const elsewhere = pinned.filter(pin => !has(openHas)(pin));
  const found = input.others.filter(other =>
    elsewhere.some(has(shortPictures(other, input.scenes)))
  );
  // The open Short as it was: same Cast (when known) and its words are the same or it shares a picture.
  const isOpen = (other: OtherShort) =>
    !(other.castId && input.open.castId && other.castId !== input.open.castId) &&
    (sameWords(input.open, other) ||
      (other.stills ?? []).some(({ slotId, imageUrl, clipUrl }) =>
        present([imageUrl, clipUrl]).some(url => openHas(slotId).has(url))
      ));
  const another = found.find(other => !isOpen(other));
  const noneHere = pinned.length > 0 && elsewhere.length === pinned.length;
  const count = missing.length;
  const notOpen = elsewhere.map(pin => pin.stored);
  const anotherCast = another?.castId && another.castId !== input.open.castId;
  const open =
    anotherCast && input.open.cast
      ? `${input.open.cast}’s Short, which is open`
      : 'the Short that is open';
  const some = `Some pictures in this cut are from another Short, ${another?.name}.`;
  const none =
    'None of this cut’s Short pictures are in the Short that is open now. They may be from another Short, or from before you made new ones.';
  return {
    ...(another || (noneHere && !found.length) ? { notOpen, cantPlay } : {}),
    ...(another?.way ? { way: another.way } : {}),
    ...(another
      ? {
          otherWords: `${some} The words and voices are from the Short that is open now.`,
          pictures: { from: some, those: 'those', open },
        }
      : noneHere && !found.length
        ? {
            otherWords: `${none} The words and voices are from the open Short.`,
            pictures: { from: none, those: 'the cut’s own', open },
          }
        : {}),
    ...(count
      ? {
          missing: `${count === 1 ? '1 shot' : `${count} shots`} of this cut can’t play with the Short that is open, and won’t be in the film: ${listed(missing)}.`,
        }
      : {}),
  };
}

/**
 * The way to an episode's Short: its Cast's page, where it is opened again. Said why not when that
 * would lose the Short kept aside, or an open one with no stills (only one with stills is kept).
 */
export function episodeWay(input: {
  /** The board as it is, a linked Short's moments included. */
  day: DayToolCache;
  castId: string;
  activeCastId: string;
  snapshot: EpisodeDay;
  name: string;
}): ShortWay | undefined {
  const { day, castId, name } = input;
  const after = reopenEpisodeDayPatch({ ...input, label: name });
  if (day.setAsideDay && after.setAsideDay !== day.setAsideDay)
    return { why: `Opening ${name} now would drop the Short that is kept aside.` };
  if (castId === input.activeCastId) {
    if (!day.stills?.length && (day.shortLink || day.slots?.some(slot => wordsOf(slot))))
      return { why: `Opening ${name} now would replace the open Short, and it wouldn’t be kept.` };
  } else if (day.parkedDays?.[castId] && !day.parkedDays[castId].stills?.length) return undefined;
  return {
    label: 'Show it on the Cast page',
    href: `/characters/${encodeURIComponent(castId)}?tab=film`,
  };
}

/**
 * "Use the open Short's pictures": each shot plays what its source has now, its trim kept where it
 * fits, with the way back to the picture it had; a shot that can't play is no longer pinned.
 */
export function withOpenShortPictures(
  edits: CutShotEdits | undefined,
  use: ReadonlyArray<{ key: string; offered: KeyedShot; offeredDurationSec?: number | null }>,
  cantPlay: readonly string[]
): CutShotEdits | undefined {
  let next = edits;
  for (const { key, offered, offeredDurationSec } of use)
    next = takeOfferedCutMedia(next, key, offered, { offeredDurationSec }).edits;
  if (!next?.shots || !cantPlay.length) return next;
  const shots = { ...next.shots };
  for (const key of cantPlay) {
    const { pin: _pin, ...rest } = shots[key] ?? {};
    if (Object.keys(rest).length) shots[key] = rest;
    else delete shots[key];
  }
  return { ...next, shots };
}

/** Said after it. */
export const openShortPicturesNote = (count: number): string =>
  `${count === 1 ? '1 shot uses' : `${count} shots use`} the open Short’s pictures now. Ctrl+Z puts ${
    count === 1 ? 'it' : 'them'
  } back.`;

const QUESTIONS = {
  film: ['Make the film with these pictures?', 'Make it with these', 'Don’t make it', 'film'],
  queue: ['Queue the film with these pictures?', 'Queue it with these', 'Don’t queue it', 'film'],
  editor: ['Export with these pictures?', 'Export with these', 'Don’t export', 'export'],
} as const;

/** The question before a film (or an editor's project) with another Short's pictures; null: none. */
export function otherShortQuestion(
  check: CutShortCheck,
  into: 'film' | 'episode' | 'queue' | 'editor'
): { title: string; body: string; confirmLabel: string; cancelLabel: string } | null {
  if (!check.pictures) return null;
  const { from, those, open } = check.pictures;
  const [title, confirmLabel, cancelLabel, what] = QUESTIONS[into === 'episode' ? 'film' : into];
  const body = present([
    `${from} The ${what} would show ${those}, not the ones of ${open}. The words and voices would be the open Short’s.`,
    check.missing,
    into === 'episode' ? 'Seasons will list it as an episode of the open Short.' : undefined,
  ]).join('\n\n');
  return { title, body, confirmLabel, cancelLabel };
}

/**
 * Whether a cut's pinned pictures come from another Short than the open one (#852): the pictures
 * are the pins', the words the open Short's. Nothing is stored; what can't be told is said so. Pure.
 */
import type { DaySlot, DaySlotStill } from '../day/planner';
import type { DayShortLink } from '../day/scene-links';
import type { SavedScene } from '../day/scenes';
import type { CutShotEdit, CutShotPin } from './cut-plan';
import { splitCutRoomKey } from './cut-room';

/** A Short: its moments and pictures, and the short it is linked to. */
export type ShortRecord = {
  slots?: readonly DaySlot[];
  stills?: readonly DaySlotStill[];
  shortLink?: Pick<DayShortLink, 'scriptId'>;
};
/** One that isn't open, and what it is called. */
export type OtherShort = ShortRecord & { name: string };

export type CutShortCheck = {
  /** The pictures aren't the open Short's: said above the list, and asked before a film. */
  otherWords?: string;
  /** Shots of the cut that the open Short has no place for. */
  missing?: string;
  /** None of the cut can play. */
  nothingPlays?: string;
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
  open: ShortRecord;
  others: readonly OtherShort[];
  scenes: readonly SavedScene[];
  /** Short is among the cut's sources, or none is picked. */
  shortPicked: boolean;
  /** Whether the film has any shot at all. */
  plays: boolean;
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
  const missing: string[] = [];
  /** A shot that can't play is the open Short's own: it isn't another Short that is missing. */
  let ownMissing = false;
  const pinned: Array<{ moment: string; pictures: string[] }> = [];
  for (const [stored, edit] of Object.entries(input.edits ?? {})) {
    const { source, key } = splitCutRoomKey(stored);
    const base = key.replace(/[#~].*$/, '');
    const moment = source === 'day' ? base : source === 'scenes' ? momentOf.get(base) : undefined;
    if (!moment || !edit.pin?.url || edit.include === false) continue;
    const now = input.playing(stored);
    if (now === null) {
      if (source !== 'day' || !input.shortPicked) continue;
      missing.push(edit.pin.title || moment);
      ownMissing ||= pinPictures(edit.pin, moment).some(picture => openHas(moment).has(picture));
    }
    // Its place has another edit now: this one isn't in the film.
    else if (now?.url === edit.pin.url)
      pinned.push({ moment, pictures: pinPictures(edit.pin, moment) });
  }
  if (!input.plays && missing.length && !ownMissing)
    return {
      nothingPlays:
        'None of this cut’s shots can play with the Short that is open. Open the Short it was made from.',
    };
  const has = (pictures: ReturnType<typeof shortPictures>) => (pin: (typeof pinned)[number]) =>
    pin.pictures.some(picture => pictures(pin.moment).has(picture));
  const elsewhere = pinned.filter(pin => !has(openHas)(pin));
  const found = input.others.filter(other =>
    elsewhere.some(has(shortPictures(other, input.scenes)))
  );
  // The open Short as it was: its words are the same, or it has one of its pictures.
  const isOpen = (other: OtherShort) =>
    sameWords(input.open, other) ||
    (other.stills ?? []).some(({ slotId, imageUrl, clipUrl }) =>
      present([imageUrl, clipUrl]).some(url => openHas(slotId).has(url))
    );
  const another = found.find(other => !isOpen(other));
  const noneHere = pinned.length > 0 && elsewhere.length === pinned.length;
  const count = missing.length;
  return {
    ...(another
      ? {
          otherWords: `Some pictures in this cut are from another Short, ${another.name}. The words and voices are from the Short that is open now.`,
        }
      : noneHere && !found.length
        ? {
            otherWords:
              'None of this cut’s Short pictures are in the Short that is open now. They may be from another Short, or from before you made new ones. The words and voices are from the open Short.',
          }
        : {}),
    ...(count
      ? {
          missing: `${count === 1 ? '1 shot' : `${count} shots`} of this cut can’t play with the Short that is open, and won’t be in the film: ${listed(missing)}.`,
        }
      : {}),
  };
}

/** The question before a film (or an editor's project) with another Short's pictures; null: none. */
export function otherShortQuestion(
  check: CutShortCheck,
  into: 'film' | 'episode' | 'editor'
): { title: string; body: string; confirmLabel: string; cancelLabel: string } | null {
  if (!check.otherWords) return null;
  const lines = [
    check.otherWords,
    check.missing,
    into === 'episode' ? 'Seasons will list it as an episode of the open Short.' : undefined,
  ];
  return {
    title:
      into === 'editor'
        ? 'Export with the open Short’s pictures and words as shown?'
        : 'Make the film with the open Short’s words?',
    body: present(lines).join('\n\n'),
    confirmLabel: into === 'editor' ? 'Export anyway' : 'Make it anyway',
    cancelLabel: into === 'editor' ? 'Don’t export' : 'Don’t make it',
  };
}

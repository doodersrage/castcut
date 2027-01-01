/**
 * One copy of a Cast's Short as fingerprints, to tell it from another copy: one for the board and
 * one for each Scene that is a moment of it. short-fields.ts says what counts. The same Short gives
 * the same ones however it is stored: open, put away or set aside, slim or whole.
 *
 * Nothing here reads settings or the clock; the Scenes are passed in.
 *
 * Only for when a record is stored or sent, never on a key: it reads the whole Short each time.
 */
import type { DayToolCache } from '../play/settings';
import { migrateDayMoodFields } from '../settings/day-mood-migration';
import { dayMomentsFromShort } from './day-as-short';
import { FIX_AREA_OUTPUT_PREFIX } from '../edit/fix-area';
import { wholeDayBoard } from './day-board-whole';
import { normalizeDayEvent } from './event';
import {
  daySlotDefaultLabel,
  dayStillShownImage,
  normalizeDayIntimateMix,
  normalizeDayMood,
  normalizeDaySlotOrder,
  normalizeDaySlots,
  normalizeDaySlotStills,
  orderDaySlots,
  type DaySlot,
} from './planner';
import { normalizeSavedScene, sceneKeptBy, type SavedScene, type ScenePendingEdit } from './scenes';
import {
  SHORT_CONTINUES_FIELDS,
  SHORT_END_POSE_FIELDS,
  SHORT_MOMENT_FIELDS,
  SHORT_OUTFIT_FIELDS,
  type ShortField,
} from './short-fields';
import { shortHash, stableJson } from './shot-hash';
import { normalizeDayThread } from './thread';
import { normalizeDayWeather } from './weather';

/**
 * Raise it with any change to what a fingerprint reads: short-fields.ts or a normaliser. Stored
 * fingerprints of another format can't be compared and count as not known.
 */
export const SHORT_PRINT_FORMAT = 1;

export type ShortPart = {
  /** '' for a board with nothing on it: no moment, link, file, event or idea. */
  print: string;
  /** The same without the board's own files. */
  words: string;
  /** The board's own finished files, as "night/still:<job or file>"; a fixed area by its file. */
  files: string[];
};

export type ShortPrints = {
  board: ShortPart;
  /** By Scene id. */
  scenes: Map<string, ShortPart>;
};

/** Nine characters: a browser keeps over 1,000 of these beside its settings. */
const printOf = (content: unknown) => shortHash(stableJson(content)).slice(-9).padStart(9, '0');

/** The fields of `value` that `table` has as one of `fields`, empty ones left out. */
function picked(
  value: object,
  table: Record<string, ShortField>,
  ...fields: ShortField[]
): Record<string, unknown> {
  return Object.fromEntries(
    Object.entries(value).filter(
      ([key, entry]) => entry !== undefined && entry !== '' && fields.includes(table[key]!)
    )
  );
}

function momentWords(slot: DaySlot, ...fields: ShortField[]): Record<string, unknown> {
  const { label, ...words } = picked(slot, SHORT_MOMENT_FIELDS, ...fields);
  return label && label !== daySlotDefaultLabel(slot.id) ? { ...words, label } : words;
}

/** More than a moment's place in the day. */
const saysSomething = (words: Record<string, unknown>) =>
  Object.keys(words).some(key => key !== 'id' && key !== 'label' && key !== 'timeOfDay');

type MoodFields = Pick<
  DayToolCache,
  'dayMood' | 'dayWeather' | 'intimateMix' | 'intimatePlayful' | 'allowCompanions'
>;

/** The mood, its defaults left out. */
function moodWords(input: MoodFields) {
  const stored = migrateDayMoodFields({
    dayMood: input.dayMood,
    intimatePlayful: input.intimatePlayful,
  });
  const dayMood = normalizeDayMood(stored.dayMood);
  const intimateMix = normalizeDayIntimateMix(input.intimateMix);
  const dayWeather = normalizeDayWeather(input.dayWeather);
  return {
    ...(dayMood !== 'everyday' ? { dayMood } : {}),
    ...(stored.intimatePlayful === true ? { intimatePlayful: true } : {}),
    ...(intimateMix !== 'mixed' ? { intimateMix } : {}),
    ...(input.allowCompanions === true ? { allowCompanions: true } : {}),
    ...(dayWeather ? { dayWeather } : {}),
  };
}

/** The file a URL names, the same through any address of the app or ComfyUI. */
function fileOfUrl(url: string | undefined): string {
  const value = url?.trim() ?? '';
  if (!value || /^(?:data|blob):/i.test(value)) return value;
  try {
    const parsed = new URL(value, 'http://local');
    const name = parsed.searchParams.get('filename')?.trim();
    if (!name) return `${parsed.pathname}${parsed.search}`;
    const folder = parsed.searchParams.get('subfolder')?.trim() ?? '';
    return `${parsed.searchParams.get('type')?.trim() || 'output'}:${folder}/${name}`;
  } catch {
    return value;
  }
}

const isAreaFix = (file: string) =>
  file.slice(file.lastIndexOf('/') + 1).startsWith(FIX_AREA_OUTPUT_PREFIX);

const filesNamed = (values: Record<string, unknown>) =>
  Object.fromEntries(
    Object.entries(values).map(([key, value]) => [
      key,
      key.endsWith('Url') ? fileOfUrl(value as string) : value,
    ])
  );

/** A Scene's shot, or its waiting edit's. */
function shotWords(shot: SavedScene | ScenePendingEdit) {
  const partner = shot.partnerCharacterId;
  return {
    slot: { id: shot.slot.id, ...momentWords(shot.slot, 'shots') },
    outfit: filesNamed(picked(shot.outfit ?? {}, SHORT_OUTFIT_FIELDS, 'content')),
    mood: { ...moodWords(shot), ...(partner ? { partner } : {}) },
  };
}

function scenePart(scene: SavedScene): ShortPart {
  const print = printOf({
    ...shotWords(scene),
    name: scene.name,
    ...(scene.continuousTake ? { continuousTake: true } : {}),
    ...(scene.continuesFrom
      ? { continuesFrom: picked(scene.continuesFrom, SHORT_CONTINUES_FIELDS, 'content') }
      : {}),
    ...(scene.pendingEdit ? { pendingEdit: shotWords(scene.pendingEdit) } : {}),
    ...(scene.keptTakeId && sceneKeptBy(scene) !== 'run' ? { kept: scene.keptTakeId } : {}),
  });
  return { print, words: print, files: [] };
}

/** The Scenes that are this Short's moments, by moment: of two for one, the older, as the board. */
function momentScenes(cast: string, scriptId: string, stored: readonly SavedScene[]) {
  const scenes = stored
    .filter(raw => raw?.castId === cast && raw.fromScript?.scriptId === scriptId)
    .flatMap(raw => normalizeSavedScene(raw, 1) ?? [])
    .sort((a, b) => a.createdAt - b.createdAt);
  const byMoment = new Map<string, SavedScene>();
  for (const scene of scenes)
    if (scene.fromDaySlot && !byMoment.has(scene.fromDaySlot))
      byMoment.set(scene.fromDaySlot, scene);
  return byMoment;
}

/** The board's finished files that its moments' Scenes don't hold as a take, and its fixed areas. */
function ownFiles(
  cast: string,
  board: Partial<DayToolCache>,
  scenes: ReadonlyMap<string, SavedScene>
): string[] {
  const owner = board.stillsCharacterId?.trim();
  // Another Cast's pictures aren't this Short's.
  if ((owner && owner !== cast) || !Array.isArray(board.stills)) return [];
  const files: string[] = [];
  for (const still of normalizeDaySlotStills(board.stills)) {
    const takes = scenes.get(still.slotId)?.takes ?? [];
    const add = (kind: string, name: string | undefined) => {
      if (name) files.push(`${still.slotId}/${kind}:${name}`);
    };
    const image = fileOfUrl(still.imageUrl);
    if (
      still.status === 'completed' &&
      image &&
      !takes.some(take =>
        still.promptId
          ? still.promptId === take.promptId || still.promptId === take.id
          : [take.imageUrl, take.rawUrl, take.framedUrl].some(url => fileOfUrl(url) === image)
      )
    )
      add('still', still.promptId || image);
    const shown = fileOfUrl(dayStillShownImage(still));
    // The same job as the picture before the fix, and work of its own. A Scene's take has the job,
    // not the fix.
    if (still.status === 'completed' && isAreaFix(shown)) add('fix', shown);
    const clip = fileOfUrl(still.clipUrl);
    if (
      // A clip from before its state was kept has none.
      (still.clipStatus ?? 'completed') === 'completed' &&
      clip &&
      !takes.some(take =>
        still.clipPromptId && take.clipPromptId
          ? still.clipPromptId === take.clipPromptId
          : fileOfUrl(take.clipUrl) === clip
      )
    )
      add('clip', still.clipPromptId || clip);
    add('narration', fileOfUrl(still.narrationUrl));
    if (still.endPose)
      add('end', stableJson(filesNamed(picked(still.endPose, SHORT_END_POSE_FIELDS, 'content'))));
  }
  return files.sort();
}

/**
 * `cast`'s Short in one copy: its board, in any stored form, and that copy's Scenes. Whose Short it
 * is, the caller says; a link of another Cast isn't this one's.
 */
export function shortPrints(
  cast: string,
  stored: Partial<DayToolCache>,
  storedScenes: readonly SavedScene[] = []
): ShortPrints {
  const link = stored.shortLink?.castId === cast ? stored.shortLink : undefined;
  const scriptId = link?.scriptId;
  const scenes = scriptId ? momentScenes(cast, scriptId, storedScenes) : new Map();
  const list: SavedScene[] = [...scenes.values()];
  const board = scriptId ? wholeDayBoard(stored, list) : stored;
  const slots = normalizeDaySlots(Array.isArray(board.slots) ? board.slots : [], board.dayLength);
  const thread = normalizeDayThread(board.dayThread);
  const event = normalizeDayEvent(board.dayEvent);
  const settings = {
    ...moodWords(board),
    ...(thread ? { thread } : {}),
    ...(event ? { event } : {}),
  };
  const files = ownFiles(cast, board, scenes);
  const moments = slots.map(slot => momentWords(slot, 'content', 'shots'));

  let words: unknown;
  let empty = false;
  if (scriptId) {
    const held = new Map(
      (dayMomentsFromShort({ ...board, slots }, list, { castId: cast, scriptId }) ?? slots).map(
        slot => [slot.id, stableJson(momentWords(slot, 'content', 'shots'))]
      )
    );
    // A moment its Shot holds says only what is the board's own, unless the board says otherwise:
    // words that didn't reach the Shot.
    const own = slots
      .map((slot, at) =>
        scenes.has(slot.id) && held.get(slot.id) === stableJson(moments[at])
          ? momentWords(slot, 'content')
          : moments[at]!
      )
      .filter(saysSomething);
    words = { scriptId, settings, own };
  } else {
    empty = !files.length && !event && !thread && !moments.some(saysSomething);
    const order = normalizeDaySlotOrder(board.slotOrder);
    words = {
      settings,
      moments: orderDaySlots(slots, order).map(slot => momentWords(slot, 'content', 'shots')),
    };
  }
  return {
    board: {
      print: empty ? '' : printOf({ words, files }),
      words: empty ? '' : printOf(words),
      files,
    },
    scenes: new Map(list.map(scene => [scene.id, scenePart(scene)])),
  };
}

/** `part` has the same words as `other` and no file that it lacks: nothing goes with it. */
export function onlyLacksFiles(part: ShortPart, other: ShortPart): boolean {
  return part.words === other.words && part.files.every(file => other.files.includes(file));
}

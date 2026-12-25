/**
 * What counts as one part of a Cast when two browsers' edits are combined (#644), as plain data for
 * storage/record-three-way.ts, and what each part is called in the question. Pure and free of
 * character/os.ts: the server reads it too. cast-merge-fields.test.ts holds the lists against
 * os.ts, so a new copied-up look field or list limit can't be forgotten here.
 */

import {
  isEmptyPart,
  type MergePath,
  type MergeRecord,
  type MergeRules,
} from '../storage/record-three-way';

/** The active look's fields, copied up onto the Cast (os.ts applyLookFields). */
export const ACTIVE_LOOK_FIELDS = [
  'descriptor',
  'hints',
  'ipAdapter',
  'reference',
  'lockedWardrobeId',
  'lockedLocation',
  'lockedVariationSeed',
  'alwaysIncludeClothing',
  'model',
  'detail',
  'negativeProfileId',
] as const;

/**
 * The id of the look a Cast from before looks is given: the same in every browser. A random one
 * made the same look a different one in each.
 */
export function defaultLookId(castId: string): string {
  return `look-default-${castId}`;
}

/** Its creation time: older than any look made since (looks are listed newest first). */
export const DEFAULT_LOOK_AT = 1;

export const CAST_MERGE_RULES: MergeRules = {
  ignore: ['id', 'version', 'updatedAt'],
  // A Cast's name is saved in three places.
  groups: { name: [['name'], ['characterName'], ['bio', 'name']] },
  split: ['bio', 'speech', 'characterProfile'],
  clearedWhole: ['bio'],
  lists: {
    looks: {
      key: 'id',
      max: 24,
      // A picture, the face that goes with it and the pictures before it.
      parts: { plate: ['reference', 'ipAdapter', 'plateHistory'] },
      newest: ['plateCheck', 'plateStance', 'keeperStandIns'],
    },
    lookPacks: { key: 'id', max: 16 },
    marks: { key: 'id', max: 6 },
    props: { key: 'id', max: 8 },
    moodBoard: { key: 'id', max: 24 },
    relationships: { key: 'castId' },
    wardrobe: { key: 'key', max: 24 },
  },
  copiedUp: {
    list: 'looks',
    active: 'activeLookId',
    fields: ACTIVE_LOOK_FIELDS,
    entry: record => ({
      id: defaultLookId(String(record.id)),
      name: 'Default',
      createdAt: DEFAULT_LOOK_AT,
      ...Object.fromEntries(ACTIVE_LOOK_FIELDS.map(field => [field, record[field]])),
    }),
  },
};

/** One part's name, inside a sentence. */
const FIELD_NAMES: Record<string, string> = {
  name: 'name',
  bio: 'character bible',
  'bio.look': 'bible look',
  'bio.personality': 'personality',
  'bio.catchphrase': 'catchphrase',
  'speech.manner': 'way of talking',
  'speech.accent': 'accent',
  'speech.pronunciations': 'pronunciations',
  'speech.catchphrases': 'lines',
  'characterProfile.sampleLines': 'sample lines',
  'characterProfile.history': 'history',
  'characterProfile.wants': 'wants',
  'characterProfile.never': 'never',
  tone: 'story tone',
  content: 'story rating',
  playAs: 'who you play',
  filmCut: 'film cut',
  activeLookId: 'look in use',
  looks: 'looks',
  lookPacks: 'look packs',
  marks: 'marks',
  props: 'props',
  moodBoard: 'mood board',
  relationships: 'people in their life',
  wardrobe: 'wardrobe',
  loraLibraryIds: 'LoRAs',
  loraTriggerPhrases: 'LoRA trigger words',
  traits: 'appearance',
  plateTraits: 'appearance in the picture',
  places: 'places',
  placePhotos: 'photos of their places',
  biblePicture: 'bible picture',
  voice: 'voice',
  voiceGivenNote: 'voice note',
  filmStyle: 'film style',
  castRole: 'role',
  sourceScript: 'script they come from',
  personaId: 'part',
  customPersona: 'part',
  setting: 'setting',
  notes: 'notes',
};

/** A list entry: what it is, and the field with its own name. */
const ENTRY_NAMES: Record<string, { what: string; nameFrom: string }> = {
  looks: { what: 'look', nameFrom: 'name' },
  lookPacks: { what: 'look pack', nameFrom: 'name' },
  marks: { what: 'mark', nameFrom: 'what' },
  props: { what: 'prop', nameFrom: 'name' },
  moodBoard: { what: 'mood board picture', nameFrom: 'note' },
  relationships: { what: 'relationship with', nameFrom: 'castId' },
  wardrobe: { what: 'outfit', nameFrom: 'label' },
};

/** Parts of a look, after the look's name. The plate is what the look shows: just the look. */
const LOOK_PART_NAMES: Record<string, string> = {
  plate: '',
  name: 'name',
  descriptor: 'description',
  hints: 'hints',
  lookNotes: 'notes',
  keptOutfit: 'outfit',
  lockedWardrobeId: 'locked outfit',
  lockedLocation: 'location',
  keeperEntryIds: 'keepers',
  preferredKeeperId: 'keeper in use',
  referenceSheet: 'reference sheet',
  model: 'model',
  detail: 'detail',
};

/** "lockedVariationSeed" → "locked variation seed", for a field with no name here. */
const spelled = (key: string) => key.replace(/([a-z])([A-Z])/g, '$1 $2').toLowerCase();

/** What a part is called in the question: `personality`, `look "Summer"`. */
export function castPartName(
  path: MergePath,
  records: readonly (MergeRecord | undefined)[],
  castName: (id: string) => string | undefined = () => undefined
): string {
  const [field, key, part] = path as [string, string?, string?];
  const entryName = key === undefined ? undefined : ENTRY_NAMES[field];
  if (!entryName) return FIELD_NAMES[path.join('.')] ?? spelled(path.at(-1)!);
  const rule = CAST_MERGE_RULES.lists[field]!;
  const own = records
    .flatMap(record => (Array.isArray(record?.[field]) ? (record[field] as MergeRecord[]) : []))
    .filter(entry => entry?.[rule.key] === key)
    .map(entry => entry[entryName.nameFrom])
    .find((name): name is string => typeof name === 'string' && Boolean(name.trim()));
  const name = field === 'relationships' ? castName(key!) : own;
  const extra = part === undefined ? '' : (LOOK_PART_NAMES[part] ?? spelled(part));
  return [entryName.what, name ? `"${name}"` : '', extra].filter(Boolean).join(' ');
}

/**
 * A part's value as the question quotes it, '' when there is none; null when it isn't text, so
 * the question names the item instead.
 */
export function castPartText(path: MergePath, value: unknown, record?: MergeRecord): string | null {
  if (isEmptyPart(value)) return '';
  if (path.length === 1 && path[0] === 'name') {
    const names = value as Record<string, unknown>;
    return String(names.name ?? '');
  }
  if (path.length === 1 && path[0] === 'activeLookId') {
    const looks = Array.isArray(record?.looks) ? (record.looks as MergeRecord[]) : [];
    return String(looks.find(look => look?.id === value)?.name ?? '');
  }
  if (typeof value === 'string') return value;
  if (Array.isArray(value)) {
    // Lines and trigger words read as text; so does a list too long to combine, by its names.
    const nameFrom = ENTRY_NAMES[path[0]!]?.nameFrom;
    const lines = value.map(item =>
      typeof item === 'string'
        ? item
        : nameFrom
          ? String((item as MergeRecord)?.[nameFrom] ?? '')
          : ''
    );
    return lines.every(Boolean) ? lines.join(', ') : null;
  }
  return null;
}

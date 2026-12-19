/**
 * Recurring places: a Cast member's home and workplace look the same in every still. Day draws
 * each beat's Setting on its own ("sunlit bedroom with rumpled white sheets", "warm kitchen with
 * a pot on the stove"), so every room was a different apartment. A place is one fixed look —
 * the whole home's walls / floors / windows, plus each room's signature pieces — added to any
 * Setting that is a room of that home (or that office).
 *
 * Every Cast has a home and a workplace without setting anything up (a design picked from their
 * id); Cast → Places changes it or turns it off.
 */

export type CastPlaceKind = 'home' | 'work';

export type HomeRoom = 'bedroom' | 'bathroom' | 'kitchen' | 'living room' | 'hallway' | 'balcony';
export type WorkRoom = 'desk' | 'meeting room' | 'kitchen';

/** Every room of a home and of a workplace (location/records.ts LOCATION_ROOMS must match). */
export const HOME_ROOM_NAMES: readonly HomeRoom[] = [
  'bedroom',
  'bathroom',
  'kitchen',
  'living room',
  'hallway',
  'balcony',
];
export const WORK_ROOM_NAMES: readonly WorkRoom[] = ['desk', 'meeting room', 'kitchen'];

export type CastPlaceDesign = {
  id: string;
  label: string;
  /** What every room of it shares. */
  style: string;
  rooms: Record<string, string>;
};

/**
 * Live (2026-10-09, Rapid, same 8 home beats): no place = a different home in every still; Brick
 * loft = one apartment throughout (walls, windows, floors, each room's pieces). Bathroom pieces
 * name no mirror — the beats bring their own, and a second one cloned her in it.
 */
export const HOME_DESIGNS: readonly CastPlaceDesign[] = [
  {
    id: 'brick-loft',
    label: 'Brick loft',
    style:
      'white-painted brick walls, honey oak floorboards, tall black-framed windows, brass fixtures',
    rooms: {
      bedroom:
        'a low oak bed with oatmeal linen bedding and a mustard throw, a rattan pendant lamp',
      bathroom: 'white zellige tiles, brass taps, a freestanding white tub',
      kitchen: 'sage-green cabinets, white marble counters, open oak shelves with cream ceramics',
      'living room': 'a deep-green velvet sofa, a round jute rug, a tall monstera plant',
      hallway: 'a tall arched oak mirror, a row of brass coat hooks',
      balcony: 'a narrow black iron balcony with terracotta pots',
    },
  },
  {
    id: 'scandi',
    label: 'Bright Scandi flat',
    style: 'white walls, pale ash floors, big plain windows with sheer linen curtains',
    rooms: {
      bedroom: 'a white bed with light-gray linen, a round paper pendant lamp, a birch nightstand',
      bathroom: 'pale gray terrazzo tiles, a floating oak shelf, a glass shower',
      kitchen: 'white flat-front cabinets, a pale oak worktop, a row of white mugs on a shelf',
      'living room': 'a light-gray boucle sofa, a pale wool rug, a tall fiddle-leaf fig',
      hallway: 'a white bench under a round wall mirror',
      balcony: 'a small balcony with a folding birch chair',
    },
  },
  {
    id: 'old-flat',
    label: 'Cozy old flat',
    style: 'warm cream walls, worn herringbone parquet, old white sash windows, vintage lamps',
    rooms: {
      bedroom: 'an iron bed frame with a floral quilt, a wicker chair piled with cushions',
      bathroom: 'black-and-white checkered floor tiles, a pedestal sink, a clawfoot tub',
      kitchen: 'cream painted cabinets, butcher-block counters, copper pans hanging',
      'living room': 'a rust-orange corduroy sofa, a patterned red rug, overflowing bookshelves',
      hallway: 'a vintage gilded mirror and a wooden coat stand',
      balcony: 'a small balcony with string lights and herb pots',
    },
  },
  {
    id: 'city-modern',
    label: 'Modern city apartment',
    style: 'charcoal walls, polished concrete floors, floor-to-ceiling windows over the city',
    rooms: {
      bedroom: 'a platform bed with charcoal bedding, a black marble nightstand, a globe lamp',
      bathroom: 'black slate tiles, matte black taps, a walk-in rain shower',
      kitchen: 'matte black cabinets, a white quartz island, globe pendant lights',
      'living room': 'a cognac leather sofa, a black marble coffee table',
      hallway: 'a black-framed floor mirror and a slim console table',
      balcony: 'a glass-railed balcony high over the city',
    },
  },
];

export const WORK_DESIGNS: readonly CastPlaceDesign[] = [
  {
    id: 'glass-office',
    label: 'Bright glass office',
    style: 'a bright modern office: white desks, glass partitions, light oak floors, big windows',
    rooms: {
      desk: 'a white desk with a laptop and a small potted plant',
      'meeting room': 'a glass-walled meeting room with a long oak table and a whiteboard',
      kitchen: 'a white office kitchen with a coffee machine and oak stools',
    },
  },
  {
    id: 'brick-studio',
    label: 'Brick studio',
    style: 'a creative studio office: exposed brick, black steel windows, plants everywhere',
    rooms: {
      desk: 'a wooden trestle desk with a monitor and sketches pinned above it',
      'meeting room': 'a meeting nook with a reclaimed wood table and a chalkboard wall',
      kitchen: 'a small kitchen corner with open shelves and a vintage espresso machine',
    },
  },
  {
    id: 'tower',
    label: 'Corporate tower',
    style:
      'a corporate office high in a tower: dark wood, gray carpet, frosted glass, skyline views',
    rooms: {
      desk: 'a dark wood desk with two monitors',
      'meeting room': 'a boardroom with a long dark table and leather chairs',
      kitchen: 'a sleek office pantry with a steel coffee machine',
    },
  },
];

import {
  getCharacter,
  upsertCharacter,
  type CastPlaceChoice,
  type CastPlaces,
  type CharacterRecord,
} from '../character/os';
import {
  deleteLocation,
  loadLocations,
  locationUsers,
  ownedLocation,
  type LocationRecord,
} from '../location/records';

export type { CastPlaceChoice, CastPlaces };

/** Longest own description kept (one line of a prompt). */
export const CAST_PLACE_CUSTOM_MAX = 200;

function hash(value: string): number {
  let h = 0;
  for (const char of value) h = (h * 31 + char.charCodeAt(0)) >>> 0;
  return h;
}

function designsOf(kind: CastPlaceKind): readonly CastPlaceDesign[] {
  return kind === 'home' ? HOME_DESIGNS : WORK_DESIGNS;
}

/** The design a Cast gets without picking one — stable for their id. */
export function defaultPlaceDesign(castId: string, kind: CastPlaceKind): CastPlaceDesign {
  const list = designsOf(kind);
  return list[hash(`${kind}:${castId}`) % list.length]!;
}

export function normalizeCastPlaces(value: unknown): CastPlaces | undefined {
  if (!value || typeof value !== 'object') return undefined;
  const out: CastPlaces = {};
  for (const kind of ['home', 'work'] as const) {
    const raw = (value as Record<string, unknown>)[kind];
    if (!raw || typeof raw !== 'object') continue;
    const choice = raw as Record<string, unknown>;
    if (choice.off === true) {
      out[kind] = { off: true };
    } else if (typeof choice.custom === 'string' && choice.custom.trim()) {
      out[kind] = {
        custom: choice.custom.replace(/\s+/g, ' ').trim().slice(0, CAST_PLACE_CUSTOM_MAX),
      };
    } else if (
      typeof choice.design === 'string' &&
      designsOf(kind).some(design => design.id === choice.design)
    ) {
      out[kind] = { design: choice.design };
    }
  }
  return Object.keys(out).length ? out : undefined;
}

/** A place as it is used: its shared look and (for a design) each room's pieces. Null = off. */
export type ResolvedPlace = {
  kind: CastPlaceKind;
  label: string;
  style: string;
  rooms: Record<string, string>;
};

/**
 * Her home or workplace as it is used. Read first from her own Location (Cast item 4: a Location
 * with her id and this kind, its look and rooms), else from the Cast record as before. No
 * Location is owned yet, so every place still comes from the Cast record.
 */
export function resolveCastPlace(
  cast: { id?: string; places?: CastPlaces } | null | undefined,
  kind: CastPlaceKind,
  locations?: readonly LocationRecord[] | null
): ResolvedPlace | null {
  const id = cast?.id?.trim();
  if (!id) return null;
  // Her own Location wins over the Cast record — also when the record says this place is off:
  // once she has the Location, it is her place (a Location is turned off by removing it).
  const owned = ownedLocation(id, kind, locations);
  if (owned) {
    return { kind, label: owned.name, style: owned.look, rooms: { ...(owned.rooms ?? {}) } };
  }
  const choice = normalizeCastPlaces(cast?.places)?.[kind];
  if (choice && 'off' in choice) return null;
  if (choice && 'custom' in choice) {
    return { kind, label: 'Own description', style: choice.custom, rooms: {} };
  }
  const design =
    (choice && 'design' in choice && designsOf(kind).find(entry => entry.id === choice.design)) ||
    defaultPlaceDesign(id, kind);
  return { kind, label: design.label, style: design.style, rooms: design.rooms };
}

/**
 * The Cast page's line under a place (Cast → Places): what it looks like and the rooms it is
 * used for, or that it is off. Her own Location first, as every still reads it.
 */
export function castPlaceNote(
  cast: { id?: string; places?: CastPlaces } | null | undefined,
  kind: CastPlaceKind,
  rooms: string,
  locations?: readonly LocationRecord[] | null
): string {
  const resolved = resolveCastPlace(cast, kind, locations);
  return resolved
    ? `${resolved.style.charAt(0).toUpperCase()}${resolved.style.slice(1)}. Used for: ${rooms}.`
    : 'Off — each still in these rooms is made up on its own.';
}

/** Somewhere else with rooms — never her home. */
const NOT_HOME_RE =
  /\b(hotel|motel|resort|villa|cabin|chalet|cottage|airbnb|hostel|dorm|friend'?s|party at|office|studio|gym|spa|caf[eé]|bar|pub|restaurant|club|cruise|beach|pool|lobby|boutique|store|shop|salon|hospital|dressing room|backstage|locker|campsite|tent|train|plane|car\b|outside|exterior|porch|steps|building|front door|stairwell|rooftop|garden|yard|street)\b/i;
const WORK_RE = /\b(office|open-plan|meeting room|conference room|boardroom|coworking|cubicle)\b/i;
const NOT_WORK_RE =
  /\b(entrance|outside|exterior|building|street|lobby|parking|home office|near|caf[eé]|restaurant|bar|pub)\b/i;

const HOME_ROOMS: Array<[HomeRoom, RegExp]> = [
  ['bathroom', /\b(bathroom|bath tub|bathtub|shower)\b/i],
  ['kitchen', /\b(kitchen|fridge|stove)\b/i],
  ['bedroom', /\b(bedroom|bedside|bed)\b/i],
  ['bathroom', /\bvanity\b/i],
  ['living room', /\b(living room|lounge|sofa|couch)\b/i],
  ['hallway', /\b(hallway|entryway|entrance hall)\b/i],
  ['balcony', /\bbalcony\b/i],
];
const WORK_ROOMS: Array<[WorkRoom, RegExp]> = [
  ['meeting room', /\b(meeting room|conference room|boardroom|whiteboard)\b/i],
  ['kitchen', /\b(kitchen|pantry|coffee machine)\b/i],
  ['desk', /\b(desk|open-plan|office)\b/i],
];

/** Which room of which place a Setting is, or null when it is somewhere else. */
export function placeRoomOfSetting(
  setting: string | null | undefined
): { kind: CastPlaceKind; room: string } | null {
  const text = setting?.trim() ?? '';
  if (!text) return null;
  if (WORK_RE.test(text) && !NOT_WORK_RE.test(text)) {
    const room = WORK_ROOMS.find(([, re]) => re.test(text))?.[0] ?? 'desk';
    return { kind: 'work', room };
  }
  if (NOT_HOME_RE.test(text)) return null;
  const room = HOME_ROOMS.find(([, re]) => re.test(text))?.[0];
  if (room) return { kind: 'home', room };
  return /\b(at home|apartment|flat|her place|his place)\b/i.test(text)
    ? { kind: 'home', room: 'living room' }
    : null;
}

/** Marks a Setting that already carries a place (so it is never added twice). */
const PLACE_MARK_RE = /\b(?:in (?:her|his) (?:apartment|home)|at (?:her|his) office):/;

/**
 * The Setting with the Cast's place: "warm kitchen with a pot on the stove, in her apartment:
 * <shared look>; <the kitchen's pieces>". Unchanged when it is not a room of their home or
 * office, or the place is off.
 */
export function withCastPlace(
  setting: string | null | undefined,
  cast: { id?: string; places?: CastPlaces } | null | undefined,
  lead: 'woman' | 'man' | string = 'woman',
  /** The saved Locations: her own home or workplace among them is read first. */
  locations?: readonly LocationRecord[] | null
): string | undefined {
  const text = setting?.trim();
  if (!text) return text || undefined;
  if (PLACE_MARK_RE.test(text)) return text;
  const where = placeRoomOfSetting(text);
  if (!where) return text;
  const place = resolveCastPlace(cast, where.kind, locations);
  if (!place) return text;
  const pronoun = lead === 'man' ? 'his' : 'her';
  const head = where.kind === 'home' ? `in ${pronoun} apartment` : `at ${pronoun} office`;
  const room = place.rooms[where.room];
  return `${text.replace(/[.\s]+$/, '')}, ${head}: ${place.style}${room ? `; ${room}` : ''}`;
}

/** Save one place choice on the Cast (null = back to the design picked for them). */
export function saveCastPlace(
  castId: string,
  kind: CastPlaceKind,
  choice: CastPlaceChoice | null
): CharacterRecord | undefined {
  const character = getCharacter(castId.trim());
  if (!character) return undefined;
  const places: CastPlaces = { ...(normalizeCastPlaces(character.places) ?? {}) };
  if (choice) places[kind] = choice;
  else delete places[kind];
  const next = normalizeCastPlaces(places);
  if (next) {
    upsertCharacter({ ...character, places: next });
  } else {
    // Cleared, not left out: an update without the field keeps the old value (character-os
    // mergeCharacterUpdate spreads the stored record first), so removing the last one did nothing.
    upsertCharacter({ ...character, places: undefined });
  }
  return getCharacter(character.id);
}

/** The Scenes set in her own Location of that kind (none when she has none). */
export function castPlaceInUseBy(
  castId: string,
  kind: CastPlaceKind,
  scenes: Parameters<typeof locationUsers>[1]
): string[] {
  const owned = ownedLocation(castId, kind, loadLocations());
  return owned ? locationUsers(owned.id, scenes) : [];
}

/**
 * A change on the Cast page's Places (a design, own words, off, a room photo) when she may own a
 * Location of that kind (Cast item 4). Her own Location wins over the Cast record in every
 * reader, so an edit saved only on the record would change nothing: the record is saved first
 * (`save`), then her Location of that kind is removed, and the record's place is hers again.
 * Refused, with nothing saved, while a Scene's shot is set in that Location (`refusedBy`: those
 * Scenes' names), as deleting a Location is. Without one, it is `save` alone, as before.
 */
export function changeCastPlace(
  castId: string,
  kind: CastPlaceKind,
  save: () => CharacterRecord | undefined,
  scenes: Parameters<typeof locationUsers>[1]
): { character?: CharacterRecord; refusedBy?: string[] } {
  const usedBy = castPlaceInUseBy(castId, kind, scenes);
  if (usedBy.length) return { refusedBy: usedBy };
  const owned = ownedLocation(castId, kind, loadLocations());
  const character = save();
  if (owned && character) deleteLocation(owned.id, scenes);
  return { character };
}

/** The refusal's words when a change to her place would take away a Location a Scene uses. */
export function castPlaceRefusal(usedBy: readonly string[], off: boolean): string {
  const one = usedBy.length === 1;
  return `${off ? 'Not turned off' : 'Not changed'}: ${usedBy.join(', ')} ${one ? 'is' : 'are'} set here. Set ${one ? 'it' : 'them'} somewhere else first.`;
}

/** "home:living room" — the key a room's photo is kept under on the Cast. */
export function placePhotoKey(kind: CastPlaceKind, room: string): string {
  return `${kind}:${room}`;
}

/** The rooms a photo can be given for, as the Cast's Places section offers them. */
export const PLACE_PHOTO_ROOMS: ReadonlyArray<{
  kind: CastPlaceKind;
  room: string;
  label: string;
}> = [
  { kind: 'home', room: 'living room', label: 'Living room' },
  { kind: 'home', room: 'kitchen', label: 'Kitchen' },
  { kind: 'home', room: 'bedroom', label: 'Bedroom' },
  { kind: 'home', room: 'bathroom', label: 'Bathroom' },
  { kind: 'work', room: 'desk', label: 'Office' },
];

/**
 * The photo of the room a Setting is set in, when the Cast gave one (and the place is not off).
 * Her own Location's room photo first (Cast item 4) — when she has that Location, its photos are
 * the only ones read for it — else the Cast record's.
 */
export function castPlacePhotoFor(
  cast:
    { id?: string; places?: CastPlaces; placePhotos?: Record<string, string> } | null | undefined,
  setting: string | null | undefined,
  locations?: readonly LocationRecord[] | null
): { filename: string; kind: CastPlaceKind; room: string } | null {
  const where = placeRoomOfSetting(setting);
  if (!where) return null;
  const owned = ownedLocation(cast?.id, where.kind, locations);
  if (owned) {
    const filename = owned.roomPhotos?.[where.room]?.trim();
    return filename ? { filename, ...where } : null;
  }
  if (!cast?.placePhotos) return null;
  if (!resolveCastPlace(cast, where.kind)) return null;
  const filename = cast.placePhotos[placePhotoKey(where.kind, where.room)]?.trim();
  return filename ? { filename, ...where } : null;
}

/**
 * The still's prompt around a room photo in Image `image`: the place words (", in her apartment:
 * …") become that room, and the pose map it replaces is no longer named — the pose stays in
 * words. Live (Edit 2511, 2026-10-16, a living-room beat, four seeds): the photo's sofa, rug,
 * plants and lamps in every still (the place words alone: their own room), the pose 4/4 without
 * the map.
 */
export function withPlacePhotoInPrompt(
  prompt: string,
  image = 3,
  options: {
    /**
     * Name the room first in the SCENE line (Rapid AIO): with the room only further along, the
     * photo came through 3/8; led with "the room shown in Image 3 is where she is" 4/4 (live
     * 2026-10-16, the same seeds).
     */
    lead?: boolean;
    /**
     * A location record's name (M8): its words (", at Corner café: …") become the room in the
     * photo, as her home's do.
     */
    place?: string;
    /**
     * The shot's Setting words as the prompt says them: the Day recipe's "SCENE: she is in the
     * <words> — show that place around her." and "Place: <words>." become the room in the photo
     * (a location with no look of its own — one made from a photo — has no ", at Name: …").
     */
    words?: string;
    /**
     * Keep the Setting's words beside the photo ("SCENE: she is at the quiet city street, in the
     * room shown in Image 2 …") — a script scene's own room (One room a scene), whose words are
     * the scene's place. Not a location made from a photo (its name is only "Place from a photo").
     */
    keepWords?: boolean;
  } = {}
): string {
  const room = `in the room shown in Image ${image} — the same walls, floor, windows, furniture, plants and colours`;
  const escape = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  // The long Outfit Keep brief explains Image 3 as an OpenPose map at length: those lines go
  // (they told the model the room photo was a skeleton).
  const unmapped = prompt
    .split('\n')
    .filter(
      line =>
        !new RegExp(
          `^(?:Match Image ${image} body positions|Image ${image} is (?:an OpenPose|only a pose map))`
        ).test(line.trim())
    )
    .join('\n')
    .replace(
      new RegExp(
        ` — the Image ${image} keypoint skeleton is pose control, never drawn into the scene`,
        'g'
      ),
      ''
    );
  const placed = options.lead
    ? unmapped
        .replace(
          /\bSCENE: (she|he) is in /,
          `SCENE: the room shown in Image ${image} is where $1 is — exactly that room: `
        )
        .replace(
          /(\bSETTING \(mandatory[^)]*\): )/,
          `$1the room shown in Image ${image} is where the subject is — exactly that room: `
        )
    : unmapped;
  const placeWords = options.place?.trim() ? `|at ${escape(options.place.trim())}` : '';
  const words = options.words
    ?.trim()
    .replace(/[.\s]+$/, '')
    .replace(/^(?:an?|the)\s+/i, '');
  const worded = words
    ? placed
        .replace(
          new RegExp(
            `\\bSCENE: (she|he) is in (?:the )?${escape(words)} — show that place around (?:her|him)\\.`,
            'i'
          ),
          // The place's words stay beside the photo: on its own, "the room shown in Image 2"
          // left close-ups with nothing naming the place, and they kept the plate's studio wall
          // (s22, 2026-11-14: 4 of 43 Edit 2511 finals on a plain backdrop).
          options.keepWords ? `SCENE: $1 is at the ${words}, ${room}.` : `SCENE: $1 is ${room}.`
        )
        .replace(
          new RegExp(`\\bPlace: (?:the )?${escape(words)}\\.`, 'i'),
          `Place: the room shown in Image ${image}.`
        )
    : placed;
  return worded
    .replace(/,? exactly as the pose map in Image \d shows/g, '')
    .replace(
      /\s*Match (?:her|his|their two) bod(?:y|ies) to the (?:second|third|fourth) image \(pose map\)\./g,
      ''
    )
    .replace(
      new RegExp(
        `, (?:in (?:her|his) (?:apartment|home)|at (?:her|his) office${placeWords}): .*?(?= — |\\.(?:\\s|$)|\\n)`,
        'g'
      ),
      `, ${room}`
    );
}

/**
 * The still's prompt with a room photo as Image 2, where nothing else takes Image 2 — Qwen-Image
 * 2.1 starting from a dressed plate (the plate is Image 1 and wears the outfit, so no clothing
 * image rides along). The room's words become that room ({@link withPlacePhotoInPrompt}); the beat
 * leads as the pose, the photo is said to be empty, and one person is said to be in the picture.
 * Null when the prompt names no place to replace (nothing to anchor the photo to).
 *
 * Live (Turbo, a Harbour café location, Lena's dressed plate, 2026-10-28): the photo as Image 2
 * with only the place words swapped kept the exact room 3/3 but put a second woman at a table 2/3
 * and lost the pose 3/3; saying the photo is empty and that there is one person: no second woman
 * 4/4, pose still lost; the beat as the first line too: exact room 6/6, no second person 6/6,
 * seated reading 4/6 (words alone, no photo: the room's layout changed every seed, seated 1/3).
 */
export function withRoomPhotoAsImage2(
  prompt: string,
  options: { beat?: string; place?: string; words?: string; keepWords?: boolean } = {}
): string | null {
  const placed = withPlacePhotoInPrompt(prompt, 2, {
    place: options.place,
    words: options.words,
    ...(options.keepWords ? { keepWords: true } : {}),
  });
  if (!placed.includes('in the room shown in Image 2')) return null;
  const beat = options.beat?.trim().replace(/[.\s]+$/, '');
  const pose = beat
    ? `POSE (most important): ${beat} — the body as that says, never standing square-on to the camera with arms at the sides. `
    : '';
  return (
    `${pose}Image 2 is a photo of an EMPTY room — the place only, with nobody in it. ${placed}` +
    ' Exactly one person in the whole picture: the one from Image 1, doing the beat — never a second person anywhere.'
  );
}

/**
 * A still's words when the room photo rides as Image 4 (the hook's roomAsImage4). A group still
 * (a third face in Image 3) names the room: `withPlacePhotoInPrompt(prompt, 4, { lead: true })`.
 * The Rapid AIO adult duo (Image 3 the two-skeleton map) keeps its words as written and only
 * sends the photo (#322, 2026-12-15, six pairs: faults 5 → 3 of 6, the room 0 → 1, both people
 * 6/6 either way). Edit 2511's group still kept its words (a tie by the test's rule).
 */
export function withRoomAsImage4(prompt: string, still: 'group' | 'rapid-adult-duo'): string {
  return still === 'group' ? withPlacePhotoInPrompt(prompt, 4, { lead: true }) : prompt;
}

/**
 * The long adult brief (qwen-rapid-nude-edit.ts, where Image 3 is the two-skeleton map) with a
 * room photo as Image `image`: its "Change the scene so she is indoors at …" names that room.
 * Live (Rapid AIO NSFW v23, 2026-10-17, the room as Image 4 with only its ReferenceLatent): see
 * the hook's roomAsImage4. No longer applied there since #322 (withRoomAsImage4).
 */
export function withPlacePhotoInLongAdultBrief(prompt: string, image = 4): string {
  const scene = /\bChange the scene so (she|he) is indoors at [^.]*?(?= — |, lit )/;
  return scene.test(prompt)
    ? prompt.replace(
        scene,
        `Change the scene so $1 is indoors in the room shown in Image ${image} — exactly that room: the same walls, floor, windows, furniture, plants and colours`
      )
    : withPlacePhotoInAdultPrompt(prompt, image);
}

/** Keep (or with null, drop) the photo of one room on the Cast. */
export function saveCastPlacePhoto(
  castId: string,
  kind: CastPlaceKind,
  room: string,
  filename: string | null
): CharacterRecord | undefined {
  const character = getCharacter(castId.trim());
  if (!character) return undefined;
  const photos = { ...(character.placePhotos ?? {}) };
  const key = placePhotoKey(kind, room);
  if (filename?.trim()) photos[key] = filename.trim();
  else delete photos[key];
  // An empty map, not a missing key: a save merges into the stored record.
  upsertCharacter({ ...character, placePhotos: photos });
  return getCharacter(character.id);
}

/**
 * An adult Rapid solo still's prompt with a room photo in Image `image` (its pose map stays the
 * second image): the "Room:" sentence becomes that room, or one is added after the Moment.
 * Live (Rapid AIO NSFW v23, 2026-10-16, a couch still, four seeds): the photo's velvet sofa 4/4,
 * its rug and plant on some. Clothed Rapid stills ignored the photo (0/4) and are left alone.
 */
export function withPlacePhotoInAdultPrompt(
  prompt: string,
  image = 3,
  options: {
    /** The room took the pose map's place (duos): the map sentence goes, the pose is in words. */
    replacesMap?: boolean;
  } = {}
): string {
  const room = `Room: the room shown in Image ${image} — the same walls, floor, windows, furniture, plants and colours.`;
  if (options.replacesMap) {
    prompt = prompt.replace(
      /\s*Match (?:her|his|their two|the two) bod(?:y|ies) (?:to|in) the (?:second|third|fourth) image \(pose map\)\./g,
      ''
    );
  }
  if (/\bRoom: [^.]*\./.test(prompt)) return prompt.replace(/\bRoom: [^.]*\./, room);
  return /\bMoment: [^.]*\./.test(prompt)
    ? prompt.replace(/(\bMoment: [^.]*\.)/, `$1 ${room}`)
    : `${prompt} ${room}`;
}

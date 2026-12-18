/**
 * Two people in one shot (Outfit brief item 6, 2026-12-10): before a run of two-person shots,
 * both people's dressed plates side by side, with advice-only notes when the two outfits are
 * nearly the same, or when one person is a single colour from head to toe. Read from the stored
 * outfit data only (the kit's name — colour, fabric, garment — a clothing photo's description,
 * the shoes in words); no picture is looked at. The notes never block or change a run. Pure.
 */

import { activeLook, type CharacterRecord } from '@/lib/character/os';
import { resolveFittingPlateFromCharacter } from '@/lib/character/plate';
import { dressPlateFromRetiredEngine, type DayDressPlateEntry } from '@/lib/day/dress-plate-cache';
import { isDayAdultMood, normalizeDayMood } from '@/lib/day/planner';
import type { SavedScene } from '@/lib/day/scenes';
import { kitFabric } from '@/lib/wardrobe/fabric-fit';

/**
 * Colour words, each with the family it reads as on screen — navy and midnight blue, crimson and
 * burgundy look alike at a glance. The catalogue's own colours (scripts/clothing-word-pools.mjs)
 * and the common words a clothing photo's description uses.
 */
const COLOUR_FAMILY: Readonly<Record<string, string>> = {
  black: 'black',
  charcoal: 'black',
  obsidian: 'black',
  ink: 'black',
  jet: 'black',
  onyx: 'black',
  white: 'white',
  'off-white': 'white',
  cream: 'white',
  ivory: 'white',
  pearl: 'white',
  snow: 'white',
  frost: 'white',
  ecru: 'white',
  grey: 'grey',
  gray: 'grey',
  'slate gray': 'grey',
  'slate grey': 'grey',
  'heather gray': 'grey',
  'heather grey': 'grey',
  ash: 'grey',
  smoke: 'grey',
  steel: 'grey',
  pewter: 'grey',
  silver: 'grey',
  stone: 'grey',
  gunmetal: 'grey',
  navy: 'navy',
  'midnight blue': 'navy',
  indigo: 'navy',
  blue: 'blue',
  cobalt: 'blue',
  'sky blue': 'blue',
  'powder blue': 'blue',
  'denim blue': 'blue',
  'royal blue': 'blue',
  'light blue': 'blue',
  teal: 'teal',
  aqua: 'teal',
  turquoise: 'teal',
  green: 'green',
  'forest green': 'green',
  olive: 'green',
  sage: 'green',
  moss: 'green',
  pine: 'green',
  emerald: 'green',
  mint: 'green',
  lime: 'green',
  yellow: 'yellow',
  mustard: 'yellow',
  'sunflower yellow': 'yellow',
  gold: 'yellow',
  orange: 'orange',
  'burnt orange': 'orange',
  rust: 'orange',
  terracotta: 'orange',
  copper: 'orange',
  red: 'red',
  'brick red': 'red',
  crimson: 'red',
  scarlet: 'red',
  burgundy: 'red',
  wine: 'red',
  maroon: 'red',
  pink: 'pink',
  blush: 'pink',
  rose: 'pink',
  magenta: 'pink',
  fuchsia: 'pink',
  coral: 'pink',
  salmon: 'pink',
  peach: 'pink',
  purple: 'purple',
  violet: 'purple',
  lavender: 'purple',
  lilac: 'purple',
  plum: 'purple',
  brown: 'brown',
  chocolate: 'brown',
  espresso: 'brown',
  camel: 'brown',
  tan: 'brown',
  bronze: 'brown',
  sepia: 'brown',
  clay: 'brown',
  beige: 'beige',
  sand: 'beige',
  khaki: 'beige',
  oatmeal: 'beige',
  taupe: 'beige',
};

/** Longest first, so "midnight blue" is read before "blue", "off-white" before "white". */
const COLOUR_RES = Object.keys(COLOUR_FAMILY)
  .sort((a, b) => b.length - a.length)
  .map(
    word =>
      [word, new RegExp(`(^|[^a-z])${word.replace(/[-\s]/g, '[-\\s]')}(?![a-z])`, 'gi')] as const
  );

/** The catalogue's fits ("relaxed-fit", "oversized"…): not part of the garment. */
const FIT_RE =
  /\b(?:relaxed[-\s]fit|slim[-\s]fit|oversized|cropped|tailored|boxy|tapered|wide[-\s]leg|high[-\s]waisted|low[-\s]rise|double[-\s]breasted|single[-\s]breasted|unstructured)\b/gi;

/**
 * Garment words a clothing photo's description may use (the first named is taken), and the
 * head noun of a kit's garment when its last word is a detail ("dress with pockets").
 */
const GARMENT_WORDS = [
  'evening gown',
  'gown',
  'jumpsuit',
  'boiler suit',
  'romper',
  'overalls',
  'tuxedo',
  'suit',
  'dress',
  'sari',
  'kimono',
  'robe',
  'coat',
  'jacket',
  'blazer',
  'parka',
  'cardigan',
  'hoodie',
  'sweater',
  'jumper',
  'blouse',
  'shirt',
  't-shirt',
  'tee',
  'tank top',
  'top',
  'vest',
  'jeans',
  'trousers',
  'pants',
  'shorts',
  'skirt',
  'leggings',
  'uniform',
  'bikini',
  'swimsuit',
  'pajamas',
  'pyjamas',
] as const;
const GARMENT_WORD_RES = new RegExp(
  `\\b(${[...GARMENT_WORDS].sort((a, b) => b.length - a.length).join('|')})\\b`,
  'gi'
);

/**
 * Kit categories that dress someone head to toe (bar the shoes). A top, a pair of trousers or a
 * coat alone leaves the rest to the still: no head-to-toe reading from those.
 */
const WHOLE_OUTFIT_CATEGORIES = new Set([
  'outfit',
  'formalwear',
  'traditional',
  'sleepwear',
  'swimwear',
  'intimate',
  'underwear',
]);

/** What one person wears, as stored: a catalog kit, or a clothing photo's words; and the shoes. */
export type TwoPeopleOutfit = {
  /** The catalog kit's id ("outfit-oversized-crimson-denim-overall-dress"). */
  kitId?: string;
  /** The kit's label ("oversized crimson denim overall dress"); the id read as words when unset. */
  kitLabel?: string;
  /** A clothing photo's description (no kit). */
  description?: string;
  /** The shoes in words ('' or unset: auto, left to the still). */
  footwear?: string;
};

/** The outfit read for the comparison. */
export type OutfitReading = {
  /** Something to read at all (a kit or a description). */
  known: boolean;
  /** Colour families the clothes name, in order, once each. */
  colours: string[];
  fabric: string | null;
  /** The garment, without fit, colour and fabric ("overall dress"). */
  garment: string | null;
  /** Its head noun ("dress"), what two garments are compared by. */
  garmentHead: string | null;
  /** The kit dresses the whole body (a full outfit, not a top); a photo counts as whole. */
  whole: boolean;
  /** Colour families the shoes name; [] when auto, barefoot or no colour is said. */
  shoeColours: string[];
};

/** "outfit-oversized-crimson-denim-overall-dress" → its category, "outfit". */
function kitCategory(kitId: string | undefined): string {
  return kitId?.trim().split('-')[0]?.toLowerCase() ?? '';
}

/** A catalog id read as words when its label hasn't loaded (clothing-catalog-client's way). */
function kitWords(kitId: string): string {
  return kitId
    .trim()
    .replace(/^[a-z]+-/, '')
    .split('-')
    .join(' ');
}

/** Colour families named in a text, in order of first mention, once each. */
export function outfitColourFamilies(text: string | null | undefined): string[] {
  const source = (text ?? '').toLowerCase();
  if (!source.trim()) return [];
  const found: Array<{ at: number; family: string }> = [];
  let rest = source;
  for (const [word, re] of COLOUR_RES) {
    re.lastIndex = 0;
    for (const match of rest.matchAll(re)) {
      const at = (match.index ?? 0) + match[1]!.length;
      found.push({ at, family: COLOUR_FAMILY[word]! });
    }
    // Blank it out (same length) so "blue" isn't read again inside "midnight blue".
    rest = rest.replace(re, (whole, lead: string) => lead + ' '.repeat(whole.length - lead.length));
  }
  return [...new Set(found.sort((a, b) => a.at - b.at).map(entry => entry.family))];
}

/** Strip colours, fits and a fabric from a kit label, leaving the garment. */
function garmentOf(label: string, fabric: string | null): string {
  let rest = label.toLowerCase().replace(FIT_RE, ' ');
  for (const [, re] of COLOUR_RES) rest = rest.replace(re, '$1 ');
  if (fabric)
    rest = rest.replace(new RegExp(`(^|\\s)${fabric.replace(/-/g, '\\-')}(?=\\s|$)`), ' ');
  return rest.replace(/\s+/g, ' ').trim();
}

/**
 * The garment's head noun, from its first clause: "slip dress" → "dress", "shirt dress with a
 * belt" → "dress", "sari with draped blouse" → "sari". The last garment word there, else its last
 * word (a kit's garment); `knownOnly`: a garment word or nothing (a photo's description).
 */
function headOf(garment: string, options: { knownOnly?: boolean } = {}): string | null {
  const main =
    garment
      .toLowerCase()
      .split(/\s+(?:with|and|over|under)\s+|,/)[0]
      ?.trim() ?? '';
  const words = [...main.matchAll(GARMENT_WORD_RES)].map(match => match[1]!);
  if (words.length || options.knownOnly) return words.at(-1)?.toLowerCase() ?? null;
  return main.split(/\s+/).at(-1) || null;
}

/** Read one person's stored outfit for the comparison. */
export function readTwoPeopleOutfit(outfit: TwoPeopleOutfit | null | undefined): OutfitReading {
  const kitId = outfit?.kitId?.trim() ?? '';
  const label = outfit?.kitLabel?.trim() || (kitId ? kitWords(kitId) : '');
  const description = outfit?.description?.replace(/\s+/g, ' ').trim() ?? '';
  const shoes = outfit?.footwear?.trim() ?? '';
  const shoeColours = /\bbarefoot\b/i.test(shoes) ? [] : outfitColourFamilies(shoes);
  if (label) {
    const read = kitFabric(label);
    const fabric = read?.fabric ?? null;
    const garment = garmentOf(label, fabric) || null;
    return {
      known: true,
      colours: outfitColourFamilies(label),
      fabric,
      garment,
      garmentHead: garment ? headOf(garment) : null,
      whole: WHOLE_OUTFIT_CATEGORIES.has(kitCategory(kitId)) || !kitId,
      shoeColours,
    };
  }
  if (description) {
    const read = kitFabric(description);
    const head = headOf(description, { knownOnly: true });
    return {
      known: true,
      colours: outfitColourFamilies(description),
      fabric: read?.fabric ?? null,
      garment: head,
      garmentHead: head,
      whole: true,
      shoeColours,
    };
  }
  return {
    known: false,
    colours: [],
    fabric: null,
    garment: null,
    garmentHead: null,
    whole: false,
    shoeColours,
  };
}

export type TwoPeopleNote = {
  kind: 'near-identical' | 'one-colour';
  /** The person a one-colour note is about (their name). */
  who?: string;
  text: string;
};

/**
 * The advice for two people in one shot: their outfits nearly the same (the same kit, or the
 * same colour and the same garment or fabric), and anyone dressed in one colour from head to toe
 * (a whole outfit and shoes in one colour family). Nothing when an outfit isn't known: no guess.
 */
export function twoPeopleOutfitNotes(
  a: { name: string; outfit: TwoPeopleOutfit | null | undefined },
  b: { name: string; outfit: TwoPeopleOutfit | null | undefined }
): TwoPeopleNote[] {
  const notes: TwoPeopleNote[] = [];
  const readA = readTwoPeopleOutfit(a.outfit);
  const readB = readTwoPeopleOutfit(b.outfit);
  const kitA = a.outfit?.kitId?.trim();
  if (readA.known && readB.known) {
    if (kitA && kitA === b.outfit?.kitId?.trim()) {
      notes.push({
        kind: 'near-identical',
        text: `${a.name} and ${b.name} wear the same kit: on screen they may read as one outfit. A different kit for one of them tells them apart.`,
      });
    } else {
      const colour = readA.colours[0];
      const sameColour = Boolean(colour) && colour === readB.colours[0];
      const sameGarment = Boolean(readA.garmentHead) && readA.garmentHead === readB.garmentHead;
      const sameFabric = Boolean(readA.fabric) && readA.fabric === readB.fabric;
      if (sameColour && (sameGarment || sameFabric)) {
        const alike = [
          colour,
          sameFabric ? readA.fabric : '',
          sameGarment ? plural(readA.garmentHead!) : 'clothes',
        ]
          .filter(Boolean)
          .join(' ');
        notes.push({
          kind: 'near-identical',
          text: `${a.name} and ${b.name} are both in ${alike}: on screen they may read as one outfit. Another colour or garment for one of them tells them apart.`,
        });
      }
    }
  }
  for (const [person, read] of [
    [a, readA],
    [b, readB],
  ] as const) {
    if (!read.known || !read.whole) continue;
    if (read.colours.length !== 1 || read.shoeColours.length !== 1) continue;
    if (read.colours[0] !== read.shoeColours[0]) continue;
    notes.push({
      kind: 'one-colour',
      who: person.name,
      text: `${person.name} is ${read.colours[0]} from head to toe, shoes too: one block of colour can hide the shape of the clothes. Shoes or a piece in another colour break it up.`,
    });
  }
  return notes;
}

/** "dress" → "dresses", "suit" → "suits", "jeans" stays. */
function plural(noun: string): string {
  if (/(?:jeans|trousers|pants|shorts|leggings|overalls|pajamas|pyjamas)$/.test(noun)) return noun;
  return /(?:s|sh|ch|x|z)$/.test(noun) ? `${noun}es` : `${noun}s`;
}

/**
 * A person's dressed plate for an outfit, from the dressed-plate store — never another outfit's.
 * `keptKey`: the store key the outfit's kept Outfit try-on was registered under, first. Else the
 * newest plate made from one of the person's plate files (`dress|<plate>|<clothing>|<shoes>`)
 * in this clothing (`kit:<id>`, or the clothing photo's file). Null when there is none: the run
 * dresses one first. A plate from a retired engine is made anew, so it isn't shown.
 */
export function twoPeopleDressedPlate(input: {
  entries: readonly DayDressPlateEntry[];
  keptKey?: string | null;
  plateFiles: readonly (string | null | undefined)[];
  clothing: { kitId?: string | null; photoFile?: string | null };
}): { key: string; url: string } | null {
  const usable = input.entries.filter(
    entry => entry.filename?.trim() && !dressPlateFromRetiredEngine(entry)
  );
  const urlOf = (entry: DayDressPlateEntry) =>
    entry.imageUrl?.trim() ||
    `/api/comfyui/view?${new URLSearchParams({ filename: entry.filename, subfolder: '', type: 'input' }).toString()}`;
  const keptKey = input.keptKey?.trim();
  if (keptKey) {
    const kept = usable.find(entry => entry.key === keptKey);
    if (kept) return { key: kept.key, url: urlOf(kept) };
  }
  const kitId = input.clothing.kitId?.trim();
  const photo = input.clothing.photoFile?.trim().split('/').pop();
  const clothing = kitId ? `kit:${kitId}` : photo;
  if (!clothing) return null;
  const plates = [
    ...new Set(
      input.plateFiles
        .map(file => file?.trim().split('/').pop())
        .filter((file): file is string => Boolean(file))
    ),
  ];
  const newest = usable
    .filter(entry =>
      plates.some(
        plate =>
          entry.key.startsWith(`dress|${plate}|${clothing}|`) ||
          entry.key.startsWith(`dress|${plate}|${clothing}~`)
      )
    )
    .sort((x, y) => (y.updatedAt ?? y.at) - (x.updatedAt ?? x.at))[0];
  return newest ? { key: newest.key, url: urlOf(newest) } : null;
}

/** A shot of the run's that shows the lead with a Cast partner. */
export type TwoPersonShot = { sceneId: string; partnerId: string };

/**
 * The run's two-person shots with a Cast partner, in run order: included, the partner a Cast
 * member, and the partner in frame (a script's shot of the lead alone keeps the partner's id but
 * not `allowCompanions`). An invented stranger has no plate and no outfit to compare.
 */
export function runTwoPersonShots(
  run: { items: ReadonlyArray<{ sceneId: string; include: boolean }> },
  scenes: ReadonlyArray<Pick<SavedScene, 'id' | 'partnerCharacterId' | 'allowCompanions'>>,
  isCast: (id: string) => boolean
): TwoPersonShot[] {
  const byId = new Map(scenes.map(scene => [scene.id, scene]));
  const out: TwoPersonShot[] = [];
  for (const item of run.items) {
    if (!item.include) continue;
    const scene = byId.get(item.sceneId);
    const partnerId = scene?.partnerCharacterId?.trim();
    if (!scene || !partnerId || scene.allowCompanions !== true || !isCast(partnerId)) continue;
    out.push({ sceneId: scene.id, partnerId });
  }
  return out;
}

/** What a shot itself dresses the lead in: its clothing photo, else its kit; null for neither. */
export function shotLeadOutfit(scene: {
  slot: { wardrobeId?: string };
  outfit?: SavedScene['outfit'];
}): (TwoPeopleOutfit & { photoFile?: string; plateFiles: string[] }) | null {
  const photoFile =
    scene.outfit?.customGarmentImageFilename?.trim() ||
    scene.outfit?.customGarmentImageUrl?.trim() ||
    '';
  const kitId = scene.slot.wardrobeId?.trim() || '';
  if (!photoFile && !kitId) return null;
  const footwear = scene.outfit?.footwear?.trim();
  const plateFiles = [scene.outfit?.plateImageFilename, scene.outfit?.plateOriginalFilename]
    .map(file => file?.trim() ?? '')
    .filter(Boolean);
  return photoFile
    ? {
        photoFile,
        ...(scene.outfit?.customGarmentDescription?.trim()
          ? { description: scene.outfit.customGarmentDescription.trim() }
          : {}),
        ...(footwear ? { footwear } : {}),
        plateFiles,
      }
    : { kitId, ...(footwear ? { footwear } : {}), plateFiles };
}

/** One of the two people, ready to show: their dressed plate (or none) and their outfit read. */
export type TwoPeoplePerson = {
  id: string;
  name: string;
  /** What they wear, as compared ({} when nothing is kept or picked). */
  outfit: TwoPeopleOutfit;
  /** Where the outfit comes from: the shot's own, Outfit's Keep, or nothing yet. */
  from: 'shot' | 'outfit' | 'none';
  /** The outfit in words, for the caption ('' when none). */
  words: string;
  plate: { key: string; url: string } | null;
};

/**
 * One person of the pair: the outfit the shot gives them (the lead's shot kit or photo), else
 * the one their active look keeps from Outfit (as two-person stills dress a Cast partner,
 * partner-outfit.ts), and that outfit's dressed plate.
 */
export function twoPeoplePerson(input: {
  character: CharacterRecord;
  shot?: ReturnType<typeof shotLeadOutfit>;
  entries: readonly DayDressPlateEntry[];
  kitLabel: (kitId: string) => string;
}): TwoPeoplePerson {
  const { character } = input;
  let look: ReturnType<typeof activeLook> | undefined;
  try {
    look = activeLook(character);
  } catch {
    look = undefined;
  }
  const kept = look?.keptOutfit;
  const castPlate = resolveFittingPlateFromCharacter(character);
  const castFiles = [castPlate?.filename, castPlate?.originalFilename];
  const keptKit = kept?.wardrobeId?.trim() || look?.lockedWardrobeId?.trim() || '';
  const keptPhoto =
    kept?.customGarmentImageFilename?.trim() || kept?.customGarmentImageUrl?.trim() || '';
  const shot = input.shot ?? null;
  const from: TwoPeoplePerson['from'] = shot ? 'shot' : keptKit || keptPhoto ? 'outfit' : 'none';
  const kitId = shot ? shot.kitId : keptKit || undefined;
  const photoFile = shot ? shot.photoFile : keptKit ? undefined : keptPhoto || undefined;
  const description = shot ? shot.description : kept?.customGarmentDescription?.trim();
  const footwear = shot?.footwear ?? kept?.footwear?.trim();
  const outfit: TwoPeopleOutfit =
    from === 'none'
      ? {}
      : {
          ...(kitId ? { kitId, kitLabel: input.kitLabel(kitId) } : {}),
          ...(!kitId && description ? { description } : {}),
          ...(footwear ? { footwear } : {}),
        };
  // The kept try-on's plate stands for the kept outfit only (not for a shot's other outfit).
  const sameAsKept =
    from === 'outfit' ||
    (shot !== null &&
      ((Boolean(kitId) && kitId === keptKit) || (Boolean(photoFile) && photoFile === keptPhoto)));
  const plate =
    from === 'none'
      ? null
      : twoPeopleDressedPlate({
          entries: input.entries,
          keptKey: sameAsKept ? kept?.dressPlateKey : null,
          plateFiles: [...(shot?.plateFiles ?? []), ...castFiles],
          clothing: { kitId, photoFile },
        });
  const clothes = outfit.kitLabel?.trim() || outfit.description?.trim() || '';
  const shoes = outfit.footwear?.trim();
  return {
    id: character.id,
    name: character.name?.trim() || 'Cast member',
    outfit,
    from,
    words: clothes ? (shoes ? `${clothes}, ${shoes}` : clothes) : '',
    plate,
  };
}

/**
 * Short's pair (before Render the short): the Cast partner of its two-person moments and what
 * the short dresses the lead in — its clothing photo, else the kit set for every moment (the
 * session's outfit lock). Null when its moments are solo, the partner is invented (no Cast) or
 * the lead, or the mood is an adult one (its stills start from no dressed plate).
 */
export function shortTwoPeople(
  day: {
    allowCompanions?: boolean;
    partnerCharacterId?: string;
    dayMood?: unknown;
    customGarmentImageUrl?: string;
    customGarmentImageFilename?: string;
    customGarmentDescription?: string;
    footwear?: string;
    plateImageFilename?: string;
    plateOriginalFilename?: string;
  },
  lockedWardrobeId: string | null | undefined,
  castId: string,
  isCast: (id: string) => boolean
): { partnerId: string; leadShot: ReturnType<typeof shotLeadOutfit> } | null {
  const partnerId = day.partnerCharacterId?.trim();
  if (!partnerId || !castId || partnerId === castId || day.allowCompanions !== true) return null;
  if (isDayAdultMood(normalizeDayMood(day.dayMood as never)) || !isCast(partnerId)) return null;
  return {
    partnerId,
    leadShot: shotLeadOutfit({
      slot: {
        ...(lockedWardrobeId?.trim() ? { wardrobeId: lockedWardrobeId.trim() } : {}),
      },
      outfit: {
        ...(day.customGarmentImageUrl ? { customGarmentImageUrl: day.customGarmentImageUrl } : {}),
        ...(day.customGarmentImageFilename
          ? { customGarmentImageFilename: day.customGarmentImageFilename }
          : {}),
        ...(day.customGarmentDescription
          ? { customGarmentDescription: day.customGarmentDescription }
          : {}),
        ...(day.footwear ? { footwear: day.footwear } : {}),
        ...(day.plateImageFilename ? { plateImageFilename: day.plateImageFilename } : {}),
        ...(day.plateOriginalFilename ? { plateOriginalFilename: day.plateOriginalFilename } : {}),
      },
    }),
  };
}

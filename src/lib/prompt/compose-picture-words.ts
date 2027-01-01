/**
 * Compose's transfer words: what each picture shows, what an instruction moves between them, and
 * the sentences that name both. Client-safe (no Node, no LLM).
 *
 * Qwen-Image 2.1 Turbo copies Image 1 when an instruction only points at another picture
 * ("replace the clothes with the outfit from Image 2": 0 of 9). Naming what goes and what comes,
 * and for a person who is no longer in the photo, worked in 13 of 14 (measured 2027-01-01).
 */
import { asksForNudity } from '../adult/clothed-words';
import type { ComposeTransferRecipe } from './compose-transfer-scan-shared';

export type ComposeClothes = {
  outer: string;
  top: string;
  bottom: string;
  shoes: string;
  extras: string;
};

export type ComposePerson = {
  /** "woman", "man", "boy" — or an animal. */
  who: string;
  looks: string;
  hair: string;
  expression: string;
  pose: string;
  clothes: ComposeClothes;
};

/** What the vision model saw on one picture: the same words whatever is moved. */
export type ComposePictureFacts = {
  people: ComposePerson[];
  /** Clothes nobody wears (a packshot, a hanger). */
  clothes: ComposeClothes;
  /** The main object, when there is one. */
  things: string;
  place: string;
  light: string;
  style: string;
};

export type ComposeTransferScanPart = { index: number; facts: ComposePictureFacts };

const CLOTHES_PARTS = ['outer', 'top', 'bottom', 'shoes', 'extras'] as const;
type ClothesPart = (typeof CLOTHES_PARTS)[number];

/** The question for each picture. Every recipe's words are asked at once, so no picture is read twice. */
export const COMPOSE_PICTURE_SYSTEM_PROMPT = `You name what is visible in one photo so an image editor can find it. Return ONLY JSON:
{"people":[{"who":"","looks":"","hair":"","expression":"","pose":"","clothes":{"outer":"","top":"","bottom":"","shoes":"","extras":""}}],"clothes":{"outer":"","top":"","bottom":"","shoes":"","extras":""},"things":"","place":"","light":"","style":""}
- Each value is a short phrase of 2 to 8 plain words with the color, like "red wool sweater". No sentences. Use "" for what is not visible.
- people: everyone in the photo, the main one first; [] when nobody is in it. who: one plain noun, such as woman, man, girl or boy. looks: face details such as a beard, glasses or freckles. hair: length, color, style. pose: what the body and arms do.
- clothes inside a person: what that person wears. outer: jacket or coat. top: shirt, sweater or dress. bottom: trousers, jeans or skirt. extras: hat, jewelry, bag.
- clothes outside people: only clothes that nobody wears.
- things: the main object that is not clothing.
- place: the room or location and two things in it. Always fill it in, also when a person is in front.
- light: direction, softness, color. style: how the photo or drawing looks.
Describe only what you see.`;

/** The whole answer says there is nothing; "empty beach with cliffs" is a place. */
const NOTHING =
  /^(?:(?:none|n\/?a|unknown|nothing|nobody|empty|not \w+)(?: (?:visible|shown|seen))?|no(?: \w+){0,3})$/i;

/** One phrase from the vision model: no quotes, picture names or line breaks, and short. */
function phrase(value: unknown, max = 80): string {
  if (typeof value !== 'string') return '';
  const text = value
    .replace(/<?\bimage\s*\d\b>?/gi, '')
    .replace(/["“”<>{}[\]]/g, '')
    .replace(/[;:.!?]+(?=\s|$)/g, ',')
    .replace(/\s+/g, ' ')
    .replace(/^[\s,]+|[\s,]+$/g, '')
    .replace(/^(?:an?|the|his|her|their)\s+/i, '');
  if (!text || NOTHING.test(text)) return '';
  const short = text.length <= max ? text : text.slice(0, max + 1).replace(/[\s,]+[^\s,]*$/, '');
  // What the finished prompt asks for is the person's choice, never the picture's. Both lengths:
  // "nude heels" can be cut to "nude".
  if (asksForNudity(text) || asksForNudity(short)) return '';
  // "Red sweater" mid-sentence reads "red sweater"; an all-caps word (a logo) stays.
  return /^[A-Z][a-z]/.test(short) ? short[0]!.toLowerCase() + short.slice(1) : short;
}

/** The JSON object in a model's reply (fenced, or with words around it); null when there is none. */
export function extractJsonObject(text: string): Record<string, unknown> | null {
  const trimmed = text.trim();
  const fenced = trimmed.match(/```(?:json)?\s*([\s\S]*?)```/i);
  const raw = (fenced?.[1] ?? trimmed).trim();
  const start = raw.indexOf('{');
  const end = raw.lastIndexOf('}');
  if (start < 0 || end <= start) {
    return null;
  }
  try {
    const parsed = JSON.parse(raw.slice(start, end + 1)) as unknown;
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      return null;
    }
    return parsed as Record<string, unknown>;
  } catch {
    return null;
  }
}

const record = (value: unknown): Record<string, unknown> =>
  value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};

function clothesFrom(value: unknown): ComposeClothes {
  const raw = record(value);
  return {
    outer: phrase(raw.outer, 60),
    top: phrase(raw.top, 60),
    bottom: phrase(raw.bottom, 60),
    shoes: phrase(raw.shoes, 60),
    extras: phrase(raw.extras, 60),
  };
}

const anyClothes = (clothes: ComposeClothes) => CLOTHES_PARTS.some(part => clothes[part]);

/** The facts from a model's reply or a page's copy of them; null when they name nothing. */
export function normalizeComposePictureFacts(value: unknown): ComposePictureFacts | null {
  const raw = record(typeof value === 'string' ? extractJsonObject(value) : value);
  const people = (Array.isArray(raw.people) ? raw.people : [])
    .map(record)
    .map(person => ({
      who: phrase(person.who, 24),
      looks: phrase(person.looks),
      hair: phrase(person.hair, 50),
      expression: phrase(person.expression, 60),
      pose: phrase(person.pose),
      clothes: clothesFrom(person.clothes),
    }))
    .filter(person => person.who || person.looks || person.hair || anyClothes(person.clothes))
    .map(person => ({ ...person, who: person.who || 'person' }))
    .slice(0, 4);
  const facts: ComposePictureFacts = {
    people,
    clothes: clothesFrom(raw.clothes),
    things: phrase(raw.things),
    place: phrase(raw.place),
    light: phrase(raw.light, 60),
    style: phrase(raw.style, 60),
  };
  const named =
    people.length || anyClothes(facts.clothes) || facts.things || facts.place || facts.light;
  return named ? facts : null;
}

export const COMPOSE_MOVE_KINDS = [
  'person',
  'clothes',
  'hair',
  'face',
  'expression',
  'pose',
  'place',
  'thing',
  'extras',
  'light',
  'style',
] as const;
export type ComposeMoveKind = (typeof COMPOSE_MOVE_KINDS)[number];

/** `kind` comes from `image` into the result. */
export type ComposeMove = {
  image: number;
  kind: ComposeMoveKind;
  /** Clothes: only these, when the words name one garment ("the jacket"). */
  parts?: ClothesPart[];
  /** The words that asked for it: they say whose clothes, or who is replaced, when Image 1 has several. */
  words?: string;
  /** A person who joins the one in Image 1 instead of taking their place. */
  joins?: boolean;
};

const PERSON_NOUN =
  '(?:persons?|people|man|men|woman|women|girls?|boys?|guy|lady|subjects?|(?<!lens )characters?(?! design)|athletes?|cyclist|hero|model|couple|child|identity)';

const KIND_WORDS: Array<[ComposeMoveKind, RegExp, ClothesPart[]?]> = [
  ['person', new RegExp(`\\b${PERSON_NOUN}\\b(?!['’]s?\\b)`, 'i')],
  ['face', /\b(?:face|likeness)\b/i],
  ['hair', /(?<!facial )\b(?:hair(?:style|cut)?)\b/i],
  ['expression', /\b(?:expression|smile|gaze)\b/i],
  [
    'clothes',
    /\b(?:outfit|clothes|clothing|wardrobe|garments?|kit|costume|uniform|armou?r|dress|gown|suit|look and clothes)\b/i,
  ],
  ['clothes', /\b(?:jacket|coat|hoodie|blazer|parka|cloak|cardigan)\b/i, ['outer']],
  ['clothes', /\b(?:shirt|t-shirt|sweater|blouse|jersey|jumper|pullover|top)\b/i, ['top']],
  ['clothes', /\b(?:trousers|pants|jeans|skirt|shorts|leggings)\b/i, ['bottom']],
  ['clothes', /\b(?:shoes|boots|sneakers|footwear|heels|trainers|sandals)\b/i, ['shoes']],
  ['extras', /\b(?:glasses|hat|cap|jewell?e?ry|necklace|earrings|scarf|bag|accessor\w+|helmet)\b/i],
  ['pose', /\b(?:pose|posture|stance|action|stride|gesture|body language|body energy|limbs?)\b/i],
  [
    'place',
    /\b(?:the place|background|environment|scene|scenery|setting|location|room|kitchen|bedroom|beach|coastline|street|skyline|city|landscape|interior|café|cafe|restaurant|rooftop|balcony|desert|dunes|forest|realm|stadium|arena|venue|world|road|track|trail|office|garden|house|park|studio|backdrop)\b/i,
  ],
  [
    'thing',
    /\b(?:objects?|product|items?|props?|vehicle|car|creature|mount|weapons?|ball|equipment|furniture|dog|cat|animal|logo)\b/i,
  ],
  ['light', /\b(?:light|lighting|relight|time of day)\b/i],
  ['style', /\b(?:style|look(?! like)|grade|grain|palette|color mood|mood|atmosphere)\b/i],
];

type Kinds = Map<ComposeMoveKind, ClothesPart[] | undefined>;

function kindsIn(text: string): Kinds {
  const found: Kinds = new Map();
  let whole = false;
  for (const [kind, words, parts] of KIND_WORDS) {
    if (!words.test(text)) continue;
    if (kind === 'clothes') {
      whole ||= !parts;
      found.set(kind, whole ? undefined : [...(found.get(kind) ?? []), ...(parts ?? [])]);
    } else {
      found.set(kind, undefined);
    }
  }
  // "the jacket style", "the hair style", "the crowd atmosphere": the noun before it is meant.
  if ([...found.keys()].some(kind => kind !== 'style' && kind !== 'light')) found.delete('style');
  // These have no name on our list; the whole photo's look is not what is asked for.
  if (
    /\b(?:make-?up|grooming|facial hair|beard|sky|clouds|season|foliage|weave|pattern)\b/i.test(
      text
    )
  )
    found.delete('style');
  // A whole person brings their own face, hair and clothes.
  if (found.has('person')) for (const own of ['face', 'hair'] as const) found.delete(own);
  return found;
}

/** What Compose itself puts before the person's words (compose-prompt.ts). */
const COMPOSE_LEAD_INS = [
  /^Image 1 is the subject isolated on a blank white backdrop[^.]*\.\s*Replace the white; do not keep a studio void\.\s*/i,
  /^Image 1 is facial identity only — .*?as described\.\s*/i,
  /^Using (?:Image \d(?:, )?)+:\s*/i,
];

function withoutLeadIns(text: string): string {
  return COMPOSE_LEAD_INS.reduce((rest, lead) => rest.replace(lead, ''), text.trim());
}

const PICTURE = /<?\b(?:image|picture|photo|figure|ref)\s*([1-4])\b>?/gi;
const LEADS_TO_PICTURE =
  /\b(?:from|of|in|by|like|with|to|towards?|into|onto|on|for|as|using)\s+(?:the\s+)?$/i;
const OBJECT_STARTS =
  /\b(?:with|wearing|apply|match|use|using|take|copy|add|transfer|onto|into|in|on|to|replace|for)\b/gi;

type Supply = { kinds: Kinds; before: string };

/** What the words say each picture supplies. A picture named without a readable noun has no kinds. */
function suppliesIn(text: string): Map<number, Supply> {
  const mentions = [...text.matchAll(PICTURE)];
  const supplies = new Map<number, Supply>();
  let last: Supply | undefined;
  mentions.forEach((mention, at) => {
    const image = Number(mention[1]);
    const start = mention.index;
    const end = start + mention[0].length;
    const previous = mentions[at - 1];
    const lead = text
      .slice(previous ? previous.index + previous[0].length : 0, start)
      .split(/[.;:!?\n]/)
      .pop()!;
    const tail = text.slice(end, mentions[at + 1]?.index ?? text.length).split(/[.;,\n]/)[0]!;
    // "The man from Image 2 is not in the photo", "ignore the pose of Image 2": nothing comes.
    if (/^\s*(?:is|are) not\b/i.test(tail) || /\b(?:ignore|nothing|not)\b/i.test(lead)) return;
    let supply: Supply;
    if (previous && last && /^\s*(?:,|and|&|,\s*and)\s*$/i.test(lead)) {
      supply = last; // "the people from Image 2 and Image 3"
    } else if (LEADS_TO_PICTURE.test(lead) && lead.replace(LEADS_TO_PICTURE, '').trim()) {
      const words = lead
        .replace(LEADS_TO_PICTURE, '')
        .replace(/\blook\s*$/i, '') // "make her look like Image 2"
        // "the outfit worn by the man in Image 2", "the hair of the woman in Image 2"
        .replace(/\s(?:that\s.+|(?:worn|used|held)\s+(?:by|on)\b.*)$/i, '')
        .replace(new RegExp(`\\s(?:of|on)\\s+(?:the|that|this)\\s+${PERSON_NOUN}\\s*$`, 'i'), '');
      const from = [...words.matchAll(OBJECT_STARTS)].pop();
      let kinds = kindsIn(from ? words.slice(from.index + from[0].length) : words);
      if (!kinds.size) kinds = kindsIn(words);
      if (!kinds.size && /\b(?:put|place|insert|drop|move)\b/i.test(words)) {
        if (/\b(?:in|into|onto|inside|on)\s*$/i.test(lead)) kinds.set('place', undefined);
      }
      if (/\beverything else\b/i.test(words)) {
        for (const kind of ['clothes', 'pose', 'place'] as const) kinds.set(kind, undefined);
      }
      supply = { kinds, before: words };
    } else {
      supply = { kinds: kindsIn(tail), before: lead }; // "Image 2 for wardrobe"
    }
    last = supply;
    const known = supplies.get(image);
    supplies.set(
      image,
      known ? { kinds: new Map([...known.kinds, ...supply.kinds]), before: known.before } : supply
    );
  });
  return supplies;
}

const RECIPE_KINDS: Record<ComposeTransferRecipe, ComposeMoveKind[]> = {
  'pose-from-1-people-from-rest': ['person'],
  'people-from-1-pose-from-2': ['pose'],
  'people-from-1-pose-scene-from-2': ['pose', 'place'],
  'outfit-from-2': ['clothes'],
  'background-from-2': ['place'],
  'style-from-2': ['light', 'style'],
  'hair-from-2': ['hair'],
  'expression-from-2': ['expression'],
};

/** What a picture after the recipe's own may bring, when it shows that. */
const RECIPE_EXTRAS: Partial<Record<ComposeTransferRecipe, ComposeMoveKind[]>> = {
  'pose-from-1-people-from-rest': ['clothes', 'thing', 'place'],
  'people-from-1-pose-from-2': ['clothes', 'thing', 'place'],
  'people-from-1-pose-scene-from-2': ['clothes', 'thing'],
  'outfit-from-2': ['extras', 'thing'],
  'background-from-2': ['thing'],
};

function shows(facts: ComposePictureFacts, kind: ComposeMoveKind): boolean {
  if (kind === 'clothes') return anyClothes(clothesOf(facts));
  if (kind === 'extras') return Boolean(clothesOf(facts).extras);
  return Boolean(kind === 'thing' ? facts.things : facts.place);
}

/** The recipe's moves; a picture with none is not used. */
export function composeRecipeMoves(
  recipe: ComposeTransferRecipe,
  parts: ComposeTransferScanPart[]
): ComposeMove[] {
  const moves: ComposeMove[] = [];
  const taken = new Set<ComposeMoveKind>();
  parts
    .filter(part => part.index > 1)
    .forEach(({ index, facts }, order) => {
      let kinds: ComposeMoveKind[] = RECIPE_KINDS[recipe];
      const people = recipe === 'pose-from-1-people-from-rest';
      if (people ? !facts.people.length : order > 0) {
        kinds = (RECIPE_EXTRAS[recipe] ?? [])
          .filter(kind => !taken.has(kind) && shows(facts, kind))
          .slice(0, 1);
      }
      for (const kind of kinds) {
        taken.add(kind);
        moves.push({ image: index, kind });
      }
    });
  return moves;
}

/**
 * What the person's own words move. The recipe only speaks when they name no picture and nothing
 * that could come from one. `unsure`: pictures they name without saying what comes from them.
 */
export function composeMovesFromWords(
  words: string,
  donors: number[]
): { moves: ComposeMove[]; unsure: number[]; silent: boolean } {
  const text = withoutLeadIns(words);
  const supplies = suppliesIn(text);
  const named = [...supplies.keys()].filter(image => image > 1);
  if (!named.length) {
    // Only Image 1 is named: nothing says what the other pictures are for.
    if (new RegExp(PICTURE.source, 'i').test(text)) {
      return { moves: [], unsure: donors, silent: false };
    }
    // "swap the outfit", no picture named: it can only come from the first one added. "Change the
    // background to a forest" says itself what comes.
    const asks = /\b(?:swap|replace|transfer|copy|apply|use|take|dress|wear)\b/i.test(text);
    const own = /\b(?:to|with|into|by)\s+an?\b/i.test(text);
    const kinds: Kinds = asks && !own ? kindsIn(text) : new Map();
    kinds.delete('person');
    const image = donors[0];
    const moves = image
      ? [...kinds].map(([kind, parts]) => ({
          image,
          kind,
          words: text,
          ...(parts ? { parts } : {}),
        }))
      : [];
    return { moves, unsure: [], silent: !moves.length };
  }
  const first = supplies.get(1);
  const keepsPerson =
    first?.kinds.has('person') === true && !/\b(?:replace|swap|remove)\b/i.test(first.before);
  const moves: ComposeMove[] = [];
  const unsure: number[] = [];
  for (const image of named.sort()) {
    if (!donors.includes(image)) continue;
    const { kinds, before } = supplies.get(image)!;
    if (!kinds.size) unsure.push(image);
    for (const [kind, parts] of kinds) {
      const joins =
        kind === 'person' &&
        (keepsPerson || /\b(?:combine|together|both|beside|next to|join|add)\b/i.test(before));
      moves.push({
        image,
        kind,
        words: before,
        ...(parts ? { parts } : {}),
        ...(joins ? { joins } : {}),
      });
    }
  }
  return { moves, unsure, silent: false };
}

/** Another picture supplies the person, pose or scene, so Image 1's face and framing can't be held. */
export function composeAnotherPictureLeads(words: string, donors: number[]): boolean {
  const { moves } = composeMovesFromWords(words, donors);
  return moves.some(move => ['person', 'face', 'pose', 'place'].includes(move.kind));
}

const list = (items: string[]) => {
  const all = items.filter(Boolean);
  return all.length < 2 ? (all[0] ?? '') : `${all.slice(0, -1).join(', ')} and ${all.at(-1)}`;
};

const EMPTY_PLACE =
  /\b(?:plain|blank|white|empty|solid)\b.*\b(?:background|backdrop|void|studio)\b/i;
const FULL_LENGTH = /\b(?:dress|gown|jumpsuit|suit|robe|overalls|coveralls|kimono)\b/i;

/** "white kitchen with a wooden floor": its name alone, where "with" already leads to what comes. */
const placeName = (place: string) => place.replace(/,?\s+with\b.*$/i, '') || place;

const clothesOf = (facts: ComposePictureFacts) =>
  facts.people[0] && anyClothes(facts.people[0].clothes) ? facts.people[0].clothes : facts.clothes;

/** The garments that go and come: only parts the other picture really has are taken off. */
function clothesSwap(from: ComposeClothes, to: ComposeClothes, parts?: ClothesPart[]) {
  const wants = (part: ClothesPart) => !parts || parts.includes(part);
  const comes: string[] = [];
  const goes: string[] = [];
  if (wants('outer') || wants('top')) {
    const upper = parts
      ? [wants('outer') ? to.outer || to.top : '', wants('top') ? to.top || to.outer : '']
      : [to.outer, to.top];
    comes.push(...new Set(upper));
    if (upper.some(Boolean)) goes.push(from.outer, from.top);
  }
  if (wants('bottom')) comes.push(to.bottom);
  const covers = to.bottom || (!parts && FULL_LENGTH.test(`${to.top} ${to.outer}`));
  if (wants('bottom') && covers) goes.push(from.bottom);
  if (wants('shoes')) {
    comes.push(to.shoes);
    if (to.shoes) goes.push(from.shoes);
  }
  return { goes: list(goes), comes: list(comes) };
}

/** "woman", or "woman with short black hair" when the other picture has a woman too. */
function nameOf(person: ComposePerson, others: ComposePerson[]): string {
  const detail = person.hair || person.looks || person.clothes.top || person.clothes.outer;
  return detail && others.some(other => other.who.toLowerCase() === person.who.toLowerCase())
    ? `${person.who} with ${detail}`
    : person.who;
}

const the = (items: string[]) => list(items.map(item => `the ${item}`));

/** The people of Image 1 the words name; nobody named: all of them. */
function peopleMeant(people: ComposePerson[], words = ''): ComposePerson[] {
  const meant = people.filter(person =>
    new RegExp(`\\b${person.who.replace(/[^\p{L}\p{N} ]/gu, '')}\\b`, 'iu').test(words)
  );
  return meant.length ? meant : people;
}

type Sentence = { text: string; names: string };

/** One sentence per move, each with what goes and what comes. A move the pictures can't name has none. */
function moveSentences(
  moves: ComposeMove[],
  factsOf: Map<number, ComposePictureFacts>,
  keepsPose: boolean
): { sentences: Sentence[]; unnamed: number[] } {
  const one = factsOf.get(1);
  const sentences: Sentence[] = [];
  const unnamed = new Set<number>();
  const say = (image: number, text: string, goes: string, comes: string) => {
    if (comes) sentences.push({ text, names: `${goes} ${comes}` });
    else unnamed.add(image);
  };
  const allPeople = (images: number[]) => images.flatMap(image => factsOf.get(image)?.people ?? []);
  const dressed = moves.some(move => move.kind === 'clothes');

  const people = moves.filter(move => move.kind === 'person');
  const arriving = people.flatMap(move =>
    (factsOf.get(move.image)?.people ?? []).map(person => ({ person, move }))
  );
  const replaced = peopleMeant(one?.people ?? [], people.map(move => move.words ?? '').join(' '));
  for (const move of people) {
    if (!factsOf.get(move.image)?.people.length) unnamed.add(move.image);
  }
  if (arriving.length) {
    const comes = arriving.map(({ person, move }) => {
      const worn = dressed ? [] : [person.clothes.outer, person.clothes.top, person.clothes.bottom];
      const details = list([person.looks, person.hair, ...worn]);
      return `the ${person.who} from Image ${move.image}${details ? ` (${details})` : ''}`;
    });
    const single = arriving.length === 1 ? comes[0]!.replace(/ \((.*)\)$/, ': $1') : list(comes);
    const leaving = replaced.map(person =>
      nameOf(
        person,
        arriving.map(entry => entry.person)
      )
    );
    const joins = people.some(move => move.joins) || !leaving.length;
    const text = joins
      ? leaving.length
        ? `The photo shows both ${the(leaving)} from Image 1 and ${single}.`
        : `Add ${single}.`
      : `Replace ${the(leaving)} with ${single}.`;
    say(arriving[0]!.move.image, text, joins ? '' : leaving.join(' '), comes.join(' '));
    // "Keep the pose" alone left the new person in their own photo's pose (0 of 3, named 3 of 3).
    const pose = replaced[0]?.pose.replace(/\b(?:his|her|their)\s+/gi, '');
    const posed = moves.some(move => move.kind === 'pose');
    if (keepsPose && !joins && !posed && pose && arriving.length === 1 && replaced.length === 1) {
      const { who } = arriving[0]!.person;
      sentences.push({ text: `The ${who} has the pose from Image 1: ${pose}.`, names: pose });
    }
  }

  for (const { image, kind, parts, words } of moves) {
    const facts = factsOf.get(image);
    if (!facts || kind === 'person') continue;
    const from = peopleMeant(one?.people ?? [], words)[0];
    // Two people in Image 1: whose it is.
    const whose = from && one!.people.length > 1 ? ` of the ${from.who}` : '';
    const donor = facts.people[0];
    const swap = (goes: string, comes: string, what: string, lone: string) =>
      say(
        image,
        goes
          ? `Replace the ${goes} with the ${what} from Image ${image}: the ${comes}.`
          : `${lone} from Image ${image}: the ${comes}.`,
        goes,
        comes
      );
    if (kind === 'clothes') {
      const replacesPerson = arriving.length && !people.some(move => move.joins);
      const { goes, comes } = clothesSwap(
        replacesPerson
          ? arriving[0]!.person.clothes
          : from && anyClothes(from.clothes)
            ? from.clothes
            : (one?.clothes ?? facts.clothes),
        clothesOf(facts),
        parts
      );
      // Nobody in Image 1 wears the named part (bare feet): it is put on.
      swap(goes && goes + whose, comes, 'clothes', 'Put on the clothes');
    } else if (kind === 'hair') {
      swap(from?.hair ? from.hair + whose : '', donor?.hair ?? '', 'hair', 'Use the hair');
    } else if (kind === 'face') {
      const comes = donor ? list([donor.looks]) || donor.who : '';
      swap(`face of the ${from?.who ?? 'person'}`, comes, `${donor?.who ?? 'person'}’s face`, '');
    } else if (kind === 'expression') {
      const comes = donor?.expression ?? '';
      const goes = from?.expression ?? '';
      say(
        image,
        `Change the expression${whose}${goes ? ` from ${goes}` : ''} to the one in Image ${image}: ${comes}.`,
        goes,
        comes
      );
    } else if (kind === 'pose') {
      const comes = donor?.pose ?? '';
      const goes = from?.pose ?? '';
      say(
        image,
        `Change the pose${whose}${goes ? ` from ${goes}` : ''} to the one in Image ${image}: ${comes}.`,
        goes,
        comes
      );
    } else if (kind === 'place') {
      swap(placeName(one?.place ?? ''), facts.place, 'place', 'Use the place');
    } else if (kind === 'thing') {
      say(image, `Add the ${facts.things} from Image ${image}.`, '', facts.things);
    } else if (kind === 'extras') {
      const comes =
        clothesOf(facts).extras || (/\bglasses\b/i.test(donor?.looks ?? '') ? 'glasses' : '');
      say(image, `Add the ${comes} from Image ${image}.`, '', comes);
    } else if (kind === 'light') {
      swap(one?.light ?? '', facts.light, 'light', 'Use the light');
    } else if (kind === 'style') {
      say(
        image,
        `Give the whole photo the look of Image ${image}: ${facts.style}.`,
        '',
        facts.style
      );
    }
  }

  // Who is not in the photo: the person who was replaced, or whoever stood in a borrowed place.
  const absent: string[] = [];
  const comesFrom = new Set(people.map(move => move.image));
  if (arriving.length && replaced.length && !people.some(move => move.joins)) {
    const same = replaced.some(person =>
      arriving.some(entry => entry.person.who.toLowerCase() === person.who.toLowerCase())
    );
    absent.push(
      `${the(
        replaced.map(person =>
          nameOf(
            person,
            arriving.map(entry => entry.person)
          )
        )
      )}${same ? ' from Image 1' : ''}`
    );
  }
  for (const image of new Set(moves.map(move => move.image))) {
    const staged = moves.some(
      move => move.image === image && ['pose', 'place', 'light', 'style'].includes(move.kind)
    );
    const others = factsOf.get(image)?.people ?? [];
    if (!staged || comesFrom.has(image) || !others.length) continue;
    const stays = !arriving.length || people.some(move => move.joins) ? allPeople([1]) : [];
    const inPhoto = [...arriving.map(entry => entry.person), ...stays];
    absent.push(`${the(others.map(person => nameOf(person, inPhoto)))} from Image ${image}`);
  }
  if (absent.length) {
    const many = absent.length > 1 || / and the /.test(absent[0]!);
    const who = list(absent);
    sentences.push({
      text: `${who[0]!.toUpperCase()}${who.slice(1)} ${many ? 'are' : 'is'} not in the photo.`,
      names: '',
    });
  }
  return { sentences, unnamed: [...unnamed] };
}

const factsByImage = (parts: ComposeTransferScanPart[]) =>
  new Map(parts.map(part => [part.index, part.facts]));

/** The recipe's whole instruction: what stays from Image 1, what goes, what comes, who is not there. */
export function composeRecipeInstruction(
  parts: ComposeTransferScanPart[],
  recipe: ComposeTransferRecipe
): string {
  const moves = composeRecipeMoves(recipe, parts);
  const one = factsByImage(parts).get(1);
  const moved = new Set(moves.map(move => move.kind));
  const place = one?.place && !EMPTY_PLACE.test(one.place) ? one.place : '';
  let keep: string;
  if (moved.has('person')) {
    keep = `Keep the ${list(['pose', 'framing', moved.has('place') ? '' : placeName(place)])} from Image 1.`;
  } else {
    const rest = (['face', 'hair', 'clothes', 'pose', 'place'] as const).filter(
      kind => !moved.has(kind) && (kind !== 'place' || place)
    );
    const who = one?.people.length
      ? list(one.people.map(person => person.who))
      : one?.things || 'subject';
    keep = one?.people.length
      ? `Keep the ${who} from Image 1: the same ${list([...rest])}.`
      : `Keep the ${who} from Image 1.`;
  }
  return [keep, ...moveSentences(moves, factsByImage(parts), true).sentences.map(s => s.text)].join(
    ' '
  );
}

const contentWords = (text: string) =>
  (text.toLowerCase().match(/[\p{L}]{3,}/gu) ?? []).filter(
    word => !/^(?:the|and|with|from|image|his|her|their|both)$/.test(word)
  );

/**
 * The person's own words, unchanged, then the names the pictures gave for what those words move.
 * A name the words already have is not said twice.
 */
export function composeCompletedInstruction(
  words: string,
  parts: ComposeTransferScanPart[],
  moves: ComposeMove[]
): { prompt: string; unnamed: number[] } {
  const { sentences, unnamed } = moveSentences(
    moves,
    factsByImage(parts),
    /\b(?:pose|posture|stance|action)\b[^.]*\bimage 1\b/i.test(words)
  );
  const said = new Set(contentWords(words));
  const added = sentences.filter(({ text, names }) => {
    if (!names) return !words.toLowerCase().includes(text.toLowerCase().slice(0, -1));
    const wanted = contentWords(names);
    return wanted.filter(word => said.has(word)).length < wanted.length * 0.7;
  });
  const own = words.trim();
  const ended = !added.length || /[.!?…]$/.test(own) ? own : `${own}.`;
  return { prompt: [ended, ...added.map(s => s.text)].join(' '), unnamed };
}

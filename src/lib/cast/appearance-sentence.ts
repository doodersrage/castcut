/**
 * Cast → Character bible → Appearance as a sentence: which traits it offers, how the set ones read,
 * what a pick does to the unsaved draft, and the words a save would store. The prompt words
 * themselves are only ever physicalDescriptionFromTraits (lib/character/appearance.ts); the
 * sentence is for reading and clicking.
 */
import {
  CHARACTER_AGE_BAND_OPTIONS,
  CHARACTER_BODY_BUILD_OPTIONS,
  CHARACTER_BODY_HAIR_OPTIONS,
  CHARACTER_BUST_OPTIONS,
  CHARACTER_ETHNICITY_OPTIONS,
  CHARACTER_EYEBROWS_OPTIONS,
  CHARACTER_EYE_COLOR_OPTIONS,
  CHARACTER_FACE_SHAPE_OPTIONS,
  CHARACTER_FACIAL_HAIR_OPTIONS,
  CHARACTER_HAIR_COLOR_OPTIONS,
  CHARACTER_HAIR_LENGTH_OPTIONS,
  CHARACTER_HAIR_STYLE_OPTIONS,
  CHARACTER_HEIGHT_OPTIONS,
  CHARACTER_HIPS_OPTIONS,
  CHARACTER_LIPS_OPTIONS,
  CHARACTER_MAKEUP_OPTIONS,
  CHARACTER_MUSCLE_TONE_OPTIONS,
  CHARACTER_PUBIC_HAIR_OPTIONS,
  CHARACTER_SEX_OPTIONS,
  CHARACTER_SKIN_TONE_OPTIONS,
  CHARACTER_TRAIT_GROUPS,
  finerTraitPhrases,
  hairPhrase,
  isIdentityTrait,
  normalizeCharacterTraits,
  physicalDescriptionFromTraits,
  sanitizeCharacterAppearanceDescriptor,
  sanitizeHairColorCustom,
  traitAppliesToSex,
  type CharacterTraits,
} from '@/lib/character/appearance';

export type TraitKey = Exclude<keyof CharacterTraits, 'hairColorCustom'>;
export type TraitOption = { value: string; label: string };

export const TRAIT_FIELDS: Record<
  TraitKey,
  { label: string; options: ReadonlyArray<TraitOption> }
> = {
  sex: { label: 'Sex', options: CHARACTER_SEX_OPTIONS },
  ethnicity: { label: 'Ethnicity', options: CHARACTER_ETHNICITY_OPTIONS },
  ageBand: { label: 'Age', options: CHARACTER_AGE_BAND_OPTIONS },
  height: { label: 'Height', options: CHARACTER_HEIGHT_OPTIONS },
  bodyBuild: { label: 'Body type', options: CHARACTER_BODY_BUILD_OPTIONS },
  hairColor: { label: 'Hair colour', options: CHARACTER_HAIR_COLOR_OPTIONS },
  hairLength: { label: 'Hair length', options: CHARACTER_HAIR_LENGTH_OPTIONS },
  hairStyle: { label: 'Hair style', options: CHARACTER_HAIR_STYLE_OPTIONS },
  facialHair: { label: 'Facial hair', options: CHARACTER_FACIAL_HAIR_OPTIONS },
  skinTone: { label: 'Skin tone', options: CHARACTER_SKIN_TONE_OPTIONS },
  faceShape: { label: 'Face shape', options: CHARACTER_FACE_SHAPE_OPTIONS },
  eyeColor: { label: 'Eye colour', options: CHARACTER_EYE_COLOR_OPTIONS },
  eyebrows: { label: 'Eyebrows', options: CHARACTER_EYEBROWS_OPTIONS },
  lips: { label: 'Lips', options: CHARACTER_LIPS_OPTIONS },
  makeup: { label: 'Makeup', options: CHARACTER_MAKEUP_OPTIONS },
  bust: { label: 'Bust', options: CHARACTER_BUST_OPTIONS },
  hips: { label: 'Hips', options: CHARACTER_HIPS_OPTIONS },
  muscleTone: { label: 'Muscle tone', options: CHARACTER_MUSCLE_TONE_OPTIONS },
  bodyHair: { label: 'Body hair', options: CHARACTER_BODY_HAIR_OPTIONS },
  // Said on nude Intimate / Raunchy Short stills only; offered when Intimate is on.
  pubicHair: { label: 'Pubic hair', options: CHARACTER_PUBIC_HAIR_OPTIONS },
};

/** Flat colours for the colour traits' swatches; each is always shown with its name. */
export const TRAIT_SWATCHES: Partial<Record<TraitKey, Readonly<Record<string, string>>>> = {
  hairColor: {
    black: '#1c1a1a',
    'dark-brown': '#3b2a20',
    brown: '#5e4130',
    'light-brown': '#8f6b4c',
    auburn: '#7a3420',
    red: '#a8452a',
    'strawberry-blonde': '#d19a6c',
    blonde: '#d9bc7c',
    'platinum-blonde': '#ece2c8',
    grey: '#8d8f92',
    white: '#f2f1ee',
    'pastel-pink': '#f3c1cf',
    pink: '#e0528c',
    blue: '#2f66c4',
    teal: '#1f8a8c',
    purple: '#6b3fa0',
    lavender: '#b9a6dc',
    green: '#3f8f4f',
    silver: '#c3c7cc',
  },
  skinTone: {
    'very-fair': '#f6e3d7',
    fair: '#f0d3c0',
    light: '#e6bfa3',
    olive: '#c9a27a',
    tan: '#bd8c63',
    'medium-brown': '#9a6a45',
    brown: '#734a2f',
    deep: '#472c1e',
  },
  eyeColor: {
    'dark-brown': '#3a2418',
    brown: '#6b4428',
    hazel: '#8a7440',
    amber: '#b8782a',
    green: '#5b8052',
    blue: '#5a86b4',
    grey: '#8b959e',
  },
};

/**
 * Hair colours that are more than a colour: Custom… opens a text box, Bald drops the hair length
 * and style. They sit beside the swatches as buttons of their own, so moving through the swatches
 * with the arrow keys (which picks) can't pass over Bald and lose the length and style.
 */
export const HAIR_COLOUR_BUTTONS: ReadonlySet<string> = new Set(['custom', 'bald']);

/**
 * Traits that run from less to more: their picker is a row of steps in order.
 */
export const STEP_TRAITS: ReadonlySet<TraitKey> = new Set([
  'ageBand',
  'height',
  'hairLength',
  'eyebrows',
  'lips',
  'bust',
  'hips',
  'muscleTone',
  'bodyHair',
  'pubicHair',
]);

export type TraitRules = {
  /** Who the person is was set by the first plate (castIdentityTraitsLocked). */
  identityLocked: boolean;
  /** Intimate is on: the trait only nude stills say is offered. */
  intimate: boolean;
};

/** Whether a trait means anything for this draft: Bald has no length or style, a woman no beard. */
function traitApplies(key: TraitKey, draft: CharacterTraits, intimate: boolean): boolean {
  if (key === 'pubicHair') return intimate;
  if (key === 'hairLength' || key === 'hairStyle') return draft.hairColor !== 'bald';
  if (key === 'facialHair' || key === 'bust') return traitAppliesToSex(key, draft.sex);
  return true;
}

function optionOf(draft: CharacterTraits, key: TraitKey): TraitOption | undefined {
  return TRAIT_FIELDS[key].options.find(option => option.value === draft[key]);
}

const ORDERED_KEYS = CHARACTER_TRAIT_GROUPS.flatMap(group => group.keys) as TraitKey[];

/** Traits whose picker can open: they apply, and the first plate didn't set them. */
export function changeableTraits(draft: CharacterTraits, rules: TraitRules): TraitKey[] {
  return ORDERED_KEYS.filter(
    key =>
      traitApplies(key, draft, rules.intimate) && !(rules.identityLocked && isIdentityTrait(key))
  );
}

/**
 * Set, but not said while the head is shaved: the hair colour and style. They stay set (another
 * hair length brings them back), so they are shown as chips instead of words.
 */
export function unusedTraits(draft: CharacterTraits): TraitKey[] {
  if (draft.hairLength !== 'bald' || draft.hairColor === 'bald') return [];
  return (['hairColor', 'hairStyle'] as const).filter(key => optionOf(draft, key));
}

/** A set trait's value by its label, for the chip of one that is not used. */
export function traitValueLabel(draft: CharacterTraits, key: TraitKey): string {
  const custom = key === 'hairColor' && draft.hairColor === 'custom';
  const words = custom ? sanitizeHairColorCustom(draft.hairColorCustom) : '';
  return words || (optionOf(draft, key)?.label ?? '');
}

/** The changeable traits with no value yet: the "+ Trait" chips, in the groups' order. */
export function unsetTraits(draft: CharacterTraits, rules: TraitRules): TraitKey[] {
  return changeableTraits(draft, rules).filter(key => !optionOf(draft, key));
}

/** The draft after a pick; '' is "Not set". Bald drops the hair length and style. */
export function pickTrait(draft: CharacterTraits, key: TraitKey, value: string): CharacterTraits {
  const next = { ...draft } as Record<string, string | undefined>;
  if (value) next[key] = value;
  else delete next[key];
  if (key === 'hairColor' && value === 'bald') {
    delete next.hairLength;
    delete next.hairStyle;
  }
  return next as CharacterTraits;
}

export type SentencePart = { text: string; key?: TraitKey };

/** An option's label inside the sentence: no "(dyed)", no capital. */
function plainLabel(option: TraitOption): string {
  return option.label
    .replace(/\s*\([^)]*\)$/, '')
    .toLowerCase()
    .trim();
}

const BODY_HAIR: Record<string, string> = { smooth: 'hairless body', hairy: 'hairy body' };

const HAIR_WORN: Record<string, string> = {
  afro: 'in an afro',
  braids: 'in braids',
  locs: 'in locs',
  ponytail: 'in a ponytail',
  bun: 'in a bun',
  pixie: 'in a pixie cut',
  undercut: 'with an undercut',
  'slicked-back': 'slicked back',
};

/** "long wavy auburn hair", each word its own part. Empty when nothing about the hair is set. */
function hairParts(draft: CharacterTraits): SentencePart[][] {
  if (draft.hairColor === 'bald') {
    return [[{ text: 'a ' }, { text: 'bald head', key: 'hairColor' }]];
  }
  // As the prompt: a shaved head is all it says about the hair (unusedTraits).
  if (draft.hairLength === 'bald') {
    return [[{ text: 'a ' }, { text: 'shaved head', key: 'hairLength' }]];
  }
  const colour = optionOf(draft, 'hairColor');
  const length = optionOf(draft, 'hairLength');
  const style = optionOf(draft, 'hairStyle');
  const before: SentencePart[] = [];
  const after: SentencePart[] = [];
  if (length) before.push({ text: plainLabel(length), key: 'hairLength' });
  if (style) {
    const worn = HAIR_WORN[style.value];
    if (worn) after.push({ text: worn, key: 'hairStyle' });
    else before.push({ text: plainLabel(style), key: 'hairStyle' });
  }
  if (colour) {
    const custom = colour.value === 'custom';
    const words = custom ? sanitizeHairColorCustom(draft.hairColorCustom) : plainLabel(colour);
    // Long custom words read after the hair, as the description says them.
    if (custom && words.split(' ').length > 2) {
      after.unshift({ text: `coloured ${words}`, key: 'hairColor' });
    } else before.push({ text: words || 'custom-coloured', key: 'hairColor' });
  }
  if (!before.length && !after.length) return [];
  return [
    [
      ...before.flatMap(part => [part, { text: ' ' }]),
      { text: 'hair' },
      ...after.flatMap(part => [{ text: ' ' }, part]),
    ],
  ];
}

/**
 * Set traits that can't apply to this draft, as words and the reason, for the "Not used" line: no
 * set trait is hidden, also when the first plate has locked it. A save removes a beard or bust that
 * doesn't fit the sex (physicalDescriptionFromTraits) and keeps the hair traits. The Intimate-only
 * trait is not here: it is not shown at all while Intimate is off.
 */
export function traitsThatCannotApply(
  draft: CharacterTraits
): Array<{ keys: TraitKey[]; words: string; reason: string }> {
  const out: Array<{ keys: TraitKey[]; words: string; reason: string }> = [];
  const { hairLength, hairStyle } = draft;
  if (draft.hairColor === 'bald') {
    const shaved = hairLength === 'bald';
    if (shaved) out.push({ keys: ['hairLength'], words: 'shaved head', reason: 'bald' });
    for (const parts of hairParts({ hairStyle, ...(shaved ? {} : { hairLength }) })) {
      out.push({
        keys: parts.flatMap(part => part.key ?? []),
        words: parts.map(part => part.text).join(''),
        reason: 'bald',
      });
    }
  }
  for (const key of ['facialHair', 'bust'] as const) {
    const option = optionOf(draft, key);
    if (!option || traitApplies(key, draft, true)) continue;
    out.push({
      keys: [key],
      words: key === 'bust' ? `${plainLabel(option)} bust` : plainLabel(option),
      reason: `not for a ${draft.sex}; removed at the next save`,
    });
  }
  return out;
}

/**
 * The set traits as one sentence: "An East Asian woman in her 30s, tall, athletic build, with
 * green eyes and long auburn hair." Parts with a key are that trait's words. Traits that don't
 * apply are left out (traitsThatCannotApply), as is anything not set. Empty when nothing is set.
 */
export function appearanceSentence(draft: CharacterTraits, intimate: boolean): SentencePart[] {
  const word = (key: TraitKey, text: (label: string, value: string) => string, article = '') => {
    const option = traitApplies(key, draft, intimate) ? optionOf(draft, key) : undefined;
    if (!option) return [];
    const part = { text: text(plainLabel(option), option.value), key };
    return [article ? [{ text: article }, part] : [part]] as SentencePart[][];
  };
  const { sex } = draft;

  const [ancestry] = word('ethnicity', (label, value) => {
    if (value === 'latina-latino') {
      return sex === 'woman' ? 'Latina' : sex === 'man' ? 'Latino' : 'Latine';
    }
    return value === 'mixed-race' ? label : optionOf(draft, 'ethnicity')!.label;
  });
  const [person] = word('sex', label => (label === 'nonbinary' ? 'nonbinary person' : label));
  const [age] = word('ageBand', label => label);
  const possessive = sex === 'woman' ? 'her' : sex === 'man' ? 'his' : 'their';

  const littlePerson = draft.height === 'little-person';
  const body = [
    ...word('height', label => label, littlePerson ? 'a ' : ''),
    ...word('bodyBuild', (_label, value) => `${value} build`),
  ];
  const facialHair = draft.facialHair === 'stubble' ? '' : 'a ';
  const features = [
    ...word('skinTone', label => `${label} skin`),
    ...word('faceShape', label => `${label} face`, draft.faceShape === 'oval' ? 'an ' : 'a '),
    ...word('eyeColor', label => `${label} eyes`),
    ...word('eyebrows', label => `${label} eyebrows`),
    ...word('lips', label => `${label} lips`),
    ...word('makeup', label => label),
    ...hairParts(draft),
    ...word(
      'facialHair',
      label => (label === 'clean-shaven' ? 'clean-shaven face' : label),
      facialHair
    ),
    ...word('bust', label => `${label} bust`, 'a '),
    ...word('hips', label => `${label} hips`),
    ...word('muscleTone', label => `${label} muscles`),
    ...word(
      'bodyHair',
      (label, value) => BODY_HAIR[value] ?? `${label} body hair`,
      BODY_HAIR[draft.bodyHair ?? ''] ? 'a ' : ''
    ),
    ...word('pubicHair', label => `${label} pubic hair`),
  ];
  if (!ancestry && !person && !age && !body.length && !features.length) return [];

  const first = (ancestry ?? person)?.[0]?.text ?? 'person';
  const parts: SentencePart[] = [{ text: /^[aeiou]/i.test(first) ? 'An ' : 'A ' }];
  if (ancestry) parts.push(...ancestry, { text: ' ' });
  parts.push(...(person ?? [{ text: 'person' }]));
  if (age) parts.push({ text: ` in ${possessive} ` }, ...age);
  for (const phrase of body) parts.push({ text: ', ' }, ...phrase);
  features.forEach((phrase, index) => {
    const lead =
      index === 0
        ? body.length
          ? ', with '
          : ' with '
        : index === features.length - 1
          ? ' and '
          : ', ';
    parts.push({ text: lead }, ...phrase);
  });
  parts.push({ text: '.' });
  // Neighbouring plain text as one part.
  return parts.reduce<SentencePart[]>((out, part) => {
    const last = out.at(-1);
    if (last && !last.key && !part.key) out[out.length - 1] = { text: last.text + part.text };
    else out.push(part);
    return out;
  }, []);
}

/**
 * The description a save of this draft would store, from the function that writes it. Without a
 * picture, whatever isn't set is rolled at random on save; then the words can't be known before
 * it (`certain` false), and a roll shown here would not be the one saved.
 */
export function descriptionAfterSave(
  draft: CharacterTraits,
  options: { hasPicture: boolean }
): { certain: true; words: string } | { certain: false } {
  const traits = normalizeCharacterTraits(draft);
  if (!options.hasPicture) {
    const basics = traits?.sex && traits.ethnicity && traits.ageBand && traits.height;
    const allSet =
      basics && traits.bodyBuild && hairPhrase(traits) && finerTraitPhrases(traits).face;
    if (!allSet) return { certain: false };
  }
  const { descriptor } = physicalDescriptionFromTraits(traits, options);
  // As the Cast store keeps it (normalizeCharacterRecord).
  return {
    certain: true,
    words: descriptor ? sanitizeCharacterAppearanceDescriptor(descriptor) : '',
  };
}

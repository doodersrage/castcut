import { hairPhrase, type CharacterTraits } from '../character/appearance';

/** What a Cast says about its hair: the picked traits, else its description. */
export type PairPerson = {
  traits?: CharacterTraits | null;
  descriptor?: string | null;
  hints?: string | null;
};

type Hair = { color: string; length: string };

/** Colour words, longest first; the second word is the family they are told apart by. */
const COLORS: ReadonlyArray<readonly [string, string]> = [
  ['strawberry-blonde', 'red'],
  ['platinum-blonde', 'blonde'],
  ['dark brown', 'dark'],
  ['light brown', 'brown'],
  ['auburn', 'red'],
  ['ginger', 'red'],
  ['copper', 'red'],
  ['blonde', 'blonde'],
  ['blond', 'blonde'],
  ['silver', 'grey'],
  ['black', 'dark'],
  ['brown', 'brown'],
  ['white', 'grey'],
  ['grey', 'grey'],
  ['gray', 'grey'],
  ['red', 'red'],
  ['pink', 'pink'],
  ['blue', 'blue'],
  ['teal', 'blue'],
  ['purple', 'purple'],
  ['lavender', 'purple'],
  ['green', 'green'],
];

const LENGTHS: ReadonlyArray<readonly [RegExp, string]> = [
  [/\b(?:buzzed|short|pixie|chin-length)\b/, 'short'],
  [/\bshoulder-length\b/, 'shoulder-length'],
  [/\b(?:very )?long\b/, 'long'],
];

const HAIR_WORD = [
  ...COLORS.map(([word]) => word),
  'very long|long|shoulder-length|chin-length|short|buzzed|pixie',
  'straight|wavy|curly|tightly coiled|thick|fine|natural',
].join('|');

/** The hair words right before "hair" (not "green eyes and …", not "body hair"), and what it is "with". */
const HAIR_RE = new RegExp(
  `\\b(?:(?:${HAIR_WORD})[\\s,]+)+hair\\b(?:\\s+(?:with|coloured|colored|streaked)\\b[^,.;]{0,40})?`
);

/** "long wavy red hair" → red, long. Two colours ("brown hair with grey streaks") name neither. */
function hairOf(person: PairPerson): Hair {
  const picked = hairPhrase(person.traits ?? undefined).toLowerCase();
  const text = [person.descriptor, person.hints].filter(Boolean).join('. ').toLowerCase();
  const phrase = picked || (HAIR_RE.exec(text)?.[0] ?? '');
  let rest = phrase;
  const found: string[] = [];
  for (const [word] of COLORS) {
    const re = new RegExp(`\\b${word}\\b`);
    if (re.test(rest)) {
      found.push(word);
      rest = rest.replace(re, ' ');
    }
  }
  return {
    color: found.length === 1 ? found[0]! : '',
    length: LENGTHS.find(([re]) => re.test(phrase))?.[1] ?? '',
  };
}

const familyOf = (color: string) => COLORS.find(([word]) => word === color)?.[1] ?? '';

/**
 * Two people of the same sex in one shot, told apart by their hair: "the woman with red hair" and
 * "the woman with dark brown hair". As "she" and "the woman beside her", MiniMax-H3 gave the
 * partner's line to the lead 5 of 5 times; named by hair, the partner said it 5 of 5 (one still
 * and line, same seeds, 2026-12-01). By length when the colours are alike or unknown; null when
 * neither tells them apart — a wrong name is worse than none.
 */
export function pairNamesByHair(
  lead: PairPerson | null | undefined,
  partner: PairPerson | null | undefined,
  noun: 'woman' | 'man'
): { lead: string; partner: string } | null {
  if (!lead || !partner) return null;
  const a = hairOf(lead);
  const b = hairOf(partner);
  if (a.color && b.color && familyOf(a.color) !== familyOf(b.color)) {
    return {
      lead: `the ${noun} with ${a.color} hair`,
      partner: `the ${noun} with ${b.color} hair`,
    };
  }
  // Short against long only: shoulder-length is too near either.
  if ([a.length, b.length].sort().join() === 'long,short') {
    return {
      lead: `the ${noun} with ${a.length} hair`,
      partner: `the ${noun} with ${b.length} hair`,
    };
  }
  return null;
}

/**
 * How a talking shot's two people are named: `speaker` only when hair tells two of the same sex
 * apart (else the clip says "She" / "He"), and who the line is said to.
 *
 * `byHair` is off with a kept voice. Live (2026-12-01, three stills, one mirrored, blind): on the
 * plain model the partner's line was theirs in 5 of 6 clips against 2 of 6, the lead's in 4 of 4
 * against 3 of 4; in a kept voice (the reference model) only 2 of 4, one of them with made-up
 * words after it.
 *
 * The listener is the partner's own sex. A woman talking to a woman was told of "the man beside
 * her", whoever the partner was: one clip of four drew a man in another room. Unknown, as
 * before: the lead's opposite when listening, "He" when speaking.
 */
export function pairInShot(input: {
  lead: PairPerson | null | undefined;
  leadNoun: 'woman' | 'man';
  partner: PairPerson | null | undefined;
  partnerNoun: 'woman' | 'man' | 'person' | undefined;
  partnerSpeaks: boolean;
  byHair: boolean;
}): { speaker?: string; listener: string } {
  const { leadNoun } = input;
  const partnerNoun =
    input.partnerNoun === 'woman' || input.partnerNoun === 'man'
      ? input.partnerNoun
      : leadNoun === 'man' && !input.partnerSpeaks
        ? 'woman'
        : 'man';
  const names =
    input.byHair && input.partnerNoun === leadNoun
      ? pairNamesByHair(input.lead, input.partner, leadNoun)
      : null;
  if (names) {
    return input.partnerSpeaks
      ? { speaker: names.partner, listener: names.lead }
      : { speaker: names.lead, listener: names.partner };
  }
  const [speaks, listens] = input.partnerSpeaks ? [partnerNoun, leadNoun] : [leadNoun, partnerNoun];
  return { listener: `the ${listens} beside ${speaks === 'man' ? 'him' : 'her'}` };
}

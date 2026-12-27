/**
 * A scene's sentence without the position it asks for, for a couple recipe that draws another one.
 *
 * Only position words are known here, never clothes (no list of known garments is
 * relied on, and what the code can't tell is kept). Whatever isn't a position stays: a clause with no
 * position words as it is, a clause with some without them when the rest still reads, else whole.
 * A position this list doesn't know therefore stays too.
 */

const PERSON = '(?:partner|man|woman|boyfriend|girlfriend|lover|husband|wife)';
/** Whoever the position is with, by a noun. */
const NAMED_PERSON = `(?:(?:an?|the|her|his|their|your|another)\\s+(?:(?:distinct|adult|male|female|other|second|naked|nude)\\s+)*${PERSON}\\b(?!['’]s)|partner\\b(?!['’]s))`;
/** … or by a pronoun. "her" only where it isn't "her skirt". */
const WHO = `(?:${NAMED_PERSON}|him\\b|them\\b|you\\b|each\\s+other\\b|her\\b(?=\\s*$|\\s+(?:in|on|with|and|as|while|from|wearing|at|by|still|slowly|hard|facing|against)\\b))`;
const WHOSE = `(?:(?:(?:an?|the|her|his|their|your)\\s+)?(?:(?:distinct|adult|male|female)\\s+)*${PERSON}['’]s|her|his|their|your|the)`;
const HOW =
  '(?:slow(?:ly)?|deep(?:ly)?|hard|gentl[ey]|grinding|steady|steadily|rough(?:ly)?|lazy|lazily|tight(?:ly)?|close|full|classic)';
/** What may follow a position's name; "cowgirl boots" and "a missionary's coat" are no position. */
const NAME_ENDS =
  '(?=\\s*$|\\s*[,;:.!?—–]|\\s+(?:on|onto|astride|atop|with|in|while|as|and|over|under|from|at|by|against|facing|her|his|a|an|the|still|wearing|dressed|clad|slowly|together|straddling|riding|beneath|behind|across)\\b)';
const SEX = '(?:sex|fuck(?:s|ing|ed)?|screw(?:s|ing|ed)?)';
const PLACE =
  '(?:(?:the|a|an|his|her|their)\\s+)?(?:(?!in\\b|on\\b|and\\b|with\\b)[\\w-]+\\s+){0,2}?(?:desk|table|counter|edge|stack|chair|armchair|sofa|couch|bed|sink|bench|railing|wall|glass|window|door|fridge|mirror)\\b(?:\\s+edge\\b)?';

const NAMED = `(?:69|sixty[- ]?nine|mutual\\s+oral|head[- ]to[- ]crotch|face[- ]?sit(?:ting|s)?|mating\\s+press|piledriver|reverse[- ]cowgirl|cowgirl|reverse[- ]straddl\\w*|missionary|prone\\s+bone|doggy(?:[- ]?style)?|rear[- ]entry|spooning|(?:little|big)\\s+spoon|scissor(?:s|ing)?|tribad\\w*|side[- ]entry|(?:standing|upright|vertical|wall|elevator|side[- ]lying|face[- ]down)\\s+${SEX}|wall\\s+press|lotus|oral|blow\\s*job|cunnilingus|fellatio|lap\\s+sit|folded\\s+in\\s+half)(?:\\s+(?:sex|position|pose|style))?${NAME_ENDS}`;

/** Every way of saying a position, the longer first where one holds another. */
const POSITIONS = [
  // "in a slow, grinding reverse straddle" — not "dressed as a cowgirl".
  `(?<!\\bas\\s+(?:an?\\s+)?)(?:(?:in|into|having|for)\\s+)?(?:(?:an?|the)\\s+)?(?:${HOW},?\\s+)*${NAMED}(?:\\s+(?:on|with|astride|atop|behind)\\s+${WHO})?`,
  `(?:straddl(?:e|es|ing)|rid(?:e|es|ing)|mount(?:s|ing|ed)?|astride|atop|sits?\\s+on|sitting\\s+on|on\\s+top\\s+of|lying\\s+(?:under|on)|lies\\s+(?:under|on))\\s+(?:${WHO}|${WHOSE}\\s+(?:hips|lap|thighs|waist|face|chest|body|shoulders)\\b)(?:\\s+${HOW})*`,
  `(?:straddling|astride)(?=\\s*$)`,
  `spoon(?:s|ed|ing)?\\s+${WHO}`,
  `kneel(?:s|ing)?\\s+(?:behind|before|over|for|astride|in\\s+front\\s+of|between)(?:\\s+(?:${WHO}|${WHOSE}\\s+(?:legs|knees|thighs)\\b))?`,
  `(?:${WHO}\\s+)?(?:(?:curled|standing|close)\\s+)*(?<!\\bfrom\\s)behind(?:\\s+${WHO}|(?=\\s*$|\\s+(?:in|wearing|dressed|clad)\\b))`,
  `(?:(?:taken|${SEX})\\s+)?from\\s+behind(?:\\s+by\\s+${WHO})?`,
  `pinned\\s+(?:down|beneath|under|underneath)(?:\\s+(?:by\\s+)?${WHO})?`,
  `(?:press(?:es|ed|ing)?|pinned|pins|lean(?:s|ing)?)\\s+(?:${WHO}\\s+)?(?:(?:back|flat|up)\\s+)?(?:against|to)\\s+${PLACE}(?:\\s+by\\s+${WHO})?`,
  `(?:bent|bends?|bending|curled?|folded)\\s+(?:${WHO}\\s+)?(?:over|forward)(?:\\s+${PLACE})?`,
  `(?:on\\s+)?(?:(?:her|his|their)\\s+)?(?:hands\\s+and\\s+knees|all\\s+fours)`,
  `ass[- ]up`,
  `(?:(?:lying|lies|flat)\\s+)*(?:face[- ]down|on\\s+(?:her|his|their)\\s+(?:back|stomach|belly|knees)\\b)`,
  `kneeling(?=\\s*$)`,
  `on\\s+${WHOSE}\\s+(?:lap|face)\\b`,
  `(?:go(?:es|ing)|went)\\s+down\\s+on\\s+${WHO}`,
  `between\\s+${WHOSE}\\s+(?:legs|thighs|knees)\\b`,
  `(?:lift(?:s|ed|ing)?|picked|carr(?:y|ies|ied|ying)|held)\\s+(?:${WHO}\\s+)?(?:up\\s+|aloft\\s+)?(?:(?:and\\s+)?${SEX}\\s+)?(?:by|onto)\\s+${WHO}(?:\\s+${HOW})*`,
  `(?:lifted|picked|held)\\s+(?:up|aloft)(?=\\s*$)`,
  `(?:(?:her|his|their)\\s+)?legs?\\s+(?:wrapped\\s+around|over|behind)\\s+(?:${WHO}|${WHOSE}\\s+(?:waist|hips|shoulders?|head|back)\\b)`,
  `facing\\s+away(?:\\s+from\\s+${WHO})?(?:\\s+on\\s+${WHO})?`,
  `(?:(?:her|his)\\s+)?back\\s+to\\s+${WHO}`,
  `lying\\s+side[- ]by[- ]side`,
  // One person's scene, where two are drawn.
  '(?:all\\s+)?alone',
  '(?:touch(?:es|ing)?|pleasur(?:es|ing))\\s+(?:herself|himself|themselves)',
  '(?:masturbat|self[- ]pleasur)\\w*',
];
const POSITION_RE = new RegExp(`(?<![\\w-])(?:${POSITIONS.join('|')})(?![\\w-])`, 'gi');
/** "A strap-on hovering inches from him": only where that is what fights the pose. */
const STRAP_ON_RE =
  /(?<![\w-])(?:(?:an?|the|her|his)\s+)?strap[- ]?on\b(?!\s+(?:her|his|the|an?)\b)(?:\s+harness)?(?:\s+(?!(?:in|over|under|with|wearing|and|as|while|beneath)\b)\S+)*/gi;

const GONE = '\u0001';
const JOIN = '(?:and|as|while|then|when|until|before|after)';
const SUBJECT = `(?:she|he|they|you|both|${WHO})(?:['’](?:s|re))?`;
const IS = '(?:\\s+(?:is|are|was|were|being|slowly|now|still|both))*';
const ONLY_SUBJECT_RE = new RegExp(`^${SUBJECT}$`, 'i');
const JOIN_FIRST_RE = new RegExp(`^${JOIN}\\s+`, 'i');
/** "… as she | straddles him", "in a tabard she | rides him". */
const LEADS_IN_RE = new RegExp(
  `(?:(?:^|\\s+)${JOIN}(?:\\s+${SUBJECT})?|^\\s*${SUBJECT}|\\s+(?:she|he|they))${IS}\\s*$`,
  'i'
);
const LOOSE_END_RE =
  /(?:^|\s+)(?:in|into|by|to|from|with|of|is|are|having)(?:\s+(?:an?|the))?\s*$/i;
/** Words that say nothing alone. */
const EMPTY_RE = new RegExp(
  `${WHO}|\\b(?:${JOIN}|she|he|they|you|both|is|are|was|were|being|in|into|on|onto|by|to|from|with|of|at|a|an|the|her|his|their|up|slowly|hard|together|having|now|just)\\b|['’]s|[^\\w]`,
  'gi'
);
/** How a clause can go on once a position is taken out of its middle. */
const GOES_ON_RE =
  /^(?:in|on|at|by|with|without|under|over|beneath|beside|near|against|from|through|inside|her|his|their|an?|the|still|wearing|dressed|clad|draped|wrapped|\w+ing|\w+ly)\b/i;

/**
 * What follows says what that person wears. "In her grey blazer" says itself whose it is, and
 * nobody wears a bed or a chair; anything else is taken for clothes.
 */
const WEARS_RE = new RegExp(
  '^\\s*(?:wearing|(?:dressed|clad|draped|wrapped)\\s+in|in)\\s+(?!(?:her|his|their)\\b)' +
    '(?!(?<=\\bin\\s+)(?:[\\w-]+\\s+){0,3}?(?:bed|sheets|chair|armchair|hammock|bath|bathtub|tub|shower|pool|car|tent|\\w*room|hallway|kitchen|office|hotel|elevator|doorway|corner|garden|\\w*light|dark|rain|sun|shade)(?:\\s*$|\\s+(?:on|at|by|with|and|as|while|under|near|from)\\b))',
  'i'
);
const NAMED_PERSON_RE = new RegExp(NAMED_PERSON, 'i');
const STARTS_WITH_PERSON_RE = new RegExp(`^(?:${NAMED_PERSON}|he\\b)`, 'i');

function withoutPosition(clause: string, position: RegExp): string {
  const marked = clause.replace(position, (match, offset: number) => {
    // "the partner behind her in a blue shirt": the shirt stays the partner's.
    const worn = WEARS_RE.test(clause.slice(offset + match.length));
    return `${GONE}${(worn && NAMED_PERSON_RE.exec(match)?.[0]) || ''}`;
  });
  const pieces = marked.split(GONE);
  if (pieces.length === 1) return clause.trim();
  let kept = '';
  let subject = '';
  /** Him or somebody named, whose act was just taken out; she is who the prompt dresses. */
  let doer = '';
  for (const [at, piece] of pieces.entries()) {
    let words = piece.trim();
    if (at > 0) {
      // "She rides him and lifts her veil": it is she who lifts it.
      const goesOn = !kept && subject && /^and\s+\w+s\s/i.test(words);
      words = `${goesOn ? `${subject} ` : ''}${words.replace(JOIN_FIRST_RE, '')}`;
      if (doer && WEARS_RE.test(words)) words = `${doer} ${words}`;
      doer = '';
    }
    if (at < pieces.length - 1) {
      if (ONLY_SUBJECT_RE.test(words)) subject = words;
      const led = words.replace(LEADS_IN_RE, '');
      const left = words.slice(led.length);
      doer = NAMED_PERSON_RE.exec(left)?.[0] ?? /\bhe\b/i.exec(left)?.[0] ?? '';
      words = (led === words ? words.replace(LOOSE_END_RE, '') : led).trim();
    }
    if (!words.replace(EMPTY_RE, '')) continue;
    const person = STARTS_WITH_PERSON_RE.test(words);
    if (kept && !person && !GOES_ON_RE.test(words)) return clause.trim();
    kept = kept ? `${kept}${person ? ',' : ''} ${words}` : words;
  }
  return kept;
}

const SPLIT_NAME_RE = new RegExp(`\\b(${HOW}),\\s+(?=(?:${HOW}\\s+)?${NAMED})`, 'gi');

/** What the scene says besides its position, or null when that is all it says. */
export function sceneWithoutPosition(
  scene: string | null | undefined,
  options: { strapOn?: boolean } = {}
): string | null {
  const kept = (scene ?? '')
    // The comma in "a slow, grinding reverse straddle" doesn't end a clause.
    .replace(SPLIT_NAME_RE, '$1 ')
    .split(/[,;:—–.!?]+(?=\s|$)|[—–]|\s+-\s+/)
    .map(clause => {
      const rest = withoutPosition(clause, POSITION_RE);
      return options.strapOn ? withoutPosition(rest, STRAP_ON_RE) : rest;
    })
    .filter(clause => clause.replace(EMPTY_RE, ''));
  return kept.length ? kept.join(', ').replace(/\s{2,}/g, ' ') : null;
}

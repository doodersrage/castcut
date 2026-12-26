/**
 * The words by which the server knows a job whose still must stay clothed. Apart from the lines
 * themselves (wardrobe/clothed-coverage.ts, which builds them from these): the checks run in the
 * classic app too, which has no Short or Story.
 */
import { stripLocksAndConditions } from '../prompt/negated-clauses';
import {
  RAPID_SUGGESTIVE_RECIPE_MARK,
  STORY_RAUNCHY_CLOSING,
  STORY_SULTRY_CLOSING,
} from '../prompt/recipe-mark';

/** How every implied-nudity line starts (mustStayClothed knows them by it). */
export const IMPLIED_NUDITY_ONLY = 'Implied nudity only:';
/** How the strong line starts. */
export const COVERED_MANDATORY = 'COVERED (mandatory):';

/** On every Suggestive solo recipe, after the clothes sentence. */
export const SUGGESTIVE_COVERAGE_LINE = 'Her clothes stay on, covering her chest and hips.';

const words = (text: string) => text.toLowerCase().replace(/\s+/g, ' ');
/** For a man lead the finished prompt says "his" for "her" (day/lead-gender.ts). */
const forEitherLead = (line: string) => [words(line), words(line).replace(/\bher\b/g, 'his')];
const COVERAGE_MARKS: readonly string[] = [
  // No colon: the Rapid tag pack says "with implied nudity only, …" (queue/prompt-prep.ts).
  words(IMPLIED_NUDITY_ONLY).replace(/:$/, ''),
  words(COVERED_MANDATORY),
  // Every Suggestive recipe on Rapid starts with it, with or without a line above.
  words(RAPID_SUGGESTIVE_RECIPE_MARK),
  // The mood line of the briefs for the other models (day/planner.ts).
  'mood: suggestive',
  ...forEitherLead(SUGGESTIVE_COVERAGE_LINE),
];

/**
 * Does the text of a job (its prompt, its graph's text) carry any coverage line the app writes
 * (wardrobe/clothed-coverage.ts), or the mark of a Suggestive recipe? Then its still must stay
 * clothed, whatever else its words say: the adult check asks its bare-skin question too
 * (server-verdict-server.ts stillQuestionsFor).
 */
export function mustStayClothed(text: string | null | undefined): boolean {
  const said = words(text ?? '');
  return COVERAGE_MARKS.some(mark => said.includes(mark));
}

/** "nude" before one of these is a colour. */
const NUDE_COLOUR =
  'sheer|mesh|beige|pink|toned?|tones|colou?r|colou?red|shades?|lips?|lipstick|gloss|nails?|' +
  'heels?|pumps?|shoes?|sandals?|boots?|flats?|stilettos?|tights|stockings?|pantyhose|hosiery|' +
  'bra|bodysuit|slip|dress|top|leather|suede|satin|silk|lace';

/** What the app itself writes for an undressed scene, matched whole: "bare skin" alone says nothing. */
const UNDRESSED_PHRASES: readonly string[] = [
  words(STORY_SULTRY_CLOSING),
  words(STORY_RAUNCHY_CLOSING),
  'bare skin only',
  'clothes are now gone',
];

/** Named body parts that ask for a nude still, unless they are covered or hidden. */
const BODY =
  '(?<!\\b(?:cover|hid|conceal)\\w*\\s+(?:(?:her|his|their|the)\\s+)?)' +
  // "cock her head", "cock an eyebrow": the verb.
  '\\b(?:vulva|vagina|vaginal|pussy|penis|cock(?!\\s+(?:her|his|their|your|the|an?)\\b)|clit|clitoris|' +
  'labia|genitals|genitalia|scrotum|testicles|bare breasts)\\b' +
  '(?!\\s+(?:(?:is|are)\\s+)?(?:covered|hidden|concealed)\\b)';

/**
 * Words that ask for a nude still, or for a sex act. Narrow on purpose, unlike the adult words of
 * adult-age-safeguard.ts (they only decide who gets the age sentence): lingerie, sultry, seductive,
 * undressing or foreplay are clothed scenes here (wardrobe/clothed-coverage.ts), and "implied
 * nude" asks for nothing.
 */
const NUDITY_ASKED_RE = new RegExp(
  [
    `(?<!\\b(?:implied|semi|non|half|almost|nearly|partially)[\\s-]+)` +
      `\\b(?:nudity|naked|topless|bottomless|nude(?![\\s-]+(?:${NUDE_COLOUR})\\b))\\b`,
    '\\bsex(?![\\s-]+(?:appeal|symbol))\\b',
    '\\b(?:masturbat\\w*|penetration|blowjobs?|handjobs?|fellatio|cunnilingus|orgasm\\w*|' +
      'intercourse|doggy[\\s-]style|(?:cowgirl|missionary)[\\s-](?:position|style))\\b',
    '\\bmood:\\s*(?:intimate|raunchy)\\b',
    BODY,
  ].join('|'),
  'i'
);

/** Does this text ask for a nude still or a sex act? What it rules out ("never nude") doesn't. */
export function asksForNudity(text: string | null | undefined): boolean {
  const scene = words(stripLocksAndConditions(text ?? ''));
  return NUDITY_ASKED_RE.test(scene) || UNDRESSED_PHRASES.some(phrase => scene.includes(phrase));
}

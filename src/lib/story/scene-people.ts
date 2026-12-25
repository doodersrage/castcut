/**
 * How many people a Story scene's pose map should draw, when the words settle it. The pose
 * counter (countPoseGuidePeople) reads pair words ("together", "the two", a hug) but not a
 * second person named by a plain noun: "a man in a velvet vest offers her a seat", "the barista
 * hands him a pastry". Day passes its own planned headcount; Story has only the words, and one
 * recorded writer scene in ten named someone the counter missed, so it was drawn alone.
 */
import { countPoseGuidePeople } from '../day/pose-guide';
import { sceneNamesGroup } from '../pose/scene-group';

/** Words that are always a person. */
const PERSON_NOUNS =
  '(?:man|woman|men|women|person|guy|girl|boy|stranger|visitor|newcomer|passer-?by|friend|brother|sister|mother|father|mom|dad|partner|lover|boyfriend|girlfriend|husband|wife|neighbou?r|child|kid|companion|colleague|co-?worker|boss|grand(?:mother|father|ma|pa)|aunt|uncle|cousin|son|daughter|figure)';

/**
 * Jobs and roles, which also name places and things ("outside the florist", "the passenger
 * seat", "a vendor tray"): a person only while doing something — "the barista hands him a
 * pastry", "a vendor who waves".
 */
const ROLE_NOUNS =
  '(?:florist|barista|waiter|waitress|bartender|vendor|clerk|driver|officer|doctor|nurse|teacher|customer|passenger|conductor|librarian|musician|dancer|chef|fisherman|sailor|guard|shopkeeper|baker|postman|courier|tourist)';

/** A role followed by what the person does: "who …" or a present-tense verb. */
const ROLE_ACTING_RE = new RegExp(
  `\\b(?:a|an|the|her|his|their|another|one|some)\\s+(?:[a-z’'-]+\\s+){0,2}${ROLE_NOUNS}\\s+(?:who\\b|(?!is\\b|was\\b|has\\b)[a-z]+(?:s|es)\\b)`,
  'i'
);

/**
 * A role placed beside the lead, ending its phrase or doing something: "slips past a startled
 * security guard, leaving…", "toward a guard still clutching his radio". Not "outside the
 * florist" or "the passenger seat": only the prepositions that put a person next to her, and the
 * role must end the phrase or go on with an -ing verb. Live 2026-10-05, the guard was missed, the
 * guide drew one body and the still drew the lead twice beside him.
 */
const ROLE_PLACED_RE = new RegExp(
  `\\b(?:past|beside|alongside|next to|behind|toward|towards|facing|near|with)\\s+(?:a|an|the|her|his|their|another|one|some)\\s+(?:[a-z’'-]+\\s+){0,2}${ROLE_NOUNS}(?:\\s*(?:[,.;:!?—–]|$)|\\s+(?:still\\s+)?[a-z]+ing\\b)`,
  'i'
);

/** "a man in a velvet vest", "the barista", "her brother" — not "the man's coat". */
const SECOND_PERSON_RE = new RegExp(
  `\\b(?:a|an|the|her|his|their|another|one|some)\\s+(?:[a-z’'-]+\\s+){0,2}${PERSON_NOUNS}\\b(?![’']s\\b)`,
  'i'
);

/** Relations: whoever "her boyfriend" or "a friend" is, it isn't the lead. */
const RELATION_NOUNS =
  '(?:stranger|friend|brother|sister|mother|father|mom|dad|partner|lover|boyfriend|girlfriend|husband|wife|neighbou?r|companion|colleague|co-?worker|boss|grand(?:mother|father|ma|pa)|aunt|uncle|cousin|son|daughter)';

/**
 * Someone's body part: "her boyfriend's shoulder", "another woman's hand". Not their things ("her
 * boyfriend's jacket"), nor a thing named after a part ("her friend's back porch", "hand
 * luggage"). Not "the woman's hand" or "a man's hand": Story calls the lead that.
 */
const THEIR_BODY_PART = `(?:(?:her|his|their|another)\\s+(?:[a-z-]+\\s+){0,2}${PERSON_NOUNS}|(?:a|an|the|one)\\s+(?:[a-z-]+\\s+){0,2}${RELATION_NOUNS})[’']s\\s+(?:(?:left|right|upper|lower|bare|broad|strong)\\s+)?(?:shoulders?|hands?|arms?|chest|waist|laps?|knees?|neck|back|cheek|face|head)\\b(?!-|\\s+(?:of\\s+drawers|bags?|luggage|towels?|cream|mirror|chairs?|rests?|bands?|warmers?|porch|yard|gardens?|door|seats?|rooms?|pack|office|scar(?:f|ves)|phones?|mask|brace|pads?|pillows?|tattoos?))`;

/**
 * Contact with someone's body: they must be in the picture, though the possessive alone isn't a
 * person here ("the man's coat"). "Head on her boyfriend's shoulder", "holds her boyfriend's
 * hand" and "sits on her boyfriend's lap" were planned as her alone (2026-11-30).
 */
const CONTACT_RE = new RegExp(
  `\\b(?:(?:hold|grab|grip|touch|clutch|clasp|squeeze|take|stroke|kiss)(?:e?s)?|holding|grabbing|gripping|touching|clutching|clasping|squeezing|taking|stroking|kissing)\\s+(?:on\\s*to\\s+)?${THEIR_BODY_PART}` +
    `|\\b(?:head|cheek|chin|face|hands?|arms?|legs?|feet|lean(?:s|ing)?|rest(?:s|ing)?|sit(?:s|ting)?|seated|l(?:ies|ying)|sleep(?:s|ing)?|perche[sd]|perching|nestle[sd]?|nestling|snuggle[sd]?|snuggling)(?:\\s+[a-z-]+){0,3}?\\s+(?:on|onto|against|around|over|across|in|into)\\s+${THEIR_BODY_PART}`,
  'i'
);

/** Contact that isn't happening in the picture: a photo, a memory, a wish, or "not …". */
const UNREAL_CONTACT_RE =
  /\b(?:(?:photos?|photographs?|pictures?|paintings?|drawings?|sketch(?:es)?|portraits?|posters?|videos?|statues?|memor(?:y|ies)|dreams?) (?:of|showing|with)|remember(?:s|ing)?|imagin(?:es|ing)|dream(?:s|ing) (?:of|about)|think(?:s|ing) (?:of|about)|miss(?:es|ing)|wish(?:es|ing)?|long(?:s|ing) (?:for|to)|not|never|without|no longer)\b[^.,;!?]*/gi;

/** The scene says she is alone. */
const ALONE_RE =
  /\b(?:alone|by (?:her|him|them)sel(?:f|ves)|on (?:her|his) own|no one else|nobody else|empty (?:room|street|station|platform|carriage))\b/i;

/**
 * Someone named but not in the picture: "waiting for a friend", "waving down a friend across the
 * plaza", "texting her sister". Day's own solo beats read like this.
 */
const ABSENT_PERSON_RE = new RegExp(
  `\\b(?:waiting (?:for|on)|waits for|waving(?: down| to| at| goodbye to)?|waves(?: down| to| at)?|looking for|searching for|text(?:ing|s)?|call(?:ing|s)?|messag(?:ing|es)|thinking (?:about|of)|miss(?:ing|es)|writ(?:ing|es) to|on the phone (?:with|to)|a photo of|a picture of)\\s+(?:a|an|the|her|his|their|another|one|some)\\s+(?:[a-z’'-]+\\s+){0,2}(?:${PERSON_NOUNS}|${ROLE_NOUNS})\\b`,
  'gi'
);

/**
 * "Him" while she leads (or the scene only names her: "Ida turns to face him"): someone is
 * there with her ("turns to face him", "hands him the ticket").
 * Live 2026-12-17: "turns her back to him" was planned and drawn as her alone.
 */
const HIM_RE = /\bhim\b/i;
const SHE_LEADS_RE = /\b(?:she|her)\b/i;
/** No "she"/"her" and a "he"/"his": the lead is likely a man and "him" is the lead. */
const HE_LEADS_RE = /\b(?:he|his|himself)\b/i;

/** "Him" who isn't in the picture: "waiting for him", "texts him", "thinks of him". */
const ABSENT_HIM_RE =
  /\b(?:waiting (?:for|on)|waits (?:for|on)|looking for|looks for|searching for|search(?:es)? for|text(?:ing|s)?|call(?:ing|s)?|messag(?:ing|es)|think(?:ing|s)? (?:about|of)|miss(?:ing|es)|writ(?:ing|es) to|dream(?:ing|s)? (?:of|about)|remember(?:ing|s)?|(?:photo|picture|memory) of|without)\s+him\b/gi;

/** True when "him" names someone in the picture beside her. */
function sceneHasHimBesideHer(scene: string): boolean {
  if (!SHE_LEADS_RE.test(scene) && HE_LEADS_RE.test(scene)) return false;
  return HIM_RE.test(scene.replace(ABSENT_HIM_RE, ' ').replace(UNREAL_CONTACT_RE, ' '));
}

/** True when the scene names a second person the pose counter does not count. */
export function storySceneNamesSecondPerson(text: string | null | undefined): boolean {
  // Older saved scenes can have a title and no description.
  const scene = text?.trim() || '';
  if (!scene || ALONE_RE.test(scene)) return false;
  if (countPoseGuidePeople(scene, { sexVocabulary: false }) >= 2) return false;
  const present = scene.replace(ABSENT_PERSON_RE, ' ');
  return (
    SECOND_PERSON_RE.test(present) ||
    ROLE_ACTING_RE.test(present) ||
    ROLE_PLACED_RE.test(present) ||
    CONTACT_RE.test(present.replace(UNREAL_CONTACT_RE, ' '))
  );
}

/**
 * The Story ratings that get the companion lines: a forced second figure for "him" or a group,
 * the group's different-faces line and the "TWO PEOPLE in this photo" line. Clean and PG-13
 * only; every other rating (unknown ones too) keeps the scene's own count and no such line.
 */
export function storyCompanionRating(content: string | null | undefined): boolean {
  return content === 'clean' || content === 'pg13';
}

/**
 * Story stills only (clean and PG-13, storyCompanionRating): "him" beside her, or a group ("two boys", "a crowd").
 * Not part of storySceneNamesSecondPerson, which Day's planner shares: there "her friends cheer
 * from the pier" stays her alone, as before.
 */
export function storySceneNamesCompanion(text: string | null | undefined): boolean {
  const scene = String(text ?? '').trim();
  if (!scene) return false;
  return sceneHasHimBesideHer(scene) || sceneNamesGroup(scene);
}

/**
 * The headcount Story passes to the pose guide: one on an adult story set to Solo, two when the
 * scene names someone the counter misses, otherwise left to the counter. A pose the player
 * picked is drawn as picked.
 */
export function storyPoseForcePeople(input: {
  text: string | null | undefined;
  adult: boolean;
  solo: boolean;
  playerPosed: boolean;
  /** The rating gets the companion lines (storyCompanionRating). Left out: it doesn't. */
  companions?: boolean;
  /** The headcount on the scene writer's pose card, when it gave one. */
  cardPeople?: number;
}): 1 | 2 | undefined {
  if (input.playerPosed) return undefined;
  if (input.adult && input.solo) return 1;
  const companions = input.companions === true;
  const group = companions && sceneNamesGroup(input.text);
  if (!group && storySceneNamesSecondPerson(input.text)) return 2;
  if (!companions || !(group || storySceneNamesCompanion(input.text))) return undefined;
  // "Him" or a group is a minimum of two, never a cap: her and two boys (card: 3) stay three.
  const planned = input.cardPeople ?? countPoseGuidePeople(input.text, { sexVocabulary: false });
  return planned >= 2 ? undefined : 2;
}

/**
 * Whether a clothed still may use Rapid's couple recipe ("A woman and a man together…"). Not on
 * clean and PG-13 when the scene names a group: "three kids chase her" is no couple.
 */
export function storyClothedCoupleFits(input: {
  people?: number;
  scene: string | null | undefined;
  companions: boolean;
}): boolean {
  return (input.people ?? 0) >= 2 && !(input.companions && sceneNamesGroup(input.scene));
}

/**
 * Tray line when the pose map did not reach ComfyUI. It promises nothing about the next render:
 * Qwen-Image 2.1 works from the words even when the map was sent.
 */
export function storyPoseMapFailedLine(title: string | null | undefined): string {
  return `${title?.trim() || 'This scene'}: the pose map couldn't be sent. If the pose looks wrong, render it again.`;
}

/**
 * A clothed Story still with two figures: say who the second person is, and that both are in the
 * picture. Qwen-Image 2.1 drops a two-person pose map (it paints the limbs), so on Turbo the words
 * are all it has; Story's duo prompts named him only as "him" ("turns to face him"), and the
 * edit kept its plate's one standing woman. Live A/B 2026-12-17 (two PG-13 beats × 4 seeds): as
 * sent, 0/8 stills had him, and 0/8 with an added "exactly two people" line or "the second person
 * is the man she faces"; with Day's form of line (dayClothedLeadLines) — "TWO PEOPLE in this
 * photo: she and … — <his look>, in his own different clothes — are both fully in frame" — 8/8.
 */
import { pickCompanionLook } from '../day/clothed-lead';
import { dayPartnerNoun, type DayPartnerNoun } from '../day/partner';
import { sceneNamesGroup } from '../pose/scene-group';
import { storySceneIsRomantic } from './cast-lines';
import { storyCompanionRating } from './scene-people';

/** A small seeded random, so one story keeps the same partner look from beat to beat. */
function seededRandom(key: string): () => number {
  let state = 2166136261;
  for (let index = 0; index < key.length; index += 1) {
    state = Math.imul(state ^ key.charCodeAt(index), 16777619);
  }
  return () => {
    state = Math.imul(state ^ (state >>> 15), 2246822507);
    state = Math.imul(state ^ (state >>> 13), 3266489909);
    state ^= state >>> 16;
    return (state >>> 0) / 4294967296;
  };
}

type SecondPerson = { who: string; gender: 'man' | 'woman' | 'any' | null };

const CHILD_RE = /\b(?:kids?|child|children|boy|girl|toddler|baby)\b/i;

/** "He"/"him", or a word for a grown partner: whoever the child words are about, they are not him or her. */
const GROWN_PERSON_RE =
  /\b(?:he|him|his|man|guy|gentleman|husband|boyfriend|fianc[eé]e?|woman|lady|wife|girlfriend|partner|lover|date)\b/i;

/**
 * Child words next to a grown person or a romance: "a baby-blue dress … kiss him", "the birthday
 * girl kisses him", "a baby on her hip … smiles at him". Who the second person is can't be told
 * from the words, and it must never come out as "the child" in such a scene: no line then.
 */
function childWordsUnclear(scene: string): boolean {
  return CHILD_RE.test(scene) && (GROWN_PERSON_RE.test(scene) || storySceneIsRomantic(scene));
}

/** Who the scene's second person is: a child (no look), a man ("him"), a woman, or anyone. */
function secondPersonIn(scene: string): SecondPerson {
  if (CHILD_RE.test(scene)) {
    return { who: 'the child from the scene', gender: null };
  }
  if (
    /\b(?:him|man|guy|husband|boyfriend|brother|father|dad|son|uncle|grandfather|gentleman)\b/i.test(
      scene
    )
  ) {
    return { who: 'the man from the scene', gender: 'man' };
  }
  if (
    /\b(?:woman|lady|wife|girlfriend|sister|mother|mom|daughter|aunt|grandmother)\b/i.test(scene)
  ) {
    return { who: 'the woman from the scene', gender: 'woman' };
  }
  return { who: 'the other person from the scene', gender: 'any' };
}

/**
 * The "TWO PEOPLE in this photo" line for a still with two posed figures and a lead who is "she"
 * — empty on any rating but clean and PG-13 (storyCompanionRating), for one figure, three or more, a prompt that already says it, or a man lead (the line
 * is written for her). It leads the prompt: with it after the OUTFIT line the beat's own clothing
 * words won more often (the dress kept 4/8 vs 6/8 leading, 2026-12-17).
 */
export function storyTwoPeopleLine(
  prompt: string,
  headcount: number | undefined,
  options: {
    /** The story's rating: only clean and PG-13 get the line. */
    rating: string | null | undefined;
    /** Keeps the partner's look the same across one story's beats. */
    seedKey: string;
    /** Image 1 is the dressed plate: name it as her outfit. Else it may be the undressed Cast plate. */
    outfitFromImage1: boolean;
    /**
     * The scene's own words, to read who is in it. A re-queue passes them: its stored prompt also
     * holds the pose lock ("Pose the people to match…", "two separate people"), which read as a
     * group, so the re-rendered still lost this line (stand-in run 2026-12-22). Left out: the prompt.
     */
    scene?: string | null;
  }
): string {
  if (!storyCompanionRating(options.rating)) return '';
  const trimmed = prompt.trim();
  if (headcount !== 2 || !trimmed || /\bTWO PEOPLE\b/.test(trimmed)) return '';
  const scene = options.scene?.trim() || trimmed;
  // "Two boys crowd around her": the group's own different-faces line speaks for them.
  if (sceneNamesGroup(scene)) return '';
  if (childWordsUnclear(scene)) return '';
  if (!/\b(?:she|her)\b/i.test(scene) && /\b(?:he|his|himself)\b/i.test(scene)) return '';
  const { who, gender } = secondPersonIn(scene);
  const look = gender ? pickCompanionLook(gender, true, seededRandom(options.seedKey)) : '';
  const own = gender === 'man' ? 'his own' : gender === 'woman' ? 'her own' : 'their own';
  const she = options.outfitFromImage1 ? 'she (in her outfit from Image 1, unchanged)' : 'she';
  return `TWO PEOPLE in this photo: ${she} and ${who} — ${look ? `${look}, ` : ''}in ${own} different clothes — are both fully in frame, together.`;
}

/** This module's own line, as a re-queue finds it in the stored prompt: written fresh each queue. */
const STORY_TWO_PEOPLE_LINE_RE =
  /^TWO PEOPLE in this photo: she\b[^\n]*\bare both fully in frame, together\.[ \t]*(?:\n|$)/gm;

export function stripStoryTwoPeopleLine(prompt: string): string {
  return prompt.replace(STORY_TWO_PEOPLE_LINE_RE, '');
}

const AGE_CLAUSE_RE =
  /\s+in\s+(?:his|her|their)\s+(?:early\s+|mid[- ]|late\s+)?(?:twenties|thirties|forties|fifties|sixties|20s|30s|40s|50s|60s)\b/gi;

const MALE_OWNED_WOMAN_RE = /\b(?:his|whose|a\s+man['’]s)\s+(?:wife|girlfriend|fianc[eé]e)\b/gi;

/** Single shared word list for detecting a woman partner in a Story/recipe scene. */
export const WOMAN_PARTNER_RE =
  /\b(?:girlfriend|wife|fianc[eé]e|female\s+partner|two\s+women|she\s+and\s+another\s+woman|another\s+woman|her\s+woman|the\s+woman\s+(?:above|under|below|behind|beside|riding|on\s+top\s+of|between)\s+her|lesbian)\b/i;

export function sceneNamesWomanPartner(text: string | null | undefined): boolean {
  const sample = (text ?? '').replace(MALE_OWNED_WOMAN_RE, ' ');
  return WOMAN_PARTNER_RE.test(sample);
}

/**
 * Determine the partner's noun from related Cast records first (matched by name in the scene),
 * then from the shared `sceneNamesWomanPartner` word list. Returns null when unclear.
 */
export function storyPartnerNounFromCast(
  scene: string | null | undefined,
  cast:
    { relationships?: ReadonlyArray<{ castId: string; kind?: string }> | null } | null | undefined,
  lookup: (
    castId: string
  ) =>
    | { name?: string; descriptor?: string; hints?: string; traits?: { sex?: string } | null }
    | null
    | undefined
): DayPartnerNoun | null {
  const sample = scene?.trim() ?? '';
  if (!sample) return null;
  for (const rel of cast?.relationships ?? []) {
    const member = lookup(rel.castId);
    const name = member?.name?.trim();
    if (!name) continue;
    const escaped = name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    if (new RegExp(`\\b${escaped}\\b`, 'i').test(sample)) {
      const noun = dayPartnerNoun(member ?? {});
      if (noun === 'woman' || noun === 'man') return noun;
    }
  }
  if (sceneNamesWomanPartner(sample)) return 'woman';
  return null;
}

/**
 * Shared seeded partner look for adult Story duo recipes (reuses pickCompanionLook so one story
 * keeps the same man across beats). Age words are stripped so they never fight the age safeguard,
 * and no look is returned when the partner is a woman.
 */
export function storyPartnerLook(
  scene: string | null | undefined,
  seedKey: string,
  partnerNoun?: DayPartnerNoun | null
): string {
  if (partnerNoun === 'woman' || sceneNamesWomanPartner(scene)) {
    return '';
  }
  const raw = pickCompanionLook('man', true, seededRandom(seedKey));
  return raw
    .replace(AGE_CLAUSE_RE, '')
    .replace(/\s{2,}/g, ' ')
    .trim();
}

/**
 * A Story beat that names no place ("kneels beside a dented mailbox she just knocked over") was
 * drawn on the dress plate's blank white studio wall. Story keeps where the story is in its facts
 * ("Where: Outside, near a toppled mailbox being rebuilt by kids in yellow vests, with a bush
 * where the map landed."); this leads such a beat's scene with that place, people taken out.
 *
 * Live A/B 2026-12-17 (Qwen-Image 2.1 Turbo, two such beats × 3 seeds): as sent 6/6 white;
 * "Background: the scene's real surroundings, never a plain studio wall" 3/6 (a grey wall); the
 * place in that line 3/6; the place leading the scene 6/6 real outdoor backgrounds. Without the
 * custom pose map it stayed white, so the map was not the cause.
 */

/** Words that are a place when something is in, at, by … them. */
const PLACE_NOUNS =
  '(?:alley(?:way)?|street|road|lane|sidewalk|pavement|room|kitchen|bedroom|bathroom|living room|hall(?:way)?|corridor|stair(?:s|case|well)?|lobby|elevator|bar|pub|caf[eé]|diner|restaurant|shop|store|market|mall|park|garden|yard|porch|balcony|rooftop|roof|beach|shore|forest|woods|field|meadow|lake|river|bridge|plaza|square|courtyard|station|platform|train|bus|car|office|studio|stage|club|gym|pool|school|classroom|library|church|hospital|hotel|apartment|flat|house|home|cabin|workshop|warehouse|garage|basement|attic|tunnel|bush(?:es)?|hedge|alcove|doorway|window|wall|desert|mountain|hill|cliff|city|town|village|harbou?r|dock|pier|boat|ship)';

/** "in the kitchen", "against a stone wall", "beside a leafy bush", "outside the diner". */
const PLACE_RE = new RegExp(
  `\\b(?:in|at|on|inside|outside|through|across|along|by|near|behind|into|onto|under|beside|against|down|up|over|around|within|toward|towards)\\s+(?:(?:a|an|the|her|his|their|this|that|its)\\s+)?(?:[a-z’'-]+\\s+){0,3}${PLACE_NOUNS}\\b`,
  'i'
);

/** Indoors / outdoors said outright: "outside", "outdoors", "indoors". */
const BARE_PLACE_RE = /\b(?:outside|outdoors|indoors|open air)\b/i;

/** Plural or single people words: a fact's people stay out of the place. */
const PEOPLE_RE =
  /\b(?:kids?|child(?:ren)?|boys?|girls?|m[ae]n|wom[ae]n|people|persons?|crowd|crew|friends?|strangers?|guards?|someone|everyone|him|her|them|they|she|he)\b/i;

/** True when the scene already says where it is. */
export function sceneNamesPlace(scene: string): boolean {
  return PLACE_RE.test(scene) || BARE_PLACE_RE.test(scene);
}

/** The place in a story-facts text ("Where: …"), with the clauses that name people taken out. */
export function storyFactsPlace(factsText: string | null | undefined): string {
  const where =
    String(factsText ?? '')
      .match(/^\s*Where:\s*(.+)$/im)?.[1]
      ?.trim() ?? '';
  if (!where) return '';
  const kept = where
    .replace(/[.\s]+$/, '')
    .split(/,\s*/)
    .map(part => part.trim())
    .filter(part => part && !PEOPLE_RE.test(part));
  const place = kept.join(', ');
  return place ? place.charAt(0).toLowerCase() + place.slice(1) : '';
}

const SCENE_LEAD_RE = /\bReplace the scene with\s+/i;

/**
 * The prompt with the story's place leading the scene, when the scene names none. Left alone when
 * it names a place or the facts have none.
 */
export function withStoryPlaceLead(prompt: string, factsText: string | null | undefined): string {
  const trimmed = prompt.trim();
  // A re-queue starts from the stored prompt, which already leads with the place.
  if (!trimmed || /\bthe place:/i.test(trimmed)) return trimmed;
  const lead = trimmed.match(SCENE_LEAD_RE);
  const scene = lead ? trimmed.slice(lead.index! + lead[0].length) : trimmed;
  if (sceneNamesPlace(scene)) return trimmed;
  const place = storyFactsPlace(factsText);
  if (!place) return trimmed;
  if (lead) {
    const at = lead.index! + lead[0].length;
    return `${trimmed.slice(0, at)}the place: ${place} — ${trimmed.slice(at)}`;
  }
  return `The place: ${place}.\n${trimmed}`;
}

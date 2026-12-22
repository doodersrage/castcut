/**
 * A scene that names a group of people ("two boys in red caps", "a crowd of tourists",
 * "the boys’ laughter"). The pose map draws at most the lead and one or two others, and the pose
 * lock then said "exactly one/two people — no extra person", which the scene contradicts. Live
 * 2026-12-17 (Story, Qwen-Image 2.1 Turbo): four stills naming a group of children drew them anyway,
 * as near-identical copies of one child, while the lock asked for one or two people.
 */

/** Plural people words. */
const GROUP_NOUNS =
  '(?:kids|children|men|women|people|boys|girls|friends|teens|teenagers|strangers|guards|customers|tourists|onlookers|neighbou?rs|workers|villagers|soldiers|dancers|musicians|students|players|fans|guests|passengers)';

/** "two boys", "a group of children", "the other girls", "some tourists". */
const GROUP_RE = new RegExp(
  `\\b(?:two|three|four|five|six|seven|eight|nine|ten|several|a few|a handful of|a (?:group|crowd|gang|bunch|pack|line|circle|ring) of|groups of|crowds of|some|many|other|the|her|his|their)\\s+(?:[a-z’'-]+\\s+){0,2}${GROUP_NOUNS}(?![a-z])`,
  'i'
);

/** "a crowd", "the crowd gathers": a group without its noun. */
const CROWD_RE = /\b(?:a|the)\s+(?:[a-z’'-]+\s+)?crowd\b(?!\s+of\b)/i;

/**
 * A group that isn't there: "no other people around", "without her friends", "the crowd gone",
 * "a photo of three children", "remembers her friends", "waiting for her friends", "texts her
 * friends". Up to the next comma or stop. "A photo with her friends" is a group.
 */
const ABSENT_GROUP_RE = new RegExp(
  '\\b(?:no|without|(?:photos?|photographs?|pictures?|paintings?|drawings?|portraits?|posters?|videos?|memor(?:y|ies)|dreams?) (?:of|showing)|remember(?:s|ing)?|imagin(?:es|ing)|dream(?:s|ing) (?:of|about)|think(?:s|ing) (?:of|about)|miss(?:es|ing)|wait(?:s|ing) (?:for|on)|look(?:s|ing) for|search(?:es|ing) for|text(?:s|ing)|call(?:s|ing)|messag(?:es|ing)|writ(?:es|ing) to)\\b[^.,;!?]*' +
    `|\\b(?:the|a|her|his|their)\\s+(?:[a-z’'-]+\\s+)?(?:crowd|${GROUP_NOUNS})\\s+(?:(?:is|are|has|have|had|all|long|already|now)\\s+){0,3}(?:gone|left|dispersed|departed|thinned)\\b`,
  'gi'
);

/** True when the scene names a group of people beyond the posed figures. */
export function sceneNamesGroup(text: string | null | undefined): boolean {
  const scene = String(text ?? '').replace(ABSENT_GROUP_RE, ' ');
  if (!scene.trim()) return false;
  return GROUP_RE.test(scene) || CROWD_RE.test(scene);
}

/**
 * Lock line when the scene names a group: the headcount lock stays as it is, and no two people
 * are copies of one person. Live A/B 2026-12-17 (Qwen-Image 2.1 Turbo, 4 group beats x 3 seeds):
 * the lock alone drew the named children as near-identical copies; letting "the rest of the
 * group stand behind" varied them but drew 4–6; this line alone kept about three, varied.
 */
export const POSE_GUIDE_BACKGROUND_GROUP_LINE =
  'Every person in the picture has a different face, hair and build; never copies of one person.';

/**
 * Which stretch a beat writes. Every place that draws or words a stretch had its own: the guide
 * both arms overhead, the Suggestive line one arm overhead, the Vacation lines both. A beat with
 * one arm across the chest went out saying two of them (2026-11-29). Pure.
 */

const ACROSS_RE =
  /\b(?:an|one|her|his|their|the|each|right|left)\s+arm\b[^.;]*\bacross\s+(?:the|her|his|their)\s+(?:chest|body)\b|\bcross[- ]body\s+(?:arm\s+|shoulder\s+)?stretch/i;
const ONE_ARM_UP_RE =
  /\b(?:one|right|left)\s+arm\s+(?:(?:raised|stretched|held|reaching|lifted|up)\s+)?(?:high\s+)?(?:overhead|above\s+(?:the|her|his|their)\s+head)\b/i;
const BOTH_ARMS_UP_RE = /\b(?:both\s+arms|arms)\s+(?:\w+\s+){0,2}overhead\b/i;

/** `across` the chest, `one-arm` or `both-arms` overhead; null when the beat says none, or two. */
export function stretchKind(
  beat: string | null | undefined
): 'across' | 'one-arm' | 'both-arms' | null {
  const text = beat ?? '';
  const found = [
    ACROSS_RE.test(text) && ('across' as const),
    ONE_ARM_UP_RE.test(text) && ('one-arm' as const),
    BOTH_ARMS_UP_RE.test(text) && ('both-arms' as const),
  ].filter(kind => kind !== false);
  return found.length === 1 ? found[0]! : null;
}

/**
 * The arms of a cross-chest stretch, in every prompt line that says them. Same graphs and seeds
 * (2026-11-29, six seeds; Fibo, Turbo and Rapid in two moods, read by eye): "the other forearm
 * hooked over it" came out as folded arms on about half of Turbo's stills and most of Rapid's
 * Everyday ones. With this wording nearly all of Turbo's and about four of six of Rapid's are right.
 */
export const CROSS_STRETCH_ARMS =
  'one arm stretched straight out across the chest, the other hand pulling it in at the elbow';

/**
 * The same for Fibo, which put {@link CROSS_STRETCH_ARMS} out to the side. This wording was right
 * on nearly all its stills, with fewer third arms than the old one; on Turbo it folds the arms.
 */
export const CROSS_STRETCH_ARMS_FIBO =
  'one arm held straight across the chest, the other hand holding it just above the elbow';

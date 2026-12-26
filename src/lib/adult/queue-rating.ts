/**
 * The rating a still is queued with (sqlite/job-rating.ts keeps it): its scene's, as the caller
 * gives it, or Explicit for the Adult generator, whose prompts have no other one. Undefined: none.
 */
import { ADULT_GENERATOR_TOOL } from './adult-check-needed';

export function queueRatingOf(input: {
  rating?: string;
  /** The page's tool, or a scheduled batch's target. */
  tool?: string;
}): string | undefined {
  const given = input.rating?.trim();
  return given || (input.tool?.trim() === ADULT_GENERATOR_TOOL ? 'explicit' : undefined);
}

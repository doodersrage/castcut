/**
 * Story's one main action (owner's item 4, "one main action per screen", 2026-12-11): the one
 * button drawn solid.
 * - While the story grows (open, mid-plot, the finale's four endings): the roll (Roll four
 *   scenes / Roll four endings) — or, on an empty story with today's short ready, its offer
 *   ("Start from today's short"), which stands in for the roll there.
 * - Once the ending is picked (phase `complete`: a beat of kind `ending`) the story is cutting:
 *   Open Cut →.
 * - Right after the first cut, its card's own button (Save film to Cast, or Watch on Cast).
 * - No Cast lead: Open Film.
 * - While a scene, a still or a clip is being written or rendered, or the film is being cut:
 *   none. Story has no button that opens a render's progress.
 * Animate all ready stills is never the pick. Pure.
 * (Here, not in lib/story: lib/story is shared with an open PR; lib/play is Play too.)
 */
import type { RoleplayStoryBeat, RoleplayStoryPhase } from '../story/roleplay';

export type StoryMainAction =
  'open-film' | 'start-from-short' | 'roll-scenes' | 'open-cut' | 'first-cut';

export type StoryMainActionInput = {
  hasCast: boolean;
  phase: RoleplayStoryPhase;
  /** Writing, rendering or cutting (see {@link storyRenderBusy} for the scenes' part). */
  busy: boolean;
  /** The empty story's "Start from today's short" offer is shown (and the roll with it hidden). */
  dayOpening?: boolean;
  /** The first-cut card is shown. */
  firstCut?: boolean;
};

export function storyMainAction(input: StoryMainActionInput): StoryMainAction | null {
  if (!input.hasCast) return 'open-film';
  if (input.busy) return null;
  if (input.firstCut) return 'first-cut';
  if (input.phase === 'complete') return 'open-cut';
  if (input.dayOpening && input.phase === 'open') return 'start-from-short';
  return 'roll-scenes';
}

const live = (status: string | undefined) =>
  status === 'writing' || status === 'queued' || status === 'running';

/** A scene's still or clip is being written or rendered. */
export function storyRenderBusy(
  story: readonly Pick<RoleplayStoryBeat, 'stillStatus' | 'clipStatus'>[] | undefined
): boolean {
  return (story ?? []).some(beat => live(beat.stillStatus) || live(beat.clipStatus));
}

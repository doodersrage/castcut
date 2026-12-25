/**
 * A Story scene's stills and clips as things a person keeps: whether another one fits (eight of
 * each), which one goes with "Remove this still" / "Remove this clip", and putting it back.
 * Pure: each step works on the scene as it is then, and finds a take by its job, never by place.
 */
import {
  MAX_ROLEPLAY_CLIP_TAKES,
  MAX_ROLEPLAY_STILL_TAKES,
  type RoleplayClipTake,
  type RoleplayStillTake,
  type RoleplayStoryBeat,
} from './roleplay';
import {
  pinRoleplayStillTakePatch,
  roleplayClipHasInFlightTake,
  roleplayClipTakeIndex,
  roleplayClipTakes,
  roleplayStillHasInFlightTake,
  roleplayStillTakeIndex,
  roleplayStillTakes,
  selectRoleplayClipTakePatch,
  selectRoleplayStillTakePatch,
} from './roleplay-gallery-takes';

export type SceneTakeKind = 'still' | 'clip';
type Take = {
  id: string;
  url: string;
  status?: string;
  stored: RoleplayStillTake | RoleplayClipTake;
};

const LIMIT = { still: MAX_ROLEPLAY_STILL_TAKES, clip: MAX_ROLEPLAY_CLIP_TAKES };

/** Why nothing more is made on a full scene. */
export const SCENE_FULL: Record<SceneTakeKind, string> = {
  still: `This scene has ${LIMIT.still} stills. Remove one first.`,
  clip: `This scene has ${LIMIT.clip} clips. Remove one first.`,
};
const SCENES_ONLY: Record<SceneTakeKind, string> = {
  still: "This is the scene's only still. Play another one first.",
  clip: "This is the scene's only clip. Play another one first.",
};
/** Why nothing is removed while something is being made on the scene. */
export const SCENE_AT_WORK = "Wait until this scene's still or clip is done.";

function takesOf(beat: RoleplayStoryBeat, kind: SceneTakeKind): Take[] {
  return kind === 'still'
    ? roleplayStillTakes(beat).map(stored => ({
        id: stored.promptId?.trim() ?? '',
        url: stored.imageUrl?.trim() ?? '',
        status: stored.stillStatus,
        stored,
      }))
    : roleplayClipTakes(beat).map(stored => ({
        id: stored.clipPromptId?.trim() ?? '',
        url: stored.clipUrl?.trim() ?? '',
        status: stored.clipStatus,
        stored,
      }));
}

/** A new one would push the oldest out. An empty failed place doesn't count: a new one takes it. */
export function sceneFull(beat: RoleplayStoryBeat, kind: SceneTakeKind): boolean {
  const taken = takesOf(beat, kind).filter(
    take => take.id || take.url || take.status === 'writing'
  );
  return taken.length >= LIMIT[kind];
}

/** A still or clip of the scene is being written, queued or made, or its clip made longer. */
export function sceneAtWork(beat: RoleplayStoryBeat): boolean {
  return (
    roleplayStillHasInFlightTake(beat) ||
    roleplayClipHasInFlightTake(beat) ||
    Boolean(beat.extendJobId)
  );
}

const sameTake = (a: Pick<Take, 'id' | 'url'>, b: Pick<Take, 'id' | 'url'>) =>
  a.id || b.id ? a.id === b.id : a.url === b.url;

/** Where the shown one is: by the scene's own job number or address, else by its place. */
function shownAt(beat: RoleplayStoryBeat, kind: SceneTakeKind): number {
  const own = {
    id: (kind === 'still' ? beat.promptId : beat.clipPromptId)?.trim() ?? '',
    url: (kind === 'still' ? beat.imageUrl : beat.clipUrl)?.trim() ?? '',
  };
  const at = own.id || own.url ? takesOf(beat, kind).findIndex(take => sameTake(take, own)) : -1;
  if (at >= 0) return at;
  return kind === 'still' ? roleplayStillTakeIndex(beat) : roleplayClipTakeIndex(beat);
}

const finished = (take: Take | undefined) => Boolean(take?.url && take.status === 'completed');

/** The scene with these takes, the one at `index` shown. */
function withTakes(
  beat: RoleplayStoryBeat,
  kind: SceneTakeKind,
  takes: Take[],
  index: number,
  picked: boolean
): Partial<RoleplayStoryBeat> {
  // The scene's own fields name the shown one: left as they are, they would add it again.
  if (kind === 'clip') {
    const clipTakes = takes.map(take => take.stored as RoleplayClipTake);
    const bare = { ...beat, clipTakes, clipPromptId: undefined, clipUrl: undefined };
    return selectRoleplayClipTakePatch({ ...bare, clipStatus: undefined }, index);
  }
  const stillTakes = takes.map(take => take.stored as RoleplayStillTake);
  const bare = { ...beat, stillTakes, promptId: undefined, imageUrl: undefined };
  const show = picked ? pinRoleplayStillTakePatch : selectRoleplayStillTakePatch;
  return show({ ...bare, stillStatus: undefined }, index);
}

/** What was removed, for its Undo. */
export type RemovedTake = {
  kind: SceneTakeKind;
  take: Take;
  index: number;
  clipRenderPromptId?: string;
};

export type SceneTakeRemoval =
  | { refused: string }
  | { refused?: undefined; patch: Partial<RoleplayStoryBeat>; removed: RemovedTake };

/**
 * Take the still or clip `seen` shows off the scene as it is `now`. Null: it is already gone.
 * Shown next is the finished one that moves into its place, else the one before it.
 */
export function removeSceneTake(
  now: RoleplayStoryBeat,
  kind: SceneTakeKind,
  seen: RoleplayStoryBeat = now
): SceneTakeRemoval | null {
  const target = takesOf(seen, kind)[shownAt(seen, kind)];
  const takes = takesOf(now, kind);
  const shown = shownAt(now, kind);
  const index = takes.findIndex(take => target && sameTake(take, target));
  const take = takes[index];
  if (!take) return null;
  const left = takes.filter(entry => entry !== take);
  if (left.length === 0 || (finished(take) && !left.some(finished))) {
    return { refused: SCENES_ONLY[kind] };
  }
  const removed: RemovedTake = { kind, take, index };
  if (index !== shown) {
    const next = left.indexOf(takes[shown]!);
    return { patch: withTakes(now, kind, left, next, false), removed };
  }
  // Its place, the one before it, then further out on both sides.
  const far = (at: number) => (at >= index ? 2 * (at - index) : 2 * (index - at) - 1);
  const near = left.map((_, at) => at).sort((a, b) => far(a) - far(b));
  const next = near.find(at => finished(left[at])) ?? near[0]!;
  const patch = withTakes(now, kind, left, next, true);
  if (kind === 'still') return { patch, removed };
  // It names the render behind the clip that goes: Make it 30 s would go on from that one.
  return {
    patch: { ...patch, clipRenderPromptId: undefined },
    removed: { ...removed, clipRenderPromptId: now.clipRenderPromptId },
  };
}

/**
 * Put a removed one back on the scene as it is `now`, in its old place, and show it. Null: it is
 * there already; 'full': it has no room. A clip being made meanwhile stays the shown one.
 */
export function putSceneTakeBack(
  now: RoleplayStoryBeat,
  { kind, take, index, clipRenderPromptId }: RemovedTake
): Partial<RoleplayStoryBeat> | 'full' | null {
  const takes = takesOf(now, kind);
  if ((take.id || take.url) && takes.some(entry => sameTake(entry, take))) return null;
  if (sceneFull(now, kind)) return 'full';
  const shown = takes[shownAt(now, kind)];
  const next = [...takes.slice(0, index), take, ...takes.slice(index)];
  if (kind === 'still') return withTakes(now, kind, next, next.indexOf(take), true);
  if (shown && roleplayClipHasInFlightTake(now)) {
    return withTakes(now, kind, next, next.indexOf(shown), false);
  }
  return { ...withTakes(now, kind, next, next.indexOf(take), true), clipRenderPromptId };
}

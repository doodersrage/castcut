/**
 * Editing a scene's text after it is in the reel: the rules shared by the beat card (when the
 * editor is offered) and the hook that saves the text and writes the still again.
 */
import {
  beginRoleplayStillRetryPatch,
  roleplayStillHasInFlightTake,
  roleplayStillTakeIndex,
  roleplayStillTakes,
  type RoleplayScene,
  type RoleplayStillTake,
  type RoleplayStoryBeat,
} from '@/lib/story/roleplay';
import { writingRoleplayStillIndex } from '@/lib/story/roleplay-gallery-takes';

/** One key per scene in the reel (ids repeat when the same card is played twice). */
export function storyBeatKey(beat: Pick<RoleplayStoryBeat, 'id' | 'at'>): string {
  return `${beat.id}:${beat.at}`;
}

/**
 * The scene's text cannot change right now: its still is being written, queued or rendered (the
 * job was sent with the text as it was), or its clip's motion is being written from that text.
 */
export function storyBeatTextLocked(beat: RoleplayStoryBeat): boolean {
  return (
    beat.stillStatus === 'writing' ||
    beat.stillStatus === 'queued' ||
    beat.stillStatus === 'running' ||
    roleplayStillHasInFlightTake(beat) ||
    beat.clipStatus === 'writing'
  );
}

/** The player changed this scene's text and its still has not been written again yet. */
export function storyBeatAwaitsRewrite(beat: RoleplayStoryBeat): boolean {
  return beat.textEdited === true && !beat.prompt?.trim();
}

/** The scene as the writer is asked about it — the card it would have been. */
export function storyBeatScene(beat: RoleplayStoryBeat): RoleplayScene {
  return {
    id: beat.id,
    title: beat.title,
    blurb: beat.blurb,
    ...(beat.kind ? { kind: beat.kind } : {}),
    ...(beat.pose ? { pose: beat.pose } : {}),
  };
}

/**
 * The story up to (not including) a scene. A scene written again is told what led to it, as it
 * was when first picked — not the scenes that came after, and not its own earlier still.
 */
export function storyBeforeBeat(
  story: RoleplayStoryBeat[] | undefined,
  beat: Pick<RoleplayStoryBeat, 'id' | 'at'>
): RoleplayStoryBeat[] {
  const all = story ?? [];
  const index = all.findIndex(entry => entry.id === beat.id && entry.at === beat.at);
  return index < 0 ? all : all.slice(0, index);
}

/**
 * Start writing a scene's still again: the same patch a Retry starts with, so the earlier stills
 * stay in the reel as takes and the new one becomes the shown take.
 */
export function storyBeatRewriteStartPatch(beat: RoleplayStoryBeat): Partial<RoleplayStoryBeat> {
  return beginRoleplayStillRetryPatch(beat);
}

/** The same still in two versions of a scene: its job, or its picture if it has none. */
const sameStill = (a: RoleplayStillTake | undefined, b: RoleplayStillTake | undefined): boolean => {
  const key = (take?: RoleplayStillTake) => take?.promptId?.trim() || take?.imageUrl?.trim();
  return Boolean(key(a)) && key(a) === key(b);
};

/**
 * Writing the scene again failed before a job was sent: only its own empty place goes. What came
 * onto the scene meanwhile stays, and so does a still picked meanwhile. `before` is the scene when
 * the writing began, `now` as it is.
 */
export function storyBeatRewriteRevertPatch(
  before: RoleplayStoryBeat,
  now: RoleplayStoryBeat
): Partial<RoleplayStoryBeat> {
  const writing = writingRoleplayStillIndex(now);
  const live = roleplayStillTakes(now);
  const kept = live.filter((_, index) => index !== writing);
  const earlier = roleplayStillTakes(before);
  // The writing's own place took one from a full scene, and an empty failed one: they are back.
  const stillTakes = [
    ...earlier.map(take => kept.find(entry => sameStill(entry, take)) ?? take),
    ...kept.filter(take => !earlier.some(entry => sameStill(entry, take))),
  ];
  const shownNow = live[roleplayStillTakeIndex(now)];
  const untouched = writing >= 0 && writing === roleplayStillTakeIndex(now);
  const shown = untouched ? earlier[roleplayStillTakeIndex(before)] : shownNow;
  const at = stillTakes.findIndex(take => take === shown || sameStill(take, shown));
  return {
    stillTakes: stillTakes.length ? stillTakes : before.stillTakes,
    stillTakeIndex: at < 0 ? before.stillTakeIndex : at,
    promptId: stillTakes[at]?.promptId,
    imageUrl: stillTakes[at]?.imageUrl,
    stillStatus: stillTakes[at]?.stillStatus,
    ...(untouched
      ? {
          stillTakePinned: before.stillTakePinned,
          stillTakeAutoPicked: before.stillTakeAutoPicked,
        }
      : {}),
  };
}

/** Scenes this tab is writing a still for: it finishes that, also once Story was left. */
const writtenHere = new Set<string>();

export function noteStillWrittenHere(beat: Pick<RoleplayStoryBeat, 'id' | 'at'>): void {
  writtenHere.add(storyBeatKey(beat));
}

/** The still was sent, or its writing failed, and the scene says so if its story is open. */
export function stillWriteEnded(beat: Pick<RoleplayStoryBeat, 'id' | 'at'>): void {
  writtenHere.delete(storyBeatKey(beat));
}

/** Test hook: what a reload does. */
export function forgetStillsWrittenHereForTest(): void {
  writtenHere.clear();
}

/** Scenes this tab is currently writing a clip prompt for (#754). */
const clipsWrittenHere = new Set<string>();
const CLIP_WRITE_LOCK_PREFIX = 'castcut-clip-write:';

export function noteClipWrittenHere(beat: Pick<RoleplayStoryBeat, 'id' | 'at'>): void {
  clipsWrittenHere.add(storyBeatKey(beat));
}

export function clipWriteEnded(beat: Pick<RoleplayStoryBeat, 'id' | 'at'>): void {
  clipsWrittenHere.delete(storyBeatKey(beat));
}

export function forgetClipsWrittenHereForTest(): void {
  clipsWrittenHere.clear();
}

/** True when a clip is stuck at "writing" with no queued job and this tab isn’t writing it (#754). */
export function canRetryStuckClipWrite(beat: RoleplayStoryBeat): boolean {
  return (
    beat.clipStatus === 'writing' &&
    !beat.clipPromptId?.trim() &&
    !clipsWrittenHere.has(storyBeatKey(beat))
  );
}

/** Check whether another tab holds the Web Lock for writing this scene’s clip (#754). */
export async function isAnotherTabWritingClip(key: string): Promise<'locked' | 'free' | 'unknown'> {
  if (typeof navigator === 'undefined' || !navigator.locks?.query) return 'unknown';
  try {
    const state = await navigator.locks.query();
    const lockName = `${CLIP_WRITE_LOCK_PREFIX}${key}`;
    return state.held?.some(lock => lock.name === lockName) ? 'locked' : 'free';
  } catch {
    return 'unknown';
  }
}

/**
 * Hold a Web Lock while writing a scene’s clip when supported, so other tabs can see it (#754).
 * Shared, so it only tells: a send never waits for another that hasn’t answered. No lock to be
 * had: the clip is made without one.
 */
export async function withClipWriteLock<T>(key: string, work: () => Promise<T>): Promise<T> {
  if (typeof navigator === 'undefined' || !navigator.locks?.request) return work();
  let started = false;
  try {
    return await navigator.locks.request(
      `${CLIP_WRITE_LOCK_PREFIX}${key}`,
      { mode: 'shared' },
      () => {
        started = true;
        return work();
      }
    );
  } catch (error) {
    if (started) throw error;
    return work();
  }
}

/**
 * Scenes whose still was still being written when the page closed. Nothing finishes that write
 * once the page is gone, so the card span "Writing still…" for good, with Edit and Retry locked.
 * Each one is marked failed and set to be written again (Retry writes it from the scene's text).
 * Only scenes from before `before` — a write this page started is left alone. Null when none.
 * Where another still is shown, the unfinished one's empty place goes: it would lock the scene.
 * Not one with a job, nor one this tab is still writing.
 */
export function releaseInterruptedStoryWrites(
  story: readonly RoleplayStoryBeat[],
  before: number
): RoleplayStoryBeat[] | null {
  let changed = false;
  const next = story.map(beat => {
    if (!(beat.at < before)) return beat;
    const shown = roleplayStillTakeIndex(beat);
    const writing = writingRoleplayStillIndex(beat);
    if (writing >= 0 && writing !== shown) {
      if (writtenHere.has(storyBeatKey(beat))) return beat;
      changed = true;
      return {
        ...beat,
        stillTakes: roleplayStillTakes(beat).filter((_, index) => index !== writing),
        stillTakeIndex: writing < shown ? shown - 1 : shown,
      };
    }
    if (beat.stillStatus !== 'writing' || beat.prompt?.trim()) return beat;
    if (writtenHere.has(storyBeatKey(beat))) return beat;
    changed = true;
    return {
      ...beat,
      stillStatus: 'error' as const,
      textEdited: true,
      stillWriteInterrupted: true,
    };
  });
  return changed ? next : null;
}

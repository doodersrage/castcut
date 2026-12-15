/**
 * Story stills a shot was taken from but couldn't carry as takes (Story brief item 1, the owner's
 * option 1, 2026-12-12): a picture with no Gallery entry stays a Story still, shown only to its
 * owner beside its own shot, until the owner picks **Check and keep**. That makes a new Gallery
 * entry held for the adult check (never a restore of the old one, never marked passed), and the
 * still becomes a take — the kept take, if the shot has none — only once the check passes.
 *
 * A Story still is never a take: no film, cut, export or run reads this list.
 *
 * Pure (no storage, no fetch): the page's lookup and writes are in story-still-keep.ts.
 */

import {
  adultParentLookup,
  effectiveAdultCheck,
  type AdultMarked,
  type GalleryAdultCheck,
} from '../gallery/adult-check';
import {
  storyStillSource,
  type StoryStillSource,
  type StoryStillStatus,
} from '../gallery/story-still-source';

export { storyStillSource, type StoryStillSource, type StoryStillStatus };

/** One Story still a shot came from, not carried as a take. */
export type StoryStill = {
  /** The still's address as Story stores it: a kept copy, or a ComfyUI file. */
  url: string;
  /** The Story take's own prompt id (its old Gallery entry's, if it had one). */
  promptId?: string;
  /**
   * Check and keep was asked: the prompt id of the Gallery entry made for it (or found for it),
   * waiting for the adult check. It becomes a take only when that passes.
   */
  checkingId?: string;
  /** When Check and keep was asked (for the entry that never turns up — {@link STORY_STILL_LOST_AFTER_MS}). */
  askedAt?: number;
  /** Its last Check and keep lost its Gallery entry: said on the still, and it can be asked again. */
  lost?: true;
  /** Its check withheld it, or its picture couldn't be read: said on the card, never offered again. */
  outcome?: 'withheld' | 'missing';
};

/**
 * A still waiting on an entry that isn't in this page's Gallery after this long (deleted while it
 * waited, or out of the page's list) stops waiting and says so, so it can be kept again. Long
 * enough for a device's Gallery to catch up with another's.
 */
export const STORY_STILL_LOST_AFTER_MS = 60 * 60 * 1000;

/** Prompt ids of the entries Check and keep makes. */
export const STORY_STILL_PROMPT_PREFIX = 'story-still-';

/** A shot keeps at most this many Story stills (a Story scene has a shown still and a few others). */
export const STORY_STILLS_PER_SCENE = 6;

export const STORY_STILL_REMOVED = 'Removed from your Gallery';
export const STORY_STILL_NOT_IN_GALLERY = 'Not in your Gallery';
export const STORY_STILL_NOT_IN_GALLERY_WHY =
  "This picture's file is in ComfyUI, but it has no Gallery entry. It may have been removed, or never added.";
export const STORY_STILL_KEEP_QUESTION: Record<'removed' | 'not-in-gallery' | 'other', string> = {
  removed: 'This was removed from your Gallery. Keep it for this shot? It will be checked first.',
  'not-in-gallery': "This isn't in your Gallery. Keep it for this shot? It will be checked first.",
  other: 'Keep this Story still for this shot? It will be checked first.',
};

function text(value: unknown, max: number): string {
  return typeof value === 'string' ? value.trim().slice(0, max) : '';
}

/** Story's stored address, when it can be kept (never an inline data: or blob: URL). */
export function storyStillUrl(value: unknown): string {
  const url = text(value, 2048);
  return url && !url.startsWith('data:') && !url.startsWith('blob:') ? url : '';
}

/** The stored list, cleaned: each a usable address, once each, at most a few. Undefined when none. */
export function normalizeStoryStills(value: unknown): StoryStill[] | undefined {
  if (!Array.isArray(value)) return undefined;
  const seen = new Set<string>();
  const out: StoryStill[] = [];
  for (const raw of value) {
    if (!raw || typeof raw !== 'object') continue;
    const still = raw as Partial<StoryStill>;
    const url = storyStillUrl(still.url);
    if (!url || seen.has(url)) continue;
    seen.add(url);
    const promptId = text(still.promptId, 160);
    const checkingId = text(still.checkingId, 160);
    const outcome =
      still.outcome === 'withheld' || still.outcome === 'missing' ? still.outcome : undefined;
    const askedAt =
      typeof still.askedAt === 'number' && Number.isFinite(still.askedAt) && still.askedAt > 0
        ? still.askedAt
        : undefined;
    // A settled one doesn't wait again.
    const waiting = Boolean(checkingId && !outcome);
    out.push({
      url,
      ...(promptId ? { promptId } : {}),
      ...(waiting ? { checkingId } : {}),
      ...(waiting && askedAt ? { askedAt } : {}),
      ...(still.lost === true && !waiting && !outcome ? { lost: true as const } : {}),
      ...(outcome ? { outcome } : {}),
    });
    if (out.length >= STORY_STILLS_PER_SCENE) break;
  }
  return out.length ? out : undefined;
}

/** The badge a still carries: null for one in the Gallery (or not looked up yet). */
export function storyStillBadge(status: StoryStillStatus | undefined): string | null {
  if (status === 'removed') return STORY_STILL_REMOVED;
  if (status === 'not-in-gallery') return STORY_STILL_NOT_IN_GALLERY;
  return null;
}

function counted(removed: number, notIn: number, missing: number): string[] {
  return [
    removed ? `${removed} removed from your Gallery` : '',
    notIn ? `${notIn} not in your Gallery` : '',
    missing ? `${missing} picture${missing === 1 ? '' : 's'} missing` : '',
  ].filter(Boolean);
}

function tally(
  stills: readonly StoryStill[],
  statusOf: (url: string) => StoryStillStatus | undefined
) {
  let removed = 0;
  let notIn = 0;
  let missing = 0;
  for (const still of stills) {
    if (still.outcome) continue;
    const status = statusOf(still.url);
    if (status === 'removed') removed += 1;
    else if (status === 'not-in-gallery') notIn += 1;
    else if (status === 'missing') missing += 1;
  }
  return { removed, notIn, missing };
}

/** A shot's fold line: "2 removed from your Gallery · 1 not in your Gallery". Empty: nothing to show. */
export function storyStillsFoldLine(
  stills: readonly StoryStill[],
  statusOf: (url: string) => StoryStillStatus | undefined
): string {
  const { removed, notIn, missing } = tally(stills, statusOf);
  return counted(removed, notIn, missing).join(' · ');
}

/** The line above the shots: how many Story stills here are removed, or not in the Gallery. */
export function storyStillsCountLine(
  scenes: ReadonlyArray<{ storyStills?: readonly StoryStill[] }>,
  statusOf: (url: string) => StoryStillStatus | undefined
): string {
  let removed = 0;
  let notIn = 0;
  for (const scene of scenes) {
    const counts = tally(scene.storyStills ?? [], statusOf);
    removed += counts.removed;
    notIn += counts.notIn;
  }
  const parts = [
    removed
      ? `${removed} Story still${removed === 1 ? ' here was' : 's here were'} removed from your Gallery`
      : '',
    notIn
      ? removed
        ? `${notIn} ${notIn === 1 ? "isn't" : "aren't"} in it`
        : `${notIn} Story still${notIn === 1 ? " here isn't" : "s here aren't"} in your Gallery`
      : '',
  ].filter(Boolean);
  if (!parts.length) return '';
  return `${parts.join('; ')}.`;
}

/** A shot with no take of its own shows its Story stills open; otherwise they're folded. */
export function storyStillsOpenAtFirst(scene: { takes: readonly unknown[] }): boolean {
  return scene.takes.length === 0;
}

/**
 * The mark the new Gallery entry starts with: held for the full adult check (the Gallery's own
 * re-check reads it — `sweep`), whatever its rating. Never a restored entry's mark, never passed.
 */
export function storyStillKeepMark(now: number): GalleryAdultCheck {
  return {
    state: 'pending',
    sweep: true,
    imported: true,
    reason: 'a Story still kept for a shot',
    at: now,
  };
}

/** What the gallery says of the entry a still waits on: enough to settle it (and its sources). */
export type StoryStillGalleryEntry = AdultMarked & {
  promptId?: string;
  status?: string;
  imageUrl?: string | null;
};

type SceneWithStills = {
  takes: Array<{ id: string; promptId?: string; imageUrl: string; at: number }>;
  keptTakeId?: string;
  keptBy?: { takeId: string; by: 'hand' | string };
  storyStills?: StoryStill[];
};

/**
 * Where one waiting still's check stands, by its entry's mark — fail closed: an entry Check and
 * keep made passes only on a `passed` mark (never no mark); an entry that was there already
 * passes as Take this to Script reads one (storyPictureGate): no hold of its own or up the chain
 * it was made from. "Couldn't be checked" (withheld for want of a check) still waits.
 */
export function storyStillCheckState(
  checkingId: string,
  entry: StoryStillGalleryEntry | undefined,
  gallery: ReadonlyArray<StoryStillGalleryEntry>
): 'waiting' | 'couldnt-check' | 'passed' | 'withheld' | 'missing' {
  if (!entry) return 'waiting';
  if (entry.status === 'error') return 'missing';
  if (entry.status !== 'completed') return 'waiting';
  const mark = effectiveAdultCheck(entry, adultParentLookup(gallery));
  if (mark?.state === 'withheld') return mark.cause === 'unchecked' ? 'couldnt-check' : 'withheld';
  if (mark?.state === 'pending' || mark?.state === 'unchecked') return 'waiting';
  if (checkingId.startsWith(STORY_STILL_PROMPT_PREFIX)) {
    return entry.adultCheck?.state === 'passed' ? 'passed' : 'waiting';
  }
  return 'passed';
}

/**
 * Story stills waiting on their check, settled from the gallery. A pass adds the take, and makes
 * it the kept take when the shot has none (one already kept stays kept). A withhold, or a failed
 * or unreadable entry, is said on the still and never offered again. One still waiting stays — and
 * one whose entry hasn't turned up after {@link STORY_STILL_LOST_AFTER_MS} stops waiting and says
 * so, to be asked again. The same object when nothing settled.
 */
export function settleStoryStills<T extends SceneWithStills>(
  scene: T,
  gallery: ReadonlyArray<StoryStillGalleryEntry>,
  now: number
): T {
  const stills = scene.storyStills;
  if (!stills?.some(still => still.checkingId)) return scene;
  let takes = scene.takes;
  let keptTakeId = scene.keptTakeId;
  let changed = false;
  const next: StoryStill[] = [];
  for (const still of stills) {
    const id = still.checkingId;
    if (!id) {
      next.push(still);
      continue;
    }
    const entry = gallery.find(item => item.promptId?.trim() === id);
    const state = storyStillCheckState(id, entry, gallery);
    const { checkingId: _id, askedAt: _asked, ...rest } = still;
    if (state === 'waiting' || state === 'couldnt-check') {
      if (!entry && still.askedAt && now - still.askedAt > STORY_STILL_LOST_AFTER_MS) {
        changed = true;
        next.push({ ...rest, lost: true });
      } else next.push(still);
      continue;
    }
    changed = true;
    if (state === 'missing') {
      next.push({ ...rest, outcome: 'missing' });
      continue;
    }
    if (state === 'withheld') {
      next.push({ ...rest, outcome: 'withheld' });
      continue;
    }
    const imageUrl = storyStillUrl(entry?.imageUrl);
    if (!imageUrl) {
      next.push({ ...rest, outcome: 'missing' });
      continue;
    }
    // Passed: a take of this shot, off the Story stills.
    if (!takes.some(take => take.id === id)) {
      takes = [...takes, { id, promptId: id, imageUrl, at: now }];
    }
    if (!keptTakeId) keptTakeId = id;
  }
  if (!changed) return scene;
  const { storyStills: _stills, keptTakeId: _kept, keptBy: _by, ...rest } = scene;
  const newlyKept = keptTakeId && keptTakeId !== scene.keptTakeId;
  return {
    ...rest,
    takes,
    ...(keptTakeId ? { keptTakeId } : {}),
    ...(newlyKept
      ? { keptBy: { takeId: keptTakeId!, by: 'hand' as const } }
      : scene.keptBy
        ? { keptBy: scene.keptBy }
        : {}),
    ...(next.length ? { storyStills: next } : {}),
    updatedAt: now,
  } as unknown as T;
}

/** The still with Check and keep asked: it now waits on `checkingId`. Same list when not found. */
export function withStoryStillChecking(
  stills: readonly StoryStill[] | undefined,
  url: string,
  checkingId: string,
  now: number
): StoryStill[] | undefined {
  if (!stills?.some(still => still.url === url)) return stills ? [...stills] : stills;
  return stills.map(still => {
    if (still.url !== url || still.outcome || still.checkingId) return still;
    const { lost: _lost, ...rest } = still;
    return { ...rest, checkingId, askedAt: now };
  });
}

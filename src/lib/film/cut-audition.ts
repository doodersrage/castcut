/**
 * Audition takes in place: on a shot, try its other takes one after another while the monitor
 * loops it with a second either side, and keep one — or go back to the take it started on.
 * Nothing is saved while trying: the monitor plays a trial (the shot's media swapped, its trim
 * fitted as "Use it here" fits it). Keeping one is a relink (cut-missing.ts): pinned, one Undo
 * step, Back to the earlier take offered. Pure.
 */

import type { SceneTake } from '../day/scenes';
import { relinkCutShot, type RelinkMedia } from './cut-missing';
import type { CutShotEdits, CutShotPin, KeyedShot } from './cut-plan';
import { fitCutTrim, type CutTrimOutcome } from './cut-pins';

/**
 * A shot's takes to try, the one it plays now first: its Scene's other takes (newest first; ones
 * you rejected and quick preview drafts left out), then the takes it had before "Use it here"
 * or a relink. Each picture or clip once.
 */
export function cutAuditionTakes(input: {
  current: Pick<KeyedShot, 'url' | 'kind' | 'entryId' | 'thumbUrl' | 'title'>;
  /** The shot's Scene's takes, when it comes from a Scene. */
  sceneTakes?: readonly SceneTake[];
  /** The shot's pin, for the takes it had before. */
  pin?: CutShotPin;
}): RelinkMedia[] {
  const { current } = input;
  const title = current.title;
  const takes: RelinkMedia[] = [
    {
      url: current.url,
      kind: current.kind === 'clip' ? 'clip' : 'still',
      ...(current.entryId ? { entryId: current.entryId } : {}),
      ...(current.thumbUrl ? { thumbUrl: current.thumbUrl } : {}),
      ...(title ? { title } : {}),
    },
  ];
  const scene = [...(input.sceneTakes ?? [])]
    .filter(take => take.review !== 'rejected' && take.tier !== 'preview')
    .filter(take => take.clipUrl || take.imageUrl)
    .reverse()
    .map((take): RelinkMedia => ({
      url: (take.clipUrl || take.imageUrl)!,
      kind: take.clipUrl ? 'clip' : 'still',
      ...(take.promptId ? { entryId: take.promptId } : {}),
      ...(take.imageUrl ? { thumbUrl: take.imageUrl } : {}),
      ...(title ? { title } : {}),
    }));
  const before = [
    ...(input.pin?.previous?.url ? [input.pin.previous] : []),
    ...(input.pin?.earlier ?? []),
  ].map((take): RelinkMedia => ({
    url: take.url,
    kind: take.kind,
    ...(take.entryId ? { entryId: take.entryId } : {}),
    ...(take.thumbUrl ? { thumbUrl: take.thumbUrl } : {}),
    ...((take.title ?? title) ? { title: take.title ?? title } : {}),
  }));
  const seen = new Set([current.url]);
  for (const take of [...scene, ...before]) {
    if (!take.url || seen.has(take.url)) continue;
    seen.add(take.url);
    takes.push(take);
  }
  return takes;
}

/** The take `delta` steps from `index`, round the list. */
export function cutAuditionStep(index: number, count: number, delta: number): number {
  if (count <= 0) return 0;
  return (((index + delta) % count) + count) % count;
}

/**
 * The cut as it would be with `media` on shot `key`, for the monitor: the shot plays that media,
 * and its trim is fitted to it as "Use it here" fits it (`durationSec`: the clip's length, null
 * when unknown). `trim` says what happened to the trim. Nothing here is saved.
 */
export function auditionCutShot(input: {
  shots: readonly KeyedShot[];
  edits: CutShotEdits | undefined;
  key: string;
  media: RelinkMedia;
  durationSec?: number | null;
}): { shots: KeyedShot[]; edits: CutShotEdits | undefined; trim: CutTrimOutcome } {
  const { key, media } = input;
  const current = input.shots.find(shot => shot.key === key);
  if (!current || current.url === media.url) {
    return { shots: [...input.shots], edits: input.edits, trim: 'none' };
  }
  const trim = fitCutTrim(input.edits?.shots?.[key] ?? {}, media, input.durationSec).outcome;
  const { edits } = relinkCutShot({ edits: input.edits, extras: [] }, key, media, {
    durationSec: input.durationSec ?? null,
    current,
  });
  const shots = input.shots.map(shot => {
    if (shot.key !== key) return shot;
    const { thumbUrl: _thumb, entryId: _entry, ...rest } = shot;
    return {
      ...rest,
      url: media.url,
      kind: media.kind,
      ...(media.thumbUrl ? { thumbUrl: media.thumbUrl } : {}),
      ...(media.entryId ? { entryId: media.entryId } : {}),
    };
  });
  return { shots, edits, trim };
}

/** What a kept take did to the shot's trim, for the status line ('' when it had none). */
export function cutAuditionTrimNote(trim: CutTrimOutcome): string {
  switch (trim) {
    case 'reset':
      return 'its trim is reset (it was set for the other clip and doesn’t fit this one)';
    case 'clamped':
      return 'its trim is kept, its end moved to this clip’s end';
    case 'kept':
      return 'its trim is kept (it fits this clip)';
    default:
      return '';
  }
}

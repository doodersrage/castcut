/**
 * The Cut room's transport, worked out from the monitor's timeline: the shot under the playhead,
 * its loop range, where in its clip the playhead is (for S split, I / O trim, F freeze) and the
 * shot before / after it. Pure; the room reads them through useCutTransport.
 */

import type { PreviewItem, PreviewTimeline } from './cut-preview';

/** What the transport reads of the monitor's prepared cut (useCutPreview's `loaded`). */
export type CutTransportCut = {
  timeline: Pick<PreviewTimeline, 'items'>;
  /** The shot list key of each prepared shot (timeline item `shot` → key). */
  keys: ReadonlyArray<string | null>;
};

/** A shot's item on the timeline, by its shot list key. */
export function cutShotItem(cut: CutTransportCut, key: string): PreviewItem | undefined {
  const index = cut.keys.indexOf(key);
  if (index < 0) return undefined;
  return cut.timeline.items.find(entry => entry.shot === index);
}

/** The shot as a loop range (cut seconds). */
export function cutShotRange(
  cut: CutTransportCut,
  key: string
): { from: number; to: number } | null {
  const item = cutShotItem(cut, key);
  return item ? { from: item.startSec, to: item.startSec + item.durSec } : null;
}

/**
 * Split at the playhead: the clip under it and where in its file the playhead is. Null on a
 * still, or within 0.4 s of the clip's ends (too short a piece).
 */
export function cutSplitPoint(
  cut: CutTransportCut,
  key: string,
  timeSec: number
): { key: string; fileSec: number; endFileSec: number } | null {
  const item = cutShotItem(cut, key);
  if (!item || item.kind !== 'clip') return null;
  const local = timeSec - item.startSec;
  if (local < 0.4 || local > item.durSec - 0.4) return null;
  // A sped-up / slowed clip moves `speed` file seconds per cut second.
  return {
    key,
    fileSec: item.fromSec + local * (item.speed ?? 1),
    // Where the clip stops playing (file seconds): how much is left for a ramp.
    endFileSec: item.fromSec + item.durSec * (item.speed ?? 1),
  };
}

/** Where the playhead is in the clip under it (for I / O: trim in / out there). Null on a still. */
export function cutClipPoint(
  cut: CutTransportCut,
  key: string,
  timeSec: number
): { key: string; fileSec: number } | null {
  const item = cutShotItem(cut, key);
  if (!item || item.kind !== 'clip') return null;
  const local = Math.max(0, timeSec - item.startSec);
  return { key, fileSec: item.fromSec + local * (item.speed ?? 1) };
}

/**
 * The shot `delta` away from the active one (left-out shots are not in the prepared cut), held at
 * the first and last. With no active shot, ← goes to the first shot and → to the first too.
 */
export function cutStepKey(
  keys: ReadonlyArray<string | null>,
  activeKey: string | null,
  delta: -1 | 1
): string | undefined {
  const shots = keys.filter((key): key is string => Boolean(key));
  if (shots.length === 0) return undefined;
  const at = activeKey ? shots.indexOf(activeKey) : -1;
  return shots[Math.max(0, Math.min(shots.length - 1, at + delta))];
}

/**
 * Compare clips in sync (Gallery item 6): one playhead drives two to four clips. Pure — the
 * compare view (components/gallery/GalleryClipCompare.tsx) keeps the clock and the <video>s.
 *
 * Clips of different lengths:
 * - `shortest` (the default): the timeline is as long as the shortest clip, so every clip has a
 *   frame at every point of the scrub bar and each frame shown is the same moment in all of them.
 * - `loop`: the timeline is as long as the longest clip; a shorter clip starts again from its
 *   first frame when it ends.
 */

export type ClipLengthRule = 'shortest' | 'loop';

export const CLIP_LENGTH_RULES: ReadonlyArray<{ id: ClipLengthRule; label: string; hint: string }> =
  [
    {
      id: 'shortest',
      label: 'Stop at the shortest',
      hint: 'The scrub bar is as long as the shortest clip',
    },
    {
      id: 'loop',
      label: 'Loop the shorter ones',
      hint: 'The scrub bar is as long as the longest clip; shorter clips start again when they end',
    },
  ];

/** Frame rate used for frame steps when a clip's own rate is unknown (Castcut's clips: 16–32). */
export const CLIP_DEFAULT_FPS = 24;

/** How far (seconds) a clip may drift from the playhead before it is moved back to it. */
export const CLIP_DRIFT_SECONDS = 0.08;

/** A loop range on the timeline (seconds), `start` < `end`. */
export type ClipLoopRange = { start: number; end: number };

function finitePositive(value: number | null | undefined): value is number {
  return typeof value === 'number' && Number.isFinite(value) && value > 0;
}

/**
 * The timeline's length (seconds) for these clip durations, or 0 while any clip's length is
 * still unknown (its metadata not loaded) — the view waits rather than guess.
 */
export function clipTimelineLength(
  durations: ReadonlyArray<number | null | undefined>,
  rule: ClipLengthRule
): number {
  if (durations.length === 0 || !durations.every(finitePositive)) return 0;
  const known = durations as number[];
  return rule === 'loop' ? Math.max(...known) : Math.min(...known);
}

/**
 * Where one clip should be (seconds into it) when the playhead is at `t`. Under `loop` a shorter
 * clip wraps; under `shortest` (or at a clip's own end) it holds its last moment.
 */
export function clipLocalTime(t: number, duration: number, rule: ClipLengthRule): number {
  if (!finitePositive(duration)) return 0;
  const time = Math.max(0, Number.isFinite(t) ? t : 0);
  if (rule === 'loop' && time >= duration) return time % duration;
  return Math.min(time, duration);
}

/** True when a clip at `actual` is far enough from `target` that it should be moved there. */
export function clipNeedsSeek(
  actual: number,
  target: number,
  tolerance: number = CLIP_DRIFT_SECONDS
): boolean {
  if (!Number.isFinite(actual)) return true;
  return Math.abs(actual - target) > tolerance;
}

/** A loop range kept inside the timeline, or null when it has no length left. */
export function clampClipLoop(range: ClipLoopRange | null, length: number): ClipLoopRange | null {
  if (!range || !(length > 0)) return null;
  const start = Math.min(Math.max(0, range.start), length);
  const end = Math.min(Math.max(0, range.end), length);
  return end - start > 0 ? { start, end } : null;
}

/**
 * The loop range after setting its in (`start`) or out (`end`) point at `t`. Setting in after the
 * out (or out before the in) starts the range again from that point to the timeline's end (or
 * from its start), so a range is never empty or backwards.
 */
export function setClipLoopPoint(
  range: ClipLoopRange | null,
  point: 'start' | 'end',
  t: number,
  length: number
): ClipLoopRange | null {
  if (!(length > 0)) return null;
  const at = Math.min(Math.max(0, t), length);
  const current = range ?? { start: 0, end: length };
  const next =
    point === 'start'
      ? { start: at, end: at < current.end ? current.end : length }
      : { start: at > current.start ? current.start : 0, end: at };
  return clampClipLoop(next, length);
}

/**
 * The playhead after `dt` seconds of playing from `t`: inside a loop range it wraps back to the
 * range's start; otherwise it stops at the timeline's end (`playing` false).
 */
export function advanceClipPlayhead(
  t: number,
  dt: number,
  length: number,
  loop: ClipLoopRange | null
): { t: number; playing: boolean } {
  if (!(length > 0)) return { t: 0, playing: false };
  const range = clampClipLoop(loop, length);
  const next = t + Math.max(0, dt);
  if (range) {
    // Started outside the range: play into it from where it is (the range starts it again at its end).
    if (t < range.end && next >= range.end) {
      const span = range.end - range.start;
      return { t: range.start + ((next - range.end) % span), playing: true };
    }
    if (next < length) return { t: next, playing: true };
    return { t: range.start, playing: true };
  }
  if (next >= length) return { t: length, playing: false };
  return { t: next, playing: true };
}

/** Where pressing Play starts: from the loop's start when outside it, from 0 at the end. */
export function clipPlayStart(t: number, length: number, loop: ClipLoopRange | null): number {
  const range = clampClipLoop(loop, length);
  if (range && (t < range.start || t >= range.end)) return range.start;
  if (!range && t >= length) return 0;
  return t;
}

/**
 * The playhead one frame on (`direction` 1) or back (-1), on a frame boundary: frame steps land
 * on the same frame index each time, not wherever playback paused.
 */
export function stepClipFrame(t: number, direction: 1 | -1, fps: number, length: number): number {
  const rate = finitePositive(fps) ? fps : CLIP_DEFAULT_FPS;
  if (!(length > 0)) return 0;
  // Half a frame in from a boundary counts as on it (currentTime is never exact).
  const frame = Math.round(Math.max(0, t) * rate);
  const lastFrame = Math.max(0, Math.floor(length * rate - 1e-6));
  const next = Math.min(Math.max(0, frame + direction), lastFrame);
  return next / rate;
}

/**
 * Which clip is heard after pressing that clip's sound button: it alone, or none when it was
 * already the one heard (solo sound: one clip at a time, never two).
 */
export function toggleClipSolo(current: number | null, index: number): number | null {
  return current === index ? null : index;
}

/** `m:ss.ff` for the timeline read-out (`ff`: the frame within the second at `fps`). */
export function formatClipTime(t: number, fps: number = CLIP_DEFAULT_FPS): string {
  const rate = finitePositive(fps) ? fps : CLIP_DEFAULT_FPS;
  const frames = Math.max(0, Math.round((Number.isFinite(t) ? t : 0) * rate));
  const wholeRate = Math.round(rate);
  const seconds = Math.floor(frames / wholeRate);
  const frame = frames % wholeRate;
  const minutes = Math.floor(seconds / 60);
  return `${minutes}:${String(seconds % 60).padStart(2, '0')}.${String(frame).padStart(2, '0')}`;
}

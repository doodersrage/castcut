/**
 * Cut's view preferences, kept on this device only (browser storage, not synced; owner
 * 2026-12-11): whether the timeline shows one combined Sound lane or the five lanes, and the
 * monitor's height set with the divider under it. Nothing here touches a film or a cut.
 */

/** 'combined': one Sound lane under the filmstrip (the default); 'separate': the five lanes. */
export type CutSoundLanes = 'combined' | 'separate';
export const CUT_SOUND_LANES_KEY = 'cut-sound-lanes';

export function normalizeCutSoundLanes(value: unknown): CutSoundLanes {
  return value === 'separate' ? 'separate' : 'combined';
}

/** The monitor picture's height in px, set with the divider; null = the page's own default. */
export const CUT_MONITOR_HEIGHT_KEY = 'cut-monitor-height';
export const CUT_MONITOR_HEIGHT_MIN = 120;
export const CUT_MONITOR_HEIGHT_MAX = 1400;
/** One arrow-key press on the divider; Shift moves four times as far. */
export const CUT_MONITOR_HEIGHT_STEP = 16;

export function normalizeCutMonitorHeight(value: unknown): number | null {
  if (typeof value !== 'number' || !Number.isFinite(value)) return null;
  return clampCutMonitorHeight(value);
}

/**
 * Within the divider's range, and never taller than the screen leaves room for (a height saved
 * on a tall screen, opened on a shorter one): at most the viewport less `reserve` px.
 */
export function clampCutMonitorHeight(
  height: number,
  viewportHeight?: number,
  reserve = 240
): number {
  const ceiling =
    viewportHeight && viewportHeight > 0
      ? Math.max(CUT_MONITOR_HEIGHT_MIN, Math.min(CUT_MONITOR_HEIGHT_MAX, viewportHeight - reserve))
      : CUT_MONITOR_HEIGHT_MAX;
  return Math.round(Math.min(ceiling, Math.max(CUT_MONITOR_HEIGHT_MIN, height)));
}

/**
 * "Guide me through the steps" (Film brief item 5): the Film loop's coaching — the habit nudge,
 * the auto-advancing countdowns between steps and the first-cut celebrate screen. On by default;
 * with it off the next step is still offered, as a button that waits for a click.
 *
 * Stored in the settings cache as `tools.filmGuide` (FeatureToolSettings, play/settings.ts), so it
 * syncs to the server with the rest of the settings and follows the user to another device. A
 * missing or unreadable value reads as on: installs from before this setting behave as they did.
 */

import { loadSettingsCache, saveToolSettings } from '../settings/cache';
import type { PlayMetrics } from './metrics';

export type FilmGuideToolCache = {
  /** Only an explicit `false` turns the guide off; anything else (missing, malformed) is on. */
  guideMe?: boolean;
  /** When the "turn the guide off?" note was answered or closed (it is shown once). */
  offSuggestionDismissedAt?: number;
};

export type FilmGuideSettings = {
  guideMe: boolean;
  offSuggestionDismissedAt?: number;
};

/** Films cut before the guide offers to step aside (once, as a note that can be closed). */
export const GUIDE_ME_SUGGEST_AFTER_FILMS = 3;

/** Reads a stored `tools.filmGuide` of any shape. */
export function normalizeFilmGuideSettings(value: unknown): FilmGuideSettings {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    return { guideMe: true };
  }
  const raw = value as Record<string, unknown>;
  const dismissedAt = raw.offSuggestionDismissedAt;
  return {
    guideMe: raw.guideMe !== false,
    ...(typeof dismissedAt === 'number' && Number.isFinite(dismissedAt) && dismissedAt > 0
      ? { offSuggestionDismissedAt: dismissedAt }
      : {}),
  };
}

export function loadFilmGuideSettings(): FilmGuideSettings {
  return normalizeFilmGuideSettings(loadSettingsCache().tools.filmGuide);
}

/** True unless the user turned "Guide me through the steps" off. */
export function isGuideMeOn(): boolean {
  return loadFilmGuideSettings().guideMe;
}

export function setGuideMe(on: boolean): void {
  saveToolSettings('filmGuide', { guideMe: on });
}

export function dismissGuideMeOffSuggestion(at = Date.now()): void {
  saveToolSettings('filmGuide', { offSuggestionDismissedAt: at });
}

/** The note's "Turn it off": the guide off and the note answered, in one save. */
export function acceptGuideMeOffSuggestion(at = Date.now()): void {
  saveToolSettings('filmGuide', { guideMe: false, offSuggestionDismissedAt: at });
}

/** Films cut so far (the metrics' cut history; an older install may only have the first cut). */
export function filmCutCount(metrics: PlayMetrics): number {
  const history = metrics.filmCutHistory?.length ?? 0;
  return Math.max(history, metrics.firstFilmCutAt ? 1 : 0);
}

/** Offer to turn the guide off: on, a few films cut, and the note never answered. */
export function shouldSuggestGuideMeOff(settings: FilmGuideSettings, filmCuts: number): boolean {
  return (
    settings.guideMe &&
    settings.offSuggestionDismissedAt === undefined &&
    filmCuts >= GUIDE_ME_SUGGEST_AFTER_FILMS
  );
}

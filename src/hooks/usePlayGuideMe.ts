'use client';

import { useSyncExternalStore } from 'react';
import { SETTINGS_CACHE_UPDATED_EVENT } from '@/lib/settings/cache';
import { BROWSER_STORAGE_HEALTH_EVENT } from '@/lib/storage/browser-storage';
import { isGuideMeOn, loadFilmGuideSettings, type FilmGuideSettings } from '@/lib/play/guide-me';

function subscribe(onChange: () => void): () => void {
  window.addEventListener(SETTINGS_CACHE_UPDATED_EVENT, onChange);
  // Settings read before storage hydrates are the defaults (guide on); read again once it has.
  window.addEventListener(BROWSER_STORAGE_HEALTH_EVENT, onChange);
  return () => {
    window.removeEventListener(SETTINGS_CACHE_UPDATED_EVENT, onChange);
    window.removeEventListener(BROWSER_STORAGE_HEALTH_EVENT, onChange);
  };
}

/** "Guide me through the steps", kept current as settings change (on before hydrate). */
export function usePlayGuideMe(): boolean {
  return useSyncExternalStore(subscribe, isGuideMeOn, () => true);
}

let lastSettings: FilmGuideSettings = { guideMe: true };

function settingsSnapshot(): FilmGuideSettings {
  const next = loadFilmGuideSettings();
  if (
    next.guideMe !== lastSettings.guideMe ||
    next.offSuggestionDismissedAt !== lastSettings.offSuggestionDismissedAt
  ) {
    lastSettings = next;
  }
  return lastSettings;
}

const SERVER_SETTINGS: FilmGuideSettings = { guideMe: true };

/** The whole stored guide setting (with the off-suggestion's dismissal), kept current. */
export function usePlayGuideMeSettings(): FilmGuideSettings {
  return useSyncExternalStore(subscribe, settingsSnapshot, () => SERVER_SETTINGS);
}

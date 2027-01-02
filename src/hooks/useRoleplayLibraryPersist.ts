'use client';

import { useCallback, useEffect, useRef } from 'react';
import { pushSystemTrayMessage } from '@/lib/app/system-tray-messages';
import {
  applyCharacterRecord,
  loadCharacters,
  MAX_CHARACTERS,
  type CharacterRecord,
} from '@/lib/character/os';
import { loadSettingsCache, saveSharedSettings } from '@/lib/settings/cache';
import { type RoleplayToolCache } from '@/lib/play/settings';
import { giveUnsentSceneTextItsStory } from '@/lib/story/own-scene-text';
import { castOfStoryWasRemoved, saveOpenStory } from '@/lib/story/roleplay-library';

type UseRoleplayLibraryPersistOptions = {
  mounted: boolean;
  toolSettings: RoleplayToolCache;
  updateToolSettings: (patch: Partial<RoleplayToolCache>) => void;
};

/**
 * The active Cast's fields into the settings, only when one is different: the save makes Story read
 * its settings again, which starts its autosave again, so an open Story saved them about every
 * second, each time as the newest.
 */
export function saveCastSettings(character: CharacterRecord): void {
  const shared = loadSettingsCache().shared;
  const next = { ...shared, ...applyCharacterRecord(character) };
  if (JSON.stringify(next) !== JSON.stringify(shared)) saveSharedSettings(next);
}

/**
 * Saves the draft 0.9 s after it last changed, or at once when the page is left first: opened again,
 * Story takes the Cast's fields, and the last words typed were not on it yet.
 */
export function useStoryAutosave(
  mounted: boolean,
  toolSettings: RoleplayToolCache,
  save: (draft: RoleplayToolCache) => void
): void {
  const waiting = useRef<(() => void) | null>(null);
  useEffect(() => {
    if (!mounted) {
      return;
    }
    const run = () => {
      waiting.current = null;
      save(toolSettings);
    };
    waiting.current = run;
    const timer = window.setTimeout(run, 900);
    return () => window.clearTimeout(timer);
  }, [mounted, toolSettings, save]);
  useEffect(() => {
    const leave = () => waiting.current?.();
    // First of the listeners: another keeps what isn't stored yet for the next start.
    window.addEventListener('pagehide', leave, true);
    return () => {
      window.removeEventListener('pagehide', leave, true);
      leave();
    };
  }, []);
}

const notifiedFullCastSessions = new Set<string>();

/** Notify once per story when Cast is full, until Cast has room again or the page reloads (#669). */
export function notifyIfCastFull(persisted: {
  session: { id: string };
  cast: CharacterRecord | undefined;
}): void {
  const sessionId = persisted.session.id;
  if (persisted.cast || loadCharacters().length < MAX_CHARACTERS) {
    notifiedFullCastSessions.delete(sessionId);
    return;
  }
  if (castOfStoryWasRemoved(sessionId)) return;
  if (notifiedFullCastSessions.has(sessionId)) return;
  notifiedFullCastSessions.add(sessionId);
  pushSystemTrayMessage({
    text: `Your story is saved, but Cast is full (${MAX_CHARACTERS} max) — remove a Cast member to save this lead onto Cast.`,
    tone: 'warning',
  });
}

export function useRoleplayLibraryPersist({
  mounted,
  toolSettings,
  updateToolSettings,
}: UseRoleplayLibraryPersistOptions) {
  const save = useCallback(
    (draft: RoleplayToolCache) => {
      const persisted = saveOpenStory(draft, { autosave: true });
      if (!persisted) {
        return;
      }
      notifyIfCastFull(persisted);
      const character = persisted.cast;
      const shared = loadSettingsCache().shared;
      const activeCastId = shared.activeCharacterId?.trim();
      // Keep the Cast record in step with its Story session, but only make it the active Cast
      // when no other one is: saving a story used to switch the active Cast back to this
      // session's lead, overriding a lead picked on Film (on a fresh browser or a phone, where
      // the new lead's record loaded a moment later, Story then continued as the old one).
      if (character && (!activeCastId || activeCastId === character.id)) {
        saveCastSettings(character);
      }
      if (persisted.session.id !== draft.activeSessionId) {
        if (!draft.activeSessionId) giveUnsentSceneTextItsStory(persisted.session.id);
        updateToolSettings({ activeSessionId: persisted.session.id });
      }
    },
    [updateToolSettings]
  );
  useStoryAutosave(mounted, toolSettings, save);
}

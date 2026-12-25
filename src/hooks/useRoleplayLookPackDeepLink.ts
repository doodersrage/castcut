'use client';

import { realKitId } from '@/lib/fitting/outfit-handoff';
import { useCallback, useEffect, useRef, useSyncExternalStore } from 'react';
import { roleplayWatchPlaylist } from '@/lib/film/character-film';
import {
  applyCharacterRecord,
  getCharacter,
  getCharactersSnapshot,
  getServerCharactersSnapshot,
  subscribeCharacters,
} from '@/lib/character/os';
import { getCharacterLookPack } from '@/lib/play/cast';
import { storySeedFromDay } from '@/lib/day/story-seed';
import { roleplayLookPlateFieldsFromCharacter } from '@/lib/fitting/room';
import { applyLookPackToRoleplaySettings, loadLookPack, saveLookPack } from '@/lib/look/pack';
import {
  ROLEPLAY_LIBRARY_UPDATED_EVENT,
  listedStoryToShow,
  persistRoleplayLibraryFromCache,
  resolveRoleplayContinueFromCharacter,
  startNewRoleplaySession,
  roleplayLibraryIdForCharacter,
  shouldSyncRoleplaySessionToCharacter,
  withRoleplayCacheFromCastCharacter,
} from '@/lib/story/roleplay-library';
import { resolvePlayLoopEntryCharacterId } from '@/lib/play/campaign';
import { castIdForStorySession, storyHasOtherCastBeats } from '@/lib/story/session-guard';
import { loadSettingsCache, loadToolSettings, type SharedToolSettings } from '@/lib/settings/cache';
import { loadDayBoard } from '@/lib/day/day-board-client';
import { DEFAULT_ROLEPLAY_TOOL_CACHE, type RoleplayToolCache } from '@/lib/play/settings';
import { scheduleAfterCommit } from '@/lib/batch/schedule-after-commit';
import { sayScenesNotKept } from '@/lib/story/story-notices';
import { subscribeSyncStatus } from '@/lib/storage/sync-status';

type UseRoleplayLookPackDeepLinkOptions = {
  mounted: boolean;
  activeCharacterId?: string | null;
  activeSessionId?: string | null;
  updateShared: (patch: Partial<SharedToolSettings>) => void;
  updateToolSettings: (patch: Partial<RoleplayToolCache>) => void;
  onMessage?: (message: string) => void;
};

/**
 * The draft gives way to the Cast's saved story: say so when an unwritten scene goes with it. What
 * a person typed is nowhere else, so the message keeps those words until it is dismissed. Shown
 * with Activity notifications off too.
 */
function sayUnwrittenSceneGone(
  draft: RoleplayToolCache,
  cast: ReturnType<typeof getCharacter>,
  leaving = false
): void {
  if (!draft.story?.length) return;
  const whose = `${cast?.characterName?.trim() || cast?.name || 'This Cast'}'s`;
  const text = leaving
    ? `${whose} saved story was kept. The scene that wasn't written yet was not.`
    : `${whose} saved story is open again. The scene that wasn't written yet was not kept.`;
  sayScenesNotKept(text, draft.story);
}

/**
 * Point Story at a Cast lead: its own library session (or one made from the Cast), its bible,
 * Part and picture. A reel in progress for this lead is kept; a reel that belongs to another lead
 * is saved to the library first and replaced, so the new lead never inherits the old one's bible
 * or picture.
 */
function bindStoryToCast(
  record: NonNullable<ReturnType<typeof getCharacter>>,
  options: {
    activeSessionId?: string | null;
    fromQuery: boolean;
    updateShared: (patch: Partial<SharedToolSettings>) => void;
    updateToolSettings: (patch: Partial<RoleplayToolCache>) => void;
    onMessage?: (message: string) => void;
  }
): void {
  const { updateShared, updateToolSettings } = options;
  const characterId = record.id;
  const liveStory = loadToolSettings('roleplay', DEFAULT_ROLEPLAY_TOOL_CACHE);
  // Asked of the stored draft, the one changed below. The page's own session can be an older one: this
  // Cast's bible then went onto another Cast's draft, and with the next save onto that Cast (#643).
  if (!shouldSyncRoleplaySessionToCharacter(characterId, liveStory.activeSessionId)) {
    // Same Cast session — still refresh bible/persona from Cast (source of truth).
    updateShared(applyCharacterRecord(record));
    const saved = listedStoryToShow(liveStory)
      ? resolveRoleplayContinueFromCharacter(characterId)
      : null;
    if (saved?.ok) sayUnwrittenSceneGone(liveStory, record);
    updateToolSettings(
      saved?.ok ? saved.cache : withRoleplayCacheFromCastCharacter(liveStory, record)
    );
    return;
  }
  const expectedSession = roleplayLibraryIdForCharacter(characterId);
  // The live draft is another lead's when it is tied to another session and its bible names
  // someone else. Without this check a new Cast took over the previous lead's bible and picture.
  const liveName = liveStory.bio?.name?.trim().toLowerCase() || '';
  const castNames = [record.name, record.characterName, record.bio?.name]
    .map(name => name?.trim().toLowerCase())
    .filter(Boolean);
  // A reel tied to another Cast's session, or holding scenes stamped for another Cast, is that
  // Cast's whatever its bible says (a missing or shared name used to let it through).
  const liveCastId = castIdForStorySession(liveStory.activeSessionId);
  const liveIsAnotherLead =
    (Boolean(liveCastId) && liveCastId !== characterId) ||
    storyHasOtherCastBeats(liveStory.story, characterId) ||
    (Boolean(liveStory.activeSessionId?.trim()) &&
      liveStory.activeSessionId !== expectedSession &&
      Boolean(liveName) &&
      !castNames.includes(liveName));
  if (liveIsAnotherLead) {
    if (listedStoryToShow(liveStory)) {
      sayUnwrittenSceneGone(liveStory, getCharacter(liveCastId ?? ''), true);
    }
    persistRoleplayLibraryFromCache(liveStory);
  }
  const result = resolveRoleplayContinueFromCharacter(characterId);
  if (result.ok) {
    // Don't wipe an in-progress Story reel when binding Cast identity —
    // synthesize-from-Cast returns bio-only with an empty story.
    const liveHasReel =
      !liveIsAnotherLead && roleplayWatchPlaylist(liveStory.story ?? []).length > 0;
    if (liveHasReel) {
      const sessionId =
        result.cache.activeSessionId ?? expectedSession ?? liveStory.activeSessionId;
      updateToolSettings({
        ...withRoleplayCacheFromCastCharacter(liveStory, record),
        activeSessionId: sessionId,
      });
    } else {
      updateToolSettings(result.cache);
    }
    // Not the "fresh" variant: binding the Cast that is already active must keep its face lock
    // and strength (they were cleared on every Story visit); a switch clears them anyway.
    updateShared(applyCharacterRecord(record));
    return;
  }
  const base = liveIsAnotherLead
    ? { ...startNewRoleplaySession(liveStory), activeSessionId: expectedSession ?? undefined }
    : liveStory;
  if (options.fromQuery) {
    options.onMessage?.(result.message);
    updateShared(applyCharacterRecord(record));
  } else {
    // Nav entry: still bind shared Cast identity even if Story bio can’t synthesize yet.
    updateShared(applyCharacterRecord(record));
  }
  updateToolSettings(withRoleplayCacheFromCastCharacter(base, record));
}

export function useRoleplayLookPackDeepLink({
  mounted,
  activeCharacterId,
  activeSessionId,
  updateShared,
  updateToolSettings,
  onMessage,
}: UseRoleplayLookPackDeepLinkOptions) {
  const deepLinkHandled = useRef(false);
  const boundCastRef = useRef<string | null>(null);
  /** The active Cast a link replaced, until the page's state has the linked one. */
  const replacedCastRef = useRef<string | null>(null);
  // The Cast list can load a moment after the page. Binding Story to the active Cast before it
  // had loaded found no record, gave up for good, and left the previous lead's bible and picture
  // in place under the new lead's name ("Continue as Pemble" with Mateo active).
  const castRoster = useSyncExternalStore(
    subscribeCharacters,
    getCharactersSnapshot,
    getServerCharactersSnapshot
  );

  useEffect(() => {
    if (!mounted || typeof window === 'undefined' || deepLinkHandled.current) {
      return;
    }
    const params = new URLSearchParams(window.location.search);
    const queryCharacterId = params.get('character')?.trim() || '';
    const pendingCastId = queryCharacterId || activeCharacterId?.trim() || '';
    if (pendingCastId && castRoster.length === 0 && !getCharacter(pendingCastId)) {
      // Not loaded yet — this runs again when the Cast list arrives.
      return;
    }
    deepLinkHandled.current = true;
    // 'custom-garment' (a clothing-photo try-on) is not a kit.
    const wardrobeId = realKitId(params.get('wardrobe')) || undefined;
    const lookPackId = params.get('lookPack')?.trim();
    const fromLook = params.get('from')?.trim() === 'look';
    // Day → "Continue as a story": read the Day's outfit before binding the Cast changes it.
    const fromDay = params.get('from')?.trim() === 'day';
    const sharedBeforeBind = fromDay ? loadSettingsCache().shared : null;
    const characterId = resolvePlayLoopEntryCharacterId({
      queryCharacterId,
      activeCharacterId,
    });

    if (characterId) {
      const record = getCharacter(characterId);
      if (!record) {
        if (queryCharacterId) {
          onMessage?.(
            'That Cast character isn’t on this device — pick one here or open Film to create one.'
          );
        }
      } else {
        boundCastRef.current = characterId;
        const active = activeCharacterId?.trim() || null;
        replacedCastRef.current = active === characterId ? null : active;
        bindStoryToCast(record, {
          activeSessionId,
          fromQuery: Boolean(queryCharacterId),
          updateShared,
          updateToolSettings,
          onMessage,
        });
      }
    }

    if (wardrobeId) {
      updateShared({ lockedWardrobeId: wardrobeId });
      updateToolSettings({ wardrobeId });
    }

    let pack = fromLook ? loadLookPack({ clear: true }) : null;
    if (!pack && lookPackId && characterId) {
      pack = getCharacterLookPack(characterId, lookPackId)?.pack ?? null;
      if (pack) {
        saveLookPack(pack);
      } else {
        onMessage?.('Look pack from the link wasn’t found — continue with defaults.');
      }
    }
    if (fromLook && !pack && !lookPackId) {
      onMessage?.('No staged look found — extract one on Look, or continue with defaults.');
    }
    if (pack) {
      const applied = applyLookPackToRoleplaySettings(pack);
      updateShared(applied.shared);
      updateToolSettings(applied.tool);
      if (pack.wardrobeId?.trim() && !wardrobeId) {
        updateShared({ lockedWardrobeId: pack.wardrobeId.trim() });
      }
    }

    // Day → Story: tonight's story starts where the Day ended — its last setting, its mood,
    // and the outfit it was in. No beats are written; the player rolls the first one.
    if (fromDay && characterId && sharedBeforeBind) {
      const seed = storySeedFromDay({
        day: loadDayBoard(),
        characterId,
        activeCharacterId: sharedBeforeBind.activeCharacterId,
        lockedWardrobeId: wardrobeId || sharedBeforeBind.lockedWardrobeId,
      });
      if (seed) {
        updateToolSettings(seed);
        if (seed.wardrobeId) {
          updateShared({ lockedWardrobeId: seed.wardrobeId });
        }
      } else {
        onMessage?.('No short for this Cast yet — Story opens with its own setting.');
      }
    }

    // Look → Story: seed Cast look/outfit plate as From photo (not Look tiles).
    if (fromLook) {
      const plateCharacterId = characterId || pack?.characterId?.trim();
      if (plateCharacterId) {
        const plate = roleplayLookPlateFieldsFromCharacter(getCharacter(plateCharacterId));
        if (plate) {
          updateToolSettings(plate);
        }
      }
    }
  }, [
    mounted,
    activeCharacterId,
    activeSessionId,
    castRoster,
    onMessage,
    updateShared,
    updateToolSettings,
  ]);

  // The startup load can bring the open Cast's story in after Story opened an empty one for it.
  const showListedStory = useCallback(() => {
    const id = boundCastRef.current;
    const draft = loadToolSettings('roleplay', DEFAULT_ROLEPLAY_TOOL_CACHE);
    if (!id || draft.activeSessionId !== roleplayLibraryIdForCharacter(id)) return;
    if (!listedStoryToShow(draft)) return;
    const saved = resolveRoleplayContinueFromCharacter(id);
    if (!saved.ok) return;
    sayUnwrittenSceneGone(draft, getCharacter(id));
    updateToolSettings(saved.cache);
  }, [updateToolSettings]);
  useEffect(() => {
    if (!mounted) return;
    // After the page's own edits are stored: a scene written this moment is not replaced.
    const check = () => scheduleAfterCommit(showListedStory);
    // A load writes the list without its event; every load ends in the sync status.
    const stop = subscribeSyncStatus(check);
    window.addEventListener(ROLEPLAY_LIBRARY_UPDATED_EVENT, check);
    return () => {
      stop();
      window.removeEventListener(ROLEPLAY_LIBRARY_UPDATED_EVENT, check);
    };
  }, [mounted, showListedStory]);

  // The active Cast can change after the page opened: picked on another tab, or (on a fresh
  // browser or a phone) arriving from the server a moment after the first render, when this page
  // had already bound Story to no one. Bind again whenever it changes.
  useEffect(() => {
    if (!mounted || !deepLinkHandled.current) {
      return;
    }
    const id = activeCharacterId?.trim();
    if (id === boundCastRef.current) {
      replacedCastRef.current = null;
    }
    // The Cast the link above has just replaced: this render still has it as the active one.
    // Binding it opened Story for that Cast instead of the linked one (#643, #686).
    if (!id || id === boundCastRef.current || id === replacedCastRef.current) {
      return;
    }
    const record = getCharacter(id);
    if (!record) {
      return;
    }
    boundCastRef.current = id;
    replacedCastRef.current = null;
    bindStoryToCast(record, {
      activeSessionId,
      fromQuery: false,
      updateShared,
      updateToolSettings,
      onMessage,
    });
  }, [
    mounted,
    activeCharacterId,
    activeSessionId,
    castRoster,
    onMessage,
    updateShared,
    updateToolSettings,
  ]);
}

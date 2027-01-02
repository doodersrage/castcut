'use client';

import { realKitId } from '@/lib/fitting/outfit-handoff';
import { useCallback, useEffect, useRef, useSyncExternalStore, type RefObject } from 'react';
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
  losesPickedClothes,
  noteStoryOpened,
  resolveRoleplayContinueFromCharacter,
  startNewRoleplaySession,
  roleplayLibraryIdForCharacter,
  saveOpenStory,
  shouldSyncRoleplaySessionToCharacter,
  withRoleplayCacheFromCastCharacter,
} from '@/lib/story/roleplay-library';
import { resolvePlayLoopEntryCharacterId } from '@/lib/play/campaign';
import { castIdForStorySession, storyHasOtherCastBeats } from '@/lib/story/session-guard';
import { loadSettingsCache, loadToolSettings, type SharedToolSettings } from '@/lib/settings/cache';
import { loadDayBoard } from '@/lib/day/day-board-client';
import { DEFAULT_ROLEPLAY_TOOL_CACHE, type RoleplayToolCache } from '@/lib/play/settings';
import { scheduleAfterCommit } from '@/lib/batch/schedule-after-commit';
import { sayNotKept, sayScenesNotKept } from '@/lib/story/story-notices';
import { isOldAddressNavigation, noteCastFromLink } from '@/lib/storage/linked-cast';
import { subscribeSyncStatus } from '@/lib/storage/sync-status';

type UseRoleplayLookPackDeepLinkOptions = {
  mounted: boolean;
  activeCharacterId?: string | null;
  updateShared: (patch: Partial<SharedToolSettings>) => void;
  updateToolSettings: (patch: Partial<RoleplayToolCache>) => void;
  onMessage?: (message: string) => void;
};

/**
 * The draft gives way to the Cast's saved story: say so when clothes picked for it (#1126) or an
 * unwritten scene go with it. What a person typed is nowhere else, so the message keeps those words
 * until it is dismissed. Shown with Activity notifications off too.
 */
export function sayDraftGone(
  draft: RoleplayToolCache,
  cast: ReturnType<typeof getCharacter>,
  leaving = false
): void {
  const whose = `${cast?.characterName?.trim() || cast?.name || 'This Cast'}'s`;
  if (losesPickedClothes(draft)) {
    // Nothing tells typed words from ones read off the photo: any are shown.
    sayNotKept(
      `${whose} saved story ${leaving ? 'was kept' : 'is open again'}. The clothes you picked meanwhile were not kept.`,
      [draft.customGarmentDescription]
    );
  }
  if (!draft.story?.length) return;
  const text = leaving
    ? `${whose} saved story was kept. The scene that wasn't written yet was not.`
    : `${whose} saved story is open again. The scene that wasn't written yet was not kept.`;
  sayScenesNotKept(text, draft.story);
}

/**
 * What a Cast change clears from the stored draft (scrubPlayToolCachesOnCastChange), when it is
 * this Cast's: null with no photo, or with one marked as another Cast's.
 */
function draftPhoto(
  draft: Partial<RoleplayToolCache>,
  characterId: string
): Partial<RoleplayToolCache> | null {
  const owner = draft.referenceCharacterId?.trim();
  if (owner && owner !== characterId) {
    return null;
  }
  if (!draft.referenceImageUrl?.trim() && !draft.referenceImageFilename?.trim()) {
    return null;
  }
  return {
    referenceIsolated: draft.referenceIsolated,
    referenceImageUrl: draft.referenceImageUrl,
    referenceImageFilename: draft.referenceImageFilename,
    referenceOriginalUrl: draft.referenceOriginalUrl,
    referenceOriginalFilename: draft.referenceOriginalFilename,
  };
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
    fromQuery: boolean;
    updateShared: (patch: Partial<SharedToolSettings>) => void;
    updateToolSettings: (patch: Partial<RoleplayToolCache>) => void;
    onMessage?: (message: string) => void;
  }
): void {
  const { updateShared } = options;
  // The draft is stored at once, the Cast change a moment later, and that clears the photo of the
  // stored draft: the page showed the picture and a reload had none. So the photo goes in again,
  // queued behind the Cast change (#643).
  const openDraft = (draft: Partial<RoleplayToolCache>) => {
    const cast = applyCharacterRecord(record);
    if (options.fromQuery && !isOldAddressNavigation()) noteCastFromLink(cast);
    updateShared(cast);
    options.updateToolSettings(draft);
    const photo = draftPhoto(draft, record.id);
    if (photo) {
      options.updateToolSettings(photo);
    }
  };
  const characterId = record.id;
  const liveStory = loadToolSettings('roleplay', DEFAULT_ROLEPLAY_TOOL_CACHE);
  // Asked of the stored draft, the one patched below, never of the page's state: a bind earlier in
  // the same pass can have stored another Cast's draft already, and this one's bible went onto that
  // Cast's session and, with the autosave, onto its record (#643).
  if (!shouldSyncRoleplaySessionToCharacter(characterId, liveStory.activeSessionId)) {
    // Same Cast session — still refresh bible/persona from Cast (source of truth).
    const saved = listedStoryToShow(liveStory)
      ? resolveRoleplayContinueFromCharacter(characterId)
      : null;
    if (saved?.ok) sayDraftGone(liveStory, record);
    openDraft(saved?.ok ? saved.cache : withRoleplayCacheFromCastCharacter(liveStory, record));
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
      sayDraftGone(liveStory, getCharacter(liveCastId ?? ''), true);
    }
    saveOpenStory(liveStory);
  }
  const result = resolveRoleplayContinueFromCharacter(characterId);
  if (result.ok) {
    // Don't wipe an in-progress Story reel when binding Cast identity —
    // synthesize-from-Cast returns bio-only with an empty story.
    const liveHasReel =
      !liveIsAnotherLead && roleplayWatchPlaylist(liveStory.story ?? []).length > 0;
    // Not the "fresh" variant (openDraft): binding the Cast that is already active must keep its
    // face lock and strength (they were cleared on every Story visit); a switch clears them anyway.
    if (liveHasReel) {
      const sessionId =
        result.cache.activeSessionId ?? expectedSession ?? liveStory.activeSessionId;
      openDraft({
        ...withRoleplayCacheFromCastCharacter(liveStory, record),
        activeSessionId: sessionId,
      });
    } else {
      openDraft(result.cache);
    }
    return;
  }
  const base = liveIsAnotherLead
    ? { ...startNewRoleplaySession(liveStory), activeSessionId: expectedSession ?? undefined }
    : liveStory;
  if (options.fromQuery) {
    options.onMessage?.(result.message);
  }
  // Nav entry: still bind shared Cast identity even if Story bio can’t synthesize yet.
  openDraft(withRoleplayCacheFromCastCharacter(base, record));
}

/** `updateToolSettings`, and the draft as it stands with every patch sent through it so far. */
function draftPatches(update: (patch: Partial<RoleplayToolCache>) => void) {
  let draft = loadToolSettings('roleplay', DEFAULT_ROLEPLAY_TOOL_CACHE);
  return {
    updateToolSettings: (patch: Partial<RoleplayToolCache>) => {
      draft = { ...draft, ...patch };
      update(patch);
    },
    opened: () => draft,
  };
}

/** Returns the active Cast a link has just replaced: the page must not act for that one. */
export function useRoleplayLookPackDeepLink({
  mounted,
  activeCharacterId,
  updateShared,
  updateToolSettings: updateDraft,
  onMessage,
}: UseRoleplayLookPackDeepLinkOptions): RefObject<string | null> {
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
    const { updateToolSettings, opened } = draftPatches(updateDraft);
    noteStoryOpened(null);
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
    noteStoryOpened(opened());
  }, [mounted, activeCharacterId, castRoster, onMessage, updateDraft, updateShared]);

  // The startup load can bring the open Cast's story in after Story opened an empty one for it.
  const showListedStory = useCallback(() => {
    const id = boundCastRef.current;
    const draft = loadToolSettings('roleplay', DEFAULT_ROLEPLAY_TOOL_CACHE);
    if (!id || draft.activeSessionId !== roleplayLibraryIdForCharacter(id)) return;
    if (!listedStoryToShow(draft)) return;
    const saved = resolveRoleplayContinueFromCharacter(id);
    if (!saved.ok) return;
    sayDraftGone(draft, getCharacter(id));
    updateDraft(saved.cache);
    // It is what Story opened now, not an edit.
    noteStoryOpened({ ...draft, ...saved.cache });
  }, [updateDraft]);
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
    // Binding it opened Story for that Cast instead of the linked one (#643).
    if (!id || id === boundCastRef.current || id === replacedCastRef.current) {
      return;
    }
    const record = getCharacter(id);
    if (!record) {
      return;
    }
    boundCastRef.current = id;
    replacedCastRef.current = null;
    const { updateToolSettings, opened } = draftPatches(updateDraft);
    bindStoryToCast(record, {
      fromQuery: false,
      updateShared,
      updateToolSettings,
      onMessage,
    });
    noteStoryOpened(opened());
  }, [mounted, activeCharacterId, castRoster, onMessage, updateDraft, updateShared]);
  return replacedCastRef;
}

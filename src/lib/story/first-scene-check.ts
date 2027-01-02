/**
 * Before a Cast's first scene: does the server have a story of theirs this browser doesn't? A first
 * scene written without knowing would replace it, since stories are kept one per Cast.
 */
import type { StudioExtrasPayload } from '../app/studio-extras';
import type { RoleplayToolCache } from '../play/settings';
import { mergeStoryLists, storyHolds } from '../storage/record-list-sync';
import { isStoryListComplete, noteStoryListLoaded } from '../storage/story-list-complete';
import { pullNamespaceFromServerResult } from '../storage/sync';
import {
  getRoleplayLibrarySession,
  normalizeRoleplayLibrarySession,
  type RoleplayLibrarySession,
} from './roleplay-library';

/** This draft's next scene would be its first, and only the server knows if there is a story. */
export function firstSceneNeedsServer(
  draft: Pick<RoleplayToolCache, 'activeSessionId' | 'story'>
): boolean {
  const id = draft.activeSessionId?.trim();
  if (!id || storyHolds(draft.story) === 2 || isStoryListComplete()) return false;
  return !getRoleplayLibrarySession(id)?.snapshot.story?.length;
}

type Pulled = { ok: boolean; data: StudioExtrasPayload | null };

/** A request of its own: the shared one may be the one that isn't answered. */
async function pullAgain(): Promise<Pulled> {
  try {
    const response = await fetch('/api/storage?namespace=studio-extras', { method: 'PUT' });
    if (!response.ok) return { ok: false, data: null };
    return { ok: true, data: ((await response.json()) as Pulled).data ?? null };
  } catch {
    return { ok: false, data: null };
  }
}

/**
 * The story the server has for this session, or "none" (also when an emptied one here is newer).
 * The first request is the startup load's while that runs; `again` makes its own.
 */
export async function askForSavedStory(
  sessionId: string,
  again = false
): Promise<RoleplayLibrarySession | 'none' | 'no-answer'> {
  const pulled = again
    ? await pullAgain()
    : await pullNamespaceFromServerResult<StudioExtrasPayload>('studio-extras');
  if (!pulled.ok) {
    // Storage that is off answers with an error too; then there is nothing to wait for. Nor is there
    // for an account that may not use it (403): the server keeps no story of theirs, now or later.
    const state = await fetch('/api/storage')
      .then(async response =>
        response.status === 403
          ? { enabled: false }
          : ((await response.json()) as { enabled?: boolean })
      )
      .catch(() => null);
    if (state?.enabled !== false) return 'no-answer';
    noteStoryListLoaded(0);
    return 'none';
  }
  const here = getRoleplayLibrarySession(sessionId);
  const theirs = pulled.data?.roleplayLibrary;
  const [story] =
    mergeStoryLists<{ id: string; updatedAt?: number }>(
      here ? [here] : [],
      Array.isArray(theirs) ? theirs.filter(entry => entry?.id === sessionId) : []
    ) ?? [];
  const session = story ? normalizeRoleplayLibrarySession(story) : null;
  return session?.snapshot.story?.length ? session : 'none';
}

import type { MutableRefObject } from 'react';
import { scheduleAfterCommit } from '@/lib/batch/schedule-after-commit';
import { DEFAULT_ROLEPLAY_TOOL_CACHE, type RoleplayToolCache } from '@/lib/play/settings';
import { loadToolSettings } from '@/lib/settings/cache';
import { sayStorySceneGone } from '@/lib/story/late-send';
import type { RoleplayStoryBeat } from '@/lib/story/roleplay';
import {
  getRoleplayLibrarySession,
  loadRoleplayLibrary,
  normalizeRoleplayLibrarySnapshot,
} from '@/lib/story/roleplay-library';

/**
 * A Story page that was left while a job still runs for it. The job puts its result on the story as
 * it is then: the one on the open Story page, or the stored draft. A left page's own scenes are
 * from when it was left, so its whole list is never saved.
 */

type StoryRef = MutableRefObject<RoleplayStoryBeat[]>;
type StoryPage = {
  storyRef: StoryRef;
  sessionRef: MutableRefObject<string | undefined>;
  updateToolSettings: (patch: Partial<RoleplayToolCache>) => void;
};

/** The Story page that is open and has its story. */
let openPage: StoryPage | null = null;

export function storyPageOpened(page: StoryPage): () => void {
  openPage = page;
  return () => {
    if (openPage === page) openPage = null;
  };
}

function storyNow(): { sessionId: string | undefined; story: RoleplayStoryBeat[] } {
  if (openPage) {
    return {
      sessionId: openPage.sessionRef.current?.trim() || undefined,
      story: openPage.storyRef.current ?? [],
    };
  }
  const draft = loadToolSettings('roleplay', DEFAULT_ROLEPLAY_TOOL_CACHE);
  return { sessionId: draft.activeSessionId?.trim() || undefined, story: draft.story ?? [] };
}

/** The story open now is another one than `sessionId`, whose scenes were `story`. */
export function anotherStoryStored(
  sessionId: string | undefined,
  story: readonly RoleplayStoryBeat[]
): boolean {
  const own = sessionId?.trim() || undefined;
  const now = storyNow();
  // A branch has its first story's scenes and no id yet.
  if (own) return own !== now.sessionId;
  if (story.length === 0 && now.story.length === 0) return Boolean(now.sessionId);
  // It had no id: the one story with a scene of it.
  const shares = (other: readonly RoleplayStoryBeat[] | undefined) =>
    Boolean(other?.some(entry => story.some(beat => beat.id === entry.id && beat.at === entry.at)));
  return (
    !shares(now.story) ||
    loadRoleplayLibrary().some(entry => entry.id !== now.sessionId && shares(entry.snapshot.story))
  );
}

/**
 * The stored draft is this story, just listed as `sessionId`, and has no id yet. Two stories without
 * a scene are the same one only with the same bible.
 */
export function isStoredWithoutId(story: readonly RoleplayStoryBeat[], sessionId: string): boolean {
  const draft = loadToolSettings('roleplay', DEFAULT_ROLEPLAY_TOOL_CACHE);
  if (openPage || draft.activeSessionId?.trim()) return false;
  const stored = draft.story ?? [];
  if (story.length > 0) {
    return stored.some(entry => story.some(beat => beat.id === entry.id && beat.at === entry.at));
  }
  const bible = (cache: unknown) => JSON.stringify(normalizeRoleplayLibrarySnapshot(cache)?.bio);
  const listed = getRoleplayLibrarySession(sessionId)?.snapshot;
  return stored.length === 0 && Boolean(listed) && bible(listed) === bible(draft);
}

const leftPages = new WeakMap<StoryRef, LeftPage>();
type LeftPage = {
  /** Each scene as this page last had it: what its jobs were begun with. */
  began: Map<string, RoleplayStoryBeat>;
  save: (patch: Partial<RoleplayToolCache>) => void;
  /** Another story is open now. */
  isElsewhere: () => boolean;
};
type Beat = Pick<RoleplayStoryBeat, 'id' | 'at' | 'title'>;
const keyOf = (beat: Pick<Beat, 'id' | 'at'>) => `${beat.id} ${beat.at}`;

/** Says so when the page was left and the job's scene was taken out of its story since. */
export function sayIfSceneGone(storyRef: StoryRef, beat: Beat): void {
  const left = leftPages.get(storyRef);
  if (!left || left.isElsewhere()) return;
  if (!storyRef.current.some(entry => keyOf(entry) === keyOf(beat))) {
    sayStorySceneGone(beat.title.trim());
  }
}

/** From now on `page.storyRef` reads the story as it is at that moment. Undone if it opens again. */
export function storyPageLeft(page: StoryPage): () => void {
  const { storyRef, sessionRef } = page;
  let own = storyRef.current ?? [];
  // What this page saved last is stored a moment later.
  let storing = false;
  const store = () => {
    storing = true;
    scheduleAfterCommit(() => (storing = false));
  };
  store();
  const isElsewhere = () => anotherStoryStored(sessionRef.current, own);
  leftPages.set(storyRef, {
    isElsewhere,
    began: new Map(own.map(beat => [keyOf(beat), beat])),
    save: patch => {
      if (openPage) {
        openPage.updateToolSettings(patch);
        return;
      }
      if (patch.story) own = patch.story;
      page.updateToolSettings(patch);
      store();
    },
  });
  Object.defineProperty(storyRef, 'current', {
    configurable: true,
    enumerable: true,
    get: () => ((storing && !openPage) || isElsewhere() ? own : storyNow().story),
    set: (story: RoleplayStoryBeat[]) => {
      own = story;
    },
  });
  return () => {
    leftPages.delete(storyRef);
    Object.defineProperty(storyRef, 'current', {
      configurable: true,
      enumerable: true,
      writable: true,
      value: own,
    });
  };
}

/** What a job wrote for a scene from its words: a scene whose words changed since keeps its own. */
const WRITTEN = [
  'prompt',
  'stillBrief',
  'textEdited',
  'stillWriteInterrupted',
  'promptCheck',
] as const;

const wordsOf = (beat: RoleplayStoryBeat) =>
  JSON.stringify([beat.title.trim(), beat.blurb.trim(), beat.prompt?.trim() || '']);

/**
 * A left page's change to the story. `settle` brings a changed scene up to date with the Gallery.
 * The titles of scenes whose new words were not used are returned.
 */
export function saveFromLeftPage(
  storyRef: StoryRef,
  patch: Partial<RoleplayToolCache>,
  settle: (beat: RoleplayStoryBeat, isOpen: boolean) => RoleplayStoryBeat
): string[] {
  const left = leftPages.get(storyRef);
  if (!left) return [];
  const { activeSessionId, ...next } = patch;
  if (activeSessionId) console.warn('Story: a page that was left opens no story:', activeSessionId);
  const notUsed: string[] = [];
  // Facts through an earlier scene than the ones there now.
  const facts = loadToolSettings('roleplay', DEFAULT_ROLEPLAY_TOOL_CACHE).storyFacts;
  if (next.storyFacts && facts && facts.throughAt > next.storyFacts.throughAt) {
    delete next.storyFacts;
  }
  if (next.bio) {
    next.story?.forEach(beat => left.began.set(keyOf(beat), beat));
  } else if (next.story) {
    const now = storyRef.current;
    const find = (story: readonly RoleplayStoryBeat[], beat: RoleplayStoryBeat) =>
      story.find(entry => keyOf(entry) === keyOf(beat));
    const rewritten = (beat: RoleplayStoryBeat) => {
      const began = left.began.get(keyOf(beat));
      return Boolean(began) && wordsOf(began!) !== wordsOf(beat);
    };
    const story = next.story.map(beat => {
      const before = find(now, beat);
      if (before === beat) return beat;
      let result = beat;
      if (before && rewritten(before) && beat.prompt !== before.prompt) {
        notUsed.push(before.title.trim());
        result = { ...beat };
        for (const field of WRITTEN) Object.assign(result, { [field]: before[field] });
        // No still was sent: the scene waits for its own words as before.
        if (beat.promptId === before.promptId) result.stillStatus = before.stillStatus;
      } else {
        left.began.set(keyOf(beat), beat);
      }
      return settle(result, Boolean(openPage));
    });
    // Taken out because it couldn't be written: not if it has other words now.
    now.forEach((beat, at) => {
      if (!find(story, beat) && rewritten(beat)) story.splice(at, 0, beat);
    });
    next.story = story;
  }
  if (Object.keys(next).length > 0) left.save(next);
  return notUsed;
}

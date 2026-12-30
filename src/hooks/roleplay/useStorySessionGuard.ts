'use client';

import { useCallback, useEffect, useRef, type MutableRefObject } from 'react';
import {
  anotherStoryStored,
  isStoredWithoutId,
  saveFromLeftPage,
  storyPageLeft,
  storyPageOpened,
} from '@/hooks/roleplay/story-page-left';
import { pushSystemTrayMessage } from '@/lib/app/system-tray-messages';
import type { RoleplayToolCache } from '@/lib/play/settings';
import { sayStoryWordsNotUsed } from '@/lib/story/late-send';
import { settledLateScene } from '@/lib/story/late-scene';
import type { RoleplayStoryBeat } from '@/lib/story/roleplay';
import { guardStoryForSession } from '@/lib/story/session-guard';

const STORY_FIELDS = ['story', 'bio', 'rejectedScenes', 'storyFacts', 'activeSessionId'] as const;

/** The one scene a patch adds, changes or takes out; undefined if it isn't about one scene. */
function patchedScene(
  patch: Partial<RoleplayToolCache>,
  story: RoleplayStoryBeat[]
): RoleplayStoryBeat | undefined {
  if (!patch.story) return story.find(beat => beat.at === patch.storyFacts?.throughAt);
  const same = (a: RoleplayStoryBeat, b: RoleplayStoryBeat) => a.id === b.id && a.at === b.at;
  // The Cast's id is put on when a story is saved: no change.
  const words = (beat: RoleplayStoryBeat) => JSON.stringify({ ...beat, castId: undefined });
  const next = patch.story;
  const changed = [
    ...next.filter(beat => {
      const before = story.find(entry => same(entry, beat));
      return !before || words(before) !== words(beat);
    }),
    ...story.filter(beat => !next.some(entry => same(entry, beat))),
  ];
  return changed.length === 1 ? changed[0] : undefined;
}

/**
 * Story's `updateToolSettings`, guarded per session (story-session-guard.ts):
 * - A patch that moves Story to another session (a Cast switch) points the reel ref at the new
 *   session's scenes at once. Before, the ref kept the old lead's reel until the next render,
 *   and a Gallery sync in between patched her finished still into "the" story — the new lead's.
 * - Every story written is stamped with the session's Cast; a scene stamped for another Cast is
 *   dropped, never saved into this Cast's session.
 * - Once the page was left, what a job still running there writes goes onto the story as it is then
 *   (story-page-left.ts), and only while this page's story is the open one. Otherwise it would
 *   replace the story opened since.
 */
export function useStorySessionGuard(input: {
  activeSessionId: string | undefined;
  storyRef: MutableRefObject<RoleplayStoryBeat[]>;
  /** The stored story is on the page. */
  mounted: boolean;
  updateToolSettings: (patch: Partial<RoleplayToolCache>) => void;
  /** Called when the session changes (scene cards rolled for the old lead go). */
  onSessionChange?: () => void;
}): {
  updateToolSettings: (patch: Partial<RoleplayToolCache>) => void;
  /** The session Story is on now (ahead of state): async writers compare it before writing. */
  sessionRef: MutableRefObject<string | undefined>;
} {
  const { storyRef, mounted, updateToolSettings, onSessionChange } = input;
  const sessionRef = useRef(input.activeSessionId);
  const onSessionChangeRef = useRef(onSessionChange);
  useEffect(() => {
    onSessionChangeRef.current = onSessionChange;
  }, [onSessionChange]);
  useEffect(() => {
    // Hydration and other pages' writes reach the page as state.
    const previous = sessionRef.current;
    if (previous !== input.activeSessionId) {
      sessionRef.current = input.activeSessionId;
      // A story getting its first id (the library save) is the same story.
      if (previous && input.activeSessionId) onSessionChangeRef.current?.();
    }
  }, [input.activeSessionId]);

  const leftRef = useRef(false);
  const openAgainRef = useRef<(() => void) | null>(null);
  /** Scenes already named in a notice. */
  const toldRef = useRef(new Set<string>());

  const write = useCallback(
    (patch: Partial<RoleplayToolCache>) => {
      const previous = sessionRef.current;
      const switching =
        'activeSessionId' in patch && (patch.activeSessionId || undefined) !== previous;
      if (switching) {
        sessionRef.current = patch.activeSessionId || undefined;
      }
      let next = patch;
      if (patch.story) {
        const guarded = guardStoryForSession(patch.story, sessionRef.current);
        if (guarded.dropped.length > 0) {
          console.warn(
            'Story: kept another Cast’s scenes out of this session:',
            sessionRef.current,
            guarded.dropped.map(beat => beat.title)
          );
        }
        if (guarded.story !== patch.story) {
          next = { ...patch, story: guarded.story };
        }
      }
      // What else runs in this step reads these scenes, not the ones they replaced: jobs of several
      // scenes can end together.
      if (next.story) {
        storyRef.current = next.story;
      }
      if (switching) {
        // A story getting its first id (the library save) is the same story.
        if (previous && sessionRef.current) onSessionChangeRef.current?.();
      }
      updateToolSettings(next);
    },
    [storyRef, updateToolSettings]
  );

  const guarded = useCallback(
    (patch: Partial<RoleplayToolCache>) => {
      const previous = sessionRef.current;
      // The save on leaving gives a story its first id. Without it the listed story and the open
      // one were two, and a job's result found neither.
      if (
        leftRef.current &&
        !previous &&
        patch.activeSessionId &&
        Object.keys(patch).length === 1 &&
        isStoredWithoutId(storyRef.current, patch.activeSessionId)
      ) {
        write(patch);
        return;
      }
      if (
        leftRef.current &&
        STORY_FIELDS.some(field => field in patch) &&
        anotherStoryStored(previous, storyRef.current)
      ) {
        const scene = patchedScene(patch, storyRef.current);
        const key = scene ? `${scene.id} ${scene.at}` : '';
        if (!toldRef.current.has(key)) {
          toldRef.current.add(key);
          const title = scene?.title.trim();
          pushSystemTrayMessage({
            text: `Another story was opened, so ${title ? `“${title}”` : 'the story'} was not updated.`,
            ttlMs: 20_000,
            always: true,
          });
        }
        return;
      }
      if (leftRef.current && STORY_FIELDS.some(field => field in patch)) {
        saveFromLeftPage(storyRef, patch, settledLateScene).forEach(sayStoryWordsNotUsed);
        return;
      }
      write(patch);
    },
    [storyRef, write]
  );

  const writeRef = useRef(write);
  useEffect(() => {
    writeRef.current = write;
  }, [write]);
  useEffect(() => {
    openAgainRef.current?.();
    openAgainRef.current = null;
    leftRef.current = false;
    return () => {
      leftRef.current = true;
      openAgainRef.current = storyPageLeft({
        storyRef,
        sessionRef,
        updateToolSettings: patch => writeRef.current(patch),
      });
    };
  }, [storyRef]);
  useEffect(() => {
    if (!mounted) return;
    return storyPageOpened({ storyRef, sessionRef, updateToolSettings: guarded });
  }, [guarded, mounted, storyRef]);
  return { updateToolSettings: guarded, sessionRef };
}

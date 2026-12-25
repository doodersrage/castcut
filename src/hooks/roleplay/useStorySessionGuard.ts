'use client';

import { useCallback, useEffect, useRef, type MutableRefObject } from 'react';
import { pushSystemTrayMessage } from '@/lib/app/system-tray-messages';
import { DEFAULT_ROLEPLAY_TOOL_CACHE, type RoleplayToolCache } from '@/lib/play/settings';
import { loadToolSettings } from '@/lib/settings/cache';
import type { RoleplayStoryBeat } from '@/lib/story/roleplay';
import { guardStoryForSession } from '@/lib/story/session-guard';

const STORY_FIELDS = ['story', 'bio', 'rejectedScenes', 'storyFacts', 'activeSessionId'] as const;

/** The stored draft is another story than this page's: `sessionId` and `story`. */
export function anotherStoryStored(
  sessionId: string | undefined,
  story: RoleplayStoryBeat[]
): boolean {
  const draft = loadToolSettings('roleplay', DEFAULT_ROLEPLAY_TOOL_CACHE);
  const own = sessionId?.trim() || undefined;
  const stored = draft.activeSessionId?.trim() || undefined;
  if (own === stored) return false;
  if (own && stored) return true;
  // One of them has no id yet: the same story if they share a scene.
  return !(draft.story ?? []).some(entry =>
    story.some(beat => beat.id === entry.id && beat.at === entry.at)
  );
}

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
 * - Once the page was left, what a job still running there writes is saved only while the stored
 *   draft is this page's story. Otherwise it would replace the story opened since.
 */
export function useStorySessionGuard(input: {
  activeSessionId: string | undefined;
  storyRef: MutableRefObject<RoleplayStoryBeat[]>;
  updateToolSettings: (patch: Partial<RoleplayToolCache>) => void;
  /** Called when the session changes (scene cards rolled for the old lead go). */
  onSessionChange?: () => void;
}): {
  updateToolSettings: (patch: Partial<RoleplayToolCache>) => void;
  /** The session Story is on now (ahead of state): async writers compare it before writing. */
  sessionRef: MutableRefObject<string | undefined>;
} {
  const { storyRef, updateToolSettings, onSessionChange } = input;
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
  /** Scenes already named in a notice. */
  const toldRef = useRef(new Set<string>());
  useEffect(() => {
    leftRef.current = false;
    return () => {
      leftRef.current = true;
    };
  }, []);

  const guarded = useCallback(
    (patch: Partial<RoleplayToolCache>) => {
      const previous = sessionRef.current;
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
  return { updateToolSettings: guarded, sessionRef };
}

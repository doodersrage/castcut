'use client';

import { useCallback, useEffect, useRef, type MutableRefObject } from 'react';
import { loseWithUndo } from '@/components/ui/confirm-loss';
import { DEFAULT_ROLEPLAY_TOOL_CACHE } from '@/lib/play/settings';
import { loadToolSettings } from '@/lib/settings/cache';
import { patchRoleplayStoryBeat, type RoleplayStoryBeat } from '@/lib/story/roleplay';
import { storedStorySessionId } from '@/lib/story/roleplay-library';
import { isInGallery, saySceneTake } from '@/lib/story/scene-take-notices';
import {
  putSceneTakeBack,
  removeSceneTake,
  SCENE_AT_WORK,
  type RemovedTake,
  type SceneTakeKind,
} from '@/lib/story/scene-takes';
import { storyStartOverUndo } from '@/lib/story/start-over-undo';

type StoryPage = {
  storyRef: MutableRefObject<RoleplayStoryBeat[]>;
  /** The session Story is on now (useStorySessionGuard), read when an Undo runs. */
  sessionRef: MutableRefObject<string | undefined>;
  updateToolSettings: (patch: { story: RoleplayStoryBeat[] }) => void;
};

/** The open Story page: an Undo from before Story was left and opened again goes through it. */
let openPage: StoryPage | null = null;

/**
 * "Remove this still" and "Remove this clip" on a scene's card, for desk and phone Story, each
 * with an Undo while its notice shows (scene-takes.ts has the rules).
 */
export function useStoryTakeRemoval({
  storyRef,
  sessionRef,
  updateToolSettings,
  atWork,
}: StoryPage & {
  /** Something is being made on this scene. */
  atWork: (beat: RoleplayStoryBeat) => boolean;
}): (beat: RoleplayStoryBeat, kind: SceneTakeKind) => Promise<void> {
  const atWorkRef = useRef(atWork);
  useEffect(() => {
    atWorkRef.current = atWork;
  }, [atWork]);
  useEffect(() => {
    const page: StoryPage = { storyRef, sessionRef, updateToolSettings };
    openPage = page;
    return () => {
      if (openPage === page) openPage = null;
    };
  }, [sessionRef, storyRef, updateToolSettings]);

  return useCallback(
    async (seen, kind) => {
      const of = (story: RoleplayStoryBeat[]) =>
        story.find(entry => entry.id === seen.id && entry.at === seen.at);
      const own: StoryPage = { storyRef, sessionRef, updateToolSettings };
      const write = (
        page: StoryPage,
        story: RoleplayStoryBeat[],
        patch: Partial<RoleplayStoryBeat>
      ) => {
        const next = patchRoleplayStoryBeat(story, seen, patch);
        page.updateToolSettings({ story: next });
        page.storyRef.current = next;
      };
      const session = sessionRef.current;
      /** As the scene is at this moment. Null: nothing to remove, or it was said why not. */
      const removal = () => {
        const now = sessionRef.current === session ? of(storyRef.current) : undefined;
        if (!now) return null;
        const found = atWorkRef.current(now)
          ? { refused: SCENE_AT_WORK }
          : removeSceneTake(now, kind, seen);
        if (found?.refused === undefined) return found;
        saySceneTake(found.refused);
        return null;
      };
      const first = removal();
      if (!first) return;
      const { take, index } = first.removed;
      const what = `${kind} ${index + 1} from “${seen.title}”`;
      // One that failed has no picture to stay.
      const kept = () => Boolean(take.url) && isInGallery(take.id);
      const stays = kept() ? 'It stays in the Gallery.' : '';
      const notBack = (why: string) =>
        saySceneTake(`${why}${kept() ? " It's in the Gallery." : ''}`);

      let removed: RemovedTake | null = null;
      await loseWithUndo({
        act: () => {
          const found = removal();
          removed = found?.removed ?? null;
          if (found) write(own, storyRef.current, found.patch);
        },
        succeeded: () => removed !== null,
        undo: storyStartOverUndo({
          clearedOn: session,
          openSessions: () => [(openPage ?? own).sessionRef.current, storedStorySessionId()],
          restore: () => {
            const page = openPage ?? own;
            const story = openPage
              ? openPage.storyRef.current
              : (loadToolSettings('roleplay', DEFAULT_ROLEPLAY_TOOL_CACHE).story ?? []);
            const now = of(story);
            if (!removed) return;
            if (!now) return notBack(`Couldn't put the ${kind} back: its scene is gone.`);
            const patch = putSceneTakeBack(now, removed);
            if (patch === 'full') {
              return notBack(
                `“${now.title}” already has 8 ${kind}s, so this one was not put back.`
              );
            }
            if (patch) write(page, story, patch);
          },
          refuse: () => notBack(`Couldn't put the ${kind} back: another story is open.`),
        }),
        text: [`Removed ${what}.`, stays].filter(Boolean).join(' '),
        ask: {
          what: 'Remove',
          lost: [what],
          kept: [stays, "It can't be put back on the scene."].filter(Boolean).join(' '),
          confirmLabel: `Remove ${kind}`,
          testId: 'story-remove-take-question',
        },
      });
    },
    [sessionRef, storyRef, updateToolSettings]
  );
}

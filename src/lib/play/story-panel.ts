/**
 * Story's pinned panel, slimmed (owner's UI brief, 2026-12-11, item 1): what stays in the panel
 * kept at the bottom of the screen, and what moves behind its one "Story options" control. Desk
 * and phone read the same lists, so the two pages can't drift apart.
 *
 * - Pinned: the progress, the roll ("Roll four scenes"), the write-in box ("Or write what happens
 *   next") and "Undo last scene". Nothing else, so the newest scene's picture fits above it.
 * - Story options: "Each scene makes", Story settings, Download, Save poster and "Start the story
 *   over" (a destructive control kept apart from Undo, item 2; it still asks first).
 *
 * Phone Story has no Download or Save poster (it never had), so its options leave them out.
 * Pure.
 */
import type { RoleplayStoryPhase } from '../story/roleplay';

export type StoryPinnedItem = 'progress' | 'roll' | 'write-in' | 'undo';
export type StoryOptionItem = 'scene-output' | 'settings' | 'download' | 'poster' | 'start-over';

export type StoryPanelInput = {
  surface: 'desk' | 'phone';
  phase: RoleplayStoryPhase;
  /** Scenes in the story so far. */
  sceneCount: number;
  /** The write-in box can be used (a bible, nothing blocking the queue). */
  canWriteIn: boolean;
  /** The empty story's start card already offers the roll. */
  hideRoll?: boolean;
};

export type StoryPanelItems = { pinned: StoryPinnedItem[]; options: StoryOptionItem[] };

export function storyPanelItems(input: StoryPanelInput): StoryPanelItems {
  const ended = input.phase === 'complete';
  const hasScenes = input.sceneCount > 0;
  const pinned: StoryPinnedItem[] = ['progress'];
  if (!ended && !input.hideRoll) pinned.push('roll');
  if (!ended && input.canWriteIn) pinned.push('write-in');
  if (hasScenes) pinned.push('undo');
  const options: StoryOptionItem[] = [];
  // How the next scenes are made: nothing comes next once the ending is picked.
  if (!ended) options.push('scene-output', 'settings');
  if (hasScenes && input.surface === 'desk') options.push('download', 'poster');
  if (hasScenes) options.push('start-over');
  return { pinned, options };
}

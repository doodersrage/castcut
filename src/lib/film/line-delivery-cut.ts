'use client';

/**
 * Cut's side of line delivery (line-delivery.ts): for each still with a line, its Scene's script
 * (the Scene's fromScript link) gives the parenthetical written above that line, and whether the
 * script is an adult one. Scenes made before deliveries existed need nothing new: the link and
 * the script are enough.
 */

import { normalizeSavedScenes } from '../day/scenes';
import { loadSceneScriptStore } from '../day/scene-script-store-client';
import { DEFAULT_SCENE_TOOL_CACHE } from '../play/settings';
import { loadToolSettings } from '../settings/cache';
import { cutLineNotesFrom, type CutLineNotes } from './line-delivery-notes';

export type { CutLineNotes };

export function cutLineNotes(lines: ReadonlyArray<{ key: string; text: string }>): CutLineNotes {
  return cutLineNotesFrom(
    lines,
    normalizeSavedScenes(loadToolSettings('scene', DEFAULT_SCENE_TOOL_CACHE).scenes),
    loadSceneScriptStore().scripts
  );
}

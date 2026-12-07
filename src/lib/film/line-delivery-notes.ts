/**
 * The script's notes on a cut's still lines (line-delivery.ts): for each line, its Scene's script
 * (the Scene's fromScript link) gives the parenthetical written above it, and whether the script is
 * an adult one. Pure: Cut's page passes its stores (line-delivery-cut.ts), the server its own
 * (cut-ready-server.ts).
 */
import type { SavedScene } from '../day/scenes';
import { scriptMoodIsAdult } from '../day/script-shots-llm';
import { parseScript, type ScriptScene } from '../script/parse';
import { splitCutRoomKey } from './cut-room';
import { scriptLineNote } from './line-delivery';

export type CutLineNotes = {
  /** Shot key → the script's note for its line. */
  notes: Record<string, string>;
  /** One of the lines comes from an adult script. */
  adult: boolean;
};

export function cutLineNotesFrom(
  lines: ReadonlyArray<{ key: string; text: string }>,
  scenes: readonly Pick<SavedScene, 'id' | 'fromScript'>[],
  scripts: ReadonlyArray<{ id: string; source: string; mood?: string | null }>
): CutLineNotes {
  const byId = new Map(scenes.map(scene => [scene.id, scene]));
  const scriptById = new Map(scripts.map(script => [script.id, script]));
  const parsed = new Map<string, Map<string, ScriptScene>>();
  const notes: Record<string, string> = {};
  let adult = false;
  for (const { key, text } of lines) {
    const { source, key: sceneId } = splitCutRoomKey(key);
    if (source !== 'scenes') continue;
    const link = byId.get(sceneId)?.fromScript;
    const script = link ? scriptById.get(link.scriptId) : undefined;
    if (!link || !script) continue;
    if (scriptMoodIsAdult(script.mood)) adult = true;
    let sceneMap = parsed.get(script.id);
    if (!sceneMap) {
      sceneMap = new Map(parseScript(script.source).scenes.map(scene => [scene.id, scene]));
      parsed.set(script.id, sceneMap);
    }
    const scriptScene = link.sceneId ? sceneMap.get(link.sceneId) : undefined;
    const note = scriptScene ? scriptLineNote(scriptScene, text) : undefined;
    if (note) notes[key] = note;
  }
  return { notes, adult };
}

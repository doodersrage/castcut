/** What changed in a script while a part of it was being cast, which takes minutes. Pure. */
import { parseScript } from '@/lib/script/parse';
import type { SavedScript } from './scene-scripts';
import { speakerKey } from './script-cast';

/** Whether the part still speaks in the script's text, and Who's who says this of it. */
export function partStands(
  script: Pick<SavedScript, 'source' | 'castMap'>,
  speaker: string,
  castId: string | null | undefined
): boolean {
  const key = speakerKey(speaker);
  return (
    script.castMap?.[key] === castId &&
    parseScript(script.source).scenes.some(scene =>
      scene.speakers.some(entry => speakerKey(entry) === key)
    )
  );
}

/** What casting says about parts and scripts that changed meanwhile. */
export function castMeanwhileNotes(input: {
  /** The script's name, when it was deleted or archived. */
  gone?: string;
  /** Made Cast members the script doesn't use. */
  unused: readonly string[];
  /** Parts not cast: changed before their turn. */
  skipped: readonly string[];
}): string[] {
  const why = 'the part was removed from the script, or Who’s who changed, meanwhile.';
  return [
    input.gone ? `“${input.gone}” was deleted or archived meanwhile: no more parts are cast.` : '',
    input.unused.length
      ? `In the Cast, but not in the script: ${input.unused.join(', ')} — ${why}`
      : '',
    input.skipped.length ? `Not cast: ${input.skipped.join(', ')} — ${why}` : '',
  ].filter(Boolean);
}

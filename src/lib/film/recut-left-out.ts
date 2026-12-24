/**
 * What a Re-cut leaves out, said before it starts (#780). A film's recipe (cut-recipe.ts) keeps
 * only some of the edit, so the new film can differ from the first one. The recipe says for sure
 * only a little of what it lost; the rest is named as "may", and only where this film can have had
 * it (a film of stills has no clip speed). Pure.
 */
import type { CutRecipe } from '../video/cut-recipe';

const counted = (count: number, one: string) => `${count} ${one}${count === 1 ? '' : 's'}`;

const listed = (items: readonly string[], last: 'and' | 'or') =>
  items.length < 2
    ? (items[0] ?? '')
    : `${items.slice(0, -1).join(', ')} ${last} ${items[items.length - 1]}`;

/** What this film's Re-cut leaves out for certain, and what it may leave out. */
export function recutLeftOut(recipe: Pick<CutRecipe, 'shots' | 'droppedShots'>): {
  sure: string[];
  maybe: string[];
} {
  const clips = recipe.shots.filter(shot => shot.kind === 'clip');
  // Kept as "custom" without the framings it goes from and to: the encode drops it.
  const moves = recipe.shots.filter(
    shot => shot.kind === 'still' && shot.motion === 'custom' && !(shot.moveFrom && shot.moveTo)
  ).length;
  const dropped = recipe.droppedShots ?? 0;
  // A kept voice took the clip's own sound out (level 0) and was itself not kept.
  const keptVoices = clips.some(shot => shot.volume === 0);
  return {
    sure: [
      ...(dropped > 0 ? [`${counted(dropped, 'shot')} kept only in the browser`] : []),
      ...(moves > 0 ? [`the from… to… move on ${counted(moves, 'still')}`] : []),
    ],
    maybe: [
      'subtitles',
      'narration',
      ...(keptVoices ? ['kept voices'] : []),
      ...(clips.length ? ['clip speed', 'level points'] : []),
      'overlays',
      'shot colours',
      'end credits',
      'other edits',
    ],
  };
}

/** The question before a Re-cut. `inCut`: asked on Cut itself, so it doesn't offer to open it. */
export function recutQuestion(
  recipe: Pick<CutRecipe, 'shots' | 'droppedShots'>,
  options?: { inCut?: boolean }
): { title: string; body: string } {
  const { sure, maybe } = recutLeftOut(recipe);
  return {
    title: 'Re-cut without some of the edits?',
    body: [
      ...(sure.length ? [`Re-cut leaves out ${listed(sure, 'and')}.`] : []),
      `This film may ${sure.length ? 'also ' : ''}have had ${listed(maybe, 'or')}: Re-cut leaves them out${sure.length ? ' too' : ''}.`,
      options?.inCut
        ? 'To keep them, use Cut film here instead.'
        : 'To keep them, open Cut and cut the film again.',
    ].join('\n'),
  };
}

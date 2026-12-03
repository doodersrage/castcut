/**
 * A short's story shape: a hook in its first moment, a turn, a payoff in its last — scaled to how
 * many moments it has (2–12). Pure: the writer's instruction (premise.ts) and the plan's check
 * before it renders (does anything change between the first moment and the last?).
 */

/** Which moments carry the shape: by id (none under two moments). */
export type StoryShape = { hook: string; turn?: string; payoff: string };

export function storyShapeFor(ids: readonly string[]): StoryShape | null {
  if (ids.length < 2) return null;
  const hook = ids[0]!;
  const payoff = ids[ids.length - 1]!;
  if (ids.length < 3) return { hook, payoff };
  // About two thirds in: late enough to have built something, with room to land it.
  const at = Math.min(ids.length - 2, Math.max(1, Math.round((ids.length - 1) * (2 / 3))));
  return { hook, turn: ids[at]!, payoff };
}

/** The writer's instruction for the shape, naming the moments (empty under two moments). */
export function storyShapeLine(ids: readonly string[]): string {
  const shape = storyShapeFor(ids);
  if (!shape) return '';
  const middle = ids.length > 3 ? ' The moments between build towards it.' : '';
  return [
    `Give the short a story shape. "${shape.hook}" is the hook: it shows what she wants, or a question the short will answer.`,
    shape.turn
      ? `"${shape.turn}" is the turn: something changes — it goes wrong, someone arrives, she decides, or she finds out.${middle}`
      : '',
    `"${shape.payoff}" is the payoff: it answers the hook — what she gets, loses or learns — so the last moment is not like the first.`,
  ]
    .filter(Boolean)
    .join(' ');
}

const STOP = new Set(
  'a an the and or of in on at to with her his their she he they it its by for from into onto as is are was over under near while then'.split(
    ' '
  )
);

function words(text: string | undefined): Set<string> {
  return new Set(
    (text ?? '')
      .toLowerCase()
      .replace(/[^a-z0-9\s'-]/g, ' ')
      .split(/\s+/)
      .map(word => word.replace(/^'+|'+$/g, ''))
      .filter(word => word.length > 2 && !STOP.has(word))
  );
}

function overlap(a: Set<string>, b: Set<string>): number {
  if (!a.size || !b.size) return 0;
  let shared = 0;
  for (const word of a) if (b.has(word)) shared += 1;
  return shared / Math.min(a.size, b.size);
}

export type StoryArcNote = { changes: boolean; note: string };

/**
 * Does anything change between the first moment and the last? Read from their words: the same
 * place and the same action (most of the words shared) is a short that ends where it began. A
 * note to read, never a block. Null with fewer than two moments that say anything.
 */
export function storyArcCheck(
  moments: ReadonlyArray<{ beat?: string; setting?: string; title?: string }>
): StoryArcNote | null {
  const said = moments.filter(moment => moment.beat?.trim() || moment.title?.trim());
  if (said.length < 2) return null;
  const first = said[0]!;
  const last = said[said.length - 1]!;
  const samePlace =
    overlap(words(first.setting), words(last.setting)) >= 0.8 ||
    (!first.setting?.trim() && !last.setting?.trim());
  const sameAction =
    overlap(words(`${first.title} ${first.beat}`), words(`${last.title} ${last.beat}`)) >= 0.6;
  if (samePlace && sameAction) {
    return {
      changes: false,
      note: 'Its first and last moments look alike — the same place, doing the same thing — so the short may end where it began. A turn (something happens, someone arrives, she decides) and a last moment that answers the first give it a story.',
    };
  }
  return { changes: true, note: '' };
}

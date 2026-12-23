/**
 * A run's Castcut pack calls that failed (#606): the app then tried the slower way (a job in
 * ComfyUI's queue, or the picture read through the app), with only a warning in the server's log.
 * What it did says so in one line, counted by kind. The line is the only record: a run picked up
 * after a restart reads its counts back from it once, and adds to them. Pure.
 */
import { castcutNodesPath } from '../app/ui-labels';
import { castcutKindLabel } from '../castcut/nodes-setup';

const START = 'Castcut nodes failed during this run: ';
const END = `. The app tried the slower way each time, so those steps may have taken longer. Check the nodes in ${castcutNodesPath()}.`;

const isLine = (note: string) => note.startsWith(START);

/** The failed calls the run's line has, by the words it names each kind with; none: empty. */
export function runPackFallbacksSaid(notes: readonly string[]): Map<string, number> {
  const said = new Map<string, number>();
  const line = notes.find(isLine);
  if (!line) return said;
  for (const part of line.slice(START.length).split('. ')[0]!.split(', ')) {
    const [, words, count] = /^(.+) ×(\d+)$/.exec(part) ?? [];
    if (words) said.set(words, Number(count));
  }
  return said;
}

/**
 * The run's notes with the line saying `before` (what it said when this pass of the run started)
 * plus `failed` (this pass's, by kind). A new line goes first, so the page's limit on these notes
 * never drops it; one already there is changed where it stands. Null: nothing new to say.
 */
export function withRunPackFallbacks(
  notes: readonly string[],
  before: ReadonlyMap<string, number>,
  failed: ReadonlyMap<string, number>
): string[] | null {
  const counts = new Map(before);
  for (const [kind, count] of failed) {
    const words = castcutKindLabel(kind);
    counts.set(words, (counts.get(words) ?? 0) + count);
  }
  if (counts.size === 0) return null;
  const line = `${START}${[...counts].map(([words, count]) => `${words} ×${count}`).join(', ')}${END}`;
  const at = notes.findIndex(isLine);
  if (at < 0) return [line, ...notes];
  return notes[at] === line ? null : notes.map((note, i) => (i === at ? line : note));
}

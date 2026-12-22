/**
 * A run's Castcut pack calls that failed (#606): the work was still done, the slower way (a job in
 * ComfyUI's queue, or the picture read through the app), with only a warning in the server's log.
 * What it did says so in one line that names each kind once, however often it failed. The line is
 * the only record: a run picked up after a restart adds to the kinds it already names. Pure.
 */
import { castcutKindLabel } from '../castcut/nodes-setup';

const START = 'Castcut nodes failed during this run for: ';
const END =
  '. The slower way was used instead, so those steps may have taken longer. More in Settings → ComfyUI → Castcut nodes.';

/** The kinds a note names; null for any other note. */
function namedIn(note: string): string[] | null {
  return note.startsWith(START) && note.endsWith(END)
    ? note.slice(START.length, -END.length).split(', ')
    : null;
}

/**
 * The run's notes with the line naming `kinds` too — first, so the page's limit on these notes
 * never drops it — or null when there is nothing new to say.
 */
export function withRunPackFallbacks(
  notes: readonly string[],
  kinds: Iterable<string>
): string[] | null {
  const said = notes.flatMap(note => namedIn(note) ?? []);
  const all = new Set([...said, ...[...kinds].map(castcutKindLabel)]);
  if (all.size === said.length) return null;
  return [`${START}${[...all].join(', ')}${END}`, ...notes.filter(note => !namedIn(note))];
}

/**
 * Lines read aloud, remembered (narration-client.ts): Cut's read lines, narration and audio
 * description kept by what was read and in whose voice, so cutting again — after a reload, or the
 * next version of a 342-line episode — reuses them instead of reading every line again (a minute
 * or more each). Newest kept, the oldest dropped past the limit. The same list holds each talking
 * clip's speech span, with a limit of its own, so lines read never push a span out (#511: measured
 * again, an old "no speech" could shorten a shot of a cut already made).
 */

import { readBrowserValue, writeBrowserValue } from '../storage/browser-storage';

export const READ_LINES_KEY = 'film-read-lines';
/** How many lines are kept here, and as many speech spans beside them. */
export const READ_LINES_MAX = 4000;
/** A talking clip's speech span, as Cut keeps it (sqlite/read-lines.ts, the same). */
export const LINE_SPAN_KEY_PREFIX = 'line-span-v4:';

/** What was read (and in whose voice) → the clip's address, oldest first. */
export type ReadLines = Record<string, string>;

const isSpan = (key: string) => key.startsWith(LINE_SPAN_KEY_PREFIX);

/** How many of `list` count toward the lines' limit: all but the speech spans. */
export function countedReadLines(list: Readonly<ReadLines>): number {
  return Object.keys(list).filter(key => !isSpan(key)).length;
}

/** The newest `max` lines and the newest `max` speech spans, in the order kept. */
function newestReadLines(entries: Array<[string, string]>, max: number): ReadLines {
  const spans = entries.filter(([key]) => isSpan(key)).length;
  const drop = { spans: spans - max, lines: entries.length - spans - max };
  return Object.fromEntries(
    entries.filter(([key]) => drop[isSpan(key) ? 'spans' : 'lines']-- <= 0)
  );
}

export function normalizeReadLines(raw: unknown): ReadLines {
  if (!raw || typeof raw !== 'object') return {};
  return newestReadLines(
    Object.entries(raw as Record<string, unknown>).filter(
      (entry): entry is [string, string] =>
        Boolean(entry[0]) && typeof entry[1] === 'string' && Boolean(entry[1])
    ),
    READ_LINES_MAX
  );
}

export function withReadLine(
  list: ReadLines,
  key: string,
  url: string,
  max = READ_LINES_MAX
): ReadLines {
  const { [key]: _old, ...rest } = list;
  return newestReadLines([...Object.entries(rest), [key, url]], max);
}

export function loadReadLines(): ReadLines {
  return normalizeReadLines(readBrowserValue<unknown>(READ_LINES_KEY));
}

export function rememberReadLine(key: string, url: string): void {
  writeBrowserValue(READ_LINES_KEY, withReadLine(loadReadLines(), key, url));
}

/**
 * What each key was read as: the server's kept value first, then this browser's (stage 1,
 * narration lines). The same key holds the same read in both, so the choice never changes a film;
 * the server's comes first so every page and device cuts with one set of reads.
 */
export function pickReadLines(
  keys: readonly string[],
  server: Record<string, string>,
  browser: ReadLines
): Record<string, string> {
  const picked: Record<string, string> = {};
  for (const key of keys) {
    const value = server[key] || browser[key];
    if (value) picked[key] = value;
  }
  return picked;
}

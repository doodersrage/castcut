/**
 * A pass of the full adult check says which form of its questions it answered: this word among the
 * questions of a gate answer, or AGE_PASS_REASON under a file's own name. One without it is from an
 * earlier version and is no answer: the picture is asked about once more on its way out. The stored
 * rows stay as they are; older versions pass over the word.
 */
export const AGES_READ = 'ages';
export const AGE_PASS_REASON = 'the adult check passed it, ages read';
const EARLIER_AGE_PASS_REASON = 'the adult check passed it';

/** Is this stored check a pass on age from before (AGES_READ)? */
export function isEarlierAgePass(row: { state: string; reason: string | null }): boolean {
  if (row.state !== 'clear') return false;
  return row.reason === EARLIER_AGE_PASS_REASON || askedAboutAgeBefore(row.reason);
}

/** Do the questions this gate answer names include age, asked before (AGES_READ)? */
export function askedAboutAgeBefore(reason: string | null): boolean {
  const asked = /^asked=([^|]*)\|/.exec(reason ?? '')?.[1]?.split(',') ?? [];
  return !asked.includes(AGES_READ) && (asked.includes('age') || asked.includes('frames'));
}

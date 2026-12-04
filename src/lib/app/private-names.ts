/**
 * Real Cast names (from a user's data copy) must never reach the repo or a pull request
 * (scripts/check-private-names.mts). The names themselves are never in the repo: CI reads them
 * from a secret, a checkout from a git-ignored file. Pure.
 */

/** The names to look for: one per line or comma-separated; blanks, comments and short ones out. */
export function parsePrivateNames(text: string | undefined | null): string[] {
  return [
    ...new Set(
      String(text ?? '')
        .split(/[\n,]/)
        .map(name => name.trim())
        .filter(name => name.length >= 3 && !name.startsWith('#'))
        .map(name => name.toLowerCase())
    ),
  ];
}

const escape = (value: string) => value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/**
 * Where a name appears as a whole word (any case; a name of several words with any spacing):
 * "Lana" in "Lana's" or "Lanas" counts, in "planar" it doesn't. A name just after an escape in
 * source ("\\nLANA" in a string) counts too: the escape's letter isn't part of the word.
 */
export function findPrivateNames(
  text: string,
  names: readonly string[]
): Array<{ line: number; name: string }> {
  if (!names.length || !text) return [];
  const patterns = names.map(
    name =>
      [
        name,
        new RegExp(
          `(?:(?<=\\\\[nrt])|(?<![\\p{L}\\p{N}_]))${name.split(/\s+/).map(escape).join('\\s+')}(?:e?s)?(?![\\p{L}\\p{N}_])`,
          'iu'
        ),
      ] as const
  );
  const out: Array<{ line: number; name: string }> = [];
  text.split('\n').forEach((line, index) => {
    for (const [name, pattern] of patterns) {
      if (pattern.test(line)) out.push({ line: index + 1, name });
    }
  });
  return out;
}

/** A name as a log may show it: its first letter, the rest hidden. */
export function maskedName(name: string): string {
  return `${name.slice(0, 1)}${'*'.repeat(Math.max(2, name.length - 1))}`;
}

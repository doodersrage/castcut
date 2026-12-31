/**
 * Names in a person's own saved lists (My pose packs, saved directions): a name already used gets
 * a number ("Gym day 2") instead of replacing the entry that has it (#765), as Cut versions do.
 */

const nameKey = (name: string) => name.trim().toLowerCase();

/** At most `max` characters, without half an emoji at the end. */
const cut = (name: string, max: number) =>
  name
    .trim()
    .slice(0, max)
    .replace(/[\uD800-\uDBFF]$/, '')
    .trimEnd();

/** `name` with number `n`, the name shortened so the number stays within `max` characters. */
function numbered(name: string, n: number, max: number): string {
  const number = ` ${n}`;
  return `${cut(name, max - number.length)}${number}`;
}

/** `name`, or the first of "name 2", "name 3"… that `used` doesn't have, ignoring capitals. */
export function freeName(used: Iterable<string>, name: string, max: number): string {
  const taken = new Set(Array.from(used, nameKey));
  let free = cut(name, max);
  for (let n = 2; taken.has(nameKey(free)); n += 1) free = numbered(name, n, max);
  return free;
}

/** Whether `entry` is `name`, or `name` as {@link freeName} numbers it, ignoring capitals. */
function isNameOrNumbered(entry: string, name: string, max: number): boolean {
  const key = nameKey(entry);
  const n = Number(/ ([1-9]\d*)$/.exec(key)?.[1]);
  return key === nameKey(cut(name, max)) || (n > 1 && key === nameKey(numbered(name, n, max)));
}

/**
 * The entry that makes saving under `name` again add nothing: one that `isSame`, under that name
 * or that name with a number. Only when the name itself is taken: with just "Take 2" there,
 * "Take" is a name of its own.
 */
export function findSaved<T extends { name: string }>(
  entries: readonly T[],
  name: string,
  max: number,
  isSame: (entry: T) => boolean
): T | undefined {
  const key = nameKey(cut(name, max));
  if (!entries.some(entry => nameKey(entry.name) === key)) return undefined;
  return entries.find(entry => isNameOrNumbered(entry.name, name, max) && isSame(entry));
}

/**
 * Whether two entries hold the same. Ids inside don't count, nor does a number's last digits: a
 * 3D pose's change a little each time it is read.
 */
export function sameContent(a: unknown, b: unknown): boolean {
  const text = (content: unknown) =>
    JSON.stringify(content, (key, value) =>
      key === 'id' ? undefined : typeof value === 'number' ? Math.round(value * 1e6) : value
    );
  return text(a) === text(b);
}

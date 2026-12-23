/**
 * A save made before the browser's saved work has loaded (#722). Stores save their whole list or
 * record, so that value was built without what is stored: written as it is, it replaced it. Only
 * what the save changed, against what its maker could see, goes onto the stored value.
 */

type Rec = Record<string, unknown>;

const isRecord = (value: unknown): value is Rec =>
  typeof value === 'object' && value !== null && !Array.isArray(value);
const same = (a: unknown, b: unknown) => a === b || JSON.stringify(a) === JSON.stringify(b);
const idOf = (value: unknown): string | null =>
  isRecord(value) && typeof value.id === 'string' ? value.id : null;
/** What stores name a list's items by besides `id`, the likeliest first. */
const NAMING_FIELDS = ['promptId', 'jobId', 'entryId', 'key', 'token', 'href', 'url', 'name'];

/** The field that names every item, each differently within its own list; null when none does. */
function namingField(lists: unknown[][]): string | null {
  if (lists.every(list => list.every(item => idOf(item) !== null))) return 'id';
  const names = (field: string) =>
    lists.every(list => {
      const seen = new Set(list.map(item => (isRecord(item) ? item[field] : undefined)));
      return seen.size === list.length && [...seen].every(name => typeof name === 'string' && name);
    });
  return NAMING_FIELDS.find(names) ?? null;
}
const isEmpty = (value: unknown) =>
  value === undefined ||
  value === null ||
  value === false ||
  value === '' ||
  value === 0 ||
  (Array.isArray(value) && value.length === 0) ||
  (isRecord(value) && Object.keys(value).length === 0);

/** A part of an edit that wasn't added: what is stored for it was changed or deleted later. */
export type OlderPart = { path: string[]; value?: unknown; removed?: true };
/** When the edit was made, and where to put the parts of it that are older than what is stored. */
export type EditAge = {
  at: number;
  /** What is stored was changed after the edit (its nearest `updatedAt` says so). */
  storedLater?: boolean;
  path?: string[];
  older: OlderPart[];
};

const stampOf = (value: unknown): number | undefined =>
  isRecord(value) && typeof value.updatedAt === 'number' ? value.updatedAt : undefined;
/** The age for a record: by its own stamps where it has them, else as what it stands in. */
function ageOf(age: EditAge | undefined, base: unknown, edited: unknown, stored: unknown) {
  const kept = stampOf(stored);
  if (!age || kept === undefined) return age;
  const mine = stampOf(edited);
  const at = mine !== undefined && mine !== stampOf(base) ? mine : age.at;
  return { ...age, storedLater: kept > at };
}
const inside = (age: EditAge | undefined, name: string): EditAge | undefined =>
  age && { ...age, path: [...(age.path ?? []), name] };
const noteOlder = (age: EditAge, part: Omit<OlderPart, 'path'>) =>
  void age.older.push({ path: age.path ?? [], ...part });
/** Said by a save about itself: no edit of the user's. */
const isStamp = (field: string, value: unknown) =>
  typeof value === 'number' && (field === 'rev' || /At$/.test(field));

function withListEdits(
  base: unknown[],
  edited: unknown[],
  stored: unknown[],
  keyOf: (item: unknown) => string,
  mergeItem: (base: unknown, edited: unknown, stored: unknown, age?: EditAge) => unknown,
  age?: EditAge
): unknown[] {
  const byKey = (list: unknown[]) => new Map(list.map(item => [keyOf(item), item]));
  const before = byKey(base);
  const now = byKey(edited);
  const have = byKey(stored);
  // Taken off in the edit: seen before it, and not in it.
  const kept = stored
    .filter(item => {
      const key = keyOf(item);
      if (now.has(key) || !before.has(key)) return true;
      const its = ageOf(inside(age, key), undefined, undefined, item);
      if (!its?.storedLater || same(before.get(key), item)) return false;
      noteOlder(its, { removed: true });
      return true;
    })
    .map(item => {
      const key = keyOf(item);
      return now.has(key) ? mergeItem(before.get(key), now.get(key), item, inside(age, key)) : item;
    });
  // New in the edit. Seen before it and gone from the stored list: deleted since, and stays so.
  const added = edited.filter(item => {
    const key = keyOf(item);
    if (have.has(key)) return false;
    if (!before.has(key)) return true;
    if (age && !same(before.get(key), item)) noteOlder(inside(age, key)!, { value: item });
    return false;
  });
  // Lists take a new item first or last: where it stands in the edited one.
  return added.length > 0 && edited[0] === added[0] ? [...added, ...kept] : [...kept, ...added];
}

/** Whether a stored value is what a saved one says it should be: a list, a record, a plain value. */
export function sameShape(stored: unknown, saved: unknown): boolean {
  if (stored === undefined || stored === null || saved === undefined || saved === null) return true;
  return Array.isArray(stored) === Array.isArray(saved) && isRecord(stored) === isRecord(saved);
}

/**
 * `stored` with what changed between `base` (what could be seen when the edit was made; undefined
 * when nothing could) and `edited`. With no base, the edit's empty values say nothing, and of two
 * copies of a record the newer stands. With an `age`, a field changed on both sides, and later in
 * the stored one, stays as stored, and the edit's goes into `age.older`.
 */
export function withEarlyEdit(
  base: unknown,
  edited: unknown,
  stored: unknown,
  age?: EditAge
): unknown {
  if (stored === undefined || stored === null) return edited;
  if (same(base, edited) || same(edited, stored)) return stored;
  const its = ageOf(age, base, edited, stored);
  if (Array.isArray(edited) && Array.isArray(stored)) {
    const seen = Array.isArray(base) ? base : [];
    const field = namingField([seen, edited, stored]);
    if (field) {
      const nameOf = (item: unknown) => String((item as Rec)[field]);
      return withListEdits(seen, edited, stored, nameOf, withEarlyEdit, its);
    }
    // Plain values, or items nothing names: an item is itself. Only what the edit saw and took
    // out goes; everything else of both sides stays.
    const itself = (item: unknown) => JSON.stringify(item) ?? '';
    return withListEdits(seen, edited, stored, itself, (_base, item) => item);
  }
  if (isRecord(edited) && isRecord(stored)) {
    if (
      base === undefined &&
      typeof edited.updatedAt === 'number' &&
      typeof stored.updatedAt === 'number' &&
      idOf(edited) !== null
    ) {
      if (edited.updatedAt > stored.updatedAt) return edited;
      if (its) noteOlder(its, { value: edited });
      return stored;
    }
    const seen = isRecord(base) ? base : {};
    const next: Rec = { ...stored };
    let changed = false;
    for (const [key, value] of Object.entries(edited)) {
      // Not changed by the edit, and not stored: a default the store filled in.
      if (!(key in stored) && key in seen && same(seen[key], value)) continue;
      if (its?.storedLater && isStamp(key, value) && isStamp(key, stored[key])) continue;
      next[key] = withEarlyEdit(seen[key], value, stored[key], inside(its, key));
      changed ||= !same(next[key], stored[key]);
    }
    for (const key of Object.keys(seen)) {
      if (key in edited || !(key in stored)) continue;
      if (its?.storedLater && !same(seen[key], stored[key])) {
        noteOlder(inside(its, key)!, { removed: true });
        continue;
      }
      delete next[key];
      changed = true;
    }
    // Later than the copy it was added to, so that one doesn't win over it elsewhere.
    if (its?.storedLater && changed) next.updatedAt = stampOf(stored)! + 1;
    return next;
  }
  if (base === undefined && isEmpty(edited)) return stored;
  if (its?.storedLater && (base === undefined || !same(base, stored))) {
    noteOlder(its, { value: edited });
    return stored;
  }
  return edited;
}

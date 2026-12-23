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

function withListEdits(
  base: unknown[],
  edited: unknown[],
  stored: unknown[],
  keyOf: (item: unknown) => string,
  mergeItem: (base: unknown, edited: unknown, stored: unknown) => unknown
): unknown[] {
  const byKey = (list: unknown[]) => new Map(list.map(item => [keyOf(item), item]));
  const before = byKey(base);
  const now = byKey(edited);
  const have = byKey(stored);
  // Taken off in the edit: seen before it, and not in it.
  const kept = stored
    .filter(item => now.has(keyOf(item)) || !before.has(keyOf(item)))
    .map(item => {
      const key = keyOf(item);
      return now.has(key) ? mergeItem(before.get(key), now.get(key), item) : item;
    });
  // New in the edit, or changed there and gone from the stored list since.
  const added = edited.filter(item => {
    const key = keyOf(item);
    return !have.has(key) && !(before.has(key) && same(before.get(key), item));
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
 * copies of a record the newer stands.
 */
export function withEarlyEdit(base: unknown, edited: unknown, stored: unknown): unknown {
  if (stored === undefined || stored === null) return edited;
  if (same(base, edited)) return stored;
  if (Array.isArray(edited) && Array.isArray(stored)) {
    const seen = Array.isArray(base) ? base : [];
    const field = namingField([seen, edited, stored]);
    if (field) {
      const nameOf = (item: unknown) => String((item as Rec)[field]);
      return withListEdits(seen, edited, stored, nameOf, withEarlyEdit);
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
      return edited.updatedAt > stored.updatedAt ? edited : stored;
    }
    const seen = isRecord(base) ? base : {};
    const next: Rec = { ...stored };
    for (const [key, value] of Object.entries(edited)) {
      next[key] = withEarlyEdit(seen[key], value, stored[key]);
    }
    for (const key of Object.keys(seen)) {
      if (!(key in edited)) delete next[key];
    }
    return next;
  }
  return base === undefined && isEmpty(edited) ? stored : edited;
}

/**
 * The unsaved-writes journal's entry for the tool settings row (#693). Every tool's settings are
 * one row, and one with very many scenes was too large for the journal, so a page that closed
 * straight after an edit lost it. The entry holds what changed since the row was last stored:
 * the changed tools, in them the changed fields, and of a list of records with ids (Scene's
 * scenes) the changed records.
 *
 * Read back onto the stored row, so what another tab saved in it stays. Pure.
 */

type Rec = Record<string, unknown>;

/** A list of records: those changed or new, the ids in order, and the ids taken out. */
type ListEdit = { records: Rec[]; order: string[]; removed: string[] };
type ToolEdit =
  { value: unknown } | { set: Rec; unset?: string[]; lists?: Record<string, ListEdit> };

export type ToolsRow = { tools: Rec; updatedAt: number };

export type ToolsEdit = {
  /** The row's time with the edit in it. */
  updatedAt: number;
  /** The time of the stored row the edit was made on. */
  base: number;
  tools: Record<string, ToolEdit>;
  unset?: string[];
};

const isRec = (value: unknown): value is Rec =>
  Boolean(value) && typeof value === 'object' && !Array.isArray(value);

/** The value when it is a tool settings row this can take apart, else null. */
export function asToolsRow(value: unknown): ToolsRow | null {
  return isRec(value) &&
    isRec(value.tools) &&
    typeof value.updatedAt === 'number' &&
    Object.keys(value).every(key => key === 'tools' || key === 'updatedAt')
    ? (value as ToolsRow)
    : null;
}

/** The same once stored as JSON: a field set to undefined is a field that isn't there. */
function same(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (Array.isArray(a) || Array.isArray(b)) {
    if (!Array.isArray(a) || !Array.isArray(b) || a.length !== b.length) return false;
    for (let index = 0; index < a.length; index += 1) {
      if (!same(a[index] ?? null, b[index] ?? null)) return false;
    }
    return true;
  }
  if (!isRec(a) || !isRec(b)) return Number.isNaN(a) && Number.isNaN(b);
  for (const key in a) if (!same(a[key], b[key])) return false;
  for (const key in b) if (b[key] !== undefined && a[key] === undefined) return false;
  return true;
}

/** Records by id, or null: not a list, or a record with no id or another's. */
function byId(value: unknown): Map<string, Rec> | null {
  if (!Array.isArray(value)) return null;
  const out = new Map<string, Rec>();
  for (const entry of value) {
    if (!isRec(entry) || typeof entry.id !== 'string' || !entry.id || out.has(entry.id))
      return null;
    out.set(entry.id, entry);
  }
  return out;
}

function listEdit(before: unknown, now: unknown): ListEdit | null {
  const old = byId(before);
  const next = byId(now);
  if (!old?.size || !next) return null;
  return {
    records: [...next].filter(([id, entry]) => !same(old.get(id), entry)).map(([, entry]) => entry),
    order: [...next.keys()],
    removed: [...old.keys()].filter(id => !next.has(id)),
  };
}

function toolEdit(before: unknown, now: unknown): ToolEdit {
  if (!isRec(before) || !isRec(now)) return { value: now };
  const set: Rec = {};
  const lists: Record<string, ListEdit> = {};
  for (const [field, value] of Object.entries(now)) {
    if (value === undefined || same(before[field], value)) continue;
    const list = listEdit(before[field], value);
    if (list) lists[field] = list;
    else set[field] = value;
  }
  const unset = Object.keys(before).filter(
    field => before[field] !== undefined && now[field] === undefined
  );
  return {
    set,
    ...(unset.length ? { unset } : {}),
    ...(Object.keys(lists).length ? { lists } : {}),
  };
}

/** What `now` changed of the stored row. */
export function toolsEditOf(stored: ToolsRow, now: ToolsRow): ToolsEdit {
  const tools: Record<string, ToolEdit> = {};
  for (const [tool, value] of Object.entries(now.tools)) {
    if (value === undefined || same(stored.tools[tool], value)) continue;
    tools[tool] = toolEdit(stored.tools[tool], value);
  }
  const unset = Object.keys(stored.tools).filter(
    tool => stored.tools[tool] !== undefined && now.tools[tool] === undefined
  );
  return {
    updatedAt: now.updatedAt,
    base: stored.updatedAt,
    tools,
    ...(unset.length ? { unset } : {}),
  };
}

/**
 * The stored list with the edit in it. A record the edit doesn't name (another tab's, the
 * server's) stays after the one before it: only an id in `removed` is taken out.
 */
function withListEdit(stored: unknown, edit: ListEdit): Rec[] {
  const old = Array.isArray(stored) ? stored.filter(isRec) : [];
  const kept = new Map(old.map(entry => [entry.id, entry]));
  const changed = new Map(edit.records.map(entry => [entry.id, entry]));
  const ordered = new Set<unknown>(edit.order);
  const removed = new Set<unknown>(edit.removed);
  const after = new Map<unknown, Rec[]>();
  let previous: unknown = null;
  for (const entry of old) {
    if (ordered.has(entry.id)) previous = entry.id;
    else if (!removed.has(entry.id)) after.set(previous, [...(after.get(previous) ?? []), entry]);
  }
  return [
    ...(after.get(null) ?? []),
    ...edit.order.flatMap(id => {
      const entry = changed.get(id) ?? kept.get(id);
      return [...(entry ? [entry] : []), ...(after.get(id) ?? [])];
    }),
  ];
}

function withToolEdit(stored: unknown, edit: ToolEdit): unknown {
  if ('value' in edit) return edit.value;
  const next: Rec = { ...(isRec(stored) ? stored : {}), ...edit.set };
  for (const field of edit.unset ?? []) delete next[field];
  for (const [field, list] of Object.entries(edit.lists ?? {}))
    next[field] = withListEdit(next[field], list);
  return next;
}

/** The stored row with the edit in it. */
export function withToolsEdit(stored: ToolsRow, edit: ToolsEdit): ToolsRow {
  const tools: Rec = { ...stored.tools };
  for (const [tool, change] of Object.entries(edit.tools))
    tools[tool] = withToolEdit(tools[tool], change);
  for (const tool of edit.unset ?? []) delete tools[tool];
  return { tools, updatedAt: edit.updatedAt };
}

/** The tools whose edit isn't in the stored row. */
export function toolsMissingEdit(stored: ToolsRow, edit: ToolsEdit): string[] {
  const whole = withToolsEdit(stored, edit).tools;
  return [...Object.keys(edit.tools), ...(edit.unset ?? [])].filter(
    tool => !same(whole[tool], stored.tools[tool])
  );
}

/** An entry read from the journal, or null when it isn't one. */
export function readToolsEdit(value: unknown): ToolsEdit | null {
  if (!isRec(value) || !isRec(value.tools)) return null;
  if (typeof value.updatedAt !== 'number' || typeof value.base !== 'number') return null;
  const strings = (list: unknown) =>
    list === undefined || (Array.isArray(list) && list.every(entry => typeof entry === 'string'));
  const whole = Object.values(value.tools).every(
    edit =>
      isRec(edit) &&
      ('value' in edit ||
        (isRec(edit.set) &&
          strings(edit.unset) &&
          (edit.lists === undefined ||
            (isRec(edit.lists) &&
              Object.values(edit.lists).every(
                list =>
                  isRec(list) &&
                  byId(list.records) !== null &&
                  Array.isArray(list.order) &&
                  strings(list.order) &&
                  Array.isArray(list.removed) &&
                  strings(list.removed)
              )))))
  );
  return whole && strings(value.unset) ? (value as ToolsEdit) : null;
}

/**
 * The unsaved-writes journal's entry for the tool settings row (#693). Every tool's settings are
 * one row, and one with very many scenes was too large for the journal, so a page that closed
 * straight after an edit lost it. The entry holds what changed since the row was last stored:
 * the changed tools, in them the changed fields, and of a list of records with ids (Scene's
 * scenes) the changed records.
 *
 * It goes back only onto a row it was made on (replaySettings): fields of a tool that belong
 * together, like Short's board and whose it is, are never put together from two edits. Pure.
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
  /** The times of this page's saves sent since, any of which may be the one stored. */
  own?: number[];
  /** The active Cast. */
  cast?: string;
  /** The other settings rows this page changed, by key. */
  rows?: string[];
  /** Changed tools left out of the copy: too large. */
  left?: string[];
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

function listEdit(before: readonly unknown[], now: unknown): ListEdit | null {
  const next = byId(now);
  if (!next) return null;
  const olds: Map<string, Rec>[] = [];
  for (const list of before) {
    const old = byId(list);
    if (!old?.size) return null;
    olds.push(old);
  }
  return {
    records: [...next]
      .filter(([id, entry]) => olds.some(old => !same(old.get(id), entry)))
      .map(([, entry]) => entry),
    order: [...next.keys()],
    removed: [...new Set(olds.flatMap(old => [...old.keys()]))].filter(id => !next.has(id)),
  };
}

/** Names one of the records has and `now` doesn't. */
const goneFrom = (before: readonly Rec[], now: Rec) =>
  [
    ...new Set(before.flatMap(old => Object.keys(old).filter(key => old[key] !== undefined))),
  ].filter(key => now[key] === undefined);

function toolEdit(before: readonly unknown[], now: unknown): ToolEdit {
  if (!before.every(isRec) || !isRec(now)) return { value: now };
  const set: Rec = {};
  const lists: Record<string, ListEdit> = {};
  for (const [field, value] of Object.entries(now)) {
    if (value === undefined || before.every(old => same(old[field], value))) continue;
    const list = listEdit(
      before.map(old => old[field]),
      value
    );
    if (list) lists[field] = list;
    else set[field] = value;
  }
  const unset = goneFrom(before, now);
  return {
    set,
    ...(unset.length ? { unset } : {}),
    ...(Object.keys(lists).length ? { lists } : {}),
  };
}

/**
 * What `now` changed of the stored row. `sent`: this page's saves on their way since, any of which
 * may have become the stored row: on each of them, too, the edit makes `now`. A field changed and
 * changed back is in it.
 */
export function toolsEditOf(
  stored: ToolsRow,
  now: ToolsRow,
  sent: readonly ToolsRow[] = []
): ToolsEdit {
  const rows = [stored, ...sent].map(row => row.tools);
  const tools: Record<string, ToolEdit> = {};
  for (const [tool, value] of Object.entries(now.tools)) {
    if (value === undefined || rows.every(row => same(row[tool], value))) continue;
    tools[tool] = toolEdit(
      rows.map(row => row[tool]),
      value
    );
  }
  const unset = goneFrom(rows, now.tools);
  return {
    updatedAt: now.updatedAt,
    base: stored.updatedAt,
    ...(sent.length ? { own: sent.map(row => row.updatedAt) } : {}),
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
  const own =
    value.own === undefined ||
    (Array.isArray(value.own) && value.own.every(time => typeof time === 'number'));
  return whole && own && [value.unset, value.rows, value.left].every(strings)
    ? (value as ToolsEdit)
    : null;
}

/** Whether both hold the same settings, saved at whatever time. */
export function sameSettings(a: unknown, b: unknown): boolean {
  return isRec(a) && isRec(b) ? same({ ...a, updatedAt: 0 }, { ...b, updatedAt: 0 }) : same(a, b);
}

/** One page's copy: its edit of the tools, and its other settings rows whole, by key. */
export type SettingsCopy = { edit: ToolsEdit; rows: Rec };

/** An edit an earlier page made that isn't in the stored settings (save-failed-notice.ts). */
export type LostEdit = {
  /** The tool it was in, when it was a tool's settings. */
  tool?: string;
  why: 'too large' | 'newer saved';
};

/** Short's board and its Scenes: a linked Short's words are in the Scenes only. */
export const KEPT_TOGETHER: readonly string[] = ['day', 'scene'];

const toolsIn = (edit: ToolsEdit) => [
  ...Object.keys(edit.tools),
  ...(edit.unset ?? []),
  ...(edit.left ?? []),
];

/** Two pages' edits that touch nothing in common, made with the same Cast open. */
function apart(a: ToolsEdit, b: ToolsEdit): boolean {
  const has = new Set([...toolsIn(a), ...(a.rows ?? [])]);
  return a.cast === b.cast && ![...toolsIn(b), ...(b.rows ?? [])].some(name => has.has(name));
}

/**
 * The stored settings with the pages' copies put back, and what was lost. A copy goes in when the
 * stored tools row is one it was made on: checked by that row's own time, so a clock set back
 * doesn't matter. Of several, the newest goes in, and with it those that touch nothing in common
 * (`apart`). A page's other settings go in only with its tools: the active Cast and the board in
 * them belong together. `rows` holds the rows to store, by key.
 */
export function replaySettings(
  copies: readonly SettingsCopy[],
  storedTools: ToolsRow,
  storedRows: Rec,
  /** Nothing goes in: what is stored has been changed since. */
  closed = false
): { tools: ToolsRow; rows: Rec; lost: LostEdit[] } {
  const at = storedTools.updatedAt;
  const taken: SettingsCopy[] = [];
  const replaced: SettingsCopy[] = [];
  for (const copy of [...copies].sort((a, b) => b.edit.updatedAt - a.edit.updatedAt)) {
    const { base, own, updatedAt } = copy.edit;
    const madeOnIt = at === base || at === updatedAt || Boolean(own?.includes(at));
    const free = taken.every(other => apart(copy.edit, other.edit));
    (madeOnIt && free && !closed ? taken : replaced).push(copy);
  }
  // Later than the row it replaces, or the next sync would take the server's older copy.
  const newest = taken[0]?.edit.updatedAt ?? at;
  const stamp = newest >= at ? newest : at + 1;
  let tools = storedTools;
  for (const { edit } of [...taken].reverse())
    if (toolsMissingEdit(tools, edit).length)
      tools = { ...withToolsEdit(tools, edit), updatedAt: stamp };

  const stamped = (value: unknown) =>
    isRec(value) && 'updatedAt' in value ? { ...value, updatedAt: stamp } : value;
  const rows: Rec = {};
  const whole = taken.filter(({ edit }) => !edit.left?.some(tool => KEPT_TOGETHER.includes(tool)));
  for (const key of new Set(whole.flatMap(copy => Object.keys(copy.rows)))) {
    const having = whole.filter(copy => key in copy.rows);
    const value = (having.find(copy => copy.edit.rows?.includes(key)) ?? having[0]!).rows[key];
    rows[key] = stamped(value);
  }
  // A sync goes by the main row's time: it moves with the tools.
  if (tools !== storedTools)
    for (const [key, value] of Object.entries(storedRows))
      if (value !== undefined) rows[key] ??= stamped(value);
  for (const [key, value] of Object.entries(rows))
    if (same(value, storedRows[key])) delete rows[key];

  const lost: LostEdit[] = [];
  const lose = (why: LostEdit['why'], names: readonly string[]) => {
    for (const tool of names)
      if (!lost.some(entry => entry.tool === tool)) lost.push({ tool, why });
  };
  for (const { edit } of [...taken, ...replaced])
    if (edit.left && edit.updatedAt !== at) lose('too large', edit.left);
  for (const copy of replaced) {
    const missing = toolsMissingEdit(tools, copy.edit);
    lose('newer saved', missing);
    const other = copy.edit.rows?.some(
      key => key in copy.rows && !sameSettings(copy.rows[key], rows[key] ?? storedRows[key])
    );
    if (other && !missing.length && !copy.edit.left) lost.push({ why: 'newer saved' });
  }
  return { tools, rows, lost };
}

/**
 * Record lists inside a tool's settings (R6, M0 audit D4): Scene's saved scenes live in the
 * settings blob (`tools.scene.scenes`), and the blob merged one tool at a time — a device's whole
 * `tools.scene` replaced the other's, so one side's new scenes and takes vanished, on the
 * server too (the startup pull kept this device's tools, then pushed them).
 *
 * Merged per record instead, like studio-extras' lists (record-list-sync.ts): the newest copy
 * of a record wins (`updatedAt`); its child list (a scene's takes) is the union of both copies,
 * less the children either side removed; a record deleted after a copy was saved stays deleted.
 * Lists are named here as data, so shared storage code never imports the feature. Pure — the
 * server runs it on a settings push, the browser on its pulls.
 */

export type ToolRecordListSpec = {
  /** `tools.<tool>`. */
  tool: string;
  /** The record list in it. */
  field: string;
  /** Deletion times by record id, in the same tool settings. */
  removedField: string;
  /** The record's time field (default `updatedAt`): the newer copy wins, a later delete wins. */
  timeField?: string;
  /** A list inside each record whose entries both copies may add to. */
  children?: {
    field: string;
    /** Child ids the record's own writes removed (they are not brought back by the other copy). */
    removedField: string;
    /**
     * Lists of child ids still on their way (a scene's takes still rendering, or at the adult
     * check). An id the merged child list holds — by a child's id or its `pendingKeyField` — has
     * landed, so it goes: a newer copy saved before it landed would mark it pending again (test
     * film run 1, 2026-12-11).
     */
    pendingFields?: readonly string[];
    pendingKeyField?: string;
  };
};

export const TOOL_RECORD_LISTS: readonly ToolRecordListSpec[] = [
  {
    tool: 'scene',
    field: 'scenes',
    removedField: 'removedSceneAt',
    children: {
      field: 'takes',
      removedField: 'removedTakeIds',
      pendingFields: ['renderingTakeIds', 'checkingTakeIds'],
      pendingKeyField: 'promptId',
    },
  },
  // A Cast's screenplays (day/scene-scripts.ts), merged per script.
  { tool: 'scene', field: 'scripts', removedField: 'removedScriptAt' },
  // Cut's saved versions (film/cut-room.ts, M4 F1): each a whole cut, kept per version.
  { tool: 'cut', field: 'versions', removedField: 'removedVersionAt', timeField: 'savedAt' },
];

/**
 * A record map inside a tool's settings, one record per key: the Shorts put away under their
 * Casts (day/cast-park.ts, #690). The tool goes whole to one side, so those only the other side
 * had were lost.
 */
export type ToolRecordMapSpec = {
  tool: string;
  field: string;
  /** The record's time field: the later copy wins; the same or no time, the primary side's. */
  timeField: string;
  /**
   * The key whose record is the tool's live one, out of the map. The other side's copy of it is
   * not added: it is the one that was opened. Shorts emptied since are not noted, so one can come
   * back from a browser that still has it put away — better than one lost.
   */
  liveKey: (tool: Record<string, unknown>, activeCast: unknown) => unknown;
};

export const TOOL_RECORD_MAPS: readonly ToolRecordMapSpec[] = [
  {
    tool: 'day',
    field: 'parkedDays',
    timeField: 'at',
    // The link names the board's Cast only while that Cast is the active one: a board carried over
    // from another Cast keeps their link.
    liveKey: (day, activeCast) =>
      day.stillsCharacterId ||
      (isRec(day.shortLink) && day.shortLink.castId === activeCast ? activeCast : ''),
  },
];

/**
 * A tool's live edit — several fields that only make sense together (Cut's shot list, its
 * edits and added shots) — stamped on every write with when it was made and the edit it was
 * made on (M4 F1). When two copies meet, the newer edit stays live; the other, unless the newer
 * was built on it, is kept as a record of the tool's list (a Cut version), so an edit made on
 * one device is never lost to another device's.
 */
export type ToolEditLineageSpec = {
  tool: string;
  fields: readonly string[];
  /** When the edit was made. */
  editedField: string;
  /** The `editedField` of the edit it was made on. */
  baseField: string;
  /** Where an edit that loses is kept: a record list of the same tool. */
  keepIn: { field: string; name: string; timeField: string };
};

export const TOOL_EDIT_LINEAGES: readonly ToolEditLineageSpec[] = [
  {
    tool: 'cut',
    fields: ['sources', 'extras', 'options'],
    editedField: 'editedAt',
    baseField: 'editBase',
    keepIn: { field: 'versions', name: 'Edit from another device', timeField: 'savedAt' },
  },
];

/** Records a merge took out of a list because the other side deleted them: their last copies. */
export type RemovedToolRecords = {
  tool: string;
  field: string;
  records: Record<string, unknown>[];
};

/**
 * Feature code that keeps what a merged delete would leave empty (Step 5f: a Short's card stored
 * slim, which only its deleted Scene described). Registered, as storage never imports a feature:
 * given the merged tools and the records the merge removed, it returns the tools to keep. Pure.
 * Runs where it was registered: Play registers in the browser, so the server's push merge runs none.
 */
export type ToolRecordRemovalHook = (
  tools: Record<string, unknown>,
  removed: readonly RemovedToolRecords[]
) => Record<string, unknown>;

const removalHooks: ToolRecordRemovalHook[] = [];

export function registerToolRecordRemovalHook(hook: ToolRecordRemovalHook): void {
  if (!removalHooks.includes(hook)) removalHooks.push(hook);
}

/** Deletions kept per list, and removed child ids kept per record. */
const MAX_REMOVED = 500;
const MAX_REMOVED_CHILDREN = 200;

type Rec = Record<string, unknown>;

const isRec = (value: unknown): value is Rec =>
  Boolean(value) && typeof value === 'object' && !Array.isArray(value);
const idOf = (value: unknown): string =>
  isRec(value) && typeof value.id === 'string' ? value.id : '';
const numberOf = (value: unknown): number | undefined =>
  typeof value === 'number' && Number.isFinite(value) ? value : undefined;
const timeOf = (value: Rec, field = 'updatedAt'): number => numberOf(value[field]) ?? 0;

function mergeRemovedTimes(a: unknown, b: unknown): Record<string, number> {
  const out: Record<string, number> = {};
  for (const source of [a, b]) {
    if (!isRec(source)) continue;
    for (const [id, at] of Object.entries(source)) {
      if (typeof at === 'number' && Number.isFinite(at)) out[id] = Math.max(out[id] ?? 0, at);
    }
  }
  const entries = Object.entries(out);
  if (entries.length <= MAX_REMOVED) return out;
  return Object.fromEntries(entries.sort((x, y) => y[1] - x[1]).slice(0, MAX_REMOVED));
}

function stringList(value: unknown): string[] {
  return Array.isArray(value) ? value.filter((id): id is string => typeof id === 'string') : [];
}

/** Two copies of one record: the newer as it is, with the older's children it lacks. */
function mergeRecord(newer: Rec, older: Rec, spec: ToolRecordListSpec): Rec {
  const child = spec.children;
  if (!child) return newer;
  const removed = [
    ...new Set([
      ...stringList(newer[child.removedField]),
      ...stringList(older[child.removedField]),
    ]),
  ].slice(-MAX_REMOVED_CHILDREN);
  const gone = new Set(removed);
  const mine = Array.isArray(newer[child.field]) ? (newer[child.field] as unknown[]) : [];
  const theirs = Array.isArray(older[child.field]) ? (older[child.field] as unknown[]) : [];
  const have = new Set(mine.map(idOf));
  const added = theirs.filter(entry => {
    const id = idOf(entry);
    return id && !have.has(id) && !gone.has(id);
  });
  const kept = mine.filter(entry => !gone.has(idOf(entry)));
  const children = [...kept, ...added];
  const pending = landedPendingCleared(newer, children, child);
  if (!added.length && kept.length === mine.length && !removed.length && !pending) return newer;
  const out: Rec = {
    ...newer,
    [child.field]: children,
    ...(removed.length ? { [child.removedField]: removed } : {}),
    ...pending,
  };
  for (const field of child.pendingFields ?? []) if (out[field] === undefined) delete out[field];
  return out;
}

/**
 * The record's pending id lists less the ids its merged children hold (by id, or by the
 * `pendingKeyField`): null when none of them names a child. A list left empty is unset.
 */
function landedPendingCleared(
  record: Rec,
  children: readonly unknown[],
  child: NonNullable<ToolRecordListSpec['children']>
): Rec | null {
  const fields = child.pendingFields ?? [];
  if (!fields.some(field => stringList(record[field]).length)) return null;
  const held = new Set<string>();
  for (const entry of children) {
    if (!isRec(entry)) continue;
    const id = idOf(entry);
    if (id) held.add(id);
    const key = child.pendingKeyField ? entry[child.pendingKeyField] : undefined;
    if (typeof key === 'string' && key) held.add(key);
  }
  let out: Rec | null = null;
  for (const field of fields) {
    const ids = stringList(record[field]);
    const waiting = ids.filter(id => !held.has(id));
    if (waiting.length === ids.length) continue;
    out ??= {};
    out[field] = waiting.length ? waiting : undefined;
  }
  return out;
}

/** One tool's record list from both sides (`primary` keeps its order; the other's new follow). */
function mergeList(
  primary: unknown,
  other: unknown,
  removedAt: Record<string, number>,
  spec: ToolRecordListSpec
): Rec[] {
  const mine = Array.isArray(primary) ? primary.filter(isRec) : [];
  const theirs = Array.isArray(other) ? other.filter(isRec) : [];
  const byIdTheirs = new Map(theirs.map(entry => [idOf(entry), entry]));
  const seen = new Set<string>();
  const out: Rec[] = [];
  const time = (entry: Rec) => timeOf(entry, spec.timeField);
  const keep = (entry: Rec) => {
    const at = removedAt[idOf(entry)];
    return at === undefined || time(entry) > at;
  };
  for (const entry of mine) {
    const id = idOf(entry);
    if (!id || seen.has(id)) continue;
    seen.add(id);
    const copy = byIdTheirs.get(id);
    const merged = !copy
      ? entry
      : time(copy) > time(entry)
        ? mergeRecord(copy, entry, spec)
        : mergeRecord(entry, copy, spec);
    if (keep(merged)) out.push(merged);
  }
  for (const entry of theirs) {
    const id = idOf(entry);
    if (!id || seen.has(id)) continue;
    seen.add(id);
    if (keep(entry)) out.push(entry);
  }
  return out;
}

/** One tool's record map from both sides; `mine` itself when the other side adds nothing. */
function mergeMap(mine: Rec, theirs: Rec, spec: ToolRecordMapSpec, activeCast: unknown): Rec {
  const other = theirs[spec.field];
  if (!isRec(other)) return mine;
  const own = isRec(mine[spec.field]) ? (mine[spec.field] as Rec) : {};
  const live = spec.liveKey(mine, activeCast);
  const taken = Object.entries(other).filter(([key, entry]) => {
    if (!isRec(entry)) return false;
    const copy = own[key];
    if (!isRec(copy)) return key !== live;
    return timeOf(entry, spec.timeField) > timeOf(copy, spec.timeField);
  });
  return taken.length ? { ...mine, [spec.field]: { ...own, ...Object.fromEntries(taken) } } : mine;
}

/** The two copies of a tool's live edit: the newer one live, the other kept if it was not built on. */
function mergeEditLineage(mine: Rec, theirs: Rec, spec: ToolEditLineageSpec): Rec {
  const mineAt = numberOf(mine[spec.editedField]);
  const theirsAt = numberOf(theirs[spec.editedField]);
  // An edit from before stamps, or the same edit: nothing to decide.
  if (mineAt === undefined || theirsAt === undefined || mineAt === theirsAt) return mine;
  const [newer, older] = mineAt > theirsAt ? [mine, theirs] : [theirs, mine];
  const olderAt = Math.min(mineAt, theirsAt);
  let out: Rec =
    newer === mine
      ? mine
      : {
          ...mine,
          ...Object.fromEntries(
            [...spec.fields, spec.editedField, spec.baseField].map(field => [field, newer[field]])
          ),
        };
  const builtOn = (numberOf(newer[spec.baseField]) ?? -1) >= olderAt;
  if (!builtOn) {
    const list = Array.isArray(out[spec.keepIn.field]) ? (out[spec.keepIn.field] as unknown[]) : [];
    const id = `sync-${olderAt.toString(36)}`;
    if (!list.some(entry => idOf(entry) === id)) {
      const kept: Rec = {
        id,
        name: `${spec.keepIn.name} (${new Date(olderAt).toISOString().slice(0, 16).replace('T', ' ')} UTC)`,
        [spec.keepIn.timeField]: olderAt,
        ...Object.fromEntries(spec.fields.map(field => [field, older[field]])),
      };
      out = { ...out, [spec.keepIn.field]: [kept, ...list] };
    }
  }
  return out;
}

/**
 * `primary` tools (everything as it has it) with each TOOL_RECORD_LISTS list and TOOL_RECORD_MAPS
 * map merged with `other`'s. `primaryShared`: the shared settings saved with `primary`. Same object
 * when `other` has nothing to add.
 */
export function withMergedToolRecords<T extends object | undefined | null>(
  primary: T,
  other: object | undefined | null,
  primaryShared?: unknown
): T {
  if (!isRec(primary) || !isRec(other)) return primary;
  const activeCast = isRec(primaryShared) ? primaryShared.activeCharacterId : undefined;
  let next: Rec | null = null;
  for (const spec of TOOL_EDIT_LINEAGES) {
    const mine = (next ?? primary)[spec.tool];
    const theirs = other[spec.tool];
    if (!isRec(mine) || !isRec(theirs)) continue;
    const merged = mergeEditLineage(mine, theirs, spec);
    if (merged === mine) continue;
    next ??= { ...primary };
    next[spec.tool] = merged;
  }
  for (const spec of TOOL_RECORD_MAPS) {
    const mine = (next ?? primary)[spec.tool];
    const theirs = other[spec.tool];
    if (!isRec(mine) || !isRec(theirs)) continue;
    const merged = mergeMap(mine, theirs, spec, activeCast);
    if (merged === mine) continue;
    next ??= { ...primary };
    next[spec.tool] = merged;
  }
  const removed: RemovedToolRecords[] = [];
  for (const spec of TOOL_RECORD_LISTS) {
    const mine = (next ?? primary)[spec.tool];
    const theirs = other[spec.tool];
    if (!isRec(theirs)) continue;
    const base = isRec(mine) ? mine : {};
    if (!Array.isArray(theirs[spec.field]) && !isRec(theirs[spec.removedField])) continue;
    const removedAt = mergeRemovedTimes(base[spec.removedField], theirs[spec.removedField]);
    const list = mergeList(base[spec.field], theirs[spec.field], removedAt, spec);
    const records = removedByMerge(base[spec.field], theirs[spec.field], list, removedAt, spec);
    if (records.length) removed.push({ tool: spec.tool, field: spec.field, records });
    next ??= { ...primary };
    next[spec.tool] = {
      ...base,
      [spec.field]: list,
      ...(Object.keys(removedAt).length ? { [spec.removedField]: removedAt } : {}),
    };
  }
  if (next && removed.length) {
    for (const hook of removalHooks) next = hook(next, removed);
  }
  return (next ?? primary) as T;
}

/** The records either side had that the merged list dropped for a delete: each its newest copy. */
function removedByMerge(
  primary: unknown,
  other: unknown,
  merged: readonly Rec[],
  removedAt: Record<string, number>,
  spec: ToolRecordListSpec
): Rec[] {
  const kept = new Set(merged.map(idOf));
  const out = new Map<string, Rec>();
  for (const list of [primary, other]) {
    if (!Array.isArray(list)) continue;
    for (const entry of list) {
      const id = idOf(entry);
      if (!id || kept.has(id) || removedAt[id] === undefined) continue;
      const have = out.get(id);
      if (!have || timeOf(entry as Rec, spec.timeField) > timeOf(have, spec.timeField))
        out.set(id, entry as Rec);
    }
  }
  return [...out.values()];
}

/**
 * A settings push with the record lists in its tools merged with the stored copy's (the server,
 * on every settings-cache push): one device's push no longer drops the scenes and takes another
 * device added. Same object when there is no stored copy to merge with.
 */
export function withMergedSettingsRecords<T extends Record<string, unknown>>(
  incoming: T,
  stored: unknown
): T {
  const storedTools = isRec(stored) ? stored.tools : undefined;
  if (!isRec(storedTools)) return incoming;
  const tools = withMergedToolRecords(
    isRec(incoming.tools) ? incoming.tools : undefined,
    storedTools,
    incoming.shared
  );
  return tools === incoming.tools || !tools ? incoming : { ...incoming, tools };
}

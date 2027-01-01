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
    /**
     * The field naming the chosen child, and the one saying who chose it (`{ [idField], by }`,
     * `by`: `hand` or `run`), which counts only while it names the chosen child.
     */
    choice?: { field: string; markField: string; idField: string };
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
      choice: { field: 'keptTakeId', markField: 'keptBy', idField: 'takeId' },
    },
  },
  // A Cast's screenplays (day/scene-scripts.ts), merged per script.
  { tool: 'scene', field: 'scripts', removedField: 'removedScriptAt' },
  // Cut's saved versions (film/cut-room.ts, M4 F1): each a whole cut, kept per version.
  { tool: 'cut', field: 'versions', removedField: 'removedVersionAt', timeField: 'savedAt' },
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

/**
 * The older copy's choice, when the newer never knew that child: it is one of those `added` (so not
 * removed). A newer copy that has the child and no choice may have let it go: nothing then. A choice
 * of the newer's own stays, except a run's beside one made by hand (the user's rule 2026-12-07).
 */
function choiceKept(
  newer: Rec,
  older: Rec,
  added: readonly unknown[],
  choice: NonNullable<NonNullable<ToolRecordListSpec['children']>['choice']>
): Rec | null {
  const chosen = older[choice.field];
  if (!chosen || !added.some(entry => idOf(entry) === chosen)) return null;
  const markOf = (record: Rec) => {
    const mark = record[choice.markField];
    return isRec(mark) && mark[choice.idField] === record[choice.field] ? mark : undefined;
  };
  const mark = markOf(older);
  if (newer[choice.field] && !(mark?.by === 'hand' && markOf(newer)?.by === 'run')) return null;
  return { [choice.field]: chosen, [choice.markField]: mark };
}

/**
 * Two copies of one record: the newer as it is, with the older's children it lacks, and the older's
 * choice of one of those ({@link choiceKept}; none from a copy deleted at `deletedAt`).
 */
function mergeRecord(newer: Rec, older: Rec, spec: ToolRecordListSpec, deletedAt = -1): Rec {
  const child = spec.children;
  if (!child) return newer;
  const allRemoved = [
    ...new Set([
      ...stringList(newer[child.removedField]),
      ...stringList(older[child.removedField]),
    ]),
  ];
  const removed = allRemoved.slice(-MAX_REMOVED_CHILDREN);
  const gone = new Set(allRemoved);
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
    ...(child.choice && timeOf(older, spec.timeField) > deletedAt
      ? choiceKept(newer, older, added, child.choice)
      : null),
  };
  for (const field of [...(child.pendingFields ?? []), child.choice?.markField])
    if (field && out[field] === undefined) delete out[field];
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
        ? mergeRecord(copy, entry, spec, removedAt[id])
        : mergeRecord(entry, copy, spec, removedAt[id]);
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

/**
 * `primary` tools (everything as it has it) with each TOOL_RECORD_LISTS list merged with
 * `other`'s. Same object when `other` has none of those lists.
 */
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
 * What of Short's open board is put away with its Cast: day/cast-park.ts's `PARKED_FIELDS`, as
 * data, since storage never imports a feature (a test holds the two equal).
 */
export const PUT_AWAY_SHORT_FIELDS = [
  'slots',
  'slotOrder',
  'dayLength',
  'stills',
  'dayMood',
  'dayWeather',
  'intimateMix',
  'intimatePlayful',
  'allowCompanions',
  'dayThread',
  'dayEvent',
  'shortLink',
] as const;

const textOf = (value: unknown): string => (typeof value === 'string' ? value.trim() : '');

/** Whose board it says it is: its pictures' Cast, else its script's. */
const boardCast = (day: Rec): string =>
  textOf(day.stillsCharacterId) || (isRec(day.shortLink) ? textOf(day.shortLink.castId) : '');

/**
 * What the app writes on a moment by itself. Every other field counts as the person's, so one
 * added later does too without being named here: a board is kept rather than replaced.
 */
const APP_SET_MOMENT_FIELDS: ReadonlySet<string> = new Set([
  'id',
  'wardrobeAuto',
  'sceneHintsDay',
  'lineClearedByApp',
]);

/** A moment's own name ("Late morning"), the app's until the person gives it another. */
export const DEFAULT_MOMENT_LABEL = /^(late )?(morning|afternoon|evening|night)( \d+)?$/i;
/** The kit of the board's clothing photo: cards another Cast takes over lose it. */
export const PHOTO_KIT_ID = 'custom-garment';

/**
 * What was set on a board's moments: words, lines, pose, clothes… Empty for untouched ones.
 * `takenOver`: as they are once the next Cast has taken them over (slotsForOutfitPhoto).
 */
const boardMoments = (day: Rec, takenOver = false): string[] =>
  (Array.isArray(day.slots) ? day.slots : []).filter(isRec).flatMap(slot => {
    const pickedByApp = slot.wardrobeAuto === true && slot.outfitByHand !== true;
    const set = Object.entries(slot)
      .map(([field, value]) => [field, typeof value === 'string' ? value.trim() : value] as const)
      .filter(
        ([field, value]) =>
          Boolean(value) &&
          !APP_SET_MOMENT_FIELDS.has(field) &&
          !(field === 'label' && DEFAULT_MOMENT_LABEL.test(String(value))) &&
          !(field === 'wardrobeId' && (pickedByApp || (takenOver && value === PHOTO_KIT_ID)))
      )
      .sort(([a], [b]) => (a < b ? -1 : 1));
    return set.length ? [JSON.stringify([slot.id, set])] : [];
  });

/** What was made on a board without pictures or a script: its moments and its event. */
const boardPlan = (day: Rec, takenOver = false): string => {
  const moments = boardMoments(day, takenOver);
  return moments.length || day.dayEvent ? JSON.stringify([moments, day.dayEvent]) : '';
};

/**
 * The open board holds nothing made for the Cast now open: no pictures, and nothing on its
 * moments, nor an event or a script, but those of a Short put away here. Opening a Cast without a
 * Short leaves the last one's on it.
 */
function boardIsLeftOver(day: Rec): boolean {
  if (textOf(day.stillsCharacterId) || (Array.isArray(day.stills) && day.stills.length))
    return false;
  const away = isRec(day.parkedDays) ? day.parkedDays : {};
  const linkedTo = isRec(day.shortLink) ? textOf(day.shortLink.castId) : '';
  if (linkedTo && !Object.hasOwn(away, linkedTo)) return false;
  const plan = boardPlan(day);
  return (
    !plan || Object.values(away).some(entry => isRec(entry) && boardPlan(entry, true) === plan)
  );
}

/**
 * `tools` with the open Cast's put-away Short on the board, when the board holds nothing made for
 * them ({@link boardIsLeftOver}): it came in from the server, and no Cast change follows to bring it
 * back. Not shown, it looked as if they had none, and a new one replaced it. Same object otherwise.
 */
export function withOpenCastShort<T extends object>(tools: T, openCast: string): T {
  const day = isRec(tools) ? tools.day : undefined;
  const away = isRec(day) && isRec(day.parkedDays) ? day.parkedDays : {};
  const entry = openCast && Object.hasOwn(away, openCast) ? away[openCast] : undefined;
  if (!isRec(day) || !isRec(entry) || !boardIsLeftOver(day)) return tools;
  const { [openCast]: _shown, ...others } = away;
  const shown: Rec = { ...day, stillsCharacterId: openCast, parkedDays: others };
  for (const field of PUT_AWAY_SHORT_FIELDS) shown[field] = entry[field];
  return { ...tools, day: shown };
}

/** The Casts whose Short has, or once had, its script (`shortLinkedFor`). */
const castsLinked = (day: Rec): string[] => stringList(day.shortLinkedFor);

/** When this Cast's Short last went into its script, 0 when it isn't linked to one of theirs. */
const inScriptAt = (entry: Rec, cast: string): number => {
  const link = isRec(entry.shortLink) ? entry.shortLink : undefined;
  if (!link || !textOf(link.scriptId) || textOf(link.castId) !== cast) return 0;
  return typeof link.syncedAt === 'number' && Number.isFinite(link.syncedAt) ? link.syncedAt : 0;
};

/**
 * A Short put away here is an older copy of `theirs`: written into its script there since. (When it
 * was put away says nothing: an old copy can be opened and put away again.) One that never had a
 * script here is older too, unless it has pictures, which could be its own.
 */
function isOlderCopy(here: Rec, theirs: Rec, cast: string, hadScript: boolean): boolean {
  const [had, now] = [inScriptAt(here, cast), inScriptAt(theirs, cast)];
  if (had || !now) return now > had;
  return !hadScript && !(Array.isArray(here.stills) && here.stills.length);
}

/**
 * `mine` with the other side's Shorts it has none of, or only an older copy of put away: those put
 * away there, and the one open there, put away for its Cast. The open board stays as it is.
 * `openCast` is the Cast open on `mine`'s side: a board of words alone doesn't say whose it is.
 * `restored`: `mine` is a restored backup, older on purpose, so only Shorts it has none of come in.
 */
function withOtherShorts(mine: Rec, theirs: Rec, openCast: string, restored: boolean): Rec {
  const have = isRec(mine.parkedDays) ? mine.parkedDays : {};
  const open = boardCast(mine) || (boardIsLeftOver(mine) ? '' : openCast);
  const linkedHere = castsLinked(mine);
  const wants = (cast: string, entry: Rec) => {
    if (!cast || cast === open) return false;
    const here = Object.hasOwn(have, cast) ? have[cast] : undefined;
    if (!isRec(here)) return true;
    return !restored && isOlderCopy(here, entry, cast, linkedHere.includes(cast));
  };
  const added: Rec = {};
  for (const [cast, entry] of Object.entries(isRec(theirs.parkedDays) ? theirs.parkedDays : {})) {
    if (isRec(entry) && wants(cast, entry)) added[cast] = entry;
  }
  const cast = boardCast(theirs);
  const linked = isRec(theirs.shortLink) && textOf(theirs.shortLink.castId) === cast;
  const hasStills = Array.isArray(theirs.stills) && theirs.stills.length > 0;
  if (wants(cast, theirs) && (linked || hasStills || boardPlan(theirs))) {
    // When it was last changed isn't known: older than any that says so.
    const entry: Rec = { at: 0 };
    for (const field of PUT_AWAY_SHORT_FIELDS) {
      if (theirs[field] === undefined || (field === 'shortLink' && !linked)) continue;
      entry[field] = theirs[field];
    }
    added[cast] = entry;
  }
  if (!Object.keys(added).length) return mine;
  const next: Rec = { ...mine, parkedDays: { ...have, ...added } };
  // A script of theirs deleted on purpose isn't made again when their Short is opened here.
  const more = castsLinked(theirs).filter(
    id => Object.hasOwn(added, id) && !linkedHere.includes(id)
  );
  if (more.length) next.shortLinkedFor = [...linkedHere, ...more];
  return next;
}

/** `openCast` is the Cast open on `primary`'s side; `restored` as in {@link withOtherShorts}. */
export function withMergedToolRecords<T extends object | undefined | null>(
  primary: T,
  other: object | undefined | null,
  openCast = '',
  restored = false
): T {
  if (!isRec(primary) || !isRec(other)) return primary;
  let next: Rec | null = null;
  if (isRec(other.day)) {
    // A side without Short's settings hasn't removed any: the other's are taken whole.
    const day = isRec(primary.day)
      ? withOtherShorts(primary.day, other.day, openCast, restored)
      : other.day;
    if (day !== primary.day) next = { ...primary, day };
  }
  for (const spec of TOOL_EDIT_LINEAGES) {
    const mine = (next ?? primary)[spec.tool];
    const theirs = other[spec.tool];
    if (!isRec(mine) || !isRec(theirs)) continue;
    const merged = mergeEditLineage(mine, theirs, spec);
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

/**
 * `mine` with what only `theirs` has, for two copies of the same time: nothing says whose is newer,
 * so a record here stays as it is. Only a Short that comes in brings its Shots as they are there.
 * Cut's open edit here stays too, and no version is made of either: the server keeps both at the
 * next save. Cut versions only `theirs` has are added.
 */
export function withOnlyTheirRecords<T extends object>(
  mine: T,
  theirs: object | undefined | null,
  openCast = ''
): T {
  if (!isRec(mine) || !isRec(theirs)) return mine;
  const day = isRec(mine.day) ? mine.day : {};
  const joined = withMergedToolRecords({ day }, { day: theirs.day }, openCast).day;
  const had = isRec(day.parkedDays) ? day.parkedDays : {};
  const now = isRec(joined.parkedDays) ? joined.parkedDays : {};
  const comesIn = (cast: unknown) =>
    typeof cast === 'string' && Object.hasOwn(now, cast) && now[cast] !== had[cast];
  const other: Rec = { ...theirs };
  for (const { tool, field, removedField } of TOOL_RECORD_LISTS) {
    const from = other[tool];
    if (!isRec(from) || !Array.isArray(from[field])) continue;
    const here = isRec(mine[tool]) ? mine[tool][field] : undefined;
    const ids = new Set(Array.isArray(here) ? here.map(idOf) : []);
    other[tool] = {
      ...from,
      [field]: from[field].filter(
        entry => !ids.has(idOf(entry)) || (isRec(entry) && comesIn(entry.castId))
      ),
      [removedField]: undefined,
    };
  }
  // Without its time, the edit there isn't weighed against the one here (mergeEditLineage).
  for (const { tool, editedField } of TOOL_EDIT_LINEAGES) {
    if (isRec(other[tool])) other[tool] = { ...other[tool], [editedField]: undefined };
  }
  return withMergedToolRecords(mine, other, openCast);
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
  stored: unknown,
  restored = false
): T {
  const storedTools = isRec(stored) ? stored.tools : undefined;
  if (!isRec(storedTools)) return incoming;
  const tools = withMergedToolRecords(
    isRec(incoming.tools) ? incoming.tools : undefined,
    storedTools,
    isRec(incoming.shared) ? textOf(incoming.shared.activeCharacterId) : '',
    restored
  );
  return tools === incoming.tools || !tools ? incoming : { ...incoming, tools };
}

/**
 * Two browsers' edits to one record, combined part by part (#644). Each side is compared with the
 * versions the edits started from: a part only one side changed is taken from that side, a part
 * both changed is a clash, reported and never dropped silently. Pure (no browser storage, no
 * record type): the server runs it on a push and the browser on its startup pull. What counts as
 * one part of a Cast is plain data in character/cast-merge-fields.ts; settings (#631) can bring
 * their own rules.
 */

export type MergeRecord = Record<string, unknown>;

/**
 * One part of a record: a field, a field inside one (`['bio', 'personality']`), a list entry
 * (`['marks', '<id>']`) or a part of an entry (`['looks', '<id>', 'descriptor']`).
 */
export type MergePath = readonly string[];

export type MergeListRule = {
  /** The entry field that tells entries apart. */
  key: string;
  /** Most entries the list holds. More than this combined is a clash of the whole list. */
  max?: number;
  /** Entries split one level: fields that go together, by the part's name. */
  parts?: Readonly<Record<string, readonly string[]>>;
  /** With `parts`: fields the app fills in itself. The newer is kept without asking. */
  newest?: readonly string[];
};

export type MergeRules = {
  /** Not compared: the record's id and time, and anything that isn't content. */
  ignore: readonly string[];
  /** Fields that change together, by the part's name. */
  groups: Readonly<Record<string, readonly MergePath[]>>;
  /** Fields split one level. */
  split: readonly string[];
  /** Split fields that are one part when one side cleared all of it. */
  clearedWhole: readonly string[];
  lists: Readonly<Record<string, MergeListRule>>;
  /**
   * Fields copied up from the list's active entry: not compared, copied again after a merge. A
   * record from before the list has one entry made of them, `entry` with the given id.
   */
  copiedUp?: {
    list: string;
    active: string;
    fields: readonly string[];
    entry: (record: MergeRecord) => MergeRecord;
  };
};

/** Both sides changed `path`. `value` is the other side's; `undefined` when it has none. */
export type MergeClash = { path: string[]; value?: unknown };

/** Starting versions kept per record: the first, and the last copies sent whose reply was lost. */
export const MERGE_BASES_MAX = 3;

const isObject = (value: unknown): value is MergeRecord =>
  Boolean(value) && typeof value === 'object' && !Array.isArray(value);

const objectOf = (value: unknown): MergeRecord => (isObject(value) ? value : {});

/** Missing, '', [] and {} all mean "nothing here". */
export function isEmptyPart(value: unknown): boolean {
  if (value === undefined || value === null || value === '') return true;
  if (Array.isArray(value)) return value.length === 0;
  return typeof value === 'object' && Object.values(value).every(isEmptyPart);
}

function canonical(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(canonical);
  if (!isObject(value)) return value;
  return Object.fromEntries(
    Object.keys(value)
      .filter(key => !isEmptyPart(value[key]))
      .sort()
      .map(key => [key, canonical(value[key])])
  );
}

/** The same content: key order doesn't count, and nothing is the same as empty. */
export function samePart(a: unknown, b: unknown): boolean {
  if (isEmptyPart(a) || isEmptyPart(b)) return isEmptyPart(a) && isEmptyPart(b);
  return JSON.stringify(canonical(a)) === JSON.stringify(canonical(b));
}

function withField(record: MergeRecord, key: string, value: unknown): MergeRecord {
  const { [key]: _was, ...rest } = record;
  void _was;
  if (value === undefined) return rest;
  // In place, so a merge doesn't reorder what it doesn't change.
  return key in record
    ? Object.fromEntries(Object.entries(record).map(([k, v]) => [k, k === key ? value : v]))
    : { ...record, [key]: value };
}

const entryKey = (entry: unknown, rule: MergeListRule): string => {
  const key = objectOf(entry)[rule.key];
  return typeof key === 'string' ? key : '';
};

const listOf = (record: MergeRecord, field: string): unknown[] =>
  Array.isArray(record[field]) ? (record[field] as unknown[]) : [];

/** A list whose entries can be told apart: each has a key, none twice. */
function keyed(list: unknown[], rule: MergeListRule): boolean {
  const keys = list.map(entry => entryKey(entry, rule));
  return keys.every(Boolean) && new Set(keys).size === keys.length;
}

/** The record with an entry in the list its copied-up fields come from. */
function prepared(record: MergeRecord, rules: MergeRules): MergeRecord {
  const up = rules.copiedUp;
  if (!up || listOf(record, up.list).length > 0) return record;
  const entry = up.entry(record);
  return { ...record, [up.list]: [entry], [up.active]: entry[rules.lists[up.list]!.key] };
}

/** The copied-up fields as the active entry has them. */
function finished(record: MergeRecord, rules: MergeRules): MergeRecord {
  const up = rules.copiedUp;
  if (!up) return record;
  const list = listOf(record, up.list);
  const rule = rules.lists[up.list]!;
  const active = list.find(entry => entryKey(entry, rule) === record[up.active]) ?? list[0];
  if (!active) return record;
  return up.fields.reduce((next, field) => withField(next, field, objectOf(active)[field]), record);
}

export function getPart(record: MergeRecord, path: MergePath, rules: MergeRules): unknown {
  const [field, key, sub] = path as [string, string?, string?];
  if (key === undefined) {
    const group = rules.groups[field];
    if (!group) return record[field];
    return Object.fromEntries(group.map(member => [member.join('.'), at(record, member)]));
  }
  const rule = rules.lists[field];
  if (!rule) return objectOf(record[field])[key];
  const entry = listOf(record, field).find(item => entryKey(item, rule) === key);
  if (sub === undefined || entry === undefined) return entry;
  const fields = rule.parts?.[sub];
  if (!fields) return objectOf(entry)[sub];
  return Object.fromEntries(fields.map(name => [name, objectOf(entry)[name]]));
}

const at = (record: MergeRecord, path: MergePath): unknown =>
  path.reduce<unknown>((value, key) => objectOf(value)[key], record);

function putRaw(record: MergeRecord, path: MergePath, value: unknown): MergeRecord {
  if (path.length === 1) return withField(record, path[0]!, value);
  const inner = withField(objectOf(record[path[0]!]), path[1]!, value);
  return withField(record, path[0]!, isEmptyPart(inner) ? undefined : inner);
}

/** `record` with one part replaced (`undefined` takes it out). The copied-up fields follow. */
export function putPart(
  record: MergeRecord,
  path: MergePath,
  value: unknown,
  rules: MergeRules
): MergeRecord {
  return finished(put(record, path, value, rules), rules);
}

function put(record: MergeRecord, path: MergePath, value: unknown, rules: MergeRules): MergeRecord {
  const [field, key, sub] = path as [string, string?, string?];
  if (key === undefined) {
    const group = rules.groups[field];
    if (!group) return withField(record, field, value);
    return group.reduce((next, member) => {
      // A field inside one that isn't there (a name in a bible that was cleared) doesn't make it.
      if (member.length > 1 && isEmptyPart(next[member[0]!])) return next;
      return putRaw(next, member, objectOf(value)[member.join('.')]);
    }, record);
  }
  const rule = rules.lists[field];
  if (!rule) return putRaw(record, path, value);
  const list = listOf(record, field);
  const index = list.findIndex(item => entryKey(item, rule) === key);
  if (sub === undefined) {
    if (index < 0) return value === undefined ? record : { ...record, [field]: [...list, value] };
    const next = list.flatMap((item, i) =>
      i !== index ? [item] : value === undefined ? [] : [value]
    );
    return withField(record, field, next);
  }
  if (index < 0) return record;
  const fields = rule.parts?.[sub];
  const entry = fields
    ? fields.reduce(
        (next, name) => withField(next, name, objectOf(value)[name]),
        objectOf(list[index])
      )
    : withField(objectOf(list[index]), sub, value);
  return withField(
    record,
    field,
    list.map((item, i) => (i === index ? entry : item))
  );
}

type Side = 'server' | 'mine' | 'clash';

/** The rule, for one part: what only one side changed is taken from it; both changed is a clash. */
function decide(bases: unknown[], mine: unknown, server: unknown): Side {
  if (samePart(mine, server) || bases.every(base => samePart(mine, base))) return 'server';
  return bases.some(base => samePart(server, base)) ? 'mine' : 'clash';
}

/** When the app's own reading was made: its `at` or `checkedAt`, or the newest inside it. */
function readingTime(value: unknown): number {
  if (!isObject(value)) return 0;
  const own = value.at ?? value.checkedAt;
  if (typeof own === 'number') return own;
  return Math.max(0, ...Object.values(value).map(readingTime));
}

const timeOf = (record: MergeRecord): number =>
  typeof record.updatedAt === 'number' && Number.isFinite(record.updatedAt) ? record.updatedAt : 0;

/** The keys in `order` (all of `kept`), then the rest where `other` has them. */
function orderedKeys(kept: ReadonlySet<string>, order: string[], other: string[]): string[] {
  const out = order.filter(key => kept.has(key));
  other.forEach((key, index) => {
    if (!kept.has(key) || out.includes(key)) return;
    const before = other.slice(0, index).findLast(entry => out.includes(entry));
    out.splice(before === undefined ? 0 : out.indexOf(before) + 1, 0, key);
  });
  return out;
}

export type ThreeWayMerge = {
  /** The server's record with my changes in it; its own object when nothing was mine. */
  record: MergeRecord;
  /** Parts both changed: `record` keeps the server's. */
  clashes: MergeClash[];
  /** Something of mine went in. */
  changed: boolean;
};

export function mergeThreeWay(
  basesIn: readonly MergeRecord[],
  mineIn: MergeRecord,
  serverIn: MergeRecord,
  rules: MergeRules
): ThreeWayMerge {
  const bases = basesIn.map(base => prepared(base, rules));
  const mine = prepared(mineIn, rules);
  const server = prepared(serverIn, rules);
  const all = [server, mine, ...bases];
  let record = server;
  let changed = false;
  const clashes: MergeClash[] = [];

  const settle = (path: string[], side: Side) => {
    if (side === 'mine') {
      record = put(record, path, getPart(mine, path, rules), rules);
      changed = true;
    } else if (side === 'clash') {
      clashes.push({ path, value: getPart(server, path, rules) });
    }
  };
  const plain = (path: string[]) =>
    settle(
      path,
      decide(
        bases.map(base => getPart(base, path, rules)),
        getPart(mine, path, rules),
        getPart(server, path, rules)
      )
    );
  const keysIn = (values: unknown[]) => [
    ...new Set(values.flatMap(value => Object.keys(objectOf(value)))),
  ];

  const grouped = Object.values(rules.groups).flat();
  const inGroup = (path: string[]) =>
    grouped.some(member => member.length === path.length && member.every((k, i) => k === path[i]));
  const skip = new Set([...rules.ignore, ...(rules.copiedUp?.fields ?? [])]);
  /** Split fields one side cleared: one part, their grouped fields too. */
  const whole = new Set(
    rules.clearedWhole.filter(
      field =>
        isEmptyPart(mine[field]) !== isEmptyPart(server[field]) &&
        bases.some(base => !isEmptyPart(base[field]))
    )
  );

  for (const field of keysIn(all)) {
    if (skip.has(field) || inGroup([field])) continue;
    if (rules.lists[field]) mergeList(field, rules.lists[field]);
    else if (rules.split.includes(field) && !whole.has(field)) {
      for (const key of keysIn(all.map(side => side[field]))) {
        if (!inGroup([field, key])) plain([field, key]);
      }
    } else plain([field]);
  }
  // After the fields they sit in.
  for (const name of Object.keys(rules.groups)) {
    const outside = (value: unknown) =>
      Object.fromEntries(
        Object.entries(objectOf(value)).filter(([member]) => !whole.has(member.split('.')[0]!))
      );
    settle(
      [name],
      decide(
        bases.map(base => outside(getPart(base, [name], rules))),
        outside(getPart(mine, [name], rules)),
        outside(getPart(server, [name], rules))
      )
    );
  }

  function mergeList(field: string, rule: MergeListRule) {
    const lists = all.map(side => listOf(side, field));
    // Entries that can't be told apart (an older or damaged list): one part.
    if (!lists.every(list => keyed(list, rule))) return plain([field]);
    const before = { record, changed, clashes: clashes.length };
    const [serverKeys, mineKeys, ...baseKeys] = lists.map(list =>
      list.map(entry => entryKey(entry, rule))
    ) as [string[], string[], ...string[][]];
    for (const key of new Set([...serverKeys, ...mineKeys])) {
      const path = [field, key];
      const [theirs, own] = [server, mine].map(side => getPart(side, path, rules));
      const was = bases.map(base => getPart(base, path, rules));
      if (!rule.parts) plain(path);
      else if (theirs === undefined || own === undefined) {
        // The app's own readings alone don't make a removed entry an edited one.
        const read = (entry: unknown) =>
          entry === undefined
            ? undefined
            : (rule.newest ?? []).reduce(
                (next, name) => withField(next, name, undefined),
                objectOf(entry)
              );
        settle(path, decide(was.map(read), read(own), read(theirs)));
      } else {
        const inPart = new Map(
          Object.entries(rule.parts).flatMap(([part, names]) => names.map(name => [name, part]))
        );
        const parts = keysIn([theirs, own, ...was])
          .filter(name => name !== rule.key)
          .map(name => inPart.get(name) ?? name);
        for (const part of new Set(parts)) {
          const sub = [...path, part];
          if (!rule.newest?.includes(part)) {
            plain(sub);
            continue;
          }
          const [a, b] = [mine, server].map(side => getPart(side, sub, rules));
          const side = decide(
            bases.map(base => getPart(base, sub, rules)),
            a,
            b
          );
          const newer = (readingTime(a) || timeOf(mine)) > (readingTime(b) || timeOf(server));
          settle(sub, side === 'clash' ? (newer ? 'mine' : 'server') : side);
        }
      }
    }
    const kept = new Set(listOf(record, field).map(entry => entryKey(entry, rule)));
    if (changed && record !== before.record && rule.max !== undefined && kept.size > rule.max) {
      // Both sides' entries don't fit: the whole list is asked about, none is cut.
      ({ record, changed } = before);
      clashes.length = before.clashes;
      clashes.push({ path: [field], value: server[field] });
      return;
    }
    const shared = (keys: string[], others: string[]) => keys.filter(key => others.includes(key));
    const moved = (keys: string[]) =>
      baseKeys.every(base => !samePart(shared(keys, base), shared(base, keys)));
    const order =
      moved(mineKeys) && !moved(serverKeys)
        ? orderedKeys(kept, mineKeys, serverKeys)
        : orderedKeys(kept, serverKeys, mineKeys);
    const now = listOf(record, field);
    if (
      !samePart(
        order,
        now.map(entry => entryKey(entry, rule))
      )
    ) {
      const byKey = new Map(now.map(entry => [entryKey(entry, rule), entry]));
      record = { ...record, [field]: order.map(key => byKey.get(key)) };
      changed = true;
    }
  }

  const time = Math.max(timeOf(mine), timeOf(server));
  if (changed) {
    // Later than both, so a copy from before the merge can't win over it as "the newest".
    return { record: { ...finished(record, rules), updatedAt: time + 1 }, clashes, changed };
  }
  // Nothing of mine to add. As the newest-wins rule left it, the time is never earlier than mine.
  const same = timeOf(serverIn) >= time ? serverIn : { ...serverIn, updatedAt: time };
  return { record: same, clashes, changed };
}

/** The same record but for its time and what is copied up. */
export function sameContent(a: MergeRecord, b: MergeRecord, rules: MergeRules): boolean {
  const skip = new Set([...rules.ignore, ...(rules.copiedUp?.fields ?? [])]);
  const content = (record: MergeRecord) =>
    Object.fromEntries(Object.entries(prepared(record, rules)).filter(([key]) => !skip.has(key)));
  return samePart(content(a), content(b));
}

/** `record` with the clashing parts as `from` has them. */
function withPartsOf(
  record: MergeRecord,
  clashes: readonly MergeClash[],
  from: MergeRecord,
  rules: MergeRules
): MergeRecord {
  const source = prepared(from, rules);
  return clashes.length === 0
    ? record
    : clashes.reduce(
        (next, { path }) => putPart(next, path, getPart(source, path, rules), rules),
        prepared(record, rules)
      );
}

/**
 * The browser's side of the same merge, on its startup pull: the server's record with my unsent
 * changes, and my own text where both changed. `bases` is what the next push compares with; none
 * when this browser has nothing the server hasn't.
 */
export function pullThreeWay(
  bases: readonly MergeRecord[],
  mine: MergeRecord,
  server: MergeRecord,
  rules: MergeRules
): { record: MergeRecord; bases: MergeRecord[]; clashes: MergeClash[] } {
  const merged = mergeThreeWay(bases, mine, server, rules);
  if (!merged.changed && merged.clashes.length === 0) {
    return { record: merged.record, bases: [], clashes: [] };
  }
  return {
    record: withPartsOf(merged.record, merged.clashes, mine, rules),
    bases: [withPartsOf(server, merged.clashes, bases[0]!, rules)],
    clashes: merged.clashes,
  };
}

/** The starting versions with the copy being sent: a lost reply leaves the server at any of them. */
export function basesWithSent(bases: readonly MergeRecord[], sent: MergeRecord): MergeRecord[] {
  const [first, ...rest] = bases;
  if (!first) return [];
  const others = rest.filter(base => !samePart(base, sent));
  return [first, ...[...others, sent].slice(1 - MERGE_BASES_MAX)];
}

/**
 * The starting versions after the server answered for `sent`, the record being `now`. Null: this
 * answer is about a copy no longer waited for (a later one was answered first), nothing changes.
 */
export function basesAfterReply(input: {
  bases: readonly MergeRecord[];
  sent: MergeRecord;
  now: MergeRecord;
  clashes: readonly MergeClash[];
  rules: MergeRules;
}): MergeRecord[] | null {
  const { bases, sent, now, clashes, rules } = input;
  if (!bases.some(base => samePart(base, sent))) return null;
  if (clashes.length === 0 && sameContent(now, sent, rules)) return [];
  return [withPartsOf(sent, clashes, bases[0]!, rules)];
}

/** Starting versions as sent with a push, by record id; what isn't shaped like them is left out. */
export function readMergeBases(raw: unknown): Record<string, MergeRecord[]> {
  const out: Record<string, MergeRecord[]> = {};
  if (!isObject(raw)) return out;
  for (const [id, list] of Object.entries(raw)) {
    if (!id || id === '__proto__' || !Array.isArray(list)) continue;
    if (list.length === 0 || list.length > MERGE_BASES_MAX) continue;
    if (list.every(base => isObject(base) && base.id === id)) out[id] = list as MergeRecord[];
  }
  return out;
}

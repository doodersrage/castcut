/**
 * Server: which part of the database changed, for what is kept in memory. studioDbStamp
 * (studio-db.ts) says only that something was written; a check's answer is written far more often
 * than what a file was made from.
 *
 * Our connection gets temporary triggers (they live in it alone: nothing is stored, no schema
 * changes) that say each write to the watched tables, whoever makes it. Any write by another
 * connection, a changed schema, or one that can't be watched counts as a change of everything.
 * A write that is rolled back still counts. Nothing is kept from inside a transaction.
 */
import type { DatabaseSync, StatementSync } from 'node:sqlite';
import { getStudioDb, studioDbInTransaction, studioDbStamp } from './studio-db';

/**
 * What a file's need is worked out from, besides the check rows (needsRevision). The unit suite's
 * guard (scripts/unit-test-need-guard.mjs) covers database reads, in code that a unit test runs. A
 * need that comes to depend on a setting, a file on disk or something in memory needs its own way
 * to be worked out again.
 */
export const NEED_TABLES = ['gallery_entries', 'comfy_owned_files', 'submitted_graphs'] as const;
const LINKS_KEY = 'adult-derived-links';
/** The kv rows it is worked out from, by how their keys start. */
export const NEED_KV_KEYS = [
  LINKS_KEY,
  'adult-full-check:',
  'adult-job-rating',
  'adult-job-tool:',
  'comfy-file-job:',
  'comfy-input-sha:',
  'picture-version:',
] as const;
const CHECKS = 'comfy_file_checks';

/** A check row that was written or taken off: its key (`gate:…` or a file's) and content. */
export type CheckChange = { key: string; sha256: string; gone: boolean };

type Watch = {
  id: number;
  dataVersion: number;
  schemaVersion: number;
  /** Counted up by every change that isn't ours, or can't be told. */
  others: number;
  needs: number;
  links: number;
  checks: CheckChange[];
  /** How many check changes there were before the first of `checks`. */
  before: number;
  readData: StatementSync;
  readSchema: StatementSync;
};
/** On the connection itself, for every copy of this module that uses it. */
const WATCH = Symbol.for('castcut.db-changes');
type Watched = DatabaseSync & { [WATCH]?: Watch };
const ids = globalThis as { __castcutDbWatches?: number };

const CHECKS_KEPT = 5_000;
const FUNCTION = 'castcut_db_changed';

function noted(watch: Watch, table: string, was: unknown[], is: unknown[]): void {
  if (table === CHECKS) {
    for (const [row, gone] of [
      [was, true],
      [is, false],
    ] as const) {
      if (row[0] !== null) {
        watch.checks.push({ key: String(row[0]), sha256: String(row[1]), gone });
      }
    }
    if (watch.checks.length > CHECKS_KEPT * 2) {
      watch.before += watch.checks.length - CHECKS_KEPT;
      watch.checks = watch.checks.slice(-CHECKS_KEPT);
    }
    return;
  }
  if (table === 'kv') {
    const keys = [was[0], is[0]].filter(key => key !== null).map(String);
    if (!keys.some(key => NEED_KV_KEYS.some(start => key.startsWith(start)))) return;
    if (keys.includes(LINKS_KEY)) watch.links += 1;
  }
  watch.needs += 1;
}

/** (Written again after a schema change: a table made anew has none.) */
function setTriggers(db: DatabaseSync, watch: Watch): void {
  db.function(FUNCTION, { varargs: true }, (table, a, b, c, d) => {
    noted(watch, String(table), [a, b], [c, d]);
    return null;
  });
  // (INSERT OR REPLACE says no DELETE: what it takes the place of has the same key, and content.)
  const columns = (table: string) =>
    table === CHECKS ? ['file_key', 'sha256'] : table === 'kv' ? ['key', 'scope'] : [];
  for (const table of [...NEED_TABLES, 'kv', CHECKS]) {
    for (const event of ['INSERT', 'UPDATE', 'DELETE']) {
      const of = (side: 'OLD' | 'NEW', known: boolean) =>
        [0, 1].map(at => {
          const column = columns(table)[at];
          return known && column ? `${side}.${column}` : 'NULL';
        });
      const args = [...of('OLD', event !== 'INSERT'), ...of('NEW', event !== 'DELETE')];
      db.exec(
        `DROP TRIGGER IF EXISTS temp.castcut_${table}_${event};
         CREATE TEMP TRIGGER castcut_${table}_${event} AFTER ${event} ON main.${table}
         BEGIN SELECT ${FUNCTION}('${table}', ${args.join(', ')}); END;`
      );
    }
  }
}

const numberOf = (statement: StatementSync, name: string): number => {
  const value = (statement.get() as Record<string, unknown> | undefined)?.[name];
  if (typeof value !== 'number') throw new Error('the database did not say whether it changed');
  return value;
};

/** The watch on our connection, looked at now; null: it can't be watched. */
function look(): Watch | null {
  const db = getStudioDb() as Watched;
  try {
    let watch = db[WATCH];
    if (!watch) {
      // What a transaction makes may be undone, the triggers too.
      if (db.isTransaction) return null;
      const readData = db.prepare('PRAGMA data_version');
      const readSchema = db.prepare('PRAGMA main.schema_version');
      ids.__castcutDbWatches = (ids.__castcutDbWatches ?? 0) + 1;
      watch = {
        ...{ id: ids.__castcutDbWatches, others: 0, needs: 0, links: 0, checks: [], before: 0 },
        dataVersion: numberOf(readData, 'data_version'),
        schemaVersion: numberOf(readSchema, 'schema_version'),
        ...{ readData, readSchema },
      };
      setTriggers(db, watch);
      db[WATCH] = watch;
      return watch;
    }
    const dataVersion = numberOf(watch.readData, 'data_version');
    const schemaVersion = numberOf(watch.readSchema, 'schema_version');
    if (schemaVersion !== watch.schemaVersion) {
      watch.others += 1;
      if (db.isTransaction) return null;
      setTriggers(db, watch);
      watch.schemaVersion = schemaVersion;
    }
    if (dataVersion !== watch.dataVersion) {
      watch.others += 1;
      watch.dataVersion = dataVersion;
    }
    return watch;
  } catch {
    return null;
  }
}

/**
 * Changes whenever anything a file's need is worked out from was written, the check rows apart
 * (checkChangesSince). Take it before reading. Throws when nothing can be told.
 */
export function needsRevision(): string {
  const watch = look();
  return watch ? `${watch.id}:${watch.others}:${watch.needs}` : `any ${studioDbStamp()}`;
}

/** The same for the stored links alone. */
export function linksRevision(): string {
  const watch = look();
  return watch ? `${watch.id}:${watch.others}:${watch.links}` : `any ${studioDbStamp()}`;
}

/**
 * The check rows written since `mark` (null: only where they stand now), and the mark for the next
 * ask. `changed` is null when that isn't known. Another connection's writes are none of them:
 * needsRevision tells of those.
 */
export function checkChangesSince(mark: number | null): {
  mark: number;
  changed: readonly CheckChange[] | null;
} {
  const watch = look();
  // (Not watched: needsRevision changes with every write.)
  if (!watch) return { mark: -1, changed: mark === -1 ? [] : null };
  const now = watch.before + watch.checks.length;
  if (mark === null || mark === now) return { mark: now, changed: [] };
  const known = mark >= watch.before && mark < now;
  return { mark: now, changed: known ? watch.checks.slice(mark - watch.before) : null };
}

/* ---- what is worked out from the watched rows ---- */

/** Unit tests: the guard on what is read meanwhile (scripts/unit-test-need-guard.mjs). */
type ReadGuard = { stack: string[]; tables: unknown; keys: unknown; checks: string };
const readGuard = (globalThis as { __castcutNeedReads?: ReadGuard }).__castcutNeedReads;
if (readGuard)
  Object.assign(readGuard, { tables: NEED_TABLES, keys: NEED_KV_KEYS, checks: CHECKS });

/** `walk`: may look in the check rows too (it says which, and is told of their changes). */
export function whileWorkedOut<T>(what: 'need' | 'walk', work: () => T): T {
  if (!readGuard) return work();
  readGuard.stack.push(what);
  try {
    return work();
  } finally {
    readGuard.stack.pop();
  }
}

let failures = 0;
/** Something could not be read, and an answer was given without it: that one isn't kept. */
export function noteNotRead(): void {
  failures += 1;
}
export const notRead = (): number => failures;

const KEPT_MAX = 50_000;
let kept: { revision: string; answers: Map<string, unknown> } | null = null;

/**
 * `work`'s answer, kept until needsRevision changes. For what is read from NEED_TABLES and
 * NEED_KV_KEYS alone, never the check rows. Not kept: one that threw, or was given without
 * something that could not be read (noteNotRead).
 */
export function rememberNeed<T>(name: string, work: () => T): T {
  if (studioDbInTransaction()) return work();
  const revision = needsRevision();
  if (kept?.revision !== revision || kept.answers.size > KEPT_MAX) {
    kept = { revision, answers: new Map() };
  }
  const { answers } = kept;
  if (answers.has(name)) return answers.get(name) as T;
  const before = failures;
  const answer = whileWorkedOut('need', work);
  if (failures === before) answers.set(name, answer);
  return answer;
}

/** Tests: everything kept by these revisions is worked out again. */
export function forgetWorkedOutForTests(): void {
  const watch = look();
  if (watch) watch.others += 1;
  kept = null;
}

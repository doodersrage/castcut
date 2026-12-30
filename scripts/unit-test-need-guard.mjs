/**
 * Loaded into every unit test process (run-unit-tests.mjs). What a file's need is worked out from
 * is kept in memory until one of the tables watched for it changes (src/lib/sqlite/db-changes.ts).
 * Only watched tables are read while it is worked out: a read of any other one is written down
 * here, and the run fails.
 */
import { appendFileSync } from 'node:fs';
import { StatementSync } from 'node:sqlite';

/** db-changes.ts fills in the tables and keys, and says when it works something out. */
const watched = { stack: [], tables: [], keys: [], checks: '' };
globalThis.__castcutNeedReads = watched;

const read = new Map();
/** The tables a statement reads: found once for each. */
function tablesOf(sql) {
  let names = read.get(sql);
  if (!names) {
    const found = sql.matchAll(/\b(?:FROM|JOIN)\s+(?:main\.)?([a-z_]+)/gi);
    names = new Set([...found].map(([, name]) => name));
    read.set(sql, names);
  }
  return names;
}

/** Why this read isn't watched; null: it is. */
export function unwatchedRead(sql, args, what, { tables, keys, checks }) {
  for (const table of tablesOf(sql)) {
    // The database's own notes: set once, before anything is read.
    if (tables.includes(table) || table === 'schema_meta') continue;
    if (table === checks && what === 'walk') continue;
    if (table === 'kv' && args.some(arg => keys.some(key => String(arg).startsWith(key)))) continue;
    return table === 'kv' ? `kv ${args.map(arg => String(arg).slice(0, 40)).join(' ')}` : table;
  }
  return null;
}

const told = new Set();
for (const name of ['get', 'all', 'iterate']) {
  const real = StatementSync.prototype[name];
  StatementSync.prototype[name] = function read(...args) {
    const what = watched.stack.at(-1);
    if (what) {
      const table = unwatchedRead(this.sourceSQL, args, what, watched);
      if (table && !told.has(table)) {
        told.add(table);
        const log = process.env.CASTCUT_UNIT_NEED_LOG;
        const file = process.argv[1] ?? '';
        if (log) appendFileSync(log, `${JSON.stringify({ file, table, what })}\n`);
      }
    }
    return real.apply(this, args);
  };
}

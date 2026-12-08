/**
 * The way back for the server-clip back-fill (src/lib/day/clip-backfill.ts; docs/clip-backfill.md):
 * remove exactly the Gallery entries it filed — the entry ids in each owner's kv record
 * `server-clip-backfill`. A dry run by default (prints what it would remove); `--apply` removes
 * them. ComfyUI's files, Scenes, runs and every other Gallery entry are not touched.
 *
 *   node --import tsx scripts/clip-backfill-undo.mts <data-dir> [--owner <user id>] [--apply]
 *
 * Stop the app and close its tabs first, and keep a copy of studio.sqlite. Removed entries are
 * tombstoned (gallery_deleted_ids) as a Gallery delete is, so a browser drops its copy when it next
 * syncs. The record stays (marked undone): the back-fill never files those clips again. Kept
 * copies under gallery-media are left for Settings → Data → Find old copies.
 */
import { join, resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import {
  CLIP_BACKFILL_KV_KEY,
  clipBackfillUndoPlan,
  normalizeClipBackfillRecord,
} from '../src/lib/day/clip-backfill';

function arg(name: string): string | undefined {
  const index = process.argv.indexOf(name);
  return index > 0 ? process.argv[index + 1] : undefined;
}

const [dataDir] = process.argv.slice(2).filter(value => !value.startsWith('--'));
if (!dataDir) {
  console.error(
    'usage: node --import tsx scripts/clip-backfill-undo.mts <data-dir> [--owner <user id>] [--apply]'
  );
  process.exit(2);
}
const apply = process.argv.includes('--apply');
const onlyOwner = arg('--owner');

const db = new DatabaseSync(join(resolve(dataDir), 'studio.sqlite'), { readOnly: !apply });
const records = db
  .prepare('SELECT scope, json FROM kv WHERE key = ?')
  .all(CLIP_BACKFILL_KV_KEY) as Array<{ scope: string; json: string }>;
if (!records.length) {
  console.log('No back-fill record: nothing was filed, nothing to remove.');
  process.exit(0);
}

let total = 0;
for (const row of records) {
  // kv scope "user:<id>" ↔ Gallery owner "<id>"; "global" (sign-in off) ↔ "".
  const owner = row.scope.startsWith('user:') ? row.scope.slice('user:'.length) : '';
  if (onlyOwner !== undefined && owner !== onlyOwner) continue;
  let raw: unknown;
  try {
    raw = JSON.parse(row.json);
  } catch {
    console.log(`${row.scope}: the record can't be read — skipped.`);
    continue;
  }
  const record = normalizeClipBackfillRecord(raw);
  const gallery = (
    db
      .prepare('SELECT id, prompt_id, json FROM gallery_entries WHERE owner = ?')
      .all(owner) as Array<{
      id: string;
      prompt_id: string | null;
      json: string;
    }>
  ).map(entry => {
    let filedFromRun: unknown;
    try {
      filedFromRun = (JSON.parse(entry.json) as { filedFromRun?: unknown }).filedFromRun;
    } catch {
      filedFromRun = undefined;
    }
    return { id: entry.id, promptId: entry.prompt_id, filedFromRun };
  });
  const plan = clipBackfillUndoPlan(record, gallery);
  total += plan.remove.length;
  console.log(
    `${row.scope}: ${record.ids.length} clips filed, ${plan.remove.length} entries to remove` +
      (plan.missing.length ? `, ${plan.missing.length} already gone` : '')
  );
  for (const id of plan.remove) console.log(`  ${id}`);
  if (!apply || !plan.remove.length) continue;
  const now = Date.now();
  db.exec('BEGIN');
  try {
    const tomb = db.prepare(
      'INSERT OR REPLACE INTO gallery_deleted_ids (owner, id, deleted_at) VALUES (?, ?, ?)'
    );
    const drop = db.prepare('DELETE FROM gallery_entries WHERE owner = ? AND id = ?');
    for (const id of plan.remove) {
      tomb.run(owner, id, now);
      drop.run(owner, id);
    }
    db.prepare('UPDATE kv SET json = ?, updated_at = ? WHERE scope = ? AND key = ?').run(
      JSON.stringify({ ...(raw as object), undone: now }),
      now,
      row.scope,
      CLIP_BACKFILL_KV_KEY
    );
    db.exec('COMMIT');
  } catch (error) {
    db.exec('ROLLBACK');
    throw error;
  }
}
db.close();
console.log(
  apply
    ? `Removed ${total} entries.`
    : `Dry run: ${total} entries would be removed. Run again with --apply to remove them.`
);

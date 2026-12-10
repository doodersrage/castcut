/**
 * The way back for the server-clip back-fill (src/lib/day/clip-backfill.ts; docs/clip-backfill.md):
 * remove exactly what it filed — the Gallery entries in each owner's kv record
 * `server-clip-backfill`, and on the server's adult list what filing them added (their records,
 * the links the record lists, films held only by them). A clip read since it was filed, with a
 * result of its own (clipBackfillReadSince), is left, with its result. A dry run by default (prints what it would do); `--apply` does it.
 * ComfyUI's files, Scenes, runs and every other Gallery entry are not touched.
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
import { undoClipBackfill } from '../src/lib/day/clip-backfill-undo';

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

const db = new DatabaseSync(join(resolve(dataDir), 'studio.sqlite'), { readOnly: !apply });
const reports = undoClipBackfill(db, { apply, owner: arg('--owner') });
db.close();
if (!reports.length) {
  console.log('No back-fill record: nothing was filed, nothing to remove.');
  process.exit(0);
}

let total = 0;
for (const report of reports) {
  if (report.unreadable) {
    console.log(`${report.scope}: the record can't be read — skipped.`);
    continue;
  }
  total += report.remove.length;
  const { adult } = report;
  const linked = Object.entries(adult.linkRecords)
    .map(([kind, count]) => `${count} ${kind}`)
    .join(', ');
  console.log(
    [
      `${report.scope}: ${report.filed} clips filed`,
      `  Gallery entries to remove: ${report.remove.length}`,
      `  already gone (their adult records left): ${report.missing}`,
      `  read since they were filed, with a result (left as they are): ${report.kept}`,
      `  adult list — clip records: ${adult.clipRecords}, film records: ${adult.filmRecords}`,
      `  adult list — links removed: ${adult.linksRemoved}, put back as they were: ${adult.linksRestored}, written again since (left): ${adult.linksChangedSince}`,
      `  adult list — linked records no longer held: ${linked || '0'}`,
    ].join('\n')
  );
  for (const id of report.remove) console.log(`    ${id}`);
}
console.log(
  apply
    ? `Removed ${total} entries, and what filing them added to the adult list.`
    : `Dry run: ${total} entries would be removed. Run again with --apply to remove them.`
);

/**
 * Dry run of migration 10 (the ComfyUI owner index, sqlite/comfy-file-owners.ts) on a COPY of an
 * install's database: it migrates a second, private copy and runs the one-time backfill there,
 * then prints counts only — no names, ids, prompts or file names — and deletes that copy.
 *
 *   node --import tsx scripts/owner-index-dry-run.mts --copy <folder holding a copy of studio.sqlite*>
 *
 * The folder given is never opened as a database: its studio.sqlite (with -wal / -shm) is copied
 * into a temporary folder first. It is refused (exit 3) when it is, sits inside, or contains the
 * app's data folder (scripts/lib/data-dir-guard.mjs: the default `.prompt-studio-data` and any
 * PROMPT_DATA_DIR an .env names), the Docker image's /data, or Docker's own volume store.
 *
 * Exit 0: migrated to the new version, the backfill done (every row read), and no existing table
 * lost a row. A 'partial' back-fill (some rows unreadable) or a failed one exits 1.
 * Exit 1: any of those not so (the report says which). Exit 2: usage. Exit 3: refused.
 */

import { copyFileSync, existsSync, mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { DatabaseSync } from 'node:sqlite';
import { checkScratchDataDir } from './lib/data-dir-guard.mjs';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

function refuse(reason: string): never {
  console.error(`owner-index-dry-run: refused — ${reason}`);
  process.exit(3);
}

const at = process.argv.indexOf('--copy');
const given = at > 0 ? process.argv[at + 1] : undefined;
if (!given?.trim()) {
  console.error(
    'usage: node --import tsx scripts/owner-index-dry-run.mts --copy <folder holding a copy of studio.sqlite*>'
  );
  process.exit(2);
}
const copyDir = path.resolve(given.trim());
const real = (dir: string) => {
  try {
    return realpathSync(dir);
  } catch {
    return dir;
  }
};
const guard = checkScratchDataDir({
  env: { PROMPT_DATA_DIR: copyDir },
  cwd: process.cwd(),
  repoRoot,
});
if (!guard.ok) refuse(guard.reason);
// The image's data folder, and Docker's volume store (where the castcut_data volume lives).
for (const live of ['/data', '/var/lib/docker']) {
  const rel = path.relative(live, real(copyDir));
  const inside = rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel));
  if (inside) refuse(`${copyDir} is the live Docker data (${live}): copy studio.sqlite* out first`);
}
if (
  process.env.PROMPT_DATA_DIR?.trim() &&
  real(path.resolve(process.env.PROMPT_DATA_DIR)) === real(copyDir)
) {
  refuse(`${copyDir} is this shell's PROMPT_DATA_DIR: copy studio.sqlite* to a folder of its own`);
}
const source = path.join(copyDir, 'studio.sqlite');
if (!existsSync(source)) refuse(`no studio.sqlite in ${copyDir}`);

// A second copy, the script's own: the folder given stays as it was.
const work = mkdtempSync(path.join(tmpdir(), 'castcut-owner-dry-run-'));
let exitCode = 1;
try {
  for (const suffix of ['', '-wal', '-shm']) {
    if (existsSync(source + suffix))
      copyFileSync(source + suffix, path.join(work, `studio.sqlite${suffix}`));
  }
  process.env.PROMPT_DATA_DIR = work;

  const tableCounts = (db: DatabaseSync) =>
    Object.fromEntries(
      (
        db
          .prepare(
            "SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'"
          )
          .all() as Array<{ name: string }>
      ).map(({ name }) => [
        name,
        Number(
          (
            db.prepare(`SELECT count(*) AS n FROM "${name.replace(/"/g, '""')}"`).get() as {
              n: number;
            }
          ).n
        ),
      ])
    ) as Record<string, number>;
  const version = (db: DatabaseSync) =>
    Number((db.prepare('PRAGMA user_version').get() as { user_version: number }).user_version);

  const raw = new DatabaseSync(path.join(work, 'studio.sqlite'));
  const before = { version: version(raw), tables: tableCounts(raw) };
  raw.close();

  const studio = await import('../src/lib/sqlite/studio-db');
  const owners = await import('../src/lib/sqlite/comfy-file-owners');
  const db = studio.getStudioDb();
  owners.ensureComfyOwnerBackfill();
  const after = { version: version(db), tables: tableCounts(db) };

  const labels = new Map<string, string>();
  const label = (owner: string) => {
    if (owner === owners.COMFY_OWNER_SHARED) return 'shared';
    if (owner === owners.COMFY_OWNER_ADMIN) return 'administrator (token)';
    if (!labels.has(owner)) labels.set(owner, `user #${labels.size + 1}`);
    return labels.get(owner)!;
  };
  const byOwner = (table: 'comfy_owned_jobs' | 'comfy_owned_files') =>
    (
      db
        .prepare(
          `SELECT owner, origin, count(*) AS n FROM ${table} GROUP BY owner, origin ORDER BY owner`
        )
        .all() as Array<{
        owner: string;
        origin: string;
        n: number;
      }>
    ).map(row => ({ owner: label(row.owner), origin: row.origin, count: Number(row.n) }));
  const backfill = owners.comfyOwnerBackfillReport();
  let namingNothing = 0;
  for (const row of db
    .prepare('SELECT prompt_id, json FROM gallery_entries')
    .iterate() as Iterable<{
    prompt_id: string | null;
    json: string;
  }>) {
    let refs = { files: [] as unknown[], promptIds: [] as string[] };
    try {
      refs = owners.storedComfyRefs(JSON.parse(row.json));
    } catch {
      // unreadable: counted as naming nothing
    }
    if (!refs.files.length && !refs.promptIds.length && !row.prompt_id?.trim()) namingNothing += 1;
  }
  const lost = Object.entries(before.tables)
    .filter(([name, count]) => (after.tables[name] ?? 0) < count)
    .map(([name, count]) => ({ table: name, before: count, after: after.tables[name] ?? 0 }));
  const report = {
    schemaVersion: {
      before: before.version,
      after: after.version,
      expected: studio.STUDIO_DB_VERSION,
    },
    // done | partial (some rows unreadable, counted) | failed (with its reason) | not run
    backfill: backfill?.state ?? 'not run',
    backfillUnreadableRows: backfill?.unreadable ?? 0,
    ...(backfill?.reason ? { backfillFailedBecause: backfill.reason } : {}),
    traced: {
      jobs: byOwner('comfy_owned_jobs'),
      files: byOwner('comfy_owned_files'),
      distinctJobs: Number(
        (
          db.prepare('SELECT count(DISTINCT prompt_id) AS n FROM comfy_owned_jobs').get() as {
            n: number;
          }
        ).n
      ),
      distinctFiles: Number(
        (
          db.prepare('SELECT count(DISTINCT file_key) AS n FROM comfy_owned_files').get() as {
            n: number;
          }
        ).n
      ),
      filesWithMoreThanOneOwner: Number(
        (
          db
            .prepare(
              'SELECT count(*) AS n FROM (SELECT file_key FROM comfy_owned_files GROUP BY file_key HAVING count(*) > 1)'
            )
            .get() as { n: number }
        ).n
      ),
    },
    galleryEntries: {
      total: after.tables.gallery_entries ?? 0,
      namingNoComfyFileOrJob: namingNothing,
    },
    untraced:
      'not counted: ComfyUI outputs no saved data names; they are found one at a time, on first open (ComfyUI folders are never listed)',
    existingTablesThatLostRows: lost,
  };
  studio.closeStudioDb();
  console.log(JSON.stringify(report, null, 2));
  const good =
    report.schemaVersion.after === report.schemaVersion.expected &&
    report.backfill === 'done' &&
    lost.length === 0;
  console.log(good ? 'RESULT: good' : 'RESULT: NOT good (see above)');
  exitCode = good ? 0 : 1;
} finally {
  rmSync(work, { recursive: true, force: true });
}
process.exit(exitCode);

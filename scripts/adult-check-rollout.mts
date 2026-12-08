/**
 * The one-time pass over adult marks made before the server's record of adult checks
 * (src/lib/adult/adult-check-rollout.ts says what it does to each mark, and the way back). Its
 * own release: never run on start-up.
 *
 *   Dry run — counts only, nothing written; run it on a COPY of the data folder (the database is
 *   opened read-only, never migrated):
 *     node --import tsx scripts/adult-check-rollout.mts --dry-run <data-dir> [--recheck-page-passes]
 *   The pass (stop the app first; keep a backup of studio.sqlite):
 *     node --import tsx scripts/adult-check-rollout.mts --apply <data-dir> [--recheck-page-passes]
 *   The way back (removes exactly the holds the pass added, and its key):
 *     node --import tsx scripts/adult-check-rollout.mts --undo <data-dir>
 *
 * --recheck-page-passes overrides the setting "Re-check page-reported passes too" (kv
 * adult-check-settings, off by default) for this run.
 */

import { existsSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';

const args = process.argv.slice(2);
const mode = args.find(arg => arg === '--dry-run' || arg === '--apply' || arg === '--undo');
const dir = args.find(arg => !arg.startsWith('--'));
const recheck = args.includes('--recheck-page-passes') ? true : undefined;
if (!mode || !dir) {
  console.error(
    'Usage: adult-check-rollout.mts --dry-run|--apply|--undo <data-dir> [--recheck-page-passes]'
  );
  process.exit(2);
}
const dataDir = resolve(dir);
const dbPath = join(dataDir, 'studio.sqlite');
if (!existsSync(dbPath)) {
  console.error(`No studio.sqlite in ${dataDir}`);
  process.exit(2);
}

if (mode === '--dry-run') {
  const { planRolloutFor } = await import('../src/lib/sqlite/adult-check-rollout-store');
  const db = new DatabaseSync(dbPath, { readOnly: true });
  try {
    const plan = planRolloutFor(db, recheck === undefined ? {} : { recheckPagePasses: recheck });
    console.log(
      JSON.stringify(
        {
          dryRun: true,
          recheckPagePasses: plan.recheckPagePasses,
          lastRun: plan.since || null,
          counts: plan.counts,
        },
        null,
        2
      )
    );
  } finally {
    db.close();
  }
} else {
  process.env.PROMPT_DATA_DIR = dataDir;
  const store = await import('../src/lib/sqlite/adult-check-rollout-store');
  if (mode === '--undo') {
    console.log(JSON.stringify(store.undoAdultCheckRollout(), null, 2));
  } else {
    const counts = store.applyAdultCheckRollout(
      recheck === undefined ? {} : { recheckPagePasses: recheck }
    );
    console.log(JSON.stringify({ applied: true, counts }, null, 2));
  }
}

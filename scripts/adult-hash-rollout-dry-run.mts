/**
 * Dry run of the adult-mark hash rollout (src/lib/gallery/adult-seal.ts): what the server's pass
 * would do to the marks on a data folder's Gallery rows, from the ComfyUI output files' modified
 * times — printed, nothing written. Run it on a COPY of the data folder (the database is opened
 * read-only — SQLite may still add its -wal/-shm side files next to it; a copy is the safe habit).
 *
 *   node --import tsx scripts/adult-hash-rollout-dry-run.mts <data-dir> <comfyui-output-dir> \
 *     [--input-dir <comfyui-input-dir>] [--trust-mtimes] [--tolerance-sec 120]
 *
 * Per entry the file compared is the take's first ComfyUI file (output/<subfolder>/<filename>),
 * not the app's kept copy — the name is what ComfyUI reuses after its folder is cleaned, and a
 * kept copy's modified time is when the app copied it. Held entries are text-free stubs on the
 * server (no file names): the page seals those, so they count as 'skipped' here (listed apart).
 */

import { statSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import {
  ADULT_SEAL_CLOCK_TOLERANCE_MS,
  adultSealSummary,
  emptyAdultSealCounts,
  planAdultSeal,
  type AdultSealCase,
  type AdultSealEntry,
} from '../src/lib/gallery/adult-seal';
import { isGalleryEntryHidden } from '../src/lib/gallery/adult-check';

function arg(name: string): string | undefined {
  const index = process.argv.indexOf(name);
  return index > 0 ? process.argv[index + 1] : undefined;
}

const [dataDir, outputDir] = process.argv.slice(2).filter(value => !value.startsWith('--'));
if (!dataDir || !outputDir) {
  console.error(
    'usage: node --import tsx scripts/adult-hash-rollout-dry-run.mts <data-dir> <comfyui-output-dir> [--input-dir <dir>] [--trust-mtimes] [--tolerance-sec 120]'
  );
  process.exit(2);
}
const inputDir = arg('--input-dir');
const trustTimes = process.argv.includes('--trust-mtimes');
const toleranceSec = Number(arg('--tolerance-sec'));
const toleranceMs = Number.isFinite(toleranceSec)
  ? toleranceSec * 1000
  : ADULT_SEAL_CLOCK_TOLERANCE_MS;

const db = new DatabaseSync(join(resolve(dataDir), 'studio.sqlite'), { readOnly: true });
const rows = db.prepare('SELECT owner, json FROM gallery_entries').all() as Array<{
  owner: string;
  json: string;
}>;
db.close();

const byOwner = new Map<string, AdultSealEntry[]>();
let heldStubs = 0;
for (const row of rows) {
  try {
    const entry = JSON.parse(row.json) as AdultSealEntry;
    if (!entry?.id) continue;
    if (isGalleryEntryHidden(entry)) heldStubs += 1;
    const list = byOwner.get(row.owner) ?? [];
    list.push(entry);
    byOwner.set(row.owner, list);
  } catch {
    // unreadable row
  }
}

function statFile(file: { filename: string; subfolder: string; type: string }): number | null {
  const root = file.type === 'input' ? inputDir : file.type === 'output' ? outputDir : undefined;
  if (!root) return null;
  try {
    return statSync(join(resolve(root), file.subfolder, file.filename)).mtimeMs;
  } catch {
    return null;
  }
}

const total = emptyAdultSealCounts();
const byState: Record<string, Partial<Record<AdultSealCase, number>>> = {};
let copiedAny = false;
for (const [owner, entries] of byOwner) {
  const plan = planAdultSeal(entries, statFile, { toleranceMs, trustTimes });
  copiedAny ||= plan.copiedFolder;
  for (const item of plan.items) {
    total[item.case] += 1;
    const state = item.state ?? 'none';
    byState[state] ??= {};
    byState[state]![item.case] = (byState[state]![item.case] ?? 0) + 1;
  }
  console.log(
    `owner ${owner || '(shared)'}: ${entries.length} entries —`,
    JSON.stringify(plan.counts),
    plan.copiedFolder ? '(folder looks copied: gated)' : ''
  );
}
console.log('\nall owners:', JSON.stringify(total));
console.log('by mark:', JSON.stringify(byState));
console.log(`held stubs (no file names on the server; the page seals them): ${heldStubs}`);
console.log(`clock tolerance: ${toleranceMs / 1000}s; trust modified times: ${trustTimes}`);
console.log('\n' + adultSealSummary(total, copiedAny));
console.log('\nNothing was written.');

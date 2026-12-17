/**
 * Dry run of the Cast item 4 import (Places → Locations, PR 2) on a COPY of an install's
 * database: what the import would create from each Cast's home and workplace, counted. It
 * prints counts only — no names, ids, words or file names — and writes nothing anywhere: the
 * folder given is copied into a private temporary folder, that copy is opened read only, and
 * the temporary folder is deleted at the end (also on failure).
 *
 *   node --import tsx scripts/locations-import-dry-run.mts --copy <folder holding a copy of studio.sqlite*>
 *
 * Refused (exit 3) when the folder is, sits inside, or contains the app's data folder
 * (scripts/lib/data-dir-guard.mjs), the Docker image's /data, or Docker's own volume store.
 *
 * What the import does, as counted here (owner decision: Locations only for a changed place or
 * one with room photos):
 *   - a home or workplace picked (a design), in her own words, or left unset with room photos
 *     → one Location she owns (`loc-home-<castId>` / `loc-work-<castId>`);
 *   - a place turned off → none (her own Location would win over "off"); unset, no photos → none;
 *   - skipped: she already owns one of that kind, its fixed id was deleted (a tombstone), the
 *     200 limit, a fixed id over 80 characters, a removed Cast, or a conversion that does not read
 *     back byte for byte the same in the readers, or a room photo it cannot carry (expected 0).
 *
 * Exit 0: every count read, and no conversion mismatch. Exit 1: a mismatch or an unreadable row.
 * Exit 2: usage. Exit 3: refused.
 */

import { copyFileSync, existsSync, mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { DatabaseSync } from 'node:sqlite';
import { checkScratchDataDir } from './lib/data-dir-guard.mjs';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

function refuse(reason: string): never {
  console.error(`locations-import-dry-run: refused — ${reason}`);
  process.exit(3);
}

const at = process.argv.indexOf('--copy');
const given = at > 0 ? process.argv[at + 1] : undefined;
if (!given?.trim()) {
  console.error(
    'usage: node --import tsx scripts/locations-import-dry-run.mts --copy <folder holding a copy of studio.sqlite*>'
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

// The import's own planner (src/lib/cast/place-import.ts): what it would make is
// worked out exactly as the browser works it out, checked against every reader.
const places = await import('../src/lib/cast/places');
const records = await import('../src/lib/location/records');
const importer = await import('../src/lib/cast/place-import');

type Raw = Record<string, unknown>;
const obj = (value: unknown): Raw =>
  value && typeof value === 'object' && !Array.isArray(value) ? (value as Raw) : {};
const list = (value: unknown): unknown[] => (Array.isArray(value) ? value : []);

const counts = {
  storesRead: 0,
  storesUnreadable: 0,
  casts: 0,
  castsRemoved: 0,
  castsWithPlaces: 0,
  castsWithPlacePhotos: 0,
  placeChoices: {
    home: { design: 0, ownWords: 0, off: 0, unset: 0 },
    work: { design: 0, ownWords: 0, off: 0, unset: 0 },
  },
  roomPhotos: 0,
  /** Photo keys whose room is not in LOCATION_ROOMS (or whose kind is not home/work). */
  roomPhotoKeysOutsideLocationRooms: 0,
  offPlacesWithRoomPhotos: 0,
  existingLocations: 0,
  existingOwnedLocations: 0,
  /** Owned Locations whose castId is on no Cast here (an ordinary Location again). */
  ownedLocationsWithUnknownCast: 0,
  /** The longest fixed id (home or work, every Cast), and how many would not fit the 80 limit. */
  longestFixedId: 0,
  fixedIdsOver80: 0,
  /** Design words over the Location limits (expected 0): rooms over 300, looks over 600. */
  designRoomWordsOver300: 0,
  designLooksOver600: 0,
  wouldCreate: { home: 0, work: 0, roomPhotosCarried: 0 },
  skipped: importer.emptyImportCounts().skipped,
  scripts: 0,
  scriptsRemoved: 0,
  scriptsWithPlaceMapHomeOrWork: 0,
};

for (const design of [...places.HOME_DESIGNS, ...places.WORK_DESIGNS]) {
  if (design.style.length > records.LOCATION_LOOK_MAX) counts.designLooksOver600 += 1;
  for (const words of Object.values(design.rooms)) {
    if (words.length > records.LOCATION_ROOM_WORDS_MAX) counts.designRoomWordsOver300 += 1;
  }
}

const work = mkdtempSync(
  path.join(existsSync(homedir()) ? homedir() : tmpdir(), 'castcut-loc-dry-run-')
);
let exitCode = 1;
try {
  for (const suffix of ['', '-wal', '-shm']) {
    if (existsSync(source + suffix))
      copyFileSync(source + suffix, path.join(work, `studio.sqlite${suffix}`));
  }
  const db = new DatabaseSync(path.join(work, 'studio.sqlite'), { readOnly: true });
  try {
    const stores = db.prepare("SELECT json FROM kv WHERE key = 'studio-extras'").all() as Array<{
      json: string;
    }>;
    for (const row of stores) {
      let extras: Raw;
      try {
        extras = obj(JSON.parse(row.json));
      } catch {
        counts.storesUnreadable += 1;
        continue;
      }
      counts.storesRead += 1;
      const removed = list(extras.characterRemovedIds).map(String);
      const characters = list(extras.characters).map(obj);
      const castIds = new Set(
        characters.map(cast => (typeof cast.id === 'string' ? cast.id.trim() : ''))
      );
      const locations = records.normalizeLocations(extras.locations);
      counts.existingLocations += locations.length;
      for (const location of locations) {
        if (!location.castId) continue;
        counts.existingOwnedLocations += 1;
        if (!castIds.has(location.castId) || removed.includes(location.castId)) {
          counts.ownedLocationsWithUnknownCast += 1;
        }
      }
      for (const cast of characters) {
        const id = typeof cast.id === 'string' ? cast.id.trim() : '';
        if (!id) continue;
        counts.casts += 1;
        if (removed.includes(id)) {
          counts.castsRemoved += 1;
          continue;
        }
        const choices = places.normalizeCastPlaces(cast.places);
        if (choices) counts.castsWithPlaces += 1;
        const photos = obj(cast.placePhotos);
        const photoKeys = Object.keys(photos).filter(
          key => typeof photos[key] === 'string' && (photos[key] as string).trim()
        );
        if (photoKeys.length) counts.castsWithPlacePhotos += 1;
        counts.roomPhotos += photoKeys.length;
        for (const key of photoKeys) {
          const [kind, room] = key.split(':');
          if (
            (kind !== 'home' && kind !== 'work') ||
            !room ||
            !records.LOCATION_ROOMS.includes(room)
          ) {
            counts.roomPhotoKeysOutsideLocationRooms += 1;
          }
        }
        for (const kind of ['home', 'work'] as const) {
          const choice = choices?.[kind];
          const tally = counts.placeChoices[kind];
          if (!choice) tally.unset += 1;
          else if ('off' in choice) tally.off += 1;
          else if ('custom' in choice) tally.ownWords += 1;
          else tally.design += 1;
          if (choice && 'off' in choice && photoKeys.some(key => key.startsWith(`${kind}:`))) {
            counts.offPlacesWithRoomPhotos += 1;
          }
          const fixed = importer.ownedLocationId(id, kind).length;
          counts.longestFixedId = Math.max(counts.longestFixedId, fixed);
          if (fixed > importer.LOCATION_ID_MAX) counts.fixedIdsOver80 += 1;
        }
      }
      const plan = importer.planCastPlaceImport({
        characters,
        removedIds: removed,
        locations,
        deleted: obj(obj(extras.recordTombstones).locations) as Record<string, number>,
        now: 0,
      });
      counts.wouldCreate.home += plan.counts.created.home;
      counts.wouldCreate.work += plan.counts.created.work;
      counts.wouldCreate.roomPhotosCarried += plan.counts.created.roomPhotos;
      for (const [reason, n] of Object.entries(plan.counts.skipped)) {
        counts.skipped[reason as keyof typeof counts.skipped] += n;
      }
    }
    for (const row of db
      .prepare('SELECT json, removed_at FROM scene_scripts')
      .iterate() as Iterable<{
      json: string | null;
      removed_at: number | null;
    }>) {
      if (row.removed_at) {
        counts.scriptsRemoved += 1;
        continue;
      }
      counts.scripts += 1;
      let script: Raw = {};
      try {
        script = obj(JSON.parse(row.json ?? '{}'));
      } catch {
        counts.storesUnreadable += 1;
      }
      const placeMap = Object.values(obj(script.placeMap));
      if (placeMap.some(value => value === 'home' || value === 'work')) {
        counts.scriptsWithPlaceMapHomeOrWork += 1;
      }
    }
  } finally {
    db.close();
  }
  console.log(JSON.stringify(counts, null, 2));
  const good = counts.skipped.mismatch === 0 && counts.storesUnreadable === 0;
  console.log(good ? 'RESULT: good' : 'RESULT: NOT good (see above)');
  exitCode = good ? 0 : 1;
} finally {
  rmSync(work, { recursive: true, force: true });
}
process.exit(exitCode);

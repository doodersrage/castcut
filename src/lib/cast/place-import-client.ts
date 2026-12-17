'use client';

/**
 * Cast item 4, PR 2: the one-time import of Cast → Places into Locations she owns, in this
 * browser (cast/place-import.ts plans it). It runs after the page's startup pull, so it reads the
 * Cast, the Locations and the deletion records as the server has them, never this device's older
 * copy: when that pull failed it does nothing this time, says so, and tries on the next start.
 *
 * Once done on a device it is not run there again (a device-only mark). Another device runs it
 * too: the fixed ids, "she owns one already" and the deletion records keep it from making
 * anything twice, or making again what was deleted. What it made and left alone goes into the
 * app's notifications.
 */
import { loadCharacters, readStore } from '../character/os';
import { pushNotification } from '../app/notification-center';
import { readBrowserValue, writeBrowserValue } from '../storage/browser-storage';
import { loadRecordTombstones } from '../storage/record-tombstones';
import { loadLocations, saveLocation } from '../location/records';
import { importReport, planCastPlaceImport, type CastPlaceImportCounts } from './place-import';

export const CAST_PLACE_IMPORT_KEY = 'castcut-cast-place-import-v1';

export type CastPlaceImportMark = {
  doneAt: number;
  /** The Locations it made (their ids), for the way back: delete these. */
  created: string[];
  counts: CastPlaceImportCounts;
};

export function loadCastPlaceImportMark(): CastPlaceImportMark | null {
  const mark = readBrowserValue<CastPlaceImportMark>(CAST_PLACE_IMPORT_KEY);
  return mark && typeof mark === 'object' && typeof mark.doneAt === 'number' ? mark : null;
}

/** Said once per page: the pull failed, so nothing was moved. */
let saidNotPulled = false;

/**
 * Run the import, once per device. `pulled`: the startup pull brought the server's Cast,
 * Locations and deletion records (or this install keeps no server copy). Returns what it did,
 * or null when it did nothing (done before, or not pulled).
 */
export function runCastPlaceImport(input: {
  pulled: boolean;
  now?: number;
}): CastPlaceImportMark | null {
  if (typeof window === 'undefined' || loadCastPlaceImportMark()) return null;
  if (!input.pulled) {
    if (!saidNotPulled) {
      saidNotPulled = true;
      pushNotification({
        kind: 'system',
        title: 'Homes and workplaces not moved yet',
        body: "This start couldn't sync with the server, so the Cast's homes and workplaces stay on the Cast page for now. Castcut tries again the next time it starts.",
        href: '/settings',
      });
    }
    return null;
  }
  const now = input.now ?? Date.now();
  const { create, counts } = planCastPlaceImport({
    characters: loadCharacters(),
    removedIds: readStore().removedIds,
    locations: loadLocations(),
    deleted: loadRecordTombstones().locations,
    now,
  });
  const created: string[] = [];
  for (const location of create) {
    const saved = saveLocation(location, now);
    if (saved) created.push(saved.id);
    else counts.skipped.mismatch += 1;
  }
  const mark: CastPlaceImportMark = { doneAt: now, created, counts };
  writeBrowserValue(CAST_PLACE_IMPORT_KEY, mark);
  const report = importReport(counts);
  if (report) pushNotification({ kind: 'system', ...report, href: '/characters' });
  return mark;
}

/** Test hook. */
export function resetCastPlaceImportForTests(): void {
  saidNotPulled = false;
}

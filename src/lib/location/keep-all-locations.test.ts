import assert from 'node:assert/strict';
import { afterEach, beforeEach, describe, it, mock } from 'node:test';
import {
  collectStudioExtras,
  mergeServerRecordListsIntoLocal,
  type StudioExtrasPayload,
} from '../app/studio-extras';
import { normalizeRunBundlePage } from '../day/run-bundle';
import { locationChoice, resolvePlaces } from '../day/script-cast';
import { resetBrowserStorageCache } from '../storage/browser-storage';
import { mergeStudioExtrasPush } from '../storage/record-list-sync';
import { loadRecordTombstones } from '../storage/record-tombstones';
import {
  exportStudioBackup,
  importStudioBackup,
  parseStudioBackupFile,
} from '../storage/studio-backup';
import {
  LOCATIONS_STORAGE_KEY,
  deleteLocation,
  loadLocations,
  locationFromSetting,
  saveLocation,
  shotPlacePhoto,
} from './records';

/**
 * Issue #766: the list of locations held 200. One more was dropped while the save reported
 * success, and reading, sync, a backup and a run's copy cut the list too. All of them stay now.
 */
const OLD_LIMIT = 200;

/** `run` in a browser of its own, with empty storage, gone when it ends. */
function inBrowser<T>(run: (storage: Map<string, string>) => T): T {
  const storage = new Map<string, string>();
  const originalWindow = globalThis.window;
  const originalDocument = globalThis.document;
  Object.defineProperty(globalThis, 'window', {
    configurable: true,
    value: {
      localStorage: {
        getItem: (key: string) => storage.get(key) ?? null,
        setItem: (key: string, value: string) => storage.set(key, value),
        removeItem: (key: string) => storage.delete(key),
        get length() {
          return storage.size;
        },
        key: (index: number) => [...storage.keys()][index] ?? null,
      },
      sessionStorage: { getItem: () => null, setItem: () => {}, removeItem: () => {} },
      setTimeout: globalThis.setTimeout.bind(globalThis),
      clearTimeout: globalThis.clearTimeout.bind(globalThis),
      dispatchEvent: () => true,
      matchMedia: () => ({
        matches: false,
        addEventListener: () => {},
        removeEventListener: () => {},
      }),
    },
  });
  // Restoring a backup sets the workspace and theme on the page's root element.
  Object.defineProperty(globalThis, 'document', {
    configurable: true,
    value: { documentElement: { dataset: {}, style: {}, classList: { toggle: () => false } } },
  });
  resetBrowserStorageCache();
  try {
    return run(storage);
  } finally {
    resetBrowserStorageCache();
    Object.defineProperty(globalThis, 'window', { configurable: true, value: originalWindow });
    Object.defineProperty(globalThis, 'document', { configurable: true, value: originalDocument });
  }
}

const wire = <T>(value: T): T => JSON.parse(JSON.stringify(value)) as T;
const ids = (count: number, prefix = 'loc') =>
  Array.from({ length: count }, (_, index) => `${prefix}-${index + 1}`);
const idsOf = (entries: unknown) => (entries as Array<{ id: string }>).map(entry => entry.id).sort();
/** What the browser's storage itself holds, not as the list reads it. */
const stored = (storage: Map<string, string>) =>
  idsOf(JSON.parse(storage.get(LOCATIONS_STORAGE_KEY)!));
const marked = () => Object.keys(loadRecordTombstones().locations ?? {});

// Each save and removal at a time of its own, as by hand.
const tick = () => mock.timers.tick(1_000);
function saveAll(wanted: string[]) {
  for (const id of wanted) {
    assert.equal(saveLocation({ id, name: `Place ${id}`, look: `look of ${id}` })?.id, id);
    tick();
  }
}

describe('locations: none is dropped (#766)', () => {
  beforeEach(() => mock.timers.enable({ apis: ['Date'], now: 1_700_000_000_000 }));
  afterEach(() => mock.timers.reset());

  for (const over of [1, 150]) {
    const all = ids(OLD_LIMIT + over);

    it(`${over} past the old limit: saved, reloaded and saved again, all stay unmarked`, () => {
      const file = inBrowser(storage => {
        saveAll(all);
        assert.deepEqual(stored(storage), [...all].sort());
        return storage.get(LOCATIONS_STORAGE_KEY)!;
      });
      inBrowser(storage => {
        storage.set(LOCATIONS_STORAGE_KEY, file);
        resetBrowserStorageCache();
        assert.deepEqual(idsOf(loadLocations()), [...all].sort());
        saveAll(['after']);
        // An edit of the last one is kept as well.
        saveLocation({ ...loadLocations().find(entry => entry.id === all.at(-1))!, look: 'new' });
        resetBrowserStorageCache();
        assert.deepEqual(idsOf(loadLocations()), [...all, 'after'].sort());
        assert.equal(loadLocations().find(entry => entry.id === all.at(-1))?.look, 'new');
        assert.deepEqual(marked(), []);
      });
    });

    it(`${over} past the old limit: a backup holds all, and a restore brings them back`, () => {
      const file = inBrowser(() => {
        saveAll(all);
        return JSON.stringify(exportStudioBackup());
      });
      inBrowser(storage => {
        importStudioBackup(parseStudioBackupFile(file));
        assert.deepEqual(stored(storage), [...all].sort());
        assert.deepEqual(marked(), []);
      });
    });

    it(`two browsers, ${over} past the old limit together: both and the server have all`, () => {
      const desk = ids(OLD_LIMIT, 'desk');
      const phone = ids(over, 'phone');
      const everything = [...desk, ...phone, 'after'].sort();
      const fromDesk = inBrowser(() => {
        saveAll(desk);
        return wire(collectStudioExtras());
      });
      const server = inBrowser(storage => {
        saveAll(phone);
        mergeServerRecordListsIntoLocal(fromDesk);
        assert.deepEqual(stored(storage), [...desk, ...phone].sort());
        saveAll(['after']);
        assert.deepEqual(stored(storage), everything);
        assert.deepEqual(marked(), []);
        return wire(
          mergeStudioExtrasPush(wire(collectStudioExtras()), fromDesk)
        ) as StudioExtrasPayload;
      });
      assert.deepEqual(idsOf(server.locations), everything);
      inBrowser(storage => {
        storage.set(LOCATIONS_STORAGE_KEY, JSON.stringify(fromDesk.locations));
        resetBrowserStorageCache();
        mergeServerRecordListsIntoLocal(server);
        assert.deepEqual(stored(storage), everything);
        assert.deepEqual(marked(), []);
      });
    });
  }

  it('a delete is the only mark, and stays deleted after a sync with an older copy', () => {
    inBrowser(storage => {
      const all = ids(OLD_LIMIT + 5);
      saveAll(all);
      const before = wire(collectStudioExtras());
      const gone = all.at(-1)!;
      assert.deepEqual(deleteLocation(gone, []), { deleted: true, usedBy: [] });
      tick();
      saveAll(['after']);
      const left = [...all.filter(id => id !== gone), 'after'].sort();
      assert.deepEqual(stored(storage), left);
      assert.deepEqual(marked(), [gone]);

      // The server still has it from before: it goes there too, and doesn't come back here.
      const server = wire(
        mergeStudioExtrasPush(wire(collectStudioExtras()), before)
      ) as StudioExtrasPayload;
      assert.deepEqual(idsOf(server.locations), left);
      mergeServerRecordListsIntoLocal(before);
      assert.deepEqual(stored(storage), left);
    });
  });

  it('a browser still on an older version sends only 200: the server keeps the rest', () => {
    inBrowser(storage => {
      const all = ids(OLD_LIMIT + 5);
      saveAll(all);
      const server = wire(collectStudioExtras());
      // What the older version pushes: its short list, no mark for what it left out.
      const old = { ...server, locations: [...server.locations!].reverse().slice(0, OLD_LIMIT) };
      const after = wire(mergeStudioExtrasPush(old, server)) as StudioExtrasPayload;
      assert.deepEqual(idsOf(after.locations), [...all].sort());
      // Updated again, that browser's own short list fills up from the server.
      storage.set(LOCATIONS_STORAGE_KEY, JSON.stringify(old.locations));
      resetBrowserStorageCache();
      mergeServerRecordListsIntoLocal(after);
      assert.deepEqual(stored(storage), [...all].sort());
      assert.deepEqual(marked(), []);
    });
  });

  it('a scene can be set in the last one: its photo, its script place, and a run on the server', () => {
    inBrowser(() => {
      saveAll(ids(OLD_LIMIT));
      // A photo added beside a shot's Setting, as the page keeps it.
      const made = saveLocation(locationFromSetting('Harbour office', 'office.png', loadLocations()));
      const all = loadLocations();
      const photo = { filename: 'office.png', locationName: 'Harbour office' };
      assert.deepEqual(
        shotPlacePhoto(made!.id, all, () => null),
        photo
      );
      assert.equal(resolvePlaces(['HARBOUR OFFICE'], undefined, all)[0]?.locationId, made!.id);
      assert.deepEqual(
        resolvePlaces(['THE OFFICE'], { 'THE OFFICE': locationChoice(made!.id) }, all)[0]?.status,
        'confirmed'
      );
      assert.deepEqual(
        deleteLocation(made!.id, [{ name: '1A', slot: { locationId: made!.id } }]).usedBy,
        ['1A']
      );
      // What a run sends the server holds it too.
      const page = normalizeRunBundlePage(wire({ sceneTool: {}, locations: all }))!;
      assert.equal(page.locations.length, OLD_LIMIT + 1);
      assert.deepEqual(
        shotPlacePhoto(made!.id, page.locations, () => null),
        photo
      );
    });
  });
});

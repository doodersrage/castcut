import assert from 'node:assert/strict';
import { afterEach, beforeEach, describe, it, mock } from 'node:test';
import {
  collectStudioExtras,
  mergeServerRecordListsIntoLocal,
  registerStudioExtrasSection,
  type StudioExtrasPayload,
} from '../app/studio-extras';
import {
  DAY_TEMPLATES_KEY,
  deleteDayTemplate,
  loadDayTemplates,
  restoreDayTemplate,
  saveDayTemplate,
  templateFromDay,
} from '../day/day-templates';
import type { DaySlot } from '../day/planner';
import { moveBeat } from '../director/edit';
import { poseBeat, standingFigure } from '../director/poses';
import {
  DIRECTIONS_STORAGE_KEY,
  DIRECTIONS_V1_STORAGE_KEY,
  loadAllDirections,
  removeDirection,
  replaceDirections,
  restoreDirection,
  saveDirection,
} from '../director/store';
import { DEFAULT_DIRECTOR_CAMERA, type Direction } from '../director/types';
import {
  loadMyPosePacks,
  MY_POSE_PACKS_STORAGE_KEY,
  removeMyPosePack,
  saveMyPosePack,
} from '../pose/my-pose-packs';
import {
  loadMyPoses,
  MY_POSES_STORAGE_KEY,
  removeMyPose,
  restoreMyPose,
  saveMyPose,
} from '../pose/my-poses';
import { resetBrowserStorageCache } from '../storage/browser-storage';
import { mergeStudioExtrasPush } from '../storage/record-list-sync';
import { loadRecordTombstones } from '../storage/record-tombstones';
import {
  exportStudioBackup,
  importStudioBackup,
  parseStudioBackupFile,
} from '../storage/studio-backup';
import { PLAY_STUDIO_EXTRAS_SECTION } from './studio-extras';

/**
 * Issue #765: templates (40), My poses (40), My pose packs (20) and saved directions (20 per Cast
 * member, 200 in all) dropped the oldest when one more was saved, and marked it deleted, so every
 * device lost it. All of them stay now, however many there are.
 */

registerStudioExtrasSection('play', PLAY_STUDIO_EXTRAS_SECTION);

const direction: Direction = {
  version: 1,
  body: 'female',
  beats: [poseBeat('Stand', standingFigure('female'), { first: true }), moveBeat('wave')],
  camera: DEFAULT_DIRECTOR_CAMERA,
};

type Entry = { id: string; name: string };
type SavedList = {
  what: string;
  field: 'dayTemplates' | 'myPoses' | 'myPosePacks' | 'directorDirections';
  key: string;
  /** What the list kept before. */
  oldCap: number;
  load: () => Entry[];
  save: (name: string) => void;
  remove: (id: string) => void;
  /** Undo of a removal; pose packs ask first instead. */
  undo?: (entry: Entry, index: number) => void;
};

const LISTS: SavedList[] = [
  {
    what: 'templates',
    field: 'dayTemplates',
    key: DAY_TEMPLATES_KEY,
    oldCap: 40,
    load: loadDayTemplates,
    save: name =>
      saveDayTemplate(
        templateFromDay({ name, slots: [{ id: 'morning', label: 'Morning' } as DaySlot] })
      ),
    remove: deleteDayTemplate,
    undo: (entry, index) => restoreDayTemplate(entry as never, index),
  },
  {
    what: 'My poses',
    field: 'myPoses',
    key: MY_POSES_STORAGE_KEY,
    oldCap: 40,
    load: loadMyPoses,
    save: name =>
      saveMyPose({ aspect: 0.75, people: [[{ x: 0.5, y: 0.2 }]], source: 'edited' }, name),
    remove: removeMyPose,
    undo: (entry, index) => assert.equal(restoreMyPose(entry as never, index), 'restored'),
  },
  {
    what: 'My pose packs',
    field: 'myPosePacks',
    key: MY_POSE_PACKS_STORAGE_KEY,
    oldCap: 20,
    load: loadMyPosePacks,
    save: name =>
      saveMyPosePack([{ id: 'morning', label: 'Morning', poseLayout: 'walk' } as DaySlot], name),
    remove: removeMyPosePack,
  },
  {
    what: 'saved directions of one Cast member',
    field: 'directorDirections',
    key: DIRECTIONS_STORAGE_KEY,
    oldCap: 20,
    load: loadAllDirections,
    save: name => saveDirection('cast1', name, direction),
    remove: id => removeDirection('cast1', id),
    undo: (entry, index) =>
      assert.equal(restoreDirection('cast1', entry as never, index).outcome, 'restored'),
  },
];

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
/** Numbered names: "Mine 1" (the oldest) … */
const names = (count: number, prefix = 'Mine') =>
  Array.from({ length: count }, (_, index) => `${prefix} ${index + 1}`);
const sorted = (values: string[]) => [...values].sort();
const namesOf = (entries: unknown) => sorted((entries as Entry[]).map(entry => entry.name));
/** The names in the browser's storage itself, not as the list reads them. */
const stored = (storage: Map<string, string>, list: SavedList) =>
  namesOf(JSON.parse(storage.get(list.key)!));
const marked = (list: SavedList) => Object.keys(loadRecordTombstones()[list.field] ?? {});

// Each save, removal and Undo at a time of its own, as by hand.
const tick = () => mock.timers.tick(1_000);
function saveAll(list: SavedList, wanted: string[]) {
  for (const name of wanted) {
    list.save(name);
    tick();
  }
}

beforeEach(() => mock.timers.enable({ apis: ['Date'], now: 1_700_000_000_000 }));
afterEach(() => mock.timers.reset());

for (const list of LISTS) {
  describe(`${list.what}: none is dropped (#765)`, () => {
    for (const over of [1, 5]) {
      const all = names(list.oldCap + over);

      it(`${over} past the old limit: all stay, none is marked deleted`, () => {
        inBrowser(storage => {
          saveAll(list, all);
          assert.deepEqual(stored(storage, list), sorted(all));
          assert.deepEqual(namesOf(list.load()), sorted(all));
          assert.equal(list.load()[0]!.name, all.at(-1), 'the newest is first');
          assert.deepEqual(marked(list), []);
        });
      });

      it(`${over} past the old limit: a reload, then another save, keeps all`, () => {
        const file = inBrowser(storage => {
          saveAll(list, all);
          return storage.get(list.key)!;
        });
        inBrowser(storage => {
          storage.set(list.key, file);
          resetBrowserStorageCache();
          assert.deepEqual(namesOf(list.load()), sorted(all));
          list.save('After');
          resetBrowserStorageCache();
          assert.deepEqual(namesOf(list.load()), sorted([...all, 'After']));
          assert.deepEqual(marked(list), []);
        });
      });

      it(`${over} past the old limit: a backup holds all, and a restore brings them back`, () => {
        const file = inBrowser(() => {
          saveAll(list, all);
          return JSON.stringify(exportStudioBackup());
        });
        inBrowser(storage => {
          importStudioBackup(parseStudioBackupFile(file));
          assert.deepEqual(stored(storage, list), sorted(all));
          assert.deepEqual(marked(list), []);
        });
      });

      it(`two devices, ${over} past the old limit together, then a save: both have all`, () => {
        const desk = names(list.oldCap, 'Desk');
        const phone = names(over, 'Phone');
        const fromDesk = inBrowser(() => {
          saveAll(list, desk);
          return wire(collectStudioExtras());
        });
        const { server, phoneStorage } = inBrowser(storage => {
          saveAll(list, phone);
          mergeServerRecordListsIntoLocal(fromDesk);
          assert.deepEqual(stored(storage, list), sorted([...desk, ...phone]));
          list.save('After');
          tick();
          const push = wire(collectStudioExtras());
          assert.deepEqual(marked(list), []);
          return {
            server: wire(mergeStudioExtrasPush(push, fromDesk)) as StudioExtrasPayload,
            phoneStorage: storage.get(list.key)!,
          };
        });
        const everything = sorted([...desk, ...phone, 'After']);
        assert.deepEqual(namesOf((server as Record<string, unknown>)[list.field]), everything);
        assert.deepEqual(namesOf(JSON.parse(phoneStorage)), everything);
        inBrowser(storage => {
          storage.set(list.key, JSON.stringify((fromDesk as Record<string, unknown>)[list.field]));
          resetBrowserStorageCache();
          mergeServerRecordListsIntoLocal(server);
          assert.deepEqual(stored(storage, list), everything);
          assert.deepEqual(marked(list), []);
        });
      });
    }

    it('a real delete is the only mark, and stays deleted after a sync with an older copy', () => {
      inBrowser(storage => {
        const all = names(list.oldCap + 5);
        saveAll(list, all);
        const before = wire(collectStudioExtras());
        const gone = list.load().find(entry => entry.name === 'Mine 3')!;
        list.remove(gone.id);
        tick();
        list.save('After');
        const left = sorted([...all.filter(name => name !== gone.name), 'After']);
        assert.deepEqual(stored(storage, list), left);
        assert.deepEqual(marked(list), [gone.id]);

        // The server still has it from before: it goes there too, and doesn't come back here.
        const server = wire(mergeStudioExtrasPush(wire(collectStudioExtras()), before));
        assert.deepEqual(namesOf((server as Record<string, unknown>)[list.field]), left);
        mergeServerRecordListsIntoLocal(before);
        assert.deepEqual(stored(storage, list), left);
      });
    });

    const { undo } = list;
    if (!undo) return;
    it('Undo puts the entry back past the old limit, and pushes out no other', () => {
      inBrowser(storage => {
        const all = names(list.oldCap + 5);
        saveAll(list, all);
        const index = list.load().findIndex(entry => entry.name === 'Mine 3');
        const gone = structuredClone(list.load()[index]!);
        list.remove(gone.id);
        tick();
        // The list fills up again before Undo.
        list.save('Meanwhile');
        tick();
        undo(gone, index);
        assert.equal(list.load()[index]!.id, gone.id, 'back at its place');
        assert.deepEqual(stored(storage, list), sorted([...all, 'Meanwhile']));
        // Its own mark is older than the copy put back, so a sync keeps it. No other is marked.
        assert.deepEqual(marked(list), [gone.id]);
        const push = wire(collectStudioExtras());
        const server = wire(mergeStudioExtrasPush(push, push)) as Record<string, unknown>;
        assert.deepEqual(namesOf(server[list.field]), sorted([...all, 'Meanwhile']));
      });
    });
  });
}

describe('saved directions of every Cast member together (#765)', () => {
  it('201 in all, 20 or fewer each: none is dropped or marked', () => {
    inBrowser(storage => {
      for (let i = 0; i < 201; i += 1) {
        saveDirection(`cast${i % 11}`, `Mine ${i + 1}`, direction);
        tick();
      }
      const list = LISTS.find(entry => entry.field === 'directorDirections')!;
      assert.deepEqual(stored(storage, list), sorted(names(201)));
      assert.equal(loadAllDirections().length, 201);
      assert.deepEqual(marked(list), []);
      // Undo with 200 others there.
      const oldest = loadAllDirections().at(-1)!;
      removeDirection(oldest.castId, oldest.id);
      tick();
      assert.equal(restoreDirection(oldest.castId, oldest, 200).outcome, 'restored');
      assert.equal(loadAllDirections().length, 201);
    });
  });
});

describe('the directions store from before they synced (#765)', () => {
  const old = (id: string, savedAt: number, name = id) => ({ id, name, direction, savedAt });
  const manyOfOne = { cast1: Array.from({ length: 25 }, (_, i) => old(`one-${i}`, 1_000 - i)) };
  const manyCasts = Object.fromEntries(
    Array.from({ length: 205 }, (_, i) => [`cast${i}`, [old(`cast-${i}`, 1_000 + i)]])
  );
  const marks = () => loadRecordTombstones().directorDirections ?? {};
  const ids = (entries: Array<{ id: string }>) => sorted(entries.map(entry => entry.id));
  const inOldBrowser = (v1: unknown, run: (storage: Map<string, string>) => void) =>
    inBrowser(storage => {
      storage.set(DIRECTIONS_V1_STORAGE_KEY, JSON.stringify(v1));
      resetBrowserStorageCache();
      run(storage);
    });

  for (const [what, v1] of [
    ['25 of one Cast member', manyOfOne],
    ['205 Cast members', manyCasts],
  ] as const) {
    const all = sorted(
      Object.values(v1)
        .flat()
        .map(entry => entry.id)
    );

    it(`${what}: the first read moves them all`, () => {
      inOldBrowser(v1, storage => {
        assert.deepEqual(ids(loadAllDirections()), all);
        assert.deepEqual(ids(JSON.parse(storage.get(DIRECTIONS_STORAGE_KEY)!)), all);
        assert.equal(storage.has(DIRECTIONS_V1_STORAGE_KEY), false);
        assert.deepEqual(marks(), {});
      });
    });

    it(`${what}: all join the server's list when that comes first`, () => {
      inOldBrowser(v1, storage => {
        replaceDirections([{ ...old('server', 5_000), castId: 'cast1', updatedAt: 5_000 }]);
        assert.deepEqual(
          ids(JSON.parse(storage.get(DIRECTIONS_STORAGE_KEY)!)),
          sorted([...all, 'server'])
        );
        assert.deepEqual(marks(), {});
      });
    });
  }

  it('one with the name of a direction on the server joins it, unmarked; neither is an edit', () => {
    inOldBrowser({ cast1: [old('mine', 1_000, 'Wave')] }, () => {
      replaceDirections([{ ...old('server', 5_000, 'wave'), castId: 'cast1', updatedAt: 5_000 }]);
      assert.deepEqual(
        loadAllDirections().map(entry => [entry.id, entry.updatedAt]),
        [
          ['server', 5_000],
          ['mine', 1_000],
        ]
      );
      assert.deepEqual(marks(), {});
    });
  });
});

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
  posePackUpdateChoice,
  removeMyPosePack,
  savedPackMessage,
  saveMyPosePack,
  updatedPackMessage,
  updateMyPosePack,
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

// Two of these hold different things under one name; `load`, `remove` and the key are the list's.
const NAMED = [
  {
    list: LISTS.find(entry => entry.field === 'myPosePacks')!,
    max: 40,
    unnamed: 'My pack',
    // 1–3: a 3D pose, as the joint editor saves it; its x tells them apart.
    save: (name: string, content: number) =>
      void saveMyPosePack(
        [
          {
            id: 'morning',
            label: 'Morning',
            posePhoto: {
              aspect: 0.75,
              people: [[{ x: content / 10, y: 0.2 }]],
              source: 'edited',
              rig3d: {
                version: 1,
                figures: [standingFigure('female')],
                camera: { position: [0, 1, 5], target: [0, 1, 0], fov: 30 },
              },
            },
          } as DaySlot,
          { id: 'evening', label: 'Evening', poseLayout: 'walk' } as DaySlot,
        ],
        name
      ),
    contentOf: (entry: unknown) =>
      Math.round(
        (entry as { entries: Array<{ photo: { people: Array<Array<{ x: number }>> } }> }).entries[0]!
          .photo.people[0]![0]!.x * 10
      ),
  },
  {
    list: LISTS.find(entry => entry.field === 'directorDirections')!,
    max: 60,
    unnamed: 'Direction',
    // Built anew each time, so the beats' own ids differ, as after closing and opening the sheet.
    save: (name: string, content: number) =>
      void saveDirection('cast1', name, {
        version: 1,
        body: 'female',
        beats: [
          poseBeat('Stand', standingFigure('female'), { first: true }),
          ...Array.from({ length: content }, () => moveBeat('wave')),
        ],
        camera: DEFAULT_DIRECTOR_CAMERA,
      }),
    contentOf: (entry: unknown) => (entry as { direction: Direction }).direction.beats.length - 1,
  },
];

for (const { list, max, unnamed, save, contentOf } of NAMED) {
  const held = () => list.load().map(entry => [entry.name, contentOf(entry)]);
  const saveAt = (name: string, content: number) => {
    save(name, content);
    tick();
  };
  const afterReload = () => {
    resetBrowserStorageCache();
    return held();
  };

  describe(`${list.what}: a used name (#765)`, () => {
    it('gets a number; the one that has the name stays as it is, and none is marked deleted', () => {
      inBrowser(() => {
        saveAt('Gym day', 1);
        const first = structuredClone(list.load()[0]!);
        saveAt('gym DAY', 2);
        saveAt('Gym day', 3);
        assert.deepEqual(afterReload(), [
          ['Gym day 3', 3],
          ['gym DAY 2', 2],
          ['Gym day', 1],
        ]);
        assert.deepEqual(list.load()[2], first);
        assert.deepEqual(marked(list), []);
      });
    });

    it('at full length: the number is still there after a reload', () => {
      inBrowser(() => {
        const long = 'x'.repeat(max);
        saveAt(long, 1);
        saveAt(long, 2);
        assert.deepEqual(afterReload(), [
          [`${'x'.repeat(max - 2)} 2`, 2],
          [long, 1],
        ]);
      });
    });

    it('unnamed ones no longer replace each other', () => {
      inBrowser(() => {
        saveAt('', 1);
        saveAt(' ', 2);
        assert.deepEqual(afterReload(), [
          [`${unnamed} 2`, 2],
          [unnamed, 1],
        ]);
      });
    });

    it('the same one saved again adds nothing and is no edit, also when it has a number', () => {
      inBrowser(storage => {
        saveAt('Gym day', 1);
        saveAt('Gym day', 2);
        resetBrowserStorageCache();
        const file = storage.get(list.key);
        saveAt('GYM day', 1);
        saveAt('Gym day', 2);
        assert.equal(storage.get(list.key), file);
        // Under a name of its own it is a copy you asked for.
        saveAt('Monday', 1);
        assert.equal(list.load().length, 3);
      });
    });

    it('only a numbered one there: the name without a number is still its own (#765)', () => {
      inBrowser(() => {
        saveAt('Take 2', 1);
        saveAt('Take', 1);
        assert.deepEqual(afterReload(), [
          ['Take', 1],
          ['Take 2', 1],
        ]);
      });
    });

    it('two devices with one name: both stay, here and on the server, names as they were', () => {
      const fromDesk = inBrowser(() => {
        saveAt('Gym day', 1);
        return wire(collectStudioExtras());
      });
      inBrowser(() => {
        tick();
        saveAt('gym day', 2);
        const both = [
          ['gym day', 2],
          ['Gym day', 1],
        ];
        const server = wire(mergeStudioExtrasPush(wire(collectStudioExtras()), fromDesk));
        const onServer = (server as Record<string, unknown>)[list.field] as Entry[];
        assert.deepEqual(
          onServer.map(entry => [entry.name, contentOf(entry)]),
          both
        );
        mergeServerRecordListsIntoLocal(fromDesk);
        assert.deepEqual(afterReload(), both);
        // The list as an older save has it, two of one name: it loads, and a third is numbered.
        saveAt('Gym day', 3);
        assert.deepEqual(afterReload(), [['Gym day 2', 3], ...both]);
        assert.deepEqual(marked(list), []);
      });
    });

    if (!list.undo) return;
    it('delete, save another under the name, Undo: both stay after a sync', () => {
      inBrowser(() => {
        saveAt('Gym day', 1);
        const gone = structuredClone(list.load()[0]!);
        list.remove(gone.id);
        tick();
        saveAt('Gym day', 2);
        list.undo!(gone, 0);
        tick();
        const both = [
          ['Gym day', 1],
          ['Gym day', 2],
        ];
        assert.deepEqual(held(), both);
        const push = wire(collectStudioExtras());
        const server = wire(mergeStudioExtrasPush(push, push)) as StudioExtrasPayload;
        assert.equal(((server as Record<string, unknown>)[list.field] as Entry[]).length, 2);
        mergeServerRecordListsIntoLocal(server);
        assert.deepEqual(afterReload(), both);
      });
    });
  });
}

describe('saved already: what it says (#765)', () => {
  it('a direction names the entry that holds it, and writes nothing', () => {
    inBrowser(storage => {
      const other: Direction = { ...direction, place: 'kitchen' };
      assert.equal(saveDirection('cast1', 'Wave', direction).already, undefined);
      tick();
      assert.equal(saveDirection('cast1', 'Wave', other).already, undefined);
      tick();
      const file = storage.get(DIRECTIONS_STORAGE_KEY);
      const again = saveDirection('cast1', 'wave', other);
      assert.equal(again.already?.name, 'Wave 2');
      assert.equal(again.saved.length, 2);
      assert.equal(storage.get(DIRECTIONS_STORAGE_KEY), file);
      // Another Cast member's own.
      assert.equal(saveDirection('cast2', 'Wave', other).already, undefined);
    });
  });

  it('a pack of a short with more poses than it keeps says so, and what was compared', () => {
    inBrowser(() => {
      const posed = (changed?: number) =>
        Array.from(
          { length: 14 },
          (_, index) =>
            ({
              id: `m${index}`,
              label: `Moment ${index}`,
              poseLayout: index + 1 === changed ? 'sit' : 'walk',
            }) as unknown as DaySlot
        );
      const first = saveMyPosePack(posed(), 'Long');
      assert.equal(first.entries.length, 12);
      assert.equal(
        savedPackMessage(first, false, 14),
        'Saved “Long” (12 poses) to My packs. A pack keeps only the first 12 of this short’s 14 poses.'
      );
      // The 14th is never kept, so the pack would be the same.
      const again = saveMyPosePack(posed(14), 'Long');
      assert.equal(again.id, first.id);
      assert.equal(
        savedPackMessage(again, true, 14),
        'The first 12 poses are already in My packs as “Long”. A pack keeps only the first 12 of this short’s 14 poses, so only those were compared.'
      );
      assert.equal(saveMyPosePack(posed(12), 'Long').name, 'Long 2');
      // Nothing cut off: no such note.
      assert.equal(
        savedPackMessage(first, true, 12),
        'These poses are already in My packs as “Long”.'
      );
      assert.equal(savedPackMessage(first, false, 12), 'Saved “Long” (12 poses) to My packs.');
    });
  });
});

describe('Update a pose pack (#765)', () => {
  const posed = (...layouts: string[]) =>
    layouts.map(
      (poseLayout, index) => ({ id: `m${index}`, label: `Moment ${index}`, poseLayout }) as DaySlot
    );
  const poses = (entry: { entries: Array<{ layout?: string }> }) =>
    entry.entries.map(pose => pose.layout);
  const named = (name: string) => loadMyPosePacks().find(pack => pack.name === name)!;
  const marks = () => loadRecordTombstones().myPosePacks ?? {};
  const savePacks = () => {
    saveMyPosePack(posed('walk'), 'Gym day');
    tick();
    saveMyPosePack(posed('wave'), 'Beach');
    tick();
  };

  it('replaces its poses, keeps its id, name and place, and leaves the others alone', () => {
    inBrowser(() => {
      savePacks();
      const [beach, gym] = structuredClone(loadMyPosePacks());
      assert.ok(updateMyPosePack(gym!.id, posed('sit', 'walk')));
      resetBrowserStorageCache();
      const after = loadMyPosePacks();
      assert.deepEqual(after[0], beach);
      assert.deepEqual([after[1]!.id, after[1]!.name], [gym!.id, 'Gym day']);
      assert.deepEqual(poses(after[1]!), ['sit', 'walk']);
      assert.deepEqual(marks(), {});
    });
  });

  it('reaches the server and another device, and so does its Undo', () => {
    const first = inBrowser(() => {
      savePacks();
      return wire(collectStudioExtras());
    });
    const { updated, undone } = inBrowser(() => {
      mergeServerRecordListsIntoLocal(first);
      tick();
      tick();
      tick();
      const undo = updateMyPosePack(named('Gym day').id, posed('sit'))!;
      const updated = wire(mergeStudioExtrasPush(wire(collectStudioExtras()), first));
      tick();
      assert.equal(undo(), true);
      assert.deepEqual(poses(named('Gym day')), ['walk']);
      const undone = wire(mergeStudioExtrasPush(wire(collectStudioExtras()), updated));
      return { updated, undone };
    });
    inBrowser(() => {
      mergeServerRecordListsIntoLocal(first);
      mergeServerRecordListsIntoLocal(updated as StudioExtrasPayload);
      assert.deepEqual(poses(named('Gym day')), ['sit']);
      mergeServerRecordListsIntoLocal(undone as StudioExtrasPayload);
      assert.deepEqual(poses(named('Gym day')), ['walk']);
      assert.equal(loadMyPosePacks().length, 2);
    });
  });

  it('Undo leaves a pack that was removed or updated again since', () => {
    inBrowser(() => {
      savePacks();
      const { id } = named('Gym day');
      const undoFirst = updateMyPosePack(id, posed('sit'))!;
      tick();
      const undoSecond = updateMyPosePack(id, posed('squat'))!;
      tick();
      assert.equal(undoFirst(), false);
      assert.deepEqual(poses(named('Gym day')), ['squat']);
      // Newest first, both go back.
      assert.equal(undoSecond(), true);
      assert.equal(undoFirst(), true);
      assert.deepEqual(poses(named('Gym day')), ['walk']);
      const undo = updateMyPosePack(id, posed('sit'))!;
      removeMyPosePack(id);
      assert.equal(undo(), false);
      assert.deepEqual(
        loadMyPosePacks().map(pack => pack.name),
        ['Beach']
      );
    });
  });

  it('nothing to change: no write and no Undo', () => {
    inBrowser(storage => {
      savePacks();
      const file = storage.get(MY_POSE_PACKS_STORAGE_KEY);
      const { id } = named('Gym day');
      assert.equal(updateMyPosePack(id, posed('walk')), null);
      assert.equal(updateMyPosePack(id, [{ id: 'morning', label: 'Morning' } as DaySlot]), null);
      assert.equal(updateMyPosePack('gone', posed('sit')), null);
      assert.equal(storage.get(MY_POSE_PACKS_STORAGE_KEY), file);
    });
  });

  it('of a short with more poses than a pack keeps: says so, and what was compared', () => {
    inBrowser(() => {
      const long = (last: string) => posed(...Array.from({ length: 13 }, () => 'walk'), last);
      const { id } = saveMyPosePack(long('walk'), 'Long');
      assert.equal(updateMyPosePack(id, long('sit')), null);
      assert.equal(
        updatedPackMessage('Long', false, 14),
        '“Long” already has the first 12 poses. A pack keeps only the first 12 of this short’s 14 poses, so only those were compared.'
      );
      assert.equal(
        updatedPackMessage('Long', true, 14),
        'Updated “Long”. A pack keeps only the first 12 of this short’s 14 poses.'
      );
      assert.equal(updatedPackMessage('Long', false, 12), '“Long” already has these poses.');
      assert.equal(updatedPackMessage('Long', true, 12), 'Updated “Long”.');
    });
  });

  it('is offered only for a name in use, and says which pack; not for two of one name', () => {
    inBrowser(() => {
      savePacks();
      const packs = loadMyPosePacks();
      for (const free of ['', '  ', 'Gym', 'Gym day 2', 'Fitness']) {
        assert.equal(posePackUpdateChoice(packs, free), null, free);
      }
      const choice = posePackUpdateChoice(packs, ' gym DAY ')!;
      assert.equal(choice.pack.id, named('Gym day').id);
      assert.equal(choice.label, 'Update “Gym day”');
      assert.equal(choice.disabledReason, null);
      const twins = [...packs, { ...choice.pack, id: 'other', name: 'GYM day' }];
      assert.match(posePackUpdateChoice(twins, 'Gym day')!.disabledReason!, /^2 of your packs/);
    });
  });
});

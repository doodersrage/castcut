import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { collectStudioExtras, mergeServerRecordListsIntoLocal } from '../app/studio-extras';
import { addBlankCastLook } from '../cast/plate-switch';
import type { SharedToolSettings } from '../settings/cache';
import { resetBrowserStorageCache } from '../storage/browser-storage';
import { mergeStudioExtrasPush } from '../storage/record-list-sync';
import {
  exportStudioBackup,
  importStudioBackup,
  parseStudioBackupFile,
} from '../storage/studio-backup';
import {
  activateLook,
  activeLook,
  addLookFromShared,
  castSyncSnapshot,
  CHARACTERS_KEY,
  getCharacter,
  looksOf,
  normalizeCharacterRecord,
  removeLook,
  saveCharacters,
  upsertCharacter,
  withNewPlateLook,
  type CharacterRecord,
} from './os';

/**
 * Issue #764: a Cast kept its 24 newest looks, cut on every read and every add. All of them stay
 * now, however many there are.
 */

const CAST = 'char-many';
const lookId = (n: number) => `look-${String(n).padStart(2, '0')}`;
/** look-01 … look-NN: look-01 is the oldest. */
const ids = (count: number) => Array.from({ length: count }, (_, index) => lookId(index + 1));

function castWith(count: number, over: Partial<CharacterRecord> = {}): CharacterRecord {
  return {
    id: CAST,
    name: 'Many Looks',
    version: 1,
    updatedAt: 1_000,
    activeLookId: lookId(count),
    looks: ids(count).map((id, index) => ({
      id,
      name: `Named ${index + 1}`,
      createdAt: index + 1,
      lockedWardrobeId: `kit-${index + 1}`,
      ipAdapter: { imageFilename: `${id}.png`, imageUrl: `/${id}.png` },
    })),
    ...over,
  };
}

const lookIds = (character: CharacterRecord | undefined) =>
  looksOf(character!)
    .map(look => look.id)
    .sort();

/** One browser: its own empty storage, gone when `run` ends. */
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

/** The Cast as the browser's storage holds it, not as it is read. */
function storedLookIds(storage: Map<string, string>): string[] {
  const raw = JSON.parse(storage.get(CHARACTERS_KEY)!) as { characters: CharacterRecord[] };
  return raw.characters
    .find(entry => entry.id === CAST)!
    .looks!.map(look => look.id)
    .sort();
}

const wire = <T>(value: T): T => JSON.parse(JSON.stringify(value)) as T;

describe('a Cast keeps every look (#764)', () => {
  const addPaths: Array<[string, () => CharacterRecord | undefined]> = [
    [
      'a new plate',
      () => {
        upsertCharacter(
          withNewPlateLook(getCharacter(CAST)!, {
            reference: { originalFilename: 'new.png', originalUrl: '/new.png' },
            ipAdapter: { imageFilename: 'new.png', imageUrl: '/new.png' },
          })
        );
        return getCharacter(CAST);
      },
    ],
    ['a new look without a plate', () => addBlankCastLook(CAST, 'Blank')],
    ['settings saved as a look', () => addLookFromShared(CAST, {} as SharedToolSettings, 'Saved')],
  ];
  for (const [name, add] of addPaths) {
    for (const count of [25, 40]) {
      it(`${name}: look ${count} drops none`, () => {
        inBrowser(storage => {
          saveCharacters([castWith(count - 1)]);
          const after = add()!;
          const added = after.activeLookId!;
          assert.ok(!ids(count - 1).includes(added), 'the new look is the active one');
          assert.deepEqual(lookIds(after), [...ids(count - 1), added].sort());
          assert.deepEqual(storedLookIds(storage), [...ids(count - 1), added].sort());
          // The oldest keeps its picture and its outfit.
          const oldest = looksOf(after).find(look => look.id === lookId(1))!;
          assert.equal(oldest.ipAdapter?.imageFilename, `${lookId(1)}.png`);
          assert.equal(oldest.lockedWardrobeId, 'kit-1');
        });
      });
    }
  }

  // Read from the returned record itself: looksOf would hide where a look was dropped.
  it('the record a new plate is added to lists every look, before it is saved', () => {
    const next = withNewPlateLook(castWith(39), {
      id: 'look-new',
      reference: undefined,
      ipAdapter: undefined,
    });
    assert.deepEqual(
      next.looks!.map(look => look.id),
      ['look-new', ...ids(39).reverse()]
    );
  });

  it('the oldest look stays the active one, with its own picture and outfit', () => {
    inBrowser(() => {
      const read = normalizeCharacterRecord(castWith(40, { activeLookId: lookId(1) }));
      assert.equal(read.activeLookId, lookId(1));
      saveCharacters([castWith(40)]);
      assert.equal(activateLook(CAST, lookId(1))?.activeLookId, lookId(1));
      const saved = getCharacter(CAST)!;
      assert.equal(activeLook(saved).id, lookId(1));
      assert.equal(saved.ipAdapter?.imageFilename, `${lookId(1)}.png`);
      assert.equal(saved.lockedWardrobeId, 'kit-1');
    });
  });

  it('a save from a screen that sends no looks changes the active one and keeps the rest', () => {
    inBrowser(storage => {
      saveCharacters([castWith(40, { activeLookId: lookId(1) })]);
      const { looks: _looks, activeLookId: _active, ...bare } = getCharacter(CAST)!;
      upsertCharacter({ ...bare, hints: 'grey coat' });
      const saved = getCharacter(CAST)!;
      assert.equal(saved.activeLookId, lookId(1));
      assert.equal(activeLook(saved).hints, 'grey coat');
      assert.deepEqual(storedLookIds(storage), ids(40));
    });
  });

  it('a reload, then a save of something else, keeps all 40 in storage', () => {
    inBrowser(storage => {
      storage.set(
        CHARACTERS_KEY,
        JSON.stringify({ version: 1, characters: [castWith(40, { activeLookId: lookId(1) })] })
      );
      resetBrowserStorageCache();
      assert.deepEqual(lookIds(getCharacter(CAST)), ids(40));
      upsertCharacter({ ...getCharacter(CAST)!, loraTriggerPhrases: ['grey'] });
      resetBrowserStorageCache();
      const back = getCharacter(CAST)!;
      assert.deepEqual(back.loraTriggerPhrases, ['grey']);
      assert.equal(back.activeLookId, lookId(1));
      assert.deepEqual(storedLookIds(storage), ids(40));
    });
  });

  it('sync: all 40 reach the server and another browser, and come back with its edit', () => {
    // This browser pushes, the oldest look in use; the server had an older, shorter copy.
    const pushed = inBrowser(() => {
      saveCharacters([castWith(40, { updatedAt: 2_000, activeLookId: lookId(1) })]);
      return wire(collectStudioExtras());
    });
    assert.deepEqual(lookIds(pushed.characters![0] as CharacterRecord), ids(40));
    const server = wire(mergeStudioExtrasPush(pushed, { characters: [castWith(3)] }));
    assert.equal((server.characters![0] as CharacterRecord).looks!.length, 40);

    // The other browser pulls, edits the Cast and pushes.
    const fromOther = inBrowser(storage => {
      saveCharacters([castWith(3)]);
      mergeServerRecordListsIntoLocal(server);
      assert.deepEqual(storedLookIds(storage), ids(40));
      assert.equal(getCharacter(CAST)?.activeLookId, lookId(1));
      saveCharacters([
        { ...getCharacter(CAST)!, loraTriggerPhrases: ['edited there'], updatedAt: 3_000 },
      ]);
      return wire(collectStudioExtras());
    });
    const serverAfter = wire(mergeStudioExtrasPush(fromOther, server));

    // And the first one takes the edit with every look.
    inBrowser(storage => {
      saveCharacters([castWith(40, { updatedAt: 2_000, activeLookId: lookId(1) })]);
      mergeServerRecordListsIntoLocal(serverAfter);
      assert.deepEqual(getCharacter(CAST)?.loraTriggerPhrases, ['edited there']);
      assert.equal(getCharacter(CAST)?.activeLookId, lookId(1));
      assert.deepEqual(storedLookIds(storage), ids(40));
    });
  });

  it('a backup holds all 40, and restoring it brings them back', () => {
    const file = inBrowser(() => {
      saveCharacters([castWith(40, { activeLookId: lookId(1) })]);
      return JSON.stringify(exportStudioBackup());
    });
    inBrowser(storage => {
      importStudioBackup(parseStudioBackupFile(file));
      assert.deepEqual(storedLookIds(storage), ids(40));
      assert.equal(getCharacter(CAST)?.activeLookId, lookId(1));
    });
  });

  it('a removed look stays removed after a reload and a sync with an older copy', () => {
    inBrowser(storage => {
      saveCharacters([castWith(26)]);
      const left = ids(26).filter(id => id !== lookId(2));
      removeLook(CAST, lookId(2));
      resetBrowserStorageCache();
      assert.deepEqual(lookIds(getCharacter(CAST)), left);

      // The server still has all 26 from before.
      const stale = { characters: [castWith(26)] };
      const server = wire(mergeStudioExtrasPush(wire(castSyncSnapshot()), stale));
      assert.deepEqual(lookIds(server.characters![0]), left);
      mergeServerRecordListsIntoLocal(wire({ ...collectStudioExtras(), ...stale }));
      assert.deepEqual(storedLookIds(storage), left);
    });
  });
});

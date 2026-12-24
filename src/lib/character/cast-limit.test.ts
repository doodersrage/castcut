import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import {
  clearSystemTrayMessages,
  getSystemTrayMessagesSnapshot,
} from '../app/system-tray-messages';
import { addCastFromBundle } from '../cast/bundle-client';
import { buildCastFile } from '../cast/transfer';
import { importCastData } from '../cast/transfer-client';
import { restoreShortPackage } from '../film/short-package-client';
import { newCastForLookPack } from '../look/pack-new-cast';
import { mergeMigratedCharacters } from '../play/cast';
import { DEFAULT_ROLEPLAY_TOOL_CACHE } from '../play/settings';
import { resetBrowserStorageCache } from '../storage/browser-storage';
import { loadRoleplayLibrary, persistRoleplayLibraryFromCache } from '../story/roleplay-library';
import {
  applySyncedCast,
  castFullMessage,
  castHasRoom,
  forgetCharacterRecord,
  getCharacter,
  loadCharacters,
  MAX_CHARACTERS,
  restoreCharacterRecord,
  saveCharacters,
  upsertCharacter,
  type CharacterRecord,
} from './os';

async function withMockLocalStorage(run: () => void | Promise<void>): Promise<void> {
  const storage = new Map<string, string>();
  const originalWindow = globalThis.window;
  Object.defineProperty(globalThis, 'window', {
    configurable: true,
    value: {
      localStorage: {
        getItem: (key: string) => storage.get(key) ?? null,
        setItem: (key: string, value: string) => storage.set(key, value),
        removeItem: (key: string) => storage.delete(key),
      },
      dispatchEvent: () => true,
      setTimeout,
      clearTimeout,
    },
  });
  resetBrowserStorageCache();
  clearSystemTrayMessages();
  try {
    await run();
  } finally {
    Object.defineProperty(globalThis, 'window', { configurable: true, value: originalWindow });
    resetBrowserStorageCache();
  }
}

const person = (n: number): CharacterRecord => ({
  id: `cast-${n}`,
  name: `Person ${n}`,
  version: 1,
  updatedAt: n + 1,
});
const people = (count: number) => Array.from({ length: count }, (_, n) => person(n));
const ids = () => loadCharacters().map(entry => entry.id).sort();
const said = () => getSystemTrayMessagesSnapshot().map(message => message.text);
const june: CharacterRecord = { id: 'june', name: 'June', version: 1, updatedAt: 1 };

describe('the 49th Cast is refused, and nobody is dropped (#626)', () => {
  it('the 48th is added; the 49th is refused, with a notice', () =>
    withMockLocalStorage(() => {
      saveCharacters(people(MAX_CHARACTERS - 1));
      upsertCharacter(person(MAX_CHARACTERS - 1));
      const full = ids();
      assert.equal(full.length, MAX_CHARACTERS);
      assert.deepEqual(said(), []);
      upsertCharacter(june);
      assert.deepEqual(ids(), full);
      assert.equal(getCharacter('june'), undefined);
      assert.deepEqual(said(), [
        'The Cast is full (48), so “June” wasn’t added. Remove someone from the Cast, then try again.',
      ]);
    }));

  it('above 48, the notice says how many have to go', () =>
    withMockLocalStorage(() => {
      applySyncedCast({ characters: people(60) });
      upsertCharacter({ ...june, id: 'june-61' });
      assert.equal(ids().length, 60);
      assert.deepEqual(said(), [
        'The Cast holds 48 and has 60, so “June” wasn’t added. Remove 13 from the Cast, then try again.',
      ]);
    }));

  it('a Cast that is here is saved as before when the Cast is full', () =>
    withMockLocalStorage(() => {
      saveCharacters(people(MAX_CHARACTERS));
      upsertCharacter({ ...person(0), notes: 'New note.' });
      assert.equal(getCharacter('cast-0')?.notes, 'New note.');
      assert.equal(ids().length, MAX_CHARACTERS);
      assert.deepEqual(said(), []);
    }));

  it('a Cast still takes the place of its own old copy', () =>
    withMockLocalStorage(() => {
      const copy = { ...june, id: 'char-rp-cast-june' };
      saveCharacters([...people(MAX_CHARACTERS - 1), copy]);
      upsertCharacter(june);
      assert.equal(ids().length, MAX_CHARACTERS);
      assert.ok(ids().includes('june'));
    }));

  it('a merge from sync keeps everyone, and so does the next save', () =>
    withMockLocalStorage(() => {
      applySyncedCast({ characters: people(60) });
      assert.equal(ids().length, 60);
      upsertCharacter({ ...person(59), notes: 'New note.' });
      assert.equal(ids().length, 60);
      assert.equal(castHasRoom(), false);
    }));

  it('Undo brings a removed Cast back when the Cast has filled up since', () =>
    withMockLocalStorage(() => {
      saveCharacters(people(MAX_CHARACTERS));
      const removed = getCharacter('cast-3')!;
      forgetCharacterRecord('cast-3');
      upsertCharacter(june);
      restoreCharacterRecord(removed);
      assert.equal(ids().length, MAX_CHARACTERS + 1);
      assert.ok(getCharacter('cast-3') && getCharacter('june') && getCharacter('cast-0'));
    }));
});

describe('every way to add a Cast, when the Cast is full', () => {
  const refusedAs = (name: string) => (error: Error) => error.message === castFullMessage(name);

  it('a Cast file and a bundle are refused before they save anything', () =>
    withMockLocalStorage(async () => {
      saveCharacters(people(MAX_CHARACTERS));
      const full = ids();
      const file = buildCastFile({ character: june, stories: [] });
      await assert.rejects(importCastData(file), refusedAs('June'));
      const bundle = { ...file, galleryEntries: [], dressPlates: [] } as never;
      assert.throws(() => addCastFromBundle(bundle), refusedAs('June'));
      assert.deepEqual(ids(), full);
      assert.deepEqual(loadRoleplayLibrary(), []);
    }));

  it('a short is refused whole when its new people do not all fit', () =>
    withMockLocalStorage(async () => {
      saveCharacters(people(MAX_CHARACTERS - 1));
      const full = ids();
      const cast = [june, { ...june, id: 'ida', name: 'Ida' }, person(1)].map(character =>
        buildCastFile({ character, stories: [] })
      );
      await assert.rejects(
        restoreShortPackage({ script: { id: 's', castId: 'june' }, cast, scenes: [] } as never),
        {
          message:
            'The Cast holds 48 and has 47, so “June”, “Ida” weren’t added. Remove 1 from the Cast, then try again.',
        }
      );
      assert.deepEqual(ids(), full);
    }));

  it('a look pack makes no Cast, and puts the pack on nobody', () =>
    withMockLocalStorage(() => {
      saveCharacters(people(MAX_CHARACTERS));
      const pack = { version: 1, source: 'saved', savedAt: 1 } as const;
      const portable = { version: 1, kind: 'prompt-studio-look-pack', name: 'Rain', pack } as const;
      assert.equal(newCastForLookPack(portable), null);
      assert.ok(loadCharacters().every(entry => !entry.lookPacks?.length));
    }));

  it('a new Story keeps its session, says it once, and joins the Cast when there is room', () =>
    withMockLocalStorage(() => {
      saveCharacters(people(MAX_CHARACTERS));
      const full = ids();
      const story = {
        ...DEFAULT_ROLEPLAY_TOOL_CACHE,
        activeSessionId: 'roleplay-1',
        characterName: 'June',
        bio: { name: 'June', look: 'ink coat', personality: 'Dry.' },
      };
      persistRoleplayLibraryFromCache(story);
      persistRoleplayLibraryFromCache({ ...story, setting: 'The archive.' });
      assert.deepEqual(ids(), full);
      assert.deepEqual(said(), [castFullMessage('June')]);
      assert.deepEqual(loadRoleplayLibrary().map(entry => entry.id), ['roleplay-1']);

      const visit = () =>
        mergeMigratedCharacters({
          existing: loadCharacters(),
          roleplaySessions: loadRoleplayLibrary(),
        }).map(entry => entry.id);
      assert.deepEqual(visit().sort(), full);
      forgetCharacterRecord('cast-3');
      assert.ok(visit().includes('char-rp-roleplay-1'));
    }));

  it('the session of a removed Cast does not take the free place of a waiting Story', () =>
    withMockLocalStorage(() => {
      const session = (id: string, name: string, updatedAt: number) => ({
        id,
        title: name,
        createdAt: 1,
        updatedAt,
        snapshot: { ...DEFAULT_ROLEPLAY_TOOL_CACHE, characterName: name },
      });
      const merged = mergeMigratedCharacters({
        existing: people(MAX_CHARACTERS - 1),
        roleplaySessions: [session('gone', 'Ida', 9), session('waiting', 'June', 5)] as never,
        removedIds: ['char-rp-gone'],
      }).map(entry => entry.id);
      assert.ok(merged.includes('char-rp-waiting'));
      assert.ok(!merged.includes('char-rp-gone'));
    }));
});

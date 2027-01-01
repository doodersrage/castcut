import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { placeImportedCast } from '../cast/transfer';
import {
  castNameKeptNote,
  castNamesOf,
  putCastNameBack,
  saveCharacterBio,
  upsertCharacterFromRoleplaySession,
} from '../play/cast';
import { DEFAULT_ROLEPLAY_TOOL_CACHE } from '../play/settings';
import { resetBrowserStorageCache } from '../storage/browser-storage';
import {
  persistRoleplayLibraryFromCache,
  withRoleplayCacheFromCastCharacter,
} from '../story/roleplay-library';
import {
  getCharacter,
  loadCharacters,
  saveCharacters,
  upsertCharacter,
} from './os';

function withMockLocalStorage(run: () => void): void {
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
    },
  });
  resetBrowserStorageCache();
  try {
    run();
  } finally {
    Object.defineProperty(globalThis, 'window', { configurable: true, value: originalWindow });
    resetBrowserStorageCache();
  }
}

const bio = { name: 'Wren', look: 'ink coat', personality: 'Dry, loyal, always late.' };
const names = () =>
  loadCharacters()
    .map(entry => `${entry.id}: ${entry.name}`)
    .sort();

/** Wren, and the same Cast imported beside her: renamed, its bible still "Wren". */
function wrenAndHerImport(): void {
  const wren = { id: 'wren', name: 'Wren', version: 1 as const, updatedAt: 1, bio };
  upsertCharacter(wren);
  const { character } = placeImportedCast(
    { kind: 'castcut-cast', version: 1, exportedAt: 1, character: wren, stories: [] } as never,
    {
      idTaken: () => true,
      nameTaken: () => true,
      newId: () => 'copy',
      sessionIdFor: id => `cast-${id}`,
    }
  );
  upsertCharacter(character);
  assert.deepEqual(names(), ['copy: Wren (imported)', 'wren: Wren']);
}

const storyOf = (castId: string) => ({
  ...withRoleplayCacheFromCastCharacter(DEFAULT_ROLEPLAY_TOOL_CACHE, getCharacter(castId)),
  activeSessionId: `cast-${castId}`,
});

// 2026-12-22: the Cast kept one entry per name by removing the other one, so any save that gave a
// Cast a name already in use deleted the Cast that had it, with its looks, plates and voice.
describe('a save never removes another Cast to take its name', () => {
  it('Update bible on an import whose bible has the original’s name', () => {
    withMockLocalStorage(() => {
      wrenAndHerImport();
      const saved = saveCharacterBio('copy', { ...bio, look: 'grey coat' });
      assert.deepEqual(names(), ['copy: Wren (imported)', 'wren: Wren']);
      assert.deepEqual(saved?.bio, { ...bio, look: 'grey coat' });
      assert.deepEqual(getCharacter('wren')?.bio, bio);
    });
  });

  it('a scene written for that import in Story, which saves itself', () => {
    withMockLocalStorage(() => {
      wrenAndHerImport();
      assert.equal(persistRoleplayLibraryFromCache(storyOf('copy')), null, 'opening saves nothing');
      assert.deepEqual(names(), ['copy: Wren (imported)', 'wren: Wren']);
      const story = [{ id: 'one', title: 'One', blurb: 'She opens the door.', at: 1 }];
      const persisted = persistRoleplayLibraryFromCache({ ...storyOf('copy'), story });
      assert.ok(persisted, 'Story saved the session');
      upsertCharacterFromRoleplaySession(persisted.session);
      assert.deepEqual(names(), ['copy: Wren (imported)', 'wren: Wren']);
    });
  });

  it('a name changed on purpose to one that is taken: the bible is saved, the Cast keeps its name', () => {
    withMockLocalStorage(() => {
      upsertCharacter({ id: 'wren', name: 'Wren', version: 1, updatedAt: 1, bio });
      upsertCharacter({ id: 'ida', name: 'Ida', version: 1, updatedAt: 1 });
      const saved = saveCharacterBio('ida', { ...bio, name: ' wren ', personality: 'Loud.' });
      assert.deepEqual(names(), ['ida: Ida', 'wren: Wren']);
      assert.equal(saved?.bio?.personality, 'Loud.');
      assert.equal(saved?.characterName, undefined);
    });
  });

  it('a new Story whose character has a Cast’s name', () => {
    withMockLocalStorage(() => {
      upsertCharacter({ id: 'wren', name: 'Wren', version: 1, updatedAt: 1, bio });
      persistRoleplayLibraryFromCache({
        ...DEFAULT_ROLEPLAY_TOOL_CACHE,
        activeSessionId: 'roleplay-1',
        characterName: 'Wren',
        bio: { ...bio, look: 'someone else' },
      });
      assert.deepEqual(names(), ['char-rp-roleplay-1: Wren', 'wren: Wren']);
    });
  });

  it('two Casts that already share a name (synced from two devices): saving one keeps the other', () => {
    withMockLocalStorage(() => {
      upsertCharacter({ id: 'wren', name: 'Wren', version: 1, updatedAt: 1, bio });
      upsertCharacter({ id: 'char-rp-a', name: 'Ida', version: 1, updatedAt: 1 });
      upsertCharacter({ id: 'char-rp-a', name: 'Wren', version: 1, updatedAt: 1 });
      upsertCharacter({ ...getCharacter('wren')!, setting: 'The archive.' });
      assert.deepEqual(names(), ['char-rp-a: Wren', 'wren: Wren']);
    });
  });

  it('a new Cast with a name in use: both are there', () => {
    withMockLocalStorage(() => {
      upsertCharacter({ id: 'wren', name: 'Wren', version: 1, updatedAt: 1, bio });
      upsertCharacter({ id: 'new', name: 'Wren', version: 1, updatedAt: 1 });
      assert.deepEqual(names(), ['new: Wren', 'wren: Wren']);
    });
  });

  it('a free name is taken as before', () => {
    withMockLocalStorage(() => {
      upsertCharacter({ id: 'wren', name: 'Wren', version: 1, updatedAt: 1, bio });
      const saved = saveCharacterBio('wren', { ...bio, name: 'Wren Ashby' });
      assert.equal(saved?.name, 'Wren Ashby');
      assert.equal(saved?.characterName, 'Wren Ashby');
    });
  });

  it('a Cast’s own old copy does not hold a name: the first save takes it and folds the copy', () => {
    withMockLocalStorage(() => {
      const wren = { id: 'wren', name: 'Wren', version: 1 as const, updatedAt: 2, bio };
      saveCharacters([wren, { ...wren, id: 'char-rp-cast-wren', name: 'Ida', updatedAt: 1 }]);
      saveCharacterBio('wren', { ...bio, name: 'Ida' });
      assert.deepEqual(names(), ['wren: Ida']);
      assert.equal(castNameKeptNote('wren'), '');
    });
  });
});

describe('castNameKeptNote', () => {
  it('says whose name it is and what this Cast is still called', () => {
    withMockLocalStorage(() => {
      wrenAndHerImport();
      saveCharacterBio('copy', bio);
      assert.equal(
        castNameKeptNote('copy'),
        ' “Wren” is another Cast’s name, so this Cast is still called “Wren (imported)”.'
      );
    });
  });

  it('says nothing when the Cast has the bible’s name, has no bible, or no other Cast has it', () => {
    withMockLocalStorage(() => {
      wrenAndHerImport();
      assert.equal(castNameKeptNote('wren'), '');
      upsertCharacter({ id: 'ida', name: 'Ida', version: 1, updatedAt: 1 });
      assert.equal(castNameKeptNote('ida'), '');
      saveCharacters([getCharacter('copy')!]);
      assert.equal(castNameKeptNote('copy'), '');
    });
  });
});

describe('putCastNameBack (#730)', () => {
  const pasted = { name: 'The Night Keeper', look: 'a red coat', personality: 'Quiet.' };

  it('puts back the Cast’s and the bible’s names, and keeps the rest of the bible', () => {
    withMockLocalStorage(() => {
      // An imported Cast: its two names differ.
      wrenAndHerImport();
      const before = getCharacter('copy')!;
      assert.equal(saveCharacterBio('copy', pasted)?.name, 'The Night Keeper');
      const back = putCastNameBack('copy', castNamesOf(before));
      assert.equal(back?.name, before.name);
      assert.equal(back?.characterName, before.characterName);
      assert.deepEqual(back?.bio, { ...pasted, name: before.bio?.name });
      assert.deepEqual(getCharacter('copy'), back);
    });
  });

  it('a Cast that had no bible: the pasted one takes the Cast’s name', () => {
    withMockLocalStorage(() => {
      upsertCharacter({ id: 'ida', name: 'Ida', version: 1, updatedAt: 1 });
      const before = castNamesOf(getCharacter('ida')!);
      saveCharacterBio('ida', pasted);
      assert.deepEqual(putCastNameBack('ida', before)?.bio, { ...pasted, name: 'Ida' });
    });
  });

  it('changes nothing when another Cast took the name since', () => {
    withMockLocalStorage(() => {
      upsertCharacter({ id: 'ida', name: 'Ida', version: 1, updatedAt: 1 });
      const before = castNamesOf(getCharacter('ida')!);
      saveCharacterBio('ida', pasted);
      upsertCharacter({ id: 'other', name: 'Ida', version: 1, updatedAt: 1 });
      assert.equal(putCastNameBack('ida', before), undefined);
      assert.equal(getCharacter('ida')?.name, 'The Night Keeper');
      assert.equal(getCharacter('ida')?.bio?.name, 'The Night Keeper');
    });
  });
});

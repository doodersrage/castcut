import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { getCharacter, loadCharacters, saveCharacters } from '../character/os';
import { lookPacksOf } from '../play/cast';
import { resetBrowserStorageCache } from '../storage/browser-storage';
import type { PortableLookPack } from './pack';
import { lookPackCastName, newCastForLookPack } from './pack-new-cast';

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

const portable: PortableLookPack = {
  version: 1,
  kind: 'prompt-studio-look-pack',
  name: 'Rainy evening',
  pack: { version: 1, source: 'saved', savedAt: 1, characterId: 'someone-elsewhere' },
};

describe('a look pack imported with no Cast picked (#628)', () => {
  it('goes onto the Cast made for it, not the oldest one', () => {
    withMockLocalStorage(() => {
      saveCharacters([
        { id: 'wren', name: 'Wren', version: 1, updatedAt: 2 },
        { id: 'ida', name: 'Ida', version: 1, updatedAt: 1 },
      ]);
      const made = newCastForLookPack(portable, 'June');
      assert.equal(made?.character.name, 'June');
      assert.equal(loadCharacters().length, 3);
      const [pack] = lookPacksOf(getCharacter(made!.character.id)!);
      assert.equal(pack?.id, made?.lookPackId);
      assert.equal(pack?.name, 'Rainy evening');
      assert.equal(pack?.pack.characterId, made?.character.id);
      for (const id of ['wren', 'ida']) assert.deepEqual(lookPacksOf(getCharacter(id)!), []);
    });
  });

  it('is named after the pack when no name is given', () => {
    assert.equal(lookPackCastName(portable), 'Rainy evening');
    assert.equal(lookPackCastName({ ...portable, name: ' ' }), 'someone-elsewhere');
  });
});

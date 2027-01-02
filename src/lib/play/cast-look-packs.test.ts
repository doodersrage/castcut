/**
 * #641: addCharacterLookPack numbers a pack whose name is already taken instead of replacing it,
 * and refuses a 17th pack with a clear error instead of silently dropping the oldest one.
 */
import assert from 'node:assert/strict';
import { before, beforeEach, describe, it } from 'node:test';
import { createBlankCharacter, getCharacter, saveCharacters } from '../character/os';
import { resetBrowserStorageCache } from '../storage/browser-storage';
import { addCharacterLookPack, lookPacksOf } from './cast';

const makePack = (notes: string) =>
  ({
    version: 1 as const,
    source: 'saved' as const,
    notes,
    savedAt: 1,
  }) as never;

before(() => {
  const kept = new Map<string, string>();
  const storage = {
    getItem: (k: string) => kept.get(k) ?? null,
    setItem: (k: string, v: string) => void kept.set(k, v),
    removeItem: (k: string) => void kept.delete(k),
    clear: () => kept.clear(),
  };
  Object.defineProperty(globalThis, 'localStorage', { value: storage, configurable: true });
  Object.defineProperty(globalThis, 'window', {
    value: { localStorage: storage, dispatchEvent: () => true },
    configurable: true,
  });
});

beforeEach(() => {
  localStorage.clear();
  resetBrowserStorageCache();
  saveCharacters([{ ...createBlankCharacter('Alice'), id: 'cast-a' }]);
});

describe('addCharacterLookPack (#641)', () => {
  it('numbers a pack whose name is already taken instead of replacing it', () => {
    addCharacterLookPack('cast-a', 'Summer', makePack('first'));
    addCharacterLookPack('cast-a', 'Summer', makePack('second'));
    const packs = lookPacksOf(getCharacter('cast-a')!);
    assert.equal(packs.length, 2, 'must keep both packs');
    assert.deepEqual(
      packs.map(p => p.name).sort(),
      ['Summer', 'Summer 2']
    );
  });

  it('refuses a 17th pack with a clear error instead of dropping the oldest', () => {
    for (let i = 1; i <= 16; i += 1) {
      addCharacterLookPack('cast-a', `Pack ${i}`, makePack(`note ${i}`));
    }
    assert.equal(lookPacksOf(getCharacter('cast-a')!).length, 16);
    assert.throws(
      () => addCharacterLookPack('cast-a', 'Pack 17', makePack('note 17')),
      /16 look packs/i
    );
    const packs = lookPacksOf(getCharacter('cast-a')!);
    assert.equal(packs.length, 16);
    assert.ok(
      packs.some(p => p.name === 'Pack 1'),
      'oldest pack must not be dropped'
    );
  });
});

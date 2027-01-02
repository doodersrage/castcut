/**
 * #627 (first half): uniqueCastName numbers a new Cast's name when that name is already taken
 * (case-insensitive), leaving existing Casts untouched.
 */
import assert from 'node:assert/strict';
import { before, beforeEach, describe, it } from 'node:test';
import { resetBrowserStorageCache } from '../storage/browser-storage';
import { stillLineOf } from '../film/still-lines';
import { newCastForLookPack } from '../look/pack-new-cast';
import {
  characterFromPartnerStandIn,
  createBlankCharacter,
  saveCharacters,
  uniqueCastName,
} from './os';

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
});

describe('uniqueCastName (#627)', () => {
  it('returns the name as-is when free', () => {
    saveCharacters([{ ...createBlankCharacter('Alice'), id: 'a' }]);
    assert.equal(uniqueCastName('Wren'), 'Wren');
  });

  it('numbers a taken name case-insensitively and skips used numbers', () => {
    saveCharacters([
      { ...createBlankCharacter('Wren'), id: 'w1' },
      { ...createBlankCharacter('wren-2'), id: 'w2' },
    ]);
    assert.equal(uniqueCastName('Wren'), 'Wren-3');
    assert.equal(uniqueCastName('wren'), 'wren-3');
  });

  it('defaults blank names to Untitled character and numbers duplicates', () => {
    saveCharacters([{ ...createBlankCharacter('Untitled character'), id: 'u1' }]);
    assert.equal(uniqueCastName('   '), 'Untitled character-2');
  });

  it('newCastForLookPack numbers a new Cast when the name is already taken', () => {
    saveCharacters([{ ...createBlankCharacter('Summer'), id: 's1' }]);
    const made = newCastForLookPack({
      name: 'Summer',
      pack: { version: 1 as const, source: 'saved' as const, notes: 'dress', savedAt: 1 },
    } as never);
    assert.ok(made);
    assert.equal(made.character.name, 'Summer-2');
  });

  it('partner stand-in kept as Cast uses uniqueCastName when the name is taken', () => {
    saveCharacters([{ ...createBlankCharacter('Marco'), id: 'm1' }]);
    const record = characterFromPartnerStandIn({
      look: 'dark jacket',
      filename: 'marco.png',
      name: uniqueCastName('Marco'),
    });
    assert.equal(record.name, 'Marco-2');
  });

  it('the number keeps the name one that Cut reads a line of', () => {
    saveCharacters([{ ...createBlankCharacter('Wren'), id: 'w1' }]);
    const speaker = (name: string) =>
      stillLineOf({ kind: 'still', caption: `At the door. ${name} says: “Wait here.”` })?.speaker;
    assert.deepEqual(speaker(uniqueCastName('Wren')), { lead: false, name: 'Wren-2' });
    assert.equal(speaker('Wren 2'), undefined);
  });
});

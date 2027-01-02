/**
 * #669 (second point): when Cast is full (MAX_CHARACTERS = 48), Story's autosave notifies the
 * user right away instead of failing silently until a still or clip is requested.
 */
import assert from 'node:assert/strict';
import { before, beforeEach, describe, it } from 'node:test';
import {
  clearSystemTrayMessages,
  getSystemTrayMessages,
} from '../lib/app/system-tray-messages';
import { createBlankCharacter, MAX_CHARACTERS, saveCharacters } from '../lib/character/os';
import { resetBrowserStorageCache } from '../lib/storage/browser-storage';
import { notifyIfCastFull } from './useRoleplayLibraryPersist';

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
    value: {
      localStorage: storage,
      dispatchEvent: () => true,
      setTimeout: (fn: () => void, ms?: number) => setTimeout(fn, ms).unref(),
      clearTimeout,
    },
    configurable: true,
  });
});

beforeEach(() => {
  localStorage.clear();
  resetBrowserStorageCache();
  clearSystemTrayMessages();
});

describe('notifyIfCastFull (#669)', () => {
  it('pushes a warning when Cast is at MAX_CHARACTERS and no Cast record was saved', () => {
    const full = Array.from({ length: MAX_CHARACTERS }, (_, i) => ({
      ...createBlankCharacter(`Cast ${i + 1}`),
      id: `c-${i + 1}`,
    }));
    saveCharacters(full);
    notifyIfCastFull({ session: { id: 'rp-new-session' }, cast: undefined });
    const notices = getSystemTrayMessages();
    assert.equal(notices.length, 1);
    assert.match(notices[0]!.text, /Cast is full \(48 max\)/);
  });

  it('says nothing when Cast has room or when the Cast record was saved', () => {
    saveCharacters([{ ...createBlankCharacter('Alice'), id: 'c-1' }]);
    notifyIfCastFull({ session: { id: 'rp-new-session' }, cast: undefined });
    assert.equal(getSystemTrayMessages().length, 0);

    const full = Array.from({ length: MAX_CHARACTERS }, (_, i) => ({
      ...createBlankCharacter(`Cast ${i + 1}`),
      id: `c-${i + 1}`,
    }));
    saveCharacters(full);
    notifyIfCastFull({ session: { id: 'rp-existing' }, cast: full[0] });
    assert.equal(getSystemTrayMessages().length, 0);
  });

  it('announces only once per story across five saves until Cast has room again', () => {
    const full = Array.from({ length: MAX_CHARACTERS }, (_, i) => ({
      ...createBlankCharacter(`Cast ${i + 1}`),
      id: `c-${i + 1}`,
    }));
    saveCharacters(full);
    notifyIfCastFull({ session: { id: 'rp-dedup' }, cast: undefined });
    assert.equal(getSystemTrayMessages().length, 1);

    // Dismiss the notice: four more autosaves for the same story must NOT re-show it.
    clearSystemTrayMessages();
    for (let i = 0; i < 4; i += 1) {
      notifyIfCastFull({ session: { id: 'rp-dedup' }, cast: undefined });
    }
    assert.equal(
      getSystemTrayMessages().length,
      0,
      'four more autosaves for the same story must not re-show the dismissed notice'
    );

    // Cast has room again: resets the notice flag for this story.
    saveCharacters(full.slice(0, MAX_CHARACTERS - 1));
    notifyIfCastFull({ session: { id: 'rp-dedup' }, cast: undefined });
    assert.equal(getSystemTrayMessages().length, 0);

    // Cast fills back up: notifies once again.
    saveCharacters(full);
    notifyIfCastFull({ session: { id: 'rp-dedup' }, cast: undefined });
    assert.equal(getSystemTrayMessages().length, 1);
  });
});

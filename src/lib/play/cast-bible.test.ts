import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  getCharacter,
  saveCharacterMoodBoard,
  upsertCharacter,
  type CharacterRecord,
} from '../character/os';
import { castBibleWriterAppearance, clearCharacterBio, saveCharacterBio } from './cast';
import { loadToolSettings, saveSettingsCache, loadSettingsCache, saveToolSettings } from '../settings/cache';
import { DEFAULT_ROLEPLAY_TOOL_CACHE } from './settings';
import { clearStorySessionBioForCast } from '../story/roleplay-library';
import { resetBrowserStorageCache } from '../storage/browser-storage';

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

const bible = {
  name: 'Wren',
  look: 'ink coat, gold glasses, satchel',
  personality: 'Dry, loyal, always late.',
};

/** A Cast with no description of its own (made before its Appearance was set). */
function bareCast(): CharacterRecord {
  upsertCharacter({ id: 'cast-bare', name: 'Wren', version: 1, updatedAt: 1 });
  return getCharacter('cast-bare')!;
}

describe('Cast bible: stays the bible', () => {
  it('saving a bible does not copy its look into a Cast description Short reads', () => {
    withMockLocalStorage(() => {
      const cast = bareCast();
      assert.equal(cast.descriptor?.trim() || '', '');
      const saved = saveCharacterBio(cast.id, bible);
      assert.equal(saved?.bio?.look, bible.look);
      assert.equal(saved?.descriptor?.trim() || '', '');
      assert.equal(saved?.looks?.[0]?.descriptor?.trim() || '', '');
    });
  });

  it('clearing the bible also clears a description that was only a copy of its look', () => {
    withMockLocalStorage(() => {
      // As saved before this fix: the bible's look copied into the empty description.
      upsertCharacter({
        id: 'cast-old',
        name: 'Wren',
        version: 1,
        updatedAt: 1,
        descriptor: bible.look,
        bio: bible,
      });
      const cleared = clearCharacterBio('cast-old');
      assert.equal(cleared?.bio, undefined);
      assert.equal(cleared?.descriptor?.trim() || '', '');
      assert.equal(cleared?.looks?.[0]?.descriptor?.trim() || '', '');
    });
  });

  it('clearing the bible keeps a description the Cast set itself', () => {
    withMockLocalStorage(() => {
      upsertCharacter({
        id: 'cast-own',
        name: 'Wren',
        version: 1,
        updatedAt: 1,
        descriptor: 'a woman in her thirties with short grey hair',
        bio: bible,
      });
      const cleared = clearCharacterBio('cast-own');
      assert.equal(cleared?.bio, undefined);
      assert.equal(cleared?.descriptor, 'a woman in her thirties with short grey hair');
    });
  });

  it('clearing the bible clears Story when Story is on that Cast, even with another lead active', () => {
    withMockLocalStorage(() => {
      const cast = bareCast();
      const cache = loadSettingsCache();
      saveSettingsCache({ ...cache, shared: { ...cache.shared, activeCharacterId: 'someone-else' } });
      saveToolSettings('roleplay', {
        ...DEFAULT_ROLEPLAY_TOOL_CACHE,
        activeSessionId: `cast-${cast.id}`,
        bio: bible,
        scriptLink: { castId: cast.id, scriptId: 'script-1', beats: ['b1@1'], takenAt: 1 },
      });
      clearStorySessionBioForCast(cast.id);
      const after = loadToolSettings('roleplay', DEFAULT_ROLEPLAY_TOOL_CACHE);
      assert.equal(after.bio, undefined);
      // The story is gone, so its link to a script goes with it.
      assert.equal(after.scriptLink, undefined);
    });
  });

  it("Story left on another Cast's session keeps its bible", () => {
    withMockLocalStorage(() => {
      const cast = bareCast();
      const cache = loadSettingsCache();
      saveSettingsCache({ ...cache, shared: { ...cache.shared, activeCharacterId: 'someone-else' } });
      saveToolSettings('roleplay', {
        ...DEFAULT_ROLEPLAY_TOOL_CACHE,
        activeSessionId: 'cast-someone-else',
        bio: bible,
      });
      clearStorySessionBioForCast(cast.id);
      assert.equal(loadToolSettings('roleplay', DEFAULT_ROLEPLAY_TOOL_CACHE).bio?.name, 'Wren');
    });
  });
});

describe('Cast bible: a rewrite is told the Cast look, not the old bible', () => {
  it('a description copied from the bible is not passed as the fixed appearance', () => {
    const appearance = castBibleWriterAppearance({
      descriptor: bible.look,
      bio: bible,
      hints: 'woman',
    });
    assert.doesNotMatch(appearance, /ink coat/);
    assert.equal(appearance, 'woman');
  });

  it('the Cast own description is passed as fixed', () => {
    assert.match(
      castBibleWriterAppearance({ descriptor: 'a tall man, 40', bio: bible }),
      /^Appearance \(fixed.*a tall man, 40$/
    );
  });
});

describe('Cast mood board', () => {
  it('unpinning the last picture empties the board', () => {
    withMockLocalStorage(() => {
      const cast = bareCast();
      saveCharacterMoodBoard(cast.id, [{ id: 'g1', url: '/api/media/g1.png' }]);
      assert.equal(getCharacter(cast.id)?.moodBoard?.length, 1);
      saveCharacterMoodBoard(cast.id, []);
      assert.equal(getCharacter(cast.id)?.moodBoard?.length ?? 0, 0);
    });
  });
});

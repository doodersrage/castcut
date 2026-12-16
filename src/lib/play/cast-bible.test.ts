import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  clearCharacterDescription,
  getCharacter,
  saveCharacterMoodBoard,
  upsertCharacter,
  type CharacterRecord,
} from '../character/os';
import {
  castBibleWriterAppearance,
  clearCharacterBio,
  saveCastCharacterProfile,
  saveCastPersonality,
  saveCharacterBio,
} from './cast';
import { castCharacterDraft } from '../cast/character-profile';
import { saveCastSpeech } from '../cast/speech';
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
      const cleared = clearCharacterBio('cast-old', { personalityLost: true });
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
      const cleared = clearCharacterBio('cast-own', { personalityLost: true });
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
      });
      clearStorySessionBioForCast(cast.id);
      assert.equal(loadToolSettings('roleplay', DEFAULT_ROLEPLAY_TOOL_CACHE).bio, undefined);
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
      id: 'cast-a',
      descriptor: bible.look,
      bio: bible,
      hints: 'woman',
    });
    assert.doesNotMatch(appearance, /ink coat/);
    assert.equal(appearance, 'woman');
  });

  it('the description the Cast traits built is passed as fixed', () => {
    assert.match(
      castBibleWriterAppearance({
        id: 'cast-a',
        descriptor: 'a tall man, 40',
        traits: { sex: 'man' },
        bio: bible,
      }),
      /^Appearance \(fixed.*a tall man, 40$/
    );
  });

  it('a Story-made Cast whose description is an older bible look (no traits) is not fixed', () => {
    // The bible was rewritten since, so the description no longer matches it.
    const appearance = castBibleWriterAppearance({
      id: 'char-rp-session-1',
      descriptor: 'a crimson corset and feathered headdress',
      bio: bible,
      hints: 'woman',
    });
    assert.equal(appearance, 'woman');
  });

  it('a description typed with no traits stays fixed', () => {
    assert.match(
      castBibleWriterAppearance({ id: 'cast-typed', descriptor: 'a tall man, 40', bio: bible }),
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

describe('Cast description with no traits behind it', () => {
  it('Clear description removes it from the Cast and its looks; the bible stays', () => {
    withMockLocalStorage(() => {
      upsertCharacter({
        id: 'cast-lone',
        name: 'Wren',
        version: 1,
        updatedAt: 1,
        descriptor: 'an old copied look',
        looks: [{ id: 'look-1', name: 'Default', descriptor: 'an old copied look' }],
        activeLookId: 'look-1',
        bio: bible,
      } as CharacterRecord);
      const cleared = clearCharacterDescription('cast-lone');
      assert.equal(cleared?.descriptor?.trim() || '', '');
      assert.equal(cleared?.looks?.[0]?.descriptor?.trim() || '', '');
      assert.equal(cleared?.bio?.look, bible.look);
    });
  });

  it('a Cast with traits keeps its description (Save appearance rewrites it)', () => {
    withMockLocalStorage(() => {
      upsertCharacter({
        id: 'cast-traits',
        name: 'Wren',
        version: 1,
        updatedAt: 1,
        traits: { sex: 'woman' },
        descriptor: 'a woman',
      } as CharacterRecord);
      assert.equal(clearCharacterDescription('cast-traits')?.descriptor, 'a woman');
    });
  });
});

describe('Who they are: the personality and manner have one home (owner, 2026-12-15)', () => {
  it('the section’s personality is bio.personality, never a copy in characterProfile', () => {
    withMockLocalStorage(() => {
      upsertCharacter({ id: 'cast-one', name: 'Wren', version: 1, updatedAt: 1, bio: bible });
      // Edited from Who they are: lands in the bible's own field.
      const fromSection = saveCastPersonality('cast-one', 'Quiet now, still loyal.')!;
      assert.equal(fromSection.bio?.personality, 'Quiet now, still loyal.');
      assert.equal(fromSection.bio?.look, bible.look);
      // A profile sent with a personality (or a manner) never stores either.
      const profile = saveCastCharacterProfile('cast-one', {
        wants: 'To be heard.',
        personality: 'A second copy',
        manner: 'A second copy',
      } as never)!;
      assert.deepEqual(profile.characterProfile, { wants: 'To be heard.' });
      assert.equal(profile.bio?.personality, 'Quiet now, still loyal.');
      // Edited from the Character bible card: the section reads the same field.
      saveCharacterBio('cast-one', { ...bible, personality: 'Edited in the bible.' }, {
        personality: 'replace',
      });
      assert.equal(castCharacterDraft(getCharacter('cast-one')!).personality, 'Edited in the bible.');
      // The manner lives in speech.manner (How they talk): the section reads that same field.
      saveCastSpeech('cast-one', { manner: 'says little' });
      const draft = castCharacterDraft(getCharacter('cast-one')!);
      assert.equal(draft.manner, 'says little');
      assert.equal(JSON.stringify(getCharacter('cast-one')!.characterProfile).includes('says little'), false);
    });
  });
});

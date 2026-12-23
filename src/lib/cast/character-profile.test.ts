import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import {
  applySyncedCast,
  getCharacter,
  loadCharacters,
  normalizeCharacterRecord,
  registerCharacterNormalizer,
  registerStickyCharacterFields,
  upsertCharacter,
  type CharacterRecord,
} from '../character/os';
import { resetBrowserStorageCache } from '../storage/browser-storage';
import { mergeCastSync } from '../storage/record-list-sync';
import { buildCastFile, parseCastFile, placeImportedCast } from './transfer';
import {
  castCharacterSheetNotes,
  fillEmptyCharacterParts,
  cleanSampleLine,
  normalizeCastCharacterProfile,
  normalizeCharacterProfileField,
  personalityLoss,
  shownSampleLines,
  withReplaced,
} from './character-profile';
import {
  clearCharacterBio,
  saveCastCharacterProfile,
  saveCharacterBio,
  fillCastCharacterFromSuggestion,
  replaceCastCharacterParts,
  saveCastPersonality,
  storyBioKeepingCastPersonality,
  storyBioPlayedForSession,
  storyPersonalityConflict,
  upsertCharacterFromRoleplaySession,
} from '../play/cast';
import type { RoleplayLibrarySession } from '../story/roleplay-library';

// As play/features.ts registers them at app start.
registerCharacterNormalizer(normalizeCharacterProfileField);
registerStickyCharacterFields('characterProfile');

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

const profile = {
  sampleLines: ['Not now, I am counting.', 'Fine. Fine!'],
  history: 'Grew up over a bakery; left at seventeen.',
  wants: 'To be taken seriously by her sister.',
  never: 'Lies to a child.',
};

const bio = { name: 'Wren', look: 'ink coat', personality: 'Dry, loyal, always late.' };

function seed(extra: Partial<CharacterRecord> = {}): CharacterRecord {
  upsertCharacter({ id: 'cast-wren', name: 'Wren', version: 1, updatedAt: 1, ...extra });
  return getCharacter('cast-wren')!;
}

describe('Character profile: reading what is stored', () => {
  it('reads nothing from a record an older version saved, and cleans up a malformed one', () => {
    assert.equal(normalizeCastCharacterProfile(undefined), undefined);
    assert.equal(normalizeCastCharacterProfile('text'), undefined);
    assert.equal(normalizeCastCharacterProfile([]), undefined);
    assert.equal(normalizeCastCharacterProfile({ history: '   ', sampleLines: [] }), undefined);
    const cleaned = normalizeCastCharacterProfile({
      sampleLines: ['“One”', 'One', 7, '  two  ', 'three', 'four'],
      history: 'x'.repeat(900),
      wants: 42,
      never: '  never   lies ',
      extra: 'dropped',
    });
    assert.deepEqual(cleaned?.sampleLines, ['One', 'two', 'three']);
    assert.equal(cleaned?.history?.length, 600);
    assert.equal(cleaned?.wants, undefined);
    assert.equal(cleaned?.never, 'never lies');
    assert.equal('extra' in (cleaned ?? {}), false);
  });

  it('takes the quotes off a line only when one pair wraps the whole of it', () => {
    for (const [typed, kept] of [
      ['"Not now."', 'Not now.'],
      ['“Not now.”', 'Not now.'],
      ['She said "no"', 'She said "no"'],
      ['She said “no”', 'She said “no”'],
      ['"No" is all she said', '"No" is all she said'],
      ['"Yes," she said, "no"', '"Yes," she said, "no"'],
      ['“Yes,” she said, “no”', '“Yes,” she said, “no”'],
      ['"', '"'],
      ['""', ''],
    ] as const) {
      assert.equal(cleanSampleLine(typed), kept, typed);
      assert.deepEqual(
        normalizeCastCharacterProfile({ sampleLines: [typed] })?.sampleLines,
        kept ? [kept] : undefined
      );
    }
  });

  it('shows a line in the field it was typed in, until the Cast holds other lines', () => {
    assert.deepEqual(shownSampleLines(['', 'Second.', ''], ['Second.']), ['', 'Second.', '']);
    assert.deepEqual(shownSampleLines(['', 'Second.', ''], ['New.', 'Two.']), ['New.', 'Two.', '']);
    assert.deepEqual(shownSampleLines(['', 'Second.', ''], undefined), ['', '', '']);
    assert.deepEqual(shownSampleLines(['', '', ''], ['New.']), ['New.', '', '']);
  });

  it('a Cast record with no Character loads unchanged; an empty one loses the key', () => {
    const old: CharacterRecord = { id: 'a', name: 'A', version: 1, updatedAt: 1 };
    assert.equal('characterProfile' in normalizeCharacterRecord(old), false);
    const empty = normalizeCharacterRecord({ ...old, characterProfile: {} });
    assert.equal('characterProfile' in empty, false);
  });
});

describe('Character profile: survives every save', () => {
  it('an appearance-only save, and a save from a screen that does not know the field', () => {
    withMockLocalStorage(() => {
      seed({ characterProfile: profile });
      // Appearance-only (no looks): mergeCharacterUpdate's second branch.
      upsertCharacter({ id: 'cast-wren', name: 'Wren', version: 1, updatedAt: 2, descriptor: 'tall' });
      assert.deepEqual(getCharacter('cast-wren')?.characterProfile, profile);
      // A screen holding the record from before the field existed spreads it as undefined.
      upsertCharacter({ ...getCharacter('cast-wren')!, characterProfile: undefined, updatedAt: 3 });
      assert.deepEqual(getCharacter('cast-wren')?.characterProfile, profile);
    });
  });

  it('Clear really clears: an empty Character is stored as {} so the sticky field lets go', () => {
    withMockLocalStorage(() => {
      seed({ characterProfile: profile });
      const cleared = saveCastCharacterProfile('cast-wren', {});
      assert.equal(cleared?.characterProfile, undefined);
      assert.equal('characterProfile' in (getCharacter('cast-wren') ?? {}), false);
      const partly = saveCastCharacterProfile('cast-wren', { wants: 'quiet' });
      assert.deepEqual(partly?.characterProfile, { wants: 'quiet' });
    });
  });

  it('the cross-device merge and a Cast file round trip keep it', () => {
    withMockLocalStorage(() => {
      const record = seed({ characterProfile: profile });
      const merged = mergeCastSync(
        { characters: [{ ...record, updatedAt: record.updatedAt + 5 }] },
        { characters: [{ id: 'other', name: 'Other', version: 1, updatedAt: 1 } as CharacterRecord] }
      );
      applySyncedCast({ characters: merged.characters as CharacterRecord[] });
      assert.deepEqual(
        loadCharacters().find(entry => entry.id === 'cast-wren')?.characterProfile,
        profile
      );
      const file = parseCastFile(
        JSON.parse(JSON.stringify(buildCastFile({ character: record, stories: [] })))
      );
      assert.deepEqual(file?.character.characterProfile, profile);
    });
  });
});

describe('Personality: the Cast keeps what the user wrote unless they say yes', () => {
  it('personalityLoss names the text a replace or a clear would lose', () => {
    assert.equal(personalityLoss('Dry.', 'Warm.'), 'Dry.');
    assert.equal(personalityLoss('Dry.', ''), 'Dry.');
    assert.equal(personalityLoss('Dry.', ' Dry. '), null);
    assert.equal(personalityLoss('', 'Warm.'), null);
  });

  it('saveCharacterBio (Rewrite bible) keeps the personality unless told to replace it', () => {
    withMockLocalStorage(() => {
      seed({ bio });
      const kept = saveCharacterBio('cast-wren', { ...bio, look: 'red coat', personality: 'New.' });
      assert.equal(kept?.bio?.look, 'red coat');
      assert.equal(kept?.bio?.personality, bio.personality);
      const replaced = saveCharacterBio(
        'cast-wren',
        { ...bio, personality: 'New.' },
        { personality: 'replace' }
      );
      assert.equal(replaced?.bio?.personality, 'New.');
    });
  });

  it('clearCharacterBio (Clear bible) does nothing to a personality until the user said yes', () => {
    withMockLocalStorage(() => {
      seed({ bio, characterProfile: profile });
      assert.equal(clearCharacterBio('cast-wren'), undefined);
      assert.equal(getCharacter('cast-wren')?.bio?.personality, bio.personality);
      const cleared = clearCharacterBio('cast-wren', { personalityLost: true });
      assert.equal(cleared?.bio, undefined);
      // The Character's own parts are not the bible's.
      assert.deepEqual(cleared?.characterProfile, profile);
    });
  });

  it('a Story sync (useRoleplayBeatQueueCore, roleplay-library) keeps the Cast personality', () => {
    withMockLocalStorage(() => {
      seed({ bio, characterProfile: profile });
      const session = (personality?: string): RoleplayLibrarySession =>
        ({
          id: 'cast-cast-wren',
          title: 'Wren',
          updatedAt: 10,
          snapshot: personality === undefined ? {} : { bio: { ...bio, personality } },
        }) as unknown as RoleplayLibrarySession;
      const synced = upsertCharacterFromRoleplaySession(session('Story wrote this.'));
      assert.equal(synced?.bio?.personality, bio.personality);
      assert.deepEqual(synced?.characterProfile, profile);
      // A session with no bible does not clear the Cast's.
      assert.equal(
        upsertCharacterFromRoleplaySession(session(undefined))?.bio?.personality,
        bio.personality
      );
      // Said yes in Story: replaced.
      const replaced = upsertCharacterFromRoleplaySession(session('Story wrote this.'), {
        replacePersonality: true,
      });
      assert.equal(replaced?.bio?.personality, 'Story wrote this.');
      assert.equal(storyBioKeepingCastPersonality({}, undefined), undefined);
    });
  });

  it('after a sync that kept the Cast personality, Story plays the Cast text', () => {
    withMockLocalStorage(() => {
      seed({ bio, characterProfile: profile });
      const storyBio = { ...bio, personality: 'Story wrote this.' };
      const session = {
        id: 'cast-cast-wren',
        title: 'Wren',
        updatedAt: 10,
        snapshot: { bio: storyBio },
      } as unknown as RoleplayLibrarySession;
      upsertCharacterFromRoleplaySession(session);
      assert.equal(getCharacter('cast-wren')?.bio?.personality, bio.personality);
      // What Story sends for its next scenes and stills.
      const played = storyBioPlayedForSession('cast-cast-wren', storyBio);
      assert.equal(played?.personality, bio.personality);
      assert.equal(played?.look, storyBio.look);
      // A personality edited on the Cast later: Story plays that too.
      saveCastPersonality('cast-wren', 'Edited on Cast.');
      assert.equal(storyBioPlayedForSession('cast-cast-wren', storyBio)?.personality, 'Edited on Cast.');
      // No Cast for the session, or no bible: unchanged.
      assert.equal(storyBioPlayedForSession('nobody', storyBio), storyBio);
      assert.equal(storyBioPlayedForSession('cast-cast-wren', undefined), undefined);
    });
  });
});

describe('Suggest saves against the record as it is when the answer arrives (the race)', () => {
  const suggestion = {
    personality: 'Theirs.',
    wants: 'Their wants.',
    history: 'Their history.',
    manner: 'their manner',
  };

  it('a part typed while the writer worked is never overwritten; only still-empty parts fill', () => {
    withMockLocalStorage(() => {
      seed({ bio: { ...bio, personality: '' } });
      // Typed during the wait (Suggest was asked with everything empty).
      saveCastPersonality('cast-wren', 'Typed meanwhile.');
      saveCastCharacterProfile('cast-wren', { wants: 'My wants.' });
      const result = fillCastCharacterFromSuggestion('cast-wren', suggestion)!;
      const saved = getCharacter('cast-wren')!;
      assert.equal(saved.bio?.personality, 'Typed meanwhile.');
      assert.equal(saved.characterProfile?.wants, 'My wants.');
      assert.equal(saved.characterProfile?.history, 'Their history.');
      // Never the manner: How they talk's own field.
      assert.equal(saved.speech?.manner, undefined);
      assert.deepEqual(result.wouldReplace, ['personality', 'wants']);
      assert.equal(result.shown.personality, 'Typed meanwhile.');
    });
  });

  it('a Cast with no bible gets none: no personality, the other parts fill', () => {
    withMockLocalStorage(() => {
      seed({ descriptor: 'tall' });
      const result = fillCastCharacterFromSuggestion('cast-wren', suggestion)!;
      assert.deepEqual(result.wouldReplace, []);
      const saved = getCharacter('cast-wren')!;
      assert.equal(saved.bio, undefined);
      assert.deepEqual(saved.characterProfile, { history: 'Their history.', wants: 'Their wants.' });
    });
  });

  it('Replace replaces only what still reads as it did in the question', () => {
    withMockLocalStorage(() => {
      seed({ bio, characterProfile: { wants: 'My wants.' } });
      const { wouldReplace, shown } = fillCastCharacterFromSuggestion('cast-wren', suggestion)!;
      // Changed while the question was open.
      saveCastCharacterProfile('cast-wren', { wants: 'Changed in the meantime.' });
      const { skipped } = replaceCastCharacterParts('cast-wren', suggestion, wouldReplace, shown)!;
      const saved = getCharacter('cast-wren')!;
      assert.equal(saved.bio?.personality, 'Theirs.');
      assert.equal(saved.characterProfile?.wants, 'Changed in the meantime.');
      assert.deepEqual(skipped, ['wants']);
    });
  });
});

// Review, 2026-12-22: an import whose name was taken is "Wren (imported)", but its bible still says
// "Wren". Saving its personality took the bible's name too, and the original Wren was removed.
describe('saving only a personality never renames a Cast or removes another', () => {
  const importBesideWren = (personality: string) => {
    const wren = seed({ bio: { ...bio, personality } });
    const file = parseCastFile(
      JSON.parse(JSON.stringify(buildCastFile({ character: wren, stories: [] })))
    )!;
    const { character } = placeImportedCast(file, {
      idTaken: () => true,
      nameTaken: () => true,
      newId: () => 'cast-import',
      sessionIdFor: id => `cast-${id}`,
    });
    upsertCharacter({ ...character, characterName: character.name });
  };
  const bothAreThere = (personality: string) => {
    const wren = getCharacter('cast-wren');
    const imported = getCharacter('cast-import');
    assert.equal(loadCharacters().length, 2);
    assert.equal(wren?.name, 'Wren');
    assert.equal(imported?.name, 'Wren (imported)');
    assert.equal(imported?.characterName, 'Wren (imported)');
    assert.deepEqual(imported?.bio, { ...bio, personality });
  };

  it('Suggest fills an empty one', () => {
    withMockLocalStorage(() => {
      importBesideWren('');
      fillCastCharacterFromSuggestion('cast-import', { personality: 'Theirs.' });
      bothAreThere('Theirs.');
    });
  });

  it('Suggest, then Replace', () => {
    withMockLocalStorage(() => {
      importBesideWren(bio.personality);
      const suggestion = { personality: 'Theirs.' };
      const { wouldReplace, shown } = fillCastCharacterFromSuggestion('cast-import', suggestion)!;
      assert.deepEqual(wouldReplace, ['personality']);
      replaceCastCharacterParts('cast-import', suggestion, wouldReplace, shown);
      bothAreThere('Theirs.');
    });
  });

  it('Story’s question, then Replace (storyCastPersonality)', () => {
    withMockLocalStorage(() => {
      importBesideWren(bio.personality);
      const conflict = storyPersonalityConflict('cast-cast-import', 'Story wrote this.')!;
      assert.equal(conflict.castId, 'cast-import');
      saveCastPersonality(conflict.castId, 'Story wrote this.');
      bothAreThere('Story wrote this.');
    });
  });
});

describe('Suggest fills empty parts only', () => {
  it('fills what is empty and lists what it would replace', () => {
    const current = { personality: 'Mine.', sampleLines: ['', ''], wants: '' };
    const suggestion = {
      personality: 'Theirs.',
      sampleLines: ['Hi.'],
      wants: 'Peace.',
      history: 'Long.',
      manner: '',
    };
    const { filled, wouldReplace } = fillEmptyCharacterParts(current, suggestion);
    assert.equal(filled.personality, 'Mine.');
    assert.deepEqual(filled.sampleLines, ['Hi.']);
    assert.equal(filled.wants, 'Peace.');
    assert.equal(filled.history, 'Long.');
    assert.deepEqual(wouldReplace, ['personality']);
    assert.equal(withReplaced(filled, suggestion, wouldReplace).personality, 'Theirs.');
  });
});

describe('Character sheet print', () => {
  it('lists the six parts as plain text, empty ones left out', () => {
    const notes = castCharacterSheetNotes({
      bio,
      speech: { manner: 'says little' },
      characterProfile: profile,
    });
    assert.deepEqual(
      notes.map(([label]) => label),
      ['Personality', 'How they talk', 'Sample lines', 'History', 'Wants', 'Would never']
    );
    assert.deepEqual(castCharacterSheetNotes({}), []);
  });
});

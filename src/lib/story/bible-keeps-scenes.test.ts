/**
 * Changing a Cast's bible in one browser while another has added scenes to that Cast's Story
 * (#671): two browsers' storage, and the server's real merge between them. The Cast and its words
 * are made up.
 */
import assert from 'node:assert/strict';
import { after, before, beforeEach, describe, it, mock } from 'node:test';
import { mergeServerRecordListsIntoLocal } from '../app/studio-extras';
import { getCharacter, loadCharacters, upsertCharacter } from '../character/os';
import '../play/features';
import { clearCharacterBio, saveCharacterBio } from '../play/cast';
import { DEFAULT_ROLEPLAY_TOOL_CACHE } from '../play/settings';
import { loadToolSettings, saveToolSettings } from '../settings/cache';
import { resetBrowserStorageCache } from '../storage/browser-storage';
import { mergeStudioExtrasPush } from '../storage/record-list-sync';
import {
  clearRoleplayLibraryBioFromCharacter,
  clearStorySessionBioForCast,
  getRoleplayLibrarySession,
  loadRoleplayLibrary,
  persistRoleplayLibraryFromCache,
  resolveRoleplayContinueFromCharacter,
  restoreStoryBioForCast,
  snapshotStoryBioForCast,
  syncRoleplayLibraryBioFromCharacter,
  upsertRoleplayLibrarySession,
} from './roleplay-library';

const ID = 'cast-wren';
const SESSION = `cast-${ID}`;
const BIBLE = { name: 'Wren', look: 'a red coat', personality: 'Dry and patient.' };
const scene = (n: number) => ({ id: `s${n}`, title: `Scene ${n}`, blurb: `Scene ${n}.`, at: n });

type Extras = { characters?: never[]; roleplayLibrary?: never[] };
const stores = { here: new Map<string, string>(), there: new Map<string, string>() };
let current: Map<string, string> = stores.here;
let server: Extras = {};
const realWindow = globalThis.window;

function open(browser: keyof typeof stores): void {
  current = stores[browser];
  resetBrowserStorageCache();
}
const later = (ms = 60_000) => mock.timers.tick(ms);
const push = () => {
  server = mergeStudioExtrasPush(
    structuredClone({ characters: loadCharacters(), roleplayLibrary: loadRoleplayLibrary() }),
    structuredClone(server)
  ) as Extras;
};
/** A page opened: the server's copy merged in. */
const pull = () => mergeServerRecordListsIntoLocal(structuredClone(server) as never);
const scenesOf = (list: unknown) =>
  (list as ReturnType<typeof loadRoleplayLibrary> | undefined)
    ?.find(entry => entry.id === SESSION)
    ?.snapshot.story?.map(beat => beat.id);
const story = () => getRoleplayLibrarySession(SESSION);

/** Story in this browser saves its reel, with the bible it holds. */
const saveScenes = (count: number) =>
  persistRoleplayLibraryFromCache({
    ...DEFAULT_ROLEPLAY_TOOL_CACHE,
    activeSessionId: SESSION,
    characterName: 'Wren',
    bio: getCharacter(ID)!.bio,
    story: Array.from({ length: count }, (_, i) => scene(i + 1)),
  });
/** Cast page → Update bible. */
const updateBible = (patch: Partial<typeof BIBLE & { catchphrase: string }>) =>
  syncRoleplayLibraryBioFromCharacter(
    saveCharacterBio(ID, { ...getCharacter(ID)!.bio!, ...patch })!
  );
/** Cast page → Clear bible. */
const clearBible = () => {
  const before = snapshotStoryBioForCast(ID);
  clearRoleplayLibraryBioFromCharacter(clearCharacterBio(ID)!);
  clearStorySessionBioForCast(ID);
  return before;
};
/** Everyone has everything: both browsers send what they have, and open again. */
const settle = () => {
  for (const browser of ['here', 'there', 'here', 'there'] as const) {
    later();
    open(browser);
    push();
    pull();
  }
};

before(() => {
  const session = new Map<string, string>();
  mock.timers.enable({ apis: ['Date'], now: 1_700_000_000_000 });
  Object.defineProperty(globalThis, 'window', {
    configurable: true,
    value: {
      localStorage: {
        getItem: (key: string) => current.get(key) ?? null,
        setItem: (key: string, value: string) => void current.set(key, value),
        removeItem: (key: string) => void current.delete(key),
      },
      sessionStorage: {
        getItem: (key: string) => session.get(key) ?? null,
        setItem: (key: string, value: string) => void session.set(key, value),
        removeItem: (key: string) => void session.delete(key),
      },
      dispatchEvent: () => true,
      addEventListener: () => {},
      removeEventListener: () => {},
      setTimeout: () => 0,
      clearTimeout: () => {},
    },
  });
});
after(() => {
  mock.timers.reset();
  Object.defineProperty(globalThis, 'window', { configurable: true, value: realWindow });
  resetBrowserStorageCache();
});

/** Both browsers have the Cast and its Story of one scene; then the other one adds two. */
beforeEach(() => {
  stores.here.clear();
  stores.there.clear();
  server = {};
  open('here');
  upsertCharacter({ id: ID, name: 'Wren', version: 1, updatedAt: 1, bio: BIBLE });
  saveScenes(1);
  push();
  open('there');
  pull();
  assert.deepEqual(scenesOf(loadRoleplayLibrary()), ['s1']);
  later();
  saveScenes(3);
  push();
  later();
  open('here');
});

const ALL = ['s1', 's2', 's3'];
const everywhere = () =>
  (['here', 'there'] as const).map(browser => {
    open(browser);
    return { scenes: scenesOf(loadRoleplayLibrary()), bio: getCharacter(ID)?.bio };
  });

describe('the bible changed here, scenes added in the other browser (#671)', () => {
  for (const [field, patch] of Object.entries({
    personality: { personality: 'Loud.' },
    look: { look: 'a green coat' },
    catchphrase: { catchphrase: 'Mind the step.' },
    name: { name: 'Wren Holloway' },
  })) {
    it(`Update bible (${field}) keeps the other browser's scenes`, () => {
      updateBible(patch);
      push();
      assert.deepEqual(scenesOf(server.roleplayLibrary), ALL);
      settle();
      for (const browser of everywhere()) {
        assert.deepEqual(browser.scenes, ALL);
        assert.deepEqual(browser.bio, { ...BIBLE, ...patch });
      }
    });
  }

  it('several updates in a row keep them too', () => {
    for (let i = 0; i < 5; i += 1) {
      updateBible({ personality: `Loud ${i}.` });
      later();
    }
    push();
    assert.deepEqual(scenesOf(server.roleplayLibrary), ALL);
  });

  it('Clear bible keeps them, and so does its Undo', () => {
    const before = clearBible();
    push();
    assert.deepEqual(scenesOf(server.roleplayLibrary), ALL);
    later();
    saveCharacterBio(ID, BIBLE);
    restoreStoryBioForCast(before);
    push();
    assert.deepEqual(scenesOf(server.roleplayLibrary), ALL);
    settle();
    for (const browser of everywhere()) {
      assert.deepEqual([browser.scenes, browser.bio], [ALL, BIBLE]);
    }
  });

  it('Clear bible then Undo restores storyFacts on open and saved Story (#976)', () => {
    const facts = { text: 'They met at the lighthouse.', throughAt: 123 };
    const openBefore = loadToolSettings('roleplay', DEFAULT_ROLEPLAY_TOOL_CACHE);
    saveToolSettings('roleplay', { ...openBefore, activeSessionId: SESSION, storyFacts: facts });
    const savedBefore = getRoleplayLibrarySession(SESSION)!;
    upsertRoleplayLibrarySession({
      ...savedBefore,
      snapshot: { ...savedBefore.snapshot, storyFacts: facts },
    });
    const before = clearBible();
    // Simulate Clear bible also clearing storyFacts (#964).
    saveToolSettings('roleplay', {
      ...loadToolSettings('roleplay', DEFAULT_ROLEPLAY_TOOL_CACHE),
      storyFacts: undefined,
    });
    const clearedSaved = getRoleplayLibrarySession(SESSION)!;
    upsertRoleplayLibrarySession({
      ...clearedSaved,
      snapshot: { ...clearedSaved.snapshot, storyFacts: undefined },
    });
    restoreStoryBioForCast(before);
    assert.deepEqual(
      loadToolSettings('roleplay', DEFAULT_ROLEPLAY_TOOL_CACHE).storyFacts,
      facts,
      'open Story storyFacts restored'
    );
    assert.deepEqual(
      getRoleplayLibrarySession(SESSION)?.snapshot.storyFacts,
      facts,
      'saved Story storyFacts restored'
    );
  });

  it('continuing the Story afterwards keeps the new bible, in either browser', () => {
    updateBible({ personality: 'Loud.' });
    push();
    for (const browser of ['there', 'here'] as const) {
      open(browser);
      pull();
      const opened = resolveRoleplayContinueFromCharacter(ID);
      assert.ok(opened.ok);
      assert.equal(opened.cache.bio?.personality, 'Loud.');
      assert.equal(opened.cache.story?.length, 3);
      later();
      persistRoleplayLibraryFromCache(opened.cache);
      push();
      assert.equal(getCharacter(ID)?.bio?.personality, 'Loud.');
      assert.equal(story()?.snapshot.bio?.personality, 'Loud.');
    }
  });

  it('a scene added in the other browser before it saw the new bible brings no old one back', () => {
    updateBible({ personality: 'Loud.' });
    push();
    open('there');
    later();
    saveScenes(4);
    push();
    settle();
    for (const browser of everywhere()) {
      assert.deepEqual(browser.scenes, [...ALL, 's4']);
      assert.equal(browser.bio?.personality, 'Loud.');
    }
  });
});

describe('with only this browser, as before', () => {
  it('the server and the other browser get the new bible in the Story', () => {
    pull();
    updateBible({ personality: 'Loud.' });
    push();
    open('there');
    pull();
    assert.equal(story()?.snapshot.bio?.personality, 'Loud.');
    assert.deepEqual(scenesOf(loadRoleplayLibrary()), ALL);
  });
});

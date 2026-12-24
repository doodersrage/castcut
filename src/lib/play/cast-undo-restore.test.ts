/**
 * The Cast Undo restores (UI2 item 2, #527): each puts back what went into the store as it is
 * now, refuses rather than pushing something else out, and leaves another Story alone.
 */
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { getCharacter, MAX_LOOK_PACKS, upsertCharacter } from '../character/os';
import {
  clearGalleryCharacterStamp,
  loadComfyGallery,
  restoreGalleryCharacterStamp,
  saveComfyGallery,
  type ComfyGalleryEntry,
} from '../gallery/comfyui-gallery';
import type { LookPack } from '../look/pack';
import { loadSettingsCache, loadToolSettings, saveSettingsCache, saveToolSettings } from '../settings/cache';
import { resetBrowserStorageCache } from '../storage/browser-storage';
import {
  clearStorySessionBioForCast,
  restoreStoryBioForCast,
  snapshotStoryBioForCast,
} from '../story/roleplay-library';
import { removeCharacterLookPack, restoreCharacterLookPack, type CharacterLookPack } from './cast';
import { DEFAULT_ROLEPLAY_TOOL_CACHE } from './settings';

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

const pack = (id: string, savedAt: number): CharacterLookPack => ({
  id,
  name: `Pack ${id}`,
  savedAt,
  pack: { version: 1, source: 'saved' } as LookPack,
});

function castWithPacks(count: number) {
  upsertCharacter({
    id: 'cast-packs',
    name: 'Wren',
    version: 1,
    updatedAt: 1,
    lookPacks: Array.from({ length: count }, (_, i) => pack(`p${i}`, 1000 - i)),
  });
}

const ids = () => (getCharacter('cast-packs')?.lookPacks ?? []).map(entry => entry.id);

describe('restoreCharacterLookPack', () => {
  it('remove two, undo the first: the second stays removed', () => {
    withMockLocalStorage(() => {
      castWithPacks(3);
      const [first, second] = getCharacter('cast-packs')!.lookPacks!;
      removeCharacterLookPack('cast-packs', first!.id);
      removeCharacterLookPack('cast-packs', second!.id);
      const { outcome } = restoreCharacterLookPack('cast-packs', first!, 0);
      assert.equal(outcome, 'restored');
      assert.deepEqual(ids(), ['p0', 'p2']);
    });
  });

  it('is not added twice', () => {
    withMockLocalStorage(() => {
      castWithPacks(2);
      const first = getCharacter('cast-packs')!.lookPacks![0]!;
      assert.equal(restoreCharacterLookPack('cast-packs', first, 0).outcome, 'present');
      assert.deepEqual(ids(), ['p0', 'p1']);
    });
  });

  it(`refuses at ${MAX_LOOK_PACKS} packs instead of pushing another out`, () => {
    withMockLocalStorage(() => {
      castWithPacks(MAX_LOOK_PACKS);
      const before = ids();
      const { outcome } = restoreCharacterLookPack('cast-packs', pack('gone', 2000), 0);
      assert.equal(outcome, 'full');
      assert.deepEqual(ids(), before);
    });
  });

  it('says so when the Cast member is gone', () => {
    withMockLocalStorage(() => {
      assert.equal(restoreCharacterLookPack('nobody', pack('x', 1), 0).outcome, 'gone');
    });
  });
});

const entry = (id: string, overrides: Partial<ComfyGalleryEntry> = {}): ComfyGalleryEntry => ({
  id,
  promptId: `prompt-${id}`,
  prompt: 'a still',
  comfyUrl: 'http://127.0.0.1:8188',
  status: 'completed',
  queuedAt: 1000,
  images: [{ filename: `${id}.png`, subfolder: '', type: 'output' }],
  ...overrides,
});

describe('restoreGalleryCharacterStamp', () => {
  it('puts the Cast and look stamp back on the one still, and leaves the others', () => {
    withMockLocalStorage(() => {
      saveComfyGallery(
        [
          entry('a', { characterId: 'cast-1', lookId: 'look-1' }),
          entry('b', { characterId: 'cast-1', lookId: 'look-2' }),
        ],
        { syncRemote: false }
      );
      assert.equal(clearGalleryCharacterStamp(['a', 'b']), 2);
      assert.equal(restoreGalleryCharacterStamp('a', 'cast-1', 'look-1'), true);
      const byId = new Map(loadComfyGallery().map(item => [item.id, item]));
      assert.equal(byId.get('a')?.characterId, 'cast-1');
      assert.equal(byId.get('a')?.lookId, 'look-1');
      assert.equal(byId.get('b')?.characterId, undefined);
    });
  });

  it('is false for a still that is no longer in the Gallery, or no Cast', () => {
    withMockLocalStorage(() => {
      saveComfyGallery([entry('a')], { syncRemote: false });
      assert.equal(restoreGalleryCharacterStamp('missing', 'cast-1'), false);
      assert.equal(restoreGalleryCharacterStamp('a', '  '), false);
      assert.equal(loadComfyGallery()[0]?.characterId, undefined);
    });
  });
});

const bible = { name: 'Wren', look: 'ink coat', personality: 'Dry.' };
const scene = (id: string) => ({ id, title: id, blurb: `${id}.`, at: 1 });

function storyOn(sessionId: string) {
  upsertCharacter({ id: 'cast-story', name: 'Wren', version: 1, updatedAt: 1 });
  const cache = loadSettingsCache();
  saveSettingsCache({ ...cache, shared: { ...cache.shared, activeCharacterId: 'someone-else' } });
  saveToolSettings('roleplay', {
    ...DEFAULT_ROLEPLAY_TOOL_CACHE,
    activeSessionId: sessionId,
    bio: bible,
    story: [scene('one'), scene('two')],
    rejectedScenes: [scene('no')],
  });
}

describe('restoreStoryBioForCast', () => {
  it("puts back the bible Clear bible took from this Cast's Story, the scenes untouched", () => {
    withMockLocalStorage(() => {
      storyOn('cast-cast-story');
      const snapshot = snapshotStoryBioForCast('cast-story');
      assert.equal(snapshot.open?.scenes, 2);
      clearStorySessionBioForCast('cast-story');
      const cleared = loadToolSettings('roleplay', DEFAULT_ROLEPLAY_TOOL_CACHE);
      assert.equal(cleared.bio, undefined);
      assert.equal(cleared.story?.length, 2);
      saveToolSettings('roleplay', { ...cleared, story: [...cleared.story!, scene('since')] });
      restoreStoryBioForCast(snapshot);
      const back = loadToolSettings('roleplay', DEFAULT_ROLEPLAY_TOOL_CACHE);
      assert.equal(back.bio?.name, 'Wren');
      assert.deepEqual(
        (back.story ?? []).map(item => item.id),
        ['one', 'two', 'since']
      );
      assert.deepEqual(
        (back.rejectedScenes ?? []).map(item => item.id),
        ['no']
      );
    });
  });

  it('leaves another Story alone when Story moved to another session since', () => {
    withMockLocalStorage(() => {
      storyOn('cast-cast-story');
      const snapshot = snapshotStoryBioForCast('cast-story');
      clearStorySessionBioForCast('cast-story');
      saveToolSettings('roleplay', {
        ...DEFAULT_ROLEPLAY_TOOL_CACHE,
        activeSessionId: 'cast-someone-else',
        bio: { ...bible, name: 'Other' },
        story: [scene('theirs')],
      });
      restoreStoryBioForCast(snapshot);
      const now = loadToolSettings('roleplay', DEFAULT_ROLEPLAY_TOOL_CACHE);
      assert.equal(now.bio?.name, 'Other');
      assert.deepEqual(
        (now.story ?? []).map(item => item.id),
        ['theirs']
      );
    });
  });
});

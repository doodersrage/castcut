import assert from 'node:assert/strict';
import { describe, it, mock } from 'node:test';

import { getCharacter, upsertCharacter } from '@/lib/character/os';
import { resetBrowserStorageCache } from '@/lib/storage/browser-storage';

// Story's question, answered by the test: true = Replace, false = Keep mine.
let answer = false;
const asked: string[] = [];
mock.module('@/components/ui/ConfirmDialog', {
  namedExports: {
    confirmAction: async (options: { title: string }) => {
      asked.push(options.title);
      return answer;
    },
  },
});

async function withMockLocalStorage(run: () => Promise<void>): Promise<void> {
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
    await run();
  } finally {
    Object.defineProperty(globalThis, 'window', { configurable: true, value: originalWindow });
    resetBrowserStorageCache();
  }
}

const castBio = { name: 'Wren', look: 'ink coat', personality: 'Dry, loyal, always late.' };
const storyBio = { ...castBio, personality: 'Story wrote this.' };
const settle = async (sessionId: string, bio: typeof storyBio) =>
  (await import('./storyCastPersonality')).settleStoryBibleWithCast(sessionId, bio);

describe('Story asks before its bible replaces the Cast personality (useRoleplayBioFlow)', () => {
  it('Keep mine plays the bible with the Cast personality; the Cast is unchanged', async () => {
    await withMockLocalStorage(async () => {
      upsertCharacter({ id: 'wren', name: 'Wren', version: 1, updatedAt: 1, bio: castBio });
      answer = false;
      asked.length = 0;
      const settled = await settle('cast-wren', storyBio);
      assert.deepEqual(asked, ['Replace Wren’s personality?']);
      assert.equal(settled.personality, castBio.personality);
      assert.equal(getCharacter('wren')?.bio?.personality, castBio.personality);
    });
  });

  it('Replace writes the new personality onto the Cast', async () => {
    await withMockLocalStorage(async () => {
      upsertCharacter({ id: 'wren', name: 'Wren', version: 1, updatedAt: 1, bio: castBio });
      answer = true;
      const settled = await settle('cast-wren', storyBio);
      assert.equal(settled.personality, 'Story wrote this.');
      assert.equal(getCharacter('wren')?.bio?.personality, 'Story wrote this.');
    });
  });

  it('asks nothing when nothing would be lost', async () => {
    await withMockLocalStorage(async () => {
      upsertCharacter({ id: 'wren', name: 'Wren', version: 1, updatedAt: 1 });
      asked.length = 0;
      const settled = await settle('cast-wren', storyBio);
      assert.equal(settled, storyBio);
      assert.deepEqual(asked, []);
    });
  });
});

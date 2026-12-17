/**
 * Mood plan step 3b, through Scene's settings (scene-links.ts followShortMood): the Short page's
 * change reaches its Shots and the open Shot's working copy; the question waits; answered once.
 */
import assert from 'node:assert/strict';
import { beforeEach, describe, it } from 'node:test';
import { resetBrowserStorageCache } from '../storage/browser-storage';
import { loadToolSettings, saveToolSettings } from '../settings/cache';
import { DEFAULT_SCENE_TOOL_CACHE } from '../play/settings';
import { followShortMood } from './scene-links';

const link = { castId: 'cast-a', scriptId: 'script-short', fingerprint: '', syncedAt: 1 };
const slot = { id: 'evening', label: 'Evening', location: 'kitchen', sceneHints: 'cooking' };
const fromScript = (id: string) => ({ scriptId: 'script-short', sceneId: 'scene-1', shotId: id });

function shot(id: string, extra: Record<string, unknown> = {}) {
  return {
    id,
    castId: 'cast-a',
    name: id,
    slot,
    takes: [],
    createdAt: 1,
    updatedAt: 2,
    fromScript: fromScript(id),
    ...extra,
  };
}

beforeEach(() => {
  const store = new Map<string, string>();
  const localStorage: Storage = {
    get length() {
      return store.size;
    },
    clear: () => store.clear(),
    getItem: (key: string) => store.get(key) ?? null,
    setItem: (key: string, value: string) => {
      store.set(key, value);
    },
    removeItem: (key: string) => {
      store.delete(key);
    },
    key: (index: number) => [...store.keys()][index] ?? null,
  };
  Object.defineProperty(globalThis, 'window', {
    configurable: true,
    writable: true,
    value: {
      localStorage,
      dispatchEvent: () => true,
      addEventListener: () => {},
      removeEventListener: () => {},
    },
  });
  resetBrowserStorageCache();
});

const sceneTool = () => loadToolSettings('scene', DEFAULT_SCENE_TOOL_CACHE);
const stored = (id: string) => sceneTool().scenes?.find(scene => scene.id === id);

describe('followShortMood (3b)', () => {
  it('the copy follows, the open Shot’s working copy with it; the question waits, then is answered once', () => {
    saveToolSettings('scene', {
      ...DEFAULT_SCENE_TOOL_CACHE,
      scenes: [
        shot('copy', { dayMood: 'intimate' }),
        shot('own', { dayMood: 'suggestive' }),
        shot('hand', { dayMood: 'sport', moodByHand: ['dayMood', 'intimatePlayful'] }),
      ] as never,
      activeSceneId: 'copy',
      slots: [slot] as never,
      dayMood: 'intimate',
    });
    const before = { dayMood: 'intimate', shortLink: link };
    const after = { dayMood: 'everyday', shortLink: link };
    const first = followShortMood({ link, castId: 'cast-a', before, after, now: 10 });
    assert.equal(first?.askCount, 1);
    assert.equal(
      first?.line,
      'The Short’s change: 1 Shot follows it, 1 Shot keeps its own (set by hand), 1 Shot keeps its own (not known who set it).'
    );
    assert.equal(stored('copy')?.dayMood, 'everyday');
    assert.equal(sceneTool().dayMood, 'everyday', 'the open Shot shows its new mood');
    assert.equal(stored('own')?.dayMood, 'suggestive', 'waits for the answer');
    assert.equal(stored('hand')?.dayMood, 'sport');

    const kept = followShortMood({
      link,
      castId: 'cast-a',
      before,
      after,
      answer: 'keep',
      plan: first!.plan,
      now: 11,
    });
    assert.equal(kept?.askCount, 0);
    assert.equal(
      kept?.line,
      'The Short’s change: 1 Shot follows it, 2 Shots keep their own (set by hand).'
    );
    assert.equal(stored('own')?.dayMood, 'suggestive');
    assert.deepEqual(stored('own')?.moodByHand, ['dayMood', 'intimatePlayful']);
    // Asked once: the next change finds it set by hand.
    const next = followShortMood({ link, castId: 'cast-a', before: after, after: before, now: 12 });
    assert.equal(next?.askCount, 0);
  });

  it('another Cast’s board, or a board with no short, reaches no Shot', () => {
    saveToolSettings('scene', {
      ...DEFAULT_SCENE_TOOL_CACHE,
      scenes: [shot('copy', { dayMood: 'intimate' })] as never,
    });
    const before = { dayMood: 'intimate' };
    const after = { dayMood: 'everyday' };
    assert.equal(followShortMood({ link, castId: 'cast-b', before, after }), null);
    assert.equal(followShortMood({ link: undefined, castId: 'cast-a', before, after }), null);
    assert.equal(stored('copy')?.dayMood, 'intimate');
  });
});

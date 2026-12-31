import assert from 'node:assert/strict';
import { beforeEach, describe, it } from 'node:test';
import type { PhotoPose } from './types';

const store = new Map<string, string>();
const localStorageShim = {
  getItem: (key: string) => store.get(key) ?? null,
  setItem: (key: string, value: string) => {
    store.set(key, String(value));
  },
  removeItem: (key: string) => {
    store.delete(key);
  },
  clear: () => store.clear(),
  get length() {
    return store.size;
  },
  key: (index: number) => [...store.keys()][index] ?? null,
};

Object.defineProperty(globalThis, 'window', {
  value: {
    localStorage: localStorageShim,
    dispatchEvent: () => true,
    addEventListener: () => {},
    removeEventListener: () => {},
  },
  configurable: true,
});
Object.defineProperty(globalThis, 'localStorage', {
  value: localStorageShim,
  configurable: true,
});
Object.defineProperty(globalThis, 'Event', {
  value: class Event {
    type: string;
    constructor(type: string) {
      this.type = type;
    }
  },
  configurable: true,
});

const samplePose: PhotoPose = {
  aspect: 0.75,
  people: [[{ x: 0.5, y: 0.2 }, { x: 0.5, y: 0.5 }]],
  source: 'edited',
};

describe('My poses remove + restore (UI2 X3)', () => {
  beforeEach(async () => {
    store.clear();
    (await import('../storage/browser-storage')).resetBrowserStorageCache();
  });

  it('restores a removed pose at its original index without duplicating', async () => {
    const { loadMyPoses, removeMyPose, restoreMyPose, saveMyPose } = await import('./my-poses');
    const a = saveMyPose(samplePose, 'Standing');
    const b = saveMyPose(samplePose, 'Sitting');
    const c = saveMyPose(samplePose, 'Walking');
    // Newest first: [c, b, a]
    removeMyPose(b.id);
    assert.deepEqual(
      loadMyPoses().map(entry => entry.id),
      [c.id, a.id]
    );
    assert.equal(restoreMyPose(b, 1), 'restored');
    assert.deepEqual(
      loadMyPoses().map(entry => entry.id),
      [c.id, b.id, a.id]
    );
    assert.equal(restoreMyPose(b, 1), 'present');
    assert.equal(loadMyPoses().length, 3);
  });

  it('restores past the old limit of 40, dropping no other pose', async () => {
    const { loadMyPoses, removeMyPose, restoreMyPose, saveMyPose } = await import('./my-poses');
    for (let i = 0; i < 40; i += 1) saveMyPose(samplePose, `Pose ${i}`);
    const removed = loadMyPoses()[5]!;
    removeMyPose(removed.id);
    // The list fills up again during the Undo window.
    saveMyPose(samplePose, 'Saved meanwhile');
    const before = loadMyPoses().map(entry => entry.id);
    assert.equal(before.length, 40);
    assert.equal(restoreMyPose(removed, 5), 'restored');
    assert.deepEqual(
      loadMyPoses().map(entry => entry.id),
      [...before.slice(0, 5), removed.id, ...before.slice(5)]
    );
  });
});

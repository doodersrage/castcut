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
  beforeEach(() => {
    store.clear();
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
    restoreMyPose(b, 1);
    assert.deepEqual(
      loadMyPoses().map(entry => entry.id),
      [c.id, b.id, a.id]
    );
    restoreMyPose(b, 1);
    assert.equal(loadMyPoses().length, 3);
  });
});

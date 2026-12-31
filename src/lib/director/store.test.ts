import assert from 'node:assert/strict';
import { afterEach, beforeEach, describe, it } from 'node:test';
import { resetBrowserStorageCache } from '../storage/browser-storage';
import { moveBeat } from './edit';
import { poseBeat, standingFigure } from './poses';
import {
  loadAllDirections,
  loadDirections,
  removeDirection,
  restoreDirection,
  saveDirection,
} from './store';
import { DEFAULT_DIRECTOR_CAMERA, type Direction } from './types';

function installWindow() {
  const storage = new Map<string, string>();
  const original = (globalThis as { window?: unknown }).window;
  (globalThis as { window?: unknown }).window = {
    localStorage: {
      getItem: (key: string) => storage.get(key) ?? null,
      setItem: (key: string, value: string) => void storage.set(key, value),
      removeItem: (key: string) => void storage.delete(key),
      get length() {
        return storage.size;
      },
      key: (index: number) => [...storage.keys()][index] ?? null,
    },
    dispatchEvent: () => true,
    addEventListener: () => undefined,
    removeEventListener: () => undefined,
    setTimeout: globalThis.setTimeout.bind(globalThis),
    clearTimeout: globalThis.clearTimeout.bind(globalThis),
  };
  return () => {
    (globalThis as { window?: unknown }).window = original;
  };
}

const direction = (): Direction => ({
  version: 1,
  body: 'female',
  beats: [poseBeat('Stand', standingFigure('female'), { first: true }), moveBeat('wave')],
  camera: DEFAULT_DIRECTOR_CAMERA,
});

describe('restoreDirection (Undo for deleting one saved direction)', () => {
  let restore: () => void = () => {};
  beforeEach(() => {
    restore = installWindow();
    resetBrowserStorageCache();
  });
  afterEach(() => restore());

  it('remove two, undo the first: the second stays removed', () => {
    saveDirection('cast1', 'C', direction());
    saveDirection('cast1', 'B', direction());
    saveDirection('cast1', 'A', direction());
    const all = loadAllDirections();
    const a = all.find(entry => entry.name === 'A')!;
    const b = all.find(entry => entry.name === 'B')!;
    const indexA = all.indexOf(a);
    removeDirection('cast1', a.id);
    removeDirection('cast1', b.id);
    const { saved, outcome } = restoreDirection('cast1', a, indexA);
    assert.equal(outcome, 'restored');
    assert.deepEqual(
      saved.map(entry => entry.name),
      ['A', 'C']
    );
  });

  it('keeps a direction saved since, and does not add one twice', () => {
    saveDirection('cast1', 'A', direction());
    const a = loadAllDirections()[0]!;
    removeDirection('cast1', a.id);
    saveDirection('cast1', 'New', direction());
    const first = restoreDirection('cast1', a, 0);
    assert.equal(first.outcome, 'restored');
    assert.deepEqual(first.saved.map(entry => entry.name).sort(), ['A', 'New']);
    assert.equal(restoreDirection('cast1', a, 0).outcome, 'present');
    assert.equal(loadDirections('cast1').length, 2);
  });

  it('restores past the old limit of 20 per Cast member, pushing no other out', () => {
    saveDirection('cast1', 'Gone', direction());
    const gone = loadAllDirections()[0]!;
    removeDirection('cast1', gone.id);
    for (let i = 0; i < 20; i += 1) saveDirection('cast1', `D${i}`, direction());
    const before = loadDirections('cast1').map(entry => entry.id);
    const { saved, outcome } = restoreDirection('cast1', gone, 0);
    assert.equal(outcome, 'restored');
    assert.deepEqual(
      saved.map(entry => entry.id),
      [gone.id, ...before]
    );
  });
});

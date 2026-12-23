import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { sameShape, withEarlyEdit } from './early-edits';

const a = { id: 'a', name: 'Ann', updatedAt: 1 };
const b = { id: 'b', name: 'Ben', updatedAt: 1 };
const c = { id: 'c', name: 'Cy', updatedAt: 1 };

describe('a save made before the saved work had loaded, put onto it (#722)', () => {
  it('nothing stored: the save as it is', () => {
    assert.deepEqual(withEarlyEdit(undefined, [a], undefined), [a]);
  });
  it('nothing changed: what is stored', () => {
    assert.deepEqual(withEarlyEdit([], [], [a, b]), [a, b]);
  });
  it('a new record joins the stored ones, at the end it was added to', () => {
    assert.deepEqual(withEarlyEdit(undefined, [c], [a, b]), [c, a, b]);
    assert.deepEqual(withEarlyEdit([a], [a, c], [a, b]), [a, b, c]);
  });
  it('seen and taken off is taken off; never seen stays', () => {
    assert.deepEqual(withEarlyEdit([a, c], [c], [a, b, c]), [b, c]);
  });
  it('only the changed fields of a record', () => {
    const stored = [{ ...a, look: 'red coat' }, b];
    assert.deepEqual(withEarlyEdit([a], [{ ...a, name: 'Anna' }], stored), [
      { ...a, name: 'Anna', look: 'red coat' },
      b,
    ]);
  });
  it('a record nobody could see: the newer one', () => {
    const newer = { ...a, name: 'Anna', updatedAt: 5 };
    assert.deepEqual(withEarlyEdit(undefined, [newer], [a, b]), [newer, b]);
    assert.deepEqual(withEarlyEdit(undefined, [a], [newer, b]), [newer, b]);
  });
  it('an empty field says nothing when the stored one couldn’t be seen, and clears it when it could', () => {
    const stored = { url: 'http://x', on: true };
    assert.deepEqual(withEarlyEdit(undefined, { url: '', on: false, n: 2 }, stored), {
      ...stored,
      n: 2,
    });
    assert.deepEqual(withEarlyEdit(stored, { url: '', on: false }, stored), { url: '', on: false });
  });
  it('defaults a store fell back on are no change', () => {
    const defaults = { url: 'http://localhost', steps: 20 };
    assert.deepEqual(
      withEarlyEdit(defaults, { ...defaults, steps: 30 }, { url: 'http://x', steps: 25 }),
      { url: 'http://x', steps: 30 }
    );
  });
  it('a stored value of another shape is known as such', () => {
    assert.equal(sameShape({ 0: a }, [a]), false);
    assert.equal(sameShape('broken', [a]), false);
    assert.equal(sameShape([a], { characters: [a] }), false);
    assert.equal(sameShape(undefined, [a]), true);
    assert.equal(sameShape([], [a]), true);
  });
  it('items without an id: by the field that names them, else both sides stay', () => {
    const job = (promptId: string, extra = {}) => ({ promptId, ...extra });
    assert.deepEqual(
      withEarlyEdit([job('1')], [job('1'), job('3')], [job('1', { url: 'x' }), job('2')]),
      [job('1', { url: 'x' }), job('2'), job('3')]
    );
    assert.deepEqual(withEarlyEdit([job('1')], [], [job('1'), job('2')]), [job('2')]);
    // Named by a field that isn't known, or by none, or twice by the same name.
    assert.deepEqual(withEarlyEdit([{ q: 1 }], [{ q: 1 }, { q: 3 }], [{ q: 1 }, { q: 2 }]), [
      { q: 1 },
      { q: 2 },
      { q: 3 },
    ]);
    const twice = [
      { name: 'x', n: 1 },
      { name: 'x', n: 2 },
    ];
    assert.deepEqual(withEarlyEdit([], [{ name: 'y', n: 3 }], twice), [{ name: 'y', n: 3 }, ...twice]);
    assert.deepEqual(withEarlyEdit(undefined, [{ q: 3 }], [{ q: 1 }]), [{ q: 3 }, { q: 1 }]);
  });
  it('plain values', () => {
    assert.deepEqual(withEarlyEdit(['x'], ['y'], ['x', 'z']), ['y', 'z']);
    assert.equal(withEarlyEdit('one', 'two', 'three'), 'two');
  });
});

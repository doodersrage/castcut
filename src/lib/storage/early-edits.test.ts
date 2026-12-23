import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { sameShape, withEarlyEdit, type EditAge } from './early-edits';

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
  it('a default nobody changed is not written beside the edit', () => {
    const defaults = { url: '', secret: '', on: false };
    assert.deepEqual(withEarlyEdit(defaults, { ...defaults, on: true }, { url: 'http://x' }), {
      url: 'http://x',
      on: true,
    });
  });
  describe('what is stored was changed after the edit', () => {
    const at = (time: number): EditAge => ({ at: time, older: [] });
    it('a field both changed stays as stored and is noted; the others go in', () => {
      const age = at(5);
      const base = { name: 'Ann', look: 'old', updatedAt: 1 };
      const edited = { name: 'Anna', look: 'coat', age: 30, updatedAt: 5 };
      const stored = { name: 'Annie', look: 'old', updatedAt: 9 };
      assert.deepEqual(withEarlyEdit(base, edited, stored, age), {
        name: 'Annie',
        look: 'coat',
        age: 30,
        updatedAt: 10,
      });
      assert.deepEqual(age.older, [{ path: ['name'], value: 'Anna' }]);
    });
    it('the edit later: it wins, and nothing is noted', () => {
      const age = at(9);
      assert.deepEqual(withEarlyEdit({ n: 'a' }, { n: 'b' }, { n: 'c', updatedAt: 5 }, age), {
        n: 'b',
        updatedAt: 5,
      });
      assert.deepEqual(age.older, []);
    });
    it('each item of a list by its own time', () => {
      const age = at(5);
      const list = (x: string, y: string, xAt: number, yAt: number) => [
        { id: 'x', name: x, updatedAt: xAt },
        { id: 'y', name: y, updatedAt: yAt },
      ];
      assert.deepEqual(
        withEarlyEdit(list('x', 'y', 1, 1), list('x5', 'y5', 5, 5), list('x9', 'y', 9, 1), age),
        list('x9', 'y5', 9, 5)
      );
      assert.deepEqual(age.older, [{ path: ['x', 'name'], value: 'x5' }]);
    });
    it('taken off here, changed there since: it stays, and is noted', () => {
      const age = at(5);
      const changed = [{ ...a, name: 'new', updatedAt: 9 }, b];
      assert.deepEqual(withEarlyEdit([a, b], [], changed, age), [changed[0]]);
      assert.deepEqual(age.older, [{ path: [a.id], removed: true }]);
    });
    it('changed here, deleted there since: it stays deleted, and is noted', () => {
      const age = at(5);
      const mine = { ...a, name: 'Anna' };
      assert.deepEqual(withEarlyEdit([a, b], [mine, b, c], [b], age), [b, c]);
      assert.deepEqual(age.older, [{ path: [a.id], value: mine }]);
      assert.deepEqual(withEarlyEdit([a, b], [mine, b], [b]), [b]);
    });
    it('a record the edit couldn’t see: the later one, and the other is noted', () => {
      const age = at(5);
      const mine = { id: 'n', name: 'mine', updatedAt: 5 };
      const later = { id: 'n', name: 'later', updatedAt: 9 };
      assert.deepEqual(withEarlyEdit(undefined, [mine], [later], age), [later]);
      assert.deepEqual(age.older, [{ path: ['n'], value: mine }]);
    });
  });
  it('plain values', () => {
    assert.deepEqual(withEarlyEdit(['x'], ['y'], ['x', 'z']), ['y', 'z']);
    assert.equal(withEarlyEdit('one', 'two', 'three'), 'two');
  });
});

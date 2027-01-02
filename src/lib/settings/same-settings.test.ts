import assert from 'node:assert/strict';
import { it } from 'node:test';
import { sameStored } from './same-settings';

it('two settings are the same when they are stored the same', () => {
  assert.equal(sameStored({ a: 1, b: { c: [1, 2] } }, { b: { c: [1, 2] }, a: 1 }), true);
  assert.equal(sameStored({ a: 1, gone: undefined }, { a: 1 }), true);
  assert.equal(sameStored({ a: 1 }, { a: 1, gone: undefined }), true);
});

it('any other difference counts', () => {
  assert.equal(sameStored({ a: 1 }, { a: 1, b: null }), false);
  assert.equal(sameStored({ a: 1, b: 0 }, { a: 1 }), false);
  assert.equal(sameStored({ list: [1, 2] }, { list: [2, 1] }), false);
  assert.equal(sameStored({ list: [1] }, { list: [1, 2] }), false);
  assert.equal(sameStored({ list: [] }, { list: {} }), false);
  assert.equal(sameStored({ a: '' }, { a: undefined }), false);
});

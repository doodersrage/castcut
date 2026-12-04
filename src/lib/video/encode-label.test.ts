import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { filmEncodeLabel } from './encode-label';

describe('film encode label', () => {
  it('a server encode just says so', () => {
    assert.equal(filmEncodeLabel('server'), 'server encode');
  });
  it('a browser encode says what it left out and what to fix', () => {
    const label = filmEncodeLabel('browser');
    for (const part of ['look', 'LUT', 'shot match', 'sound', 'not applied', 'server encode']) {
      assert.ok(label.includes(part), part);
    }
  });
});

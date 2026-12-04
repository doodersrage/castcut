import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { findPrivateNames, maskedName, parsePrivateNames } from './private-names';

describe('private Cast names', () => {
  it('reads a list: lines or commas, case folded, comments and short ones out', () => {
    assert.deepEqual(parsePrivateNames('Ada Lovelace\n# a note\nBea, Bo,\n\nada lovelace'), [
      'ada lovelace',
      'bea',
    ]);
    assert.deepEqual(parsePrivateNames(undefined), []);
  });

  it('finds a name as a whole word, in any case, possessive included', () => {
    const found = findPrivateNames("first line\nthe cut kept Bea's short\nBEA again", ['bea']);
    assert.deepEqual(found, [
      { line: 2, name: 'bea' },
      { line: 3, name: 'bea' },
    ]);
  });

  it('not inside another word', () => {
    assert.deepEqual(findPrivateNames('a beam of light, abeat, Beatrix', ['bea']), []);
  });

  it('a name of two words, across any spacing', () => {
    assert.equal(findPrivateNames('by Ada   Lovelace today', ['ada lovelace']).length, 1);
  });

  it('just after an escape in source, and as a plural', () => {
    assert.equal(findPrivateNames('"INT. BATH\\n\\nBEA\\n(sighs)"', ['bea']).length, 1);
    assert.equal(findPrivateNames('two Beas in the take', ['bea']).length, 1);
    // An escape's letter followed by more letters is still another word.
    assert.deepEqual(findPrivateNames('"\\nbeam"', ['bea']), []);
  });

  it('a log shows the first letter only', () => {
    assert.equal(maskedName('bea'), 'b**');
    assert.doesNotMatch(maskedName('lovelace'), /ovelace/);
  });
});

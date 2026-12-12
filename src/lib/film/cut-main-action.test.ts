import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { cutMainAction } from './cut-main-action';

describe('Cut picks one main action by state', () => {
  it('kept shots to cut: Cut film', () => {
    assert.equal(cutMainAction({ busy: false, shotCount: 1 }), 'cut-film');
    assert.equal(cutMainAction({ busy: false, shotCount: 12 }), 'cut-film');
  });
  it('nothing to cut yet: none (Cut film is greyed)', () => {
    assert.equal(cutMainAction({ busy: false, shotCount: 0 }), null);
  });
  it('checking the shots or cutting: none', () => {
    assert.equal(cutMainAction({ busy: true, shotCount: 4 }), null);
    assert.equal(cutMainAction({ busy: true, shotCount: 0 }), null);
  });
});

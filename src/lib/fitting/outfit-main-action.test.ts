import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { outfitMainAction } from './outfit-main-action';

describe('Outfit picks one main action by state', () => {
  it('no plate: Upload plate', () => {
    assert.equal(outfitMainAction({ hasPlate: false, busy: false, continueDay: false }), 'upload-plate');
    assert.equal(outfitMainAction({ hasPlate: false, busy: false, continueDay: true }), 'upload-plate');
  });
  it('a plate: Try it on', () => {
    assert.equal(outfitMainAction({ hasPlate: true, busy: false, continueDay: false }), 'try-on');
  });
  it('an outfit kept, Short next: Continue to Short', () => {
    assert.equal(outfitMainAction({ hasPlate: true, busy: false, continueDay: true }), 'continue-day');
  });
  it('a try-on queued or rendering: none is solid', () => {
    for (const hasPlate of [true, false]) {
      for (const continueDay of [true, false]) {
        assert.equal(outfitMainAction({ hasPlate, busy: true, continueDay }), null);
      }
    }
  });
});

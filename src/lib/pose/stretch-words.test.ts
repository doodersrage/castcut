import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { CROSS_STRETCH_ARMS, CROSS_STRETCH_ARMS_FIBO, stretchKind } from './stretch-words';

describe('stretchKind', () => {
  it('reads the arms a beat writes', () => {
    assert.equal(stretchKind('stretches before a run, one arm pulled across the chest'), 'across');
    assert.equal(stretchKind('a cross-body stretch by the track'), 'across');
    assert.equal(stretchKind('stretches at the barre, one arm overhead'), 'one-arm');
    assert.equal(stretchKind('stretching with her right arm reaching high overhead'), 'one-arm');
    assert.equal(stretchKind('stretching, right arm raised high overhead'), 'one-arm');
    assert.equal(stretchKind('stretching both arms overhead on a rooftop'), 'both-arms');
    assert.equal(stretchKind('stretching arms overhead mid-yawn'), 'both-arms');
  });

  it('reads its own cross-chest wording as one', () => {
    assert.equal(stretchKind(CROSS_STRETCH_ARMS), 'across');
    assert.equal(stretchKind(CROSS_STRETCH_ARMS_FIBO), 'across');
  });

  it('says nothing when the beat doesn’t, or writes two', () => {
    assert.equal(stretchKind('stretches before a run'), null);
    assert.equal(stretchKind('crosses her arms across her chest'), null);
    assert.equal(stretchKind('one arm overhead, the other arm across her chest'), null);
    assert.equal(stretchKind(null), null);
  });
});

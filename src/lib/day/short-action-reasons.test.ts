import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  animateAllReason,
  quickStillsReason,
  RENDER_OFFLINE_ANIMATE_ALL,
  RENDER_OFFLINE_QUICK_STILLS,
} from './short-action-reasons';

describe('Short batch buttons: the reason they can’t apply (clickable rule line 9)', () => {
  it('Quick stills: offline first, then the page’s own block, then the run here', () => {
    assert.equal(
      quickStillsReason({ renderOffline: true, queueBlockReason: 'Add a plate first.', runHere: true }),
      RENDER_OFFLINE_QUICK_STILLS
    );
    assert.equal(
      quickStillsReason({ renderOffline: false, queueBlockReason: 'Add a plate first.', runHere: true }),
      'Add a plate first.'
    );
    assert.match(quickStillsReason({ renderOffline: false, runHere: true }) ?? '', /rendering here/);
    assert.equal(quickStillsReason({ renderOffline: false, queueBlockReason: '  ', runHere: false }), null);
  });

  it('Animate all: what is missing, in the order a person meets it', () => {
    const base = { stills: 3, clips: 1, firstCut: false, assembling: false, renderOffline: false };
    assert.equal(animateAllReason(base), null);
    assert.match(animateAllReason({ ...base, stills: 0, clips: 0 }) ?? '', /No stills yet/);
    assert.equal(animateAllReason({ ...base, clips: 3 }), 'Every still has its clip.');
    assert.match(animateAllReason({ ...base, assembling: true }) ?? '', /being cut/);
    assert.equal(animateAllReason({ ...base, renderOffline: true }), RENDER_OFFLINE_ANIMATE_ALL);
  });

  it('matches the old gate: a reason exactly when Animate all used to be hidden or disabled', () => {
    for (const stills of [0, 1, 3])
      for (const clips of [0, 1, 3])
        for (const firstCut of [false, true])
          for (const assembling of [false, true])
            for (const renderOffline of [false, true]) {
              const canAnimateAll = stills > 0 && clips < stills && !firstCut && !assembling;
              const enabled = canAnimateAll && !renderOffline;
              const reason = animateAllReason({ stills, clips, firstCut, assembling, renderOffline });
              assert.equal(reason === null, enabled, JSON.stringify({ stills, clips, firstCut, assembling, renderOffline }));
            }
  });
});

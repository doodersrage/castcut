/**
 * Before-encode notices for films recorded in the browser (#773).
 */
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

describe('film left-out before notices (#773)', () => {
  it('says what a browser-recorded film leaves out (#773)', async () => {
    const mod = (await import('./cut-overlay')) as {
      browserRecordedFilmLeftOutNote?: (input: {
        hasOverlays: boolean;
        hasLogo: boolean;
      }) => string | null;
    };
    assert.equal(typeof mod.browserRecordedFilmLeftOutNote, 'function');
    assert.equal(
      mod.browserRecordedFilmLeftOutNote!({ hasOverlays: false, hasLogo: false }),
      null
    );
    assert.match(
      mod.browserRecordedFilmLeftOutNote!({ hasOverlays: true, hasLogo: false }) ?? '',
      /overlay pictures/
    );
    assert.match(
      mod.browserRecordedFilmLeftOutNote!({ hasOverlays: false, hasLogo: true }) ?? '',
      /logo/
    );
    assert.match(
      mod.browserRecordedFilmLeftOutNote!({ hasOverlays: true, hasLogo: true }) ?? '',
      /overlay pictures.*logo/
    );
  });
});

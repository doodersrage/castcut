/**
 * Before-encode notices for films made without logo or overlays (#772, #773).
 */
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

describe('film left-out before notices (#772, #773)', () => {
  it('says a film over LONG_FORM_MIN_SHOTS (41+) is made without its logo (39/40 pass)', async () => {
    const mod = (await import('./cut-overlay')) as {
      longFilmLogoWarning?: (shotCount: number, hasLogo: boolean) => string | null;
    };
    assert.equal(typeof mod.longFilmLogoWarning, 'function');
    assert.equal(mod.longFilmLogoWarning!(39, true), null);
    assert.equal(mod.longFilmLogoWarning!(40, true), null);
    assert.equal(mod.longFilmLogoWarning!(41, false), null);
    assert.match(mod.longFilmLogoWarning!(41, true) ?? '', /40 shots.*without its logo/);
  });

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

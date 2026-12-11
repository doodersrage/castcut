import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { galleryExperimentToolsHidden, loadShowGalleryExperimentTools } from './experiment-tools';

/**
 * Gallery item 7: the rule and the stored switch only. Which tools each component hides is
 * covered by e2e/gallery-experiment-tools.spec.ts.
 */
describe('experiment tools at Film level (galleryExperimentToolsHidden)', () => {
  it('Studio (not lean): never hidden, switch on or off', () => {
    assert.equal(galleryExperimentToolsHidden(false, false), false);
    assert.equal(galleryExperimentToolsHidden(false, true), false);
  });

  it('Film level, switch off (the default): hidden', () => {
    assert.equal(galleryExperimentToolsHidden(true, false), true);
  });

  it('Film level, switch on: shown again', () => {
    assert.equal(galleryExperimentToolsHidden(true, true), false);
  });

  it('the switch reads off where there is no browser storage', () => {
    assert.equal(loadShowGalleryExperimentTools(), false);
  });
});

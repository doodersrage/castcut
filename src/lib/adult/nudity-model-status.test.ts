/** Heal & ready's row for the picture check's model (nudity-model-status.ts). */
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { nudityModelRow, nudityModelSummary } from './nudity-model-status';

describe('Heal & ready: the picture check model row', () => {
  it('bundled and downloaded are ok, with the takes waiting', () => {
    assert.equal(nudityModelRow({ state: 'bundled', pending: 0 }).tone, 'ok');
    const row = nudityModelRow({ state: 'downloaded', pending: 1 });
    assert.equal(row.tone, 'ok');
    assert.equal(row.action, undefined);
    assert.match(row.detail, /model integrity check passed · 1 take waiting/);
  });

  it("missing offers the fetch; a mismatch says the model doesn't match and offers the re-fetch", () => {
    const missing = nudityModelRow({ state: 'missing', downloadMb: 87 });
    assert.equal(missing.tone, 'error');
    assert.match(missing.detail, /not downloaded \(~87 MB\)/);
    assert.deepEqual(missing.action, { label: 'Fetch the model', replaceMismatched: false });
    const mismatch = nudityModelRow({ state: 'mismatch', files: ['config.json'], pending: 4 });
    assert.equal(mismatch.tone, 'error');
    assert.match(mismatch.detail, /model doesn't match: config\.json.*4 takes waiting/);
    assert.deepEqual(mismatch.action, { label: 'Re-fetch the model', replaceMismatched: true });
    assert.match(nudityModelSummary({ state: 'mismatch' }), /doesn't match/);
  });

  it('off is grey; an unreadable status is an error, never ok', () => {
    assert.equal(nudityModelRow({ state: 'off' }).tone, 'off');
    assert.equal(nudityModelRow(null).tone, 'error');
    assert.equal(nudityModelRow({ state: 'fetching' }).action, undefined);
    assert.match(nudityModelRow({ state: 'downloaded', pending: null }).detail, /passed$/);
  });
});

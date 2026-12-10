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

  it('a copy that ships with the app, failing the check or missing a file: reinstall, never a button', () => {
    const mismatch = nudityModelRow({ state: 'mismatch', source: 'bundled', files: ['config.json'], pending: 1 });
    assert.equal(mismatch.tone, 'error');
    assert.match(mismatch.detail, /^ships with the app: config\.json failed the model integrity check — every take is held for the adult check — reinstall the app · 1 take waiting/);
    assert.equal(mismatch.action, undefined, 'a re-fetch writes the data folder, which is not read');
    const missing = nudityModelRow({ state: 'missing', source: 'bundled', files: ['onnx/model_quantized.onnx'] });
    assert.equal(missing.tone, 'error');
    assert.match(missing.detail, /^ships with the app: onnx\/model_quantized\.onnx missing — .* reinstall the app$/);
    assert.equal(missing.action, undefined);
    assert.match(nudityModelSummary({ state: 'mismatch', source: 'bundled' }), /reinstall the app/);
    assert.match(nudityModelSummary({ state: 'missing', source: 'bundled' }), /reinstall the app/);
    // The data folder's copy keeps its buttons.
    assert.deepEqual(nudityModelRow({ state: 'mismatch', source: 'data' }).action, { label: 'Re-fetch the model', replaceMismatched: true });
    assert.deepEqual(nudityModelRow({ state: 'missing', source: 'data' }).action, { label: 'Fetch the model', replaceMismatched: false });
  });

  it('off is grey; an unreadable status is an error, never ok', () => {
    assert.equal(nudityModelRow({ state: 'off' }).tone, 'off');
    assert.equal(nudityModelRow(null).tone, 'error');
    assert.equal(nudityModelRow({ state: 'fetching' }).action, undefined);
    assert.match(nudityModelRow({ state: 'downloaded', pending: null }).detail, /passed$/);
  });
});

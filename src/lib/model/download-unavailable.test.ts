import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  modelDownloadUnavailableReason,
  skipIfModelDownloadUnavailable,
} from './download-unavailable';

const URL_Q8 = '"https://huggingface.co/Xenova/modnet/resolve/abc/onnx/model_quantized.onnx"';

function withCode(message: string, code: string): Error {
  return Object.assign(new Error(message), { code });
}

function fetchFailed(cause: unknown): TypeError {
  return new TypeError('fetch failed', { cause });
}

describe('modelDownloadUnavailableReason', () => {
  it("is a network failure: the Hub's 429 and 5xx, as transformers.js words them", () => {
    for (const message of [
      `Error (429) occurred while trying to load file: ${URL_Q8}.`,
      `Error (520) occurred while trying to load file: ${URL_Q8}.`,
      `Internal server error error occurred while trying to load file: ${URL_Q8}.`,
      `Bad gateway error occurred while trying to load file: ${URL_Q8}.`,
      `Service unavailable error occurred while trying to load file: ${URL_Q8}.`,
      `Gateway timeout error occurred while trying to load file: ${URL_Q8}.`,
      `Request timeout error occurred while trying to load file: ${URL_Q8}.`,
      'model download failed (HTTP 503)',
    ]) {
      assert.ok(modelDownloadUnavailableReason(new Error(message)), message);
    }
  });

  it('is a network failure: resets, refusals, DNS and timeouts, however deep the cause', () => {
    for (const code of ['ECONNRESET', 'ECONNREFUSED', 'ENOTFOUND', 'EAI_AGAIN', 'ETIMEDOUT']) {
      const reason = modelDownloadUnavailableReason(fetchFailed(withCode(`connect ${code}`, code)));
      assert.match(reason ?? '', new RegExp(`fetch failed \\(${code}`));
    }
    assert.ok(
      modelDownloadUnavailableReason(
        fetchFailed(new AggregateError([withCode('connect ECONNREFUSED ::1:1', 'ECONNREFUSED')]))
      )
    );
    assert.ok(
      modelDownloadUnavailableReason(fetchFailed(withCode('timeout', 'UND_ERR_CONNECT_TIMEOUT')))
    );
    assert.ok(modelDownloadUnavailableReason(fetchFailed(undefined)));
    const timeout = new Error('The operation was aborted due to timeout');
    timeout.name = 'TimeoutError';
    assert.ok(modelDownloadUnavailableReason(timeout));
  });

  it('is not a network failure: a missing file, a refused token, a bad model, a code bug', () => {
    for (const error of [
      new Error(`Could not locate file: ${URL_Q8}.`),
      new Error(`Error (404) occurred while trying to load file: ${URL_Q8}.`),
      new Error(`Unauthorized access to file: ${URL_Q8}.`),
      new Error('model download failed (HTTP 404)'),
      new Error('the downloaded model is not the one measured'),
      new Error('Could not cut the subject out of that photo.'),
      new TypeError("Cannot read properties of undefined (reading 'data')"),
      'fetch failed',
      null,
      undefined,
    ]) {
      assert.equal(modelDownloadUnavailableReason(error), null, String(error));
    }
  });

  it('keeps the reason to one short line', () => {
    const reason = modelDownloadUnavailableReason(
      new Error(`Error (429) occurred while trying to load file:\n${'x'.repeat(400)}`)
    );
    assert.ok(reason && reason.length <= 200 && !reason.includes('\n'));
  });
});

describe('skipIfModelDownloadUnavailable', () => {
  it('skips with the reason on a network failure, and says so', () => {
    const skipped: Array<string | undefined> = [];
    const t = { skip: (message?: string) => void skipped.push(message) };
    const error = new Error(`Error (429) occurred while trying to load file: ${URL_Q8}.`);
    assert.equal(skipIfModelDownloadUnavailable(t, error), true);
    assert.deepEqual(skipped, [`model download unavailable: ${error.message}`]);
  });

  it('leaves any other error to the test', () => {
    const skipped: Array<string | undefined> = [];
    const t = { skip: (message?: string) => void skipped.push(message) };
    assert.equal(skipIfModelDownloadUnavailable(t, new Error('Could not locate file')), false);
    assert.equal(skipIfModelDownloadUnavailable(t, null), false);
    assert.deepEqual(skipped, []);
  });
});

/**
 * #505: a failed speech-span request keeps nothing. Only a clip the server read is kept — its
 * span, or "none" when it read the clip and found no speech. It used to keep "none" for every
 * clip asked about whenever the request failed, which stopped Tight lines for good on them.
 */
import assert from 'node:assert/strict';
import { afterEach, describe, it } from 'node:test';
import { requestSpeechSpans, speechSpansToKeep } from './speech-span-client';

const realFetch = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = realFetch;
});
const answer = (status: number, body: string) =>
  (async () => new Response(body, { status, headers: { 'Content-Type': 'application/json' } })) as typeof fetch;
const ask = [{ key: 'a', url: '/a.mp4' }];

describe('requestSpeechSpans', () => {
  it('a failed request is no answer at all (null), never "no speech"', async () => {
    globalThis.fetch = answer(500, '{"error":"busy"}');
    assert.equal(await requestSpeechSpans(ask), null);
    globalThis.fetch = answer(499, '');
    assert.equal(await requestSpeechSpans(ask), null);
    globalThis.fetch = (async () => {
      throw new TypeError('fetch failed');
    }) as typeof fetch;
    assert.equal(await requestSpeechSpans(ask), null);
    globalThis.fetch = answer(200, 'not json');
    assert.equal(await requestSpeechSpans(ask), null);
    globalThis.fetch = answer(200, '{}');
    assert.equal(await requestSpeechSpans(ask), null);
  });

  it('an answer is passed on as the server gave it', async () => {
    globalThis.fetch = answer(200, '{"spans":{"a":{"startSec":0.4,"endSec":1.6},"b":null}}');
    assert.deepEqual(await requestSpeechSpans(ask), { a: { startSec: 0.4, endSec: 1.6 }, b: null });
  });
});

describe('speechSpansToKeep', () => {
  it('a failed request keeps nothing for any clip', () => {
    assert.deepEqual(speechSpansToKeep(['a', 'b', 'c'], null), {});
  });

  it('only what was answered: a span, "none" for no speech, nothing for a clip left out', () => {
    assert.deepEqual(
      speechSpansToKeep(['a', 'b', 'c'], { a: { startSec: 0.4, endSec: 1.6 }, b: null }),
      { a: JSON.stringify({ startSec: 0.4, endSec: 1.6 }), b: 'none' }
    );
  });

  it('a malformed span keeps nothing (asked again), never "none"', () => {
    assert.deepEqual(
      speechSpansToKeep(['a', 'b'], {
        a: { startSec: Number.NaN, endSec: 1 },
        b: 'x' as unknown as null,
      }),
      {}
    );
  });
});

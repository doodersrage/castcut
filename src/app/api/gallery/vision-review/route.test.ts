import assert from 'node:assert/strict';
import { before, describe, it, mock } from 'node:test';

class FakeVisionModelUnavailableError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'VisionModelUnavailableError';
  }
}

let nextError: unknown = null;

mock.module('server-only', { defaultExport: {}, namedExports: {} });
mock.module('@/lib/gallery/vision-review', {
  namedExports: {
    VisionModelUnavailableError: FakeVisionModelUnavailableError,
    reviewGalleryImage: async () => {
      if (nextError) throw nextError;
      return { suggestedRating: 4, tags: ['portrait'], critique: 'sharp' };
    },
  },
});

let POST: (request: Request) => Promise<Response>;

function post(body: Record<string, unknown>) {
  return POST(
    new Request('http://localhost/api/gallery/vision-review', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        imageDataUrl: 'data:image/png;base64,iVBORw0KGgo=',
        prompt: 'portrait',
        ...body,
      }),
    })
  );
}

describe('POST /api/gallery/vision-review (#499)', () => {
  before(async () => {
    ({ POST } = await import('./route'));
  });

  it('returns 200 { unavailable } when optional and the LLM refuses (403)', async () => {
    nextError = new Error('LLM request failed (403): refused');
    const res = await post({ optional: true });
    assert.equal(res.status, 200);
    const data = (await res.json()) as { unavailable?: string };
    assert.equal(data.unavailable, 'the LLM refused the request');
  });

  it('returns 200 { unavailable } when optional and the LLM is unreachable', async () => {
    nextError = new TypeError('fetch failed');
    const res = await post({ optional: true });
    assert.equal(res.status, 200);
    const data = (await res.json()) as { unavailable?: string };
    assert.equal(data.unavailable, 'the LLM could not be reached');
  });

  it('returns 200 { unavailable } when optional and no model is loaded', async () => {
    nextError = new Error('LLM request failed (400): Failed to load model "x"');
    const res = await post({ optional: true });
    assert.equal(res.status, 200);
    const data = (await res.json()) as { unavailable?: string };
    assert.equal(data.unavailable, 'the LLM could not load (the GPU was full)');
  });

  it('keeps the error status when optional is not set', async () => {
    nextError = new Error('LLM request failed (403): refused');
    const refused = await post({});
    assert.equal(refused.status, 500);

    nextError = new TypeError('fetch failed');
    const unreachable = await post({});
    assert.equal(unreachable.status, 503);
  });
});

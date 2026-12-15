/**
 * A Cast file leaves out what the server's list holds, not only what this page's Gallery marks:
 * the server knows holds the page doesn't (a file no one could be traced to, waiting for its
 * picture check). No answer: left out (fail closed).
 */

import assert from 'node:assert/strict';
import { afterEach, describe, it } from 'node:test';
import { serverHolds } from './transfer-client';

const realFetch = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = realFetch;
});

function answer(make: (url: string) => Response | Promise<Response>) {
  const asked: string[] = [];
  globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    asked.push(`${init?.method ?? 'GET'} ${String(input)} ${String(init?.body ?? '')}`);
    return make(String(input));
  }) as typeof fetch;
  return asked;
}

const URL_ASKED = '/api/diffusers/view?filename=old.mp4&subfolder=&type=output';

describe('a Cast file asks the server', () => {
  it('held there: left out', async () => {
    const asked = answer(() => Response.json({ held: [{ url: URL_ASKED, why: 'waiting' }] }));
    assert.equal(await serverHolds(URL_ASKED), true);
    assert.equal(asked.length, 1);
    assert.match(asked[0]!, /^POST \/api\/adult-check\/held /);
  });

  it('not held: goes', async () => {
    answer(() => Response.json({ held: [] }));
    assert.equal(await serverHolds(URL_ASKED), false);
  });

  it('no answer, or a refusal: left out', async () => {
    answer(() => new Response('busy', { status: 503 }));
    assert.equal(await serverHolds(URL_ASKED), true);
    answer(() => {
      throw new Error('offline');
    });
    assert.equal(await serverHolds(URL_ASKED), true);
  });

  it('bytes the page holds itself (data:, blob:) are not asked about', async () => {
    const asked = answer(() => Response.json({ held: [] }));
    assert.equal(await serverHolds('data:image/png;base64,AAAA'), false);
    assert.deepEqual(asked, []);
  });
});

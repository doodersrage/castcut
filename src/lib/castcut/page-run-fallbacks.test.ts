/**
 * #606: page-rendered runs report Castcut node fallbacks that happened while the run was going,
 * or say plainly when the fallback counts could not be read.
 */
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { describePageRunFallbacks, readCastcutFallbackSnapshot } from './page-run-fallbacks';

describe('page-run Castcut fallback reporting (#606)', () => {
  it('returns null when nothing fell back during the run', () => {
    assert.equal(describePageRunFallbacks({ pose: 1 }, { pose: 1 }), null);
  });

  it('names each kind that fell back during the run, sorted by count', () => {
    assert.equal(
      describePageRunFallbacks(
        { 'face-distance': 1, pose: 0 },
        { 'face-distance': 3, pose: 1 }
      ),
      'While this run was going, Castcut nodes fell back to the queue 3 times (face match 2, pose 1) — Settings → Castcut nodes shows why.'
    );
  });

  it('uses singular "1 time" for a single fallback', () => {
    assert.equal(
      describePageRunFallbacks({}, { pose: 1 }),
      'While this run was going, Castcut nodes fell back to the queue 1 time (pose 1) — Settings → Castcut nodes shows why.'
    );
  });

  it('says plainly when start or end fallback counts could not be read', () => {
    const expected = 'Castcut node fallback counts could not be read for this run.';
    assert.equal(describePageRunFallbacks(null, { pose: 1 }), expected);
    assert.equal(describePageRunFallbacks({ pose: 0 }, null), expected);
    assert.equal(describePageRunFallbacks(null, null), expected);
  });

  it('readCastcutFallbackSnapshot requests ?counts=1, returns counts on OK, and null on error/failure', async () => {
    let seenUrl = '';
    const counts = await readCastcutFallbackSnapshot((async (url: string | URL | Request) => {
      seenUrl = String(url);
      return Response.json({ appFallbacks: { pose: 2, 'face-distance': 1 } });
    }) as typeof fetch);
    assert.equal(seenUrl, '/api/comfyui/castcut-nodes?counts=1');
    assert.deepEqual(counts, { pose: 2, 'face-distance': 1 });

    const notOk = await readCastcutFallbackSnapshot((async () =>
      new Response('err', { status: 500 })) as typeof fetch);
    assert.equal(notOk, null);

    const threw = await readCastcutFallbackSnapshot((async () => {
      throw new Error('offline');
    }) as typeof fetch);
    assert.equal(threw, null);
  });

  it('readCastcutFallbackSnapshot returns null after timeoutMs when the request hangs', async () => {
    const start = Date.now();
    const counts = await readCastcutFallbackSnapshot(
      (() => new Promise<Response>(() => {})) as typeof fetch,
      40
    );
    const elapsed = Date.now() - start;
    assert.equal(counts, null);
    assert.ok(elapsed < 500, `expected quick timeout, got ${elapsed}ms`);
  });
});

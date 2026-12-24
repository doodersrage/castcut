/**
 * A save sent with `keepalive` may be 64 KiB, which browsers count in bytes. It was measured in
 * characters, so a text with many accented or non-Latin letters was refused every time it was saved.
 */
import assert from 'node:assert/strict';
import { beforeEach, describe, it } from 'node:test';
import { resetServerStorageFingerprints, syncNamespaceToServer } from './sync';
import { describeSyncStatus, getSyncStatus, resetSyncStatus } from './sync-status';

const bytes = (body: unknown) => Buffer.byteLength(String(body));

/** Fetch as a browser does it: a keepalive body over 64 KiB is a TypeError, and nothing is sent. */
async function withBrowserFetch(run: (sent: RequestInit[]) => Promise<void>): Promise<void> {
  const original = globalThis.fetch;
  const sent: RequestInit[] = [];
  globalThis.fetch = (async (_url: string, init: RequestInit) => {
    if (init.keepalive && bytes(init.body) > 65_536) throw new TypeError('Failed to fetch');
    sent.push(init);
    return new Response('{}');
  }) as typeof fetch;
  try {
    await run(sent);
  } finally {
    globalThis.fetch = original;
  }
}

const cast = (letter: string, count: number) => ({
  characters: [{ id: 'c', name: 'Wren', bio: { personality: letter.repeat(count) } }],
});

describe('the size of a save sent with keepalive', () => {
  beforeEach(() => {
    resetServerStorageFingerprints();
    resetSyncStatus();
  });

  for (const [what, letter, count] of [
    ['Japanese, 3 bytes a letter', '雨', 25_000],
    ['Cyrillic, 2 bytes a letter', 'ж', 40_000],
    ['emoji, 4 bytes for 2 characters', '🌧', 20_000],
  ] as const) {
    it(`an ordinary save reaches the server: ${what}`, async () => {
      await withBrowserFetch(async sent => {
        const data = cast(letter, count);
        assert.ok(JSON.stringify(data).length < 60_000, 'under the limit in characters');
        assert.equal(await syncNamespaceToServer('studio-extras', data), true);
        assert.equal(sent.length, 1);
        assert.equal(sent[0]!.keepalive, false, 'as a normal request');
        assert.deepEqual(JSON.parse(String(sent[0]!.body)).data, data);
        assert.doesNotMatch(describeSyncStatus(getSyncStatus())?.text ?? '', /Couldn't reach/);
      });
    });
  }

  it('a small save still outlives the page, whatever its letters', async () => {
    await withBrowserFetch(async sent => {
      assert.equal(await syncNamespaceToServer('studio-extras', cast('雨', 15_000)), true);
      assert.equal(await syncNamespaceToServer('studio-extras', cast('a', 55_000)), true);
      assert.deepEqual(
        sent.map(init => init.keepalive),
        [true, true]
      );
    });
  });

  it('a big one in plain letters goes as a normal request, as before', async () => {
    await withBrowserFetch(async sent => {
      assert.equal(await syncNamespaceToServer('studio-extras', cast('a', 70_000)), true);
      assert.equal(sent[0]!.keepalive, false);
    });
  });
});

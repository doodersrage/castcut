import assert from 'node:assert/strict';
import { after, afterEach, beforeEach, describe, it, mock } from 'node:test';
import { installSyncTestBrowser } from './sync-test-browser';

/**
 * #636: automatic saving asks /api/health first. When that was refused (too many requests, a
 * restart) or couldn't be reached, it stopped without a word, and the changes stayed in the
 * browser until the next save. It is tried again after the same minute as a failed send.
 *
 * The real modules in a stand-in browser and server; only the clock is a stand-in.
 */

const server = installSyncTestBrowser();
/** How /api/health answers. */
let health: () => Response = () => healthy();
let asked = 0;
const healthy = () => Response.json({ storage: { enabled: true } });
const refused = () => Response.json({ error: 'Too many requests.' }, { status: 429 });
/** While set, a history send waits for it: an older push that is slow to finish. */
let historyHeld: Promise<void> | null = null;
let refuseSends = false;
const baseFetch = globalThis.fetch;
globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
  if (String(input).startsWith('/api/health')) {
    asked += 1;
    return health();
  }
  const { namespace } = init?.body ? JSON.parse(String(init.body)) : {};
  if (refuseSends && namespace) return refused();
  if (historyHeld && namespace === 'prompt-history') await historyHeld;
  return baseFetch(input, init);
}) as typeof fetch;

after(() => server.restore());

/** Let what a timer started finish (on the real clock's turns, not the stand-in's). */
async function settle(): Promise<void> {
  for (let i = 0; i < 40; i += 1) await new Promise(resolve => setImmediate(resolve));
}
/** Let the page's clock run, a second at a time. */
async function pass(seconds: number): Promise<void> {
  for (let i = 0; i < seconds; i += 1) {
    mock.timers.tick(1000);
    await settle();
  }
}

describe('automatic saving when the health check is refused (#636)', async () => {
  const sync = await import('./auto-storage-sync');
  const { loadSettingsCache, saveSettingsCache } = await import('../settings/cache');
  const { markSettingsNotSyncedWithServer, markSettingsSyncedWithServer } =
    await import('../settings/push-flush');
  const { getSyncStatus } = await import('./sync-status');
  const { savePromptHistoryStore } = await import('../prompt/history');

  const setPlace = (place: string) => {
    const now = loadSettingsCache();
    saveSettingsCache({ ...now, shared: { ...now.shared, lockedLocation: place } });
  };
  const sentPlaces = () =>
    server.posts
      .filter(post => post.namespace === 'settings-cache')
      .map(post => (post.data as { shared: { lockedLocation?: string } }).shared.lockedLocation);

  beforeEach(async () => {
    mock.timers.enable({ apis: ['setTimeout', 'Date'], now: Date.now() });
    health = healthy;
    historyHeld = null;
    refuseSends = false;
    markSettingsSyncedWithServer();
    // Everything this page has is on the server to start with.
    await sync.autoPushStorageDebounced();
    await settle();
    sync.cancelScheduledAutoPush();
    server.posts.length = 0;
    asked = 0;
  });
  afterEach(() => {
    sync.cancelScheduledAutoPush();
    mock.timers.reset();
  });

  for (const [what, answer] of [
    ['refused', refused],
    [
      'unreachable',
      () => {
        throw new TypeError('Failed to fetch');
      },
    ],
  ] as const) {
    it(`${what} once, then healthy: the change arrives without another save`, async () => {
      health = answer;
      setPlace(`the pier, ${what}`);
      await pass(10);
      assert.equal(asked, 1, 'asked once');
      assert.deepEqual(sentPlaces(), []);
      const saidWaiting = getSyncStatus().pending;

      health = healthy;
      await pass(70);
      assert.deepEqual(sentPlaces(), [`the pier, ${what}`]);
      assert.equal(saidWaiting, true, 'said to be waiting meanwhile');
      assert.equal(getSyncStatus().pending, false);

      const before = asked;
      await pass(180);
      assert.equal(asked, before, 'and nothing more is asked once it has arrived');
    });
  }

  it('refused for ten minutes: asked about once a minute, no faster', async () => {
    health = refused;
    setPlace('the quarry');
    await pass(600);
    assert.ok(asked >= 9 && asked <= 11, `asked ${asked} times`);
    assert.deepEqual(sentPlaces(), []);
  });

  it('the send that comes later has what the page holds then, and leaves alone what it never changed', async () => {
    health = refused;
    setPlace('first');
    await pass(10);
    // Another device saves its history meanwhile; this page has changed none.
    const theirs = [{ id: 'from-another-device' }];
    server.store.set('prompt-history', theirs);
    setPlace('second');
    health = healthy;
    await pass(70);
    assert.deepEqual(sentPlaces(), ['second']);
    assert.deepEqual(server.store.get('prompt-history'), theirs);
  });

  it('a page that hasn’t loaded the server’s copy still sends nothing', async () => {
    markSettingsNotSyncedWithServer();
    health = refused;
    setPlace('not loaded yet');
    await pass(10);
    health = healthy;
    await pass(130);
    assert.deepEqual(server.posts, []);
  });

  it('a server that keeps no storage is not asked again', async () => {
    health = () => Response.json({ storage: { enabled: false } });
    setPlace('kept here');
    await pass(180);
    assert.equal(asked, 1);
  });

  for (const what of ['health check', 'sends'] as const) {
    it(`an older push finishing keeps a newer one’s retry (${what} refused)`, async () => {
      let finishOlder = () => {};
      historyHeld = new Promise(resolve => (finishOlder = resolve));
      savePromptHistoryStore([
        { id: `slow-${what}`, prompt: 'x', createdAt: 1 },
      ] as unknown as Parameters<typeof savePromptHistoryStore>[0]);
      setPlace(`older, ${what}`);
      await pass(7);
      assert.deepEqual(sentPlaces(), [`older, ${what}`]);

      if (what === 'sends') refuseSends = true;
      else health = refused;
      setPlace(`newer, ${what}`);
      await pass(7);
      health = healthy;
      refuseSends = false;
      finishOlder();
      await settle();
      assert.equal(getSyncStatus().pending, true, 'the newer change is still waiting');

      await pass(70);
      assert.deepEqual(sentPlaces(), [`older, ${what}`, `newer, ${what}`]);
      assert.equal(getSyncStatus().pending, false);
    });
  }

  it('“Sync storage now” while a retry waits: sent once, and no longer said to be waiting', async () => {
    health = refused;
    setPlace('synced by hand');
    await pass(7);
    assert.equal(getSyncStatus().pending, true);
    health = healthy;
    await sync.autoPushStorageDebounced();
    await settle();
    assert.equal(getSyncStatus().pending, false);
    await pass(180);
    assert.deepEqual(sentPlaces(), ['synced by hand']);
  });

  it('the same with a server that keeps no storage: no longer waiting, and not asked again', async () => {
    health = refused;
    setPlace('kept in this browser');
    await pass(7);
    health = () => Response.json({ storage: { enabled: false } });
    await sync.autoPushStorageDebounced();
    await settle();
    assert.equal(getSyncStatus().pending, false);
    const before = asked;
    await pass(180);
    assert.equal(asked, before);
  });
});

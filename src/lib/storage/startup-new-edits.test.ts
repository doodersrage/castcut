import assert from 'node:assert/strict';
import { after, describe, it } from 'node:test';
import { installSyncTestBrowser, settleSync } from './sync-test-browser';

/**
 * A browser that has been used before starts, and waits for the server's copy of the Cast and
 * libraries. What is changed on the page meanwhile stays, whenever the server's settings were saved
 * and whether that answer comes late or not at all. The real modules in a stand-in browser.
 */

const server = installSyncTestBrowser();
/** The next pull of studio-extras waits for `answer`; `asked` says that it has begun. */
let hold: { asked: () => void; answer: Promise<void> } | null = null;
const reply = globalThis.fetch;
globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
  if (hold && init?.method === 'PUT' && String(input).includes('namespace=studio-extras')) {
    const { asked, answer } = hold;
    hold = null;
    asked();
    await answer;
  }
  return reply(input, init);
}) as typeof fetch;
after(async () => {
  (await import('./auto-storage-sync')).resetStartupPullRetryForTests();
  server.restore();
});

const MINUTE = 60_000;
const words = (who: string) =>
  ['morning', 'evening'].map(id => ({
    id,
    label: id,
    location: 'kitchen',
    sceneHints: `${who} makes tea, ${id}`,
  }));

async function modules() {
  // What a Cast change does to the stored Short, as the app has it.
  await import('../play/features');
  return {
    browser: await import('./browser-storage'),
    cache: await import('../settings/cache'),
    cast: await import('../character/os'),
    history: await import('../prompt/history'),
    play: await import('../play/settings'),
    starter: await import('../play/starter'),
    sync: await import('./auto-storage-sync'),
    pulls: await import('./sync'),
  };
}
type Modules = Awaited<ReturnType<typeof modules>>;

const board = ({ cache, play }: Modules) =>
  cache.loadToolSettings('day', play.DEFAULT_DAY_TOOL_CACHE);
const beats = (app: Modules) => (board(app).slots ?? []).map(slot => slot.sceneHints);
const shared = ({ cache }: Modules) => cache.loadSettingsCache().shared;
const change = (app: Modules, patch: object) =>
  app.cache.saveSharedSettings({ ...shared(app), ...patch });

/** What is changed during the wait, and what must be there after it. */
const CHANGES: Array<[string, (app: Modules) => () => void]> = [
  [
    'a moment’s words',
    app => {
      app.cache.saveToolSettings('day', { slots: words('new') } as never);
      return () => {
        assert.deepEqual(beats(app), ['new makes tea, morning', 'new makes tea, evening']);
        assert.equal(shared(app).activeCharacterId, 'mia');
      };
    },
  ],
  [
    'a starter short for another Cast',
    app => {
      app.starter.startStarterPlayFilm({ existingCharacterId: 'nora' });
      const made = beats(app);
      return () => {
        assert.deepEqual(beats(app), made);
        assert.equal(shared(app).activeCharacterId, 'nora');
      };
    },
  ],
  [
    'another Cast opened',
    app => {
      change(app, { activeCharacterId: 'nora' });
      return () => {
        assert.equal(shared(app).activeCharacterId, 'nora');
        assert.deepEqual(Object.keys(board(app).parkedDays ?? {}), ['mia']);
      };
    },
  ],
  [
    'a face picture picked',
    app => {
      change(app, { ipAdapterImageFilename: 'picked.png' });
      return () => assert.equal(shared(app).ipAdapterImageFilename, 'picked.png');
    },
  ],
  [
    'a LoRA picked',
    app => {
      change(app, { sessionActiveLoraIdsByModel: { flux: ['picked'] } });
      return () => assert.deepEqual(shared(app).sessionActiveLoraIdsByModel?.flux, ['picked']);
    },
  ],
];

/** A used browser with mia's Short open, and the server's settings 10 minutes older or 5 newer. */
async function start(serverIs: 'older' | 'newer') {
  const app = await modules();
  window.localStorage.clear();
  app.browser.resetBrowserStorageCache();
  app.pulls.resetServerStorageFingerprints();
  app.sync.resetStartupPullRetryForTests([60 * MINUTE]);
  server.cutOff.clear();
  app.cast.saveCharacters(
    ['mia', 'nora'].map(id => ({
      ...app.cast.createBlankCharacter(id),
      id,
      name: id,
      descriptor: 'a woman in her thirties',
    })) as never
  );
  app.history.savePromptHistoryStore([
    { id: 'p', tool: 'flux', prompt: 'x', model: 'flux', timestamp: 1 },
  ] as never);
  const now = Date.now;
  Date.now = () => now() - 10 * MINUTE;
  try {
    change(app, { activeCharacterId: 'mia' });
    app.cache.saveToolSettings('day', {
      ...app.play.DEFAULT_DAY_TOOL_CACHE,
      slots: words('mia'),
      stills: [{ slotId: 'morning', status: 'completed', imageUrl: '/mia.png' }],
      stillsCharacterId: 'mia',
    } as never);
  } finally {
    Date.now = now;
  }
  const here = structuredClone(app.cache.loadSettingsCache());
  server.store.clear();
  server.store.set('settings-cache', {
    ...here,
    updatedAt: now() - (serverIs === 'older' ? 20 : 5) * MINUTE,
    shared: { ...here.shared, sessionActiveLoraIdsByModel: { flux: ['server'] } },
  });
  server.store.set('studio-extras', { updatedAt: 1 });
  for (const list of ['prompt-history', 'comfy-gallery', 'gallery-deleted-ids'])
    server.store.set(list, []);
  return app;
}

/** The start, with `during` run while it waits for the server's answer. */
async function startWhile(app: Modules, answers: boolean, during: () => void) {
  let answer = () => {};
  let running: Promise<unknown> = Promise.resolve();
  await new Promise<void>(asked => {
    hold = { asked, answer: new Promise<void>(done => (answer = done)) };
    running = app.sync.autoPullStorageIfEmpty();
  });
  await new Promise(done => setTimeout(done, 5));
  during();
  if (!answers) server.cutOff.add('studio-extras');
  answer();
  await running;
  await settleSync();
}

describe('what is changed while the start waits for the server stays', () => {
  for (const serverIs of ['older', 'newer'] as const) {
    for (const answers of [true, false]) {
      const when = `the server's settings ${serverIs}, its answer ${answers ? 'late' : 'fails'}`;
      for (const [what, make] of CHANGES) {
        it(`${what}: ${when}`, async () => {
          const app = await start(serverIs);
          let stays = () => {};
          await startWhile(app, answers, () => (stays = make(app)));
          stays();
          if (answers) return;
          // The next try gets its answer.
          server.cutOff.clear();
          await app.sync.autoPullStorageIfEmpty();
          await settleSync();
          stays();
        });
      }
      it(`nothing changed, the server's LoRAs are taken: ${when}`, async () => {
        const app = await start(serverIs);
        await startWhile(app, answers, () => {});
        assert.deepEqual(shared(app).sessionActiveLoraIdsByModel?.flux, ['server']);
        assert.deepEqual(beats(app), ['mia makes tea, morning', 'mia makes tea, evening']);
        assert.equal(shared(app).activeCharacterId, 'mia');
      });
    }
  }
});

describe('a Cast opened while the start waits doesn’t get the last one’s face picture', () => {
  for (const serverIs of ['older', 'newer'] as const) {
    for (const own of [undefined, 'nora.png']) {
      it(`${own ? 'with her own' : 'without one'}: the server's settings ${serverIs}`, async () => {
        const app = await start(serverIs);
        const nora = app.cast.getCharacter('nora')!;
        if (own) {
          // (Her face picture is her look's.)
          const looks = nora.looks!.map(look => ({ ...look, ipAdapter: { imageFilename: own } }));
          app.cast.upsertCharacter({ ...nora, looks });
        }
        const there = server.store.get('settings-cache') as { shared: object };
        server.store.set('settings-cache', {
          ...there,
          shared: { ...there.shared, ipAdapterImageFilename: 'mia.png', identityKind: 'pulid' },
        });
        await startWhile(app, true, () =>
          change(app, app.cast.applyCharacterRecord(app.cast.getCharacter('nora')!))
        );
        await app.sync.autoPushStorageDebounced();
        const sent = server.store.get('settings-cache') as { shared: ReturnType<typeof shared> };
        for (const [where, now] of [
          ['here', shared(app)],
          ['on the server', sent.shared],
        ] as const) {
          assert.equal(now.activeCharacterId, 'nora', where);
          assert.equal(now.ipAdapterImageFilename, own, where);
          assert.notEqual(now.identityKind, 'pulid', where);
        }
      });
    }
  }
  it('nothing changed: the same Cast’s face picture is taken from the server', async () => {
    const app = await start('older');
    const there = server.store.get('settings-cache') as { shared: object };
    server.store.set('settings-cache', {
      ...there,
      shared: { ...there.shared, ipAdapterImageFilename: 'mia.png' },
    });
    await startWhile(app, true, () => {});
    assert.equal(shared(app).ipAdapterImageFilename, 'mia.png');
  });
});

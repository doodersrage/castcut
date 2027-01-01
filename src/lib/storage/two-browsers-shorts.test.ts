import assert from 'node:assert/strict';
import { after, describe, it } from 'node:test';
import { mergeStudioExtrasPush } from './record-list-sync';
import { installSyncTestBrowser, settleSync } from './sync-test-browser';
import { withMergedSettingsRecords } from './tool-record-merge';

/**
 * One server and one or two browsers, each with a Cast open on Short and others' Shorts put away.
 * They save, close and start again one after the other. The real modules in a stand-in browser;
 * the server merges a save as its route does.
 */

const server = installSyncTestBrowser();
let offline = false;
/** Settings saves that reached the server. */
let settingsSaves = 0;
const reply = globalThis.fetch;
globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
  if (init?.method !== 'POST' || !String(input).startsWith('/api/storage')) {
    return reply(input, init);
  }
  if (offline) throw new TypeError('Failed to fetch');
  const { namespace, data, restored } = JSON.parse(String(init.body));
  const stored = server.store.get(namespace);
  if (namespace === 'settings-cache') settingsSaves += 1;
  server.store.set(
    namespace,
    namespace === 'settings-cache'
      ? withMergedSettingsRecords(data, stored, restored === true)
      : namespace === 'studio-extras'
        ? mergeStudioExtrasPush(data, (stored ?? {}) as Record<string, unknown>)
        : data
  );
  return new Response('{"ok":true}');
}) as typeof fetch;

const realNow = Date.now;
let ahead = 0;
Date.now = () => realNow() + ahead;
after(async () => {
  Date.now = realNow;
  (await import('./auto-storage-sync')).resetStartupPullRetryForTests();
  server.restore();
});

const MINUTE = 60_000;
const CASTS = ['mia', 'nora', 'ivy', 'rosa', 'cast5', 'cast6', 'cast7', 'cast8', 'cast9'];

async function modules() {
  // What a Cast change does to the stored Short, as the app has it.
  await import('../play/features');
  return {
    browser: await import('./browser-storage'),
    cache: await import('../settings/cache'),
    cast: await import('../character/os'),
    extras: await import('../app/studio-extras'),
    history: await import('../prompt/history'),
    links: await import('../day/scene-links'),
    mark: await import('./reset-pull-first'),
    play: await import('../play/settings'),
    pulls: await import('./sync'),
    pushes: await import('../settings/push-flush'),
    scripts: await import('../day/scene-script-store-client'),
    stored: await import('../day/day-board-client'),
    sync: await import('./auto-storage-sync'),
  };
}
type Modules = Awaited<ReturnType<typeof modules>>;
type Options = { lora: boolean; script: boolean };

/** What each browser keeps between two visits. */
const disks = new Map<string, Array<[string, unknown]>>();

async function close(app: Modules, browser: string) {
  await app.browser.whenBrowserStorageReady();
  await settleSync();
  app.sync.cancelScheduledAutoPush();
  const read = app.browser.traceBrowserReads(() => {
    app.extras.collectStudioExtras();
    app.cast.loadCharacters();
    app.history.loadPromptHistoryStore();
    app.scripts.loadSceneScriptStore();
  });
  const keys = new Set([...app.browser.IDB_ONLY_KEYS, ...read.keys]);
  disks.set(
    browser,
    [...keys]
      .map((key): [string, unknown] => [key, structuredClone(app.browser.readBrowserValue(key))])
      .filter(([, value]) => value != null)
  );
}

async function load(app: Modules, browser: string) {
  await settleSync();
  app.sync.cancelScheduledAutoPush();
  window.localStorage.clear();
  app.browser.resetBrowserStorageCache();
  await app.browser.initBrowserStorage();
  app.browser.withSuppressedDurableSyncPush(() => {
    for (const [key, value] of disks.get(browser) ?? []) {
      app.browser.writeBrowserValue(key, structuredClone(value));
    }
  });
  app.pulls.resetServerStorageFingerprints();
  app.sync.resetStartupPullRetryForTests([60 * MINUTE]);
  app.pushes.markSettingsNotSyncedWithServer();
  await new Promise(done => setTimeout(done, 10));
}

async function start(app: Modules, browser: string) {
  await load(app, browser);
  await app.sync.autoPullStorageIfEmpty();
  await settleSync();
}

async function save(app: Modules, reaches = true) {
  offline = !reaches;
  await app.sync.autoPushStorageDebounced();
  app.sync.cancelScheduledAutoPush();
  await settleSync();
  offline = false;
}

const day = ({ cache, play }: Modules) => cache.loadToolSettings('day', play.DEFAULT_DAY_TOOL_CACHE);

function open({ cache, cast }: Modules, id?: string) {
  const { shared } = cache.loadSettingsCache();
  cache.saveSharedSettings({
    ...shared,
    ...(id
      ? cast.applyCharacterRecord(cast.getCharacter(id)!)
      : { activeCharacterId: undefined, activeLookId: undefined }),
  });
}

const wordsFor = (said: string) =>
  ['morning', 'evening'].map(id => ({
    id,
    label: id,
    location: 'kitchen',
    sceneHints: `${said} pours tea, ${id}`,
  }));

/** A Short with pictures written for the open Cast, linked to a script when `script`. */
function write(app: Modules, id: string, { script }: Options, said = id) {
  app.cache.saveToolSettings('day', {
    ...day(app),
    slots: wordsFor(said),
    shortLink: undefined,
    stills: ['morning', 'evening'].map(slotId => ({
      slotId,
      status: 'completed',
      promptId: `take-${id}-${slotId}`,
      imageUrl: `/${id}-${slotId}.png`,
    })),
    stillsCharacterId: id,
  } as never);
  if (!script) return;
  const made = app.links.saveDayAsShort({ day: day(app), castId: id, leadName: id });
  assert.ok('link' in made);
  app.cache.saveToolSettings('day', { shortLink: made.link });
}

const writeWordsOnly = (app: Modules, said: string) =>
  app.cache.saveToolSettings('day', {
    ...day(app),
    slots: wordsFor(said),
    stills: [],
    stillsCharacterId: undefined,
    shortLink: undefined,
  } as never);

/** A used browser with these Casts' Shorts; the last one stays open. */
async function fill(app: Modules, browser: string, casts: string[], options: Options) {
  disks.delete(browser);
  await load(app, browser);
  app.mark.clearLocalResetPullFirst();
  app.cast.saveCharacters(
    CASTS.map(id => ({
      ...app.cast.createBlankCharacter(id),
      id,
      name: id,
      descriptor: 'a woman in her thirties',
    })) as never
  );
  app.history.savePromptHistoryStore([
    { id: `p-${browser}`, tool: 'flux', prompt: 'x', model: 'flux', timestamp: 1 },
  ] as never);
  if (options.lora) {
    app.cache.saveSharedSettings({
      ...app.cache.loadSettingsCache().shared,
      // The same one everywhere: a start doesn't see a difference in them, and merges for it.
      sessionActiveLoraIdsByModel: { flux: ['film-look'] },
    } as never);
  }
  for (const id of casts) {
    open(app, id);
    write(app, id, options);
  }
  await close(app, browser);
  // The first load of settings made here saves them once more, in today's form.
  await load(app, browser);
  app.cache.loadSettingsCache();
  await close(app, browser);
}

type Stored = {
  shared: { activeCharacterId?: string };
  tools: { day?: { stillsCharacterId?: string; parkedDays?: Record<string, unknown> } };
};
/** Every Cast with a Short in these settings: the open board's first, then those put away. */
function shortsIn(settings: unknown): string[] {
  const { tools } = settings as Stored;
  const open = tools.day?.stillsCharacterId;
  return [...(open ? [open] : []), ...Object.keys(tools.day?.parkedDays ?? {}).sort()];
}
const shortsHere = (app: Modules) => shortsIn(app.cache.loadSettingsCache());
const shortsOnServer = () => shortsIn(server.store.get('settings-cache'));
const openHere = (app: Modules) => app.cache.loadSettingsCache().shared.activeCharacterId;

/** Opens each of these Casts: her own words, pictures and script are there. */
function openEach(app: Modules, casts: string[], { script }: Options) {
  for (const id of casts) {
    open(app, id);
    const board = app.stored.loadDayBoard();
    assert.equal(board.slots?.find(slot => slot.id === 'morning')?.sceneHints, `${id} pours tea, morning`);
    assert.deepEqual(
      board.stills?.map(still => still.imageUrl),
      [`/${id}-morning.png`, `/${id}-evening.png`]
    );
    assert.equal(board.shortLink?.castId, script ? id : undefined);
  }
}

const WAYS: Options[] = [false, true].flatMap(lora => [
  { lora, script: false },
  { lora, script: true },
]);
const name = ({ lora, script }: Options) =>
  `${lora ? 'a LoRA' : 'no LoRA'}, ${script ? 'with scripts' : 'no scripts'}`;

async function begin() {
  const app = await modules();
  server.store.clear();
  ahead = 0;
  return app;
}

describe('two browsers with different Casts keep every Short', () => {
  for (const way of WAYS) {
    for (const [when, gap] of [
      ['10 minutes', 10 * MINUTE],
      ['20 seconds', 20_000],
    ] as const) {
      it(`B starts ${when} after A saved, then A: ${name(way)}`, async () => {
        const app = await begin();
        await fill(app, 'B', ['rosa', 'nora'], way);
        ahead += 10 * MINUTE;
        await fill(app, 'A', ['ivy', 'mia'], way);
        await start(app, 'A');
        await save(app);
        await close(app, 'A');

        const all = ['ivy', 'mia', 'nora', 'rosa'];
        for (const [browser, wait] of [
          ['B', gap],
          ['A', 10 * MINUTE],
          ['B', 10 * MINUTE],
        ] as const) {
          ahead += wait;
          await start(app, browser);
          await save(app);
          await close(app, browser);
          assert.deepEqual(shortsHere(app).sort(), all, `in ${browser}`);
          assert.deepEqual(shortsOnServer().sort(), all, `on the server after ${browser}`);
        }
        openEach(app, all, way);
      });
    }

    it(`both open, B saves last: ${name(way)}`, async () => {
      const app = await begin();
      await fill(app, 'B', ['nora'], way);
      await fill(app, 'A', ['mia'], way);
      await start(app, 'A');
      await save(app);
      await load(app, 'B');
      app.pushes.markSettingsSyncedWithServer();
      await save(app);
      assert.deepEqual(shortsOnServer(), ['nora', 'mia']);
    });

    it(`a new browser opens another Cast, then the first starts again: ${name(way)}`, async () => {
      const app = await begin();
      await fill(app, 'A', ['mia'], way);
      await start(app, 'A');
      await save(app);
      await close(app, 'A');
      ahead += 10 * MINUTE;
      disks.delete('B');
      await start(app, 'B');
      open(app, 'nora');
      write(app, 'nora', way);
      await save(app);
      ahead += 10 * MINUTE;
      await start(app, 'A');
      await save(app);
      assert.deepEqual(shortsHere(app).sort(), ['mia', 'nora']);
      assert.deepEqual(shortsOnServer().sort(), ['mia', 'nora']);
      openEach(app, ['mia', 'nora'], way);
    });

    it(`a Short in one, words with no Cast open in the other: ${name(way)}`, async () => {
      const app = await begin();
      await fill(app, 'B', [], way);
      writeWordsOnly(app, 'nobody');
      await close(app, 'B');
      ahead += 10 * MINUTE;
      await fill(app, 'A', ['mia'], way);
      await start(app, 'A');
      await save(app);
      ahead += 10 * MINUTE;
      await start(app, 'B');
      await save(app);
      assert.deepEqual(shortsHere(app), ['mia']);
      assert.deepEqual(shortsOnServer(), ['mia']);
    });
  }

  it('a Short put away by the server as the other browser stored it reads whole before it is opened', async () => {
    const app = await begin();
    const { castFileDay } = await import('../cast/transfer');
    const { normalizeSavedScenes, sendSceneToDayPatch } = await import('../day/scenes');
    const way = { lora: false, script: true };
    await fill(app, 'B', ['nora'], way);
    ahead += 10 * MINUTE;
    await fill(app, 'A', ['mia'], way);
    await start(app, 'A');
    await save(app);
    ahead += 10 * MINUTE;
    await start(app, 'B');
    const said = (slots: unknown) =>
      (slots as Array<{ sceneHints?: string }>).map(slot => slot.sceneHints).filter(Boolean);
    const both = ['nora pours tea, morning', 'nora pours tea, evening'];
    assert.deepEqual(said(castFileDay(day(app).parkedDays?.nora)?.slots), both, 'her Cast file');
    // One of her Shots sent to her Short leaves its other moments as they are.
    const shot = normalizeSavedScenes(app.cache.loadSettingsCache().tools.scene?.scenes).find(
      scene => scene.castId === 'nora' && scene.fromDaySlot === 'morning'
    );
    const sent = sendSceneToDayPatch(day(app), shot!, 'morning', 'mia');
    assert.ok('patch' in sent);
    app.cache.saveToolSettings('day', sent.patch as never);
    open(app, 'nora');
    assert.deepEqual(said(app.stored.loadDayBoard().slots), both, 'on the board');
  });

  it('one of her Shots deleted here, her open Short only on the server: its card keeps its words', async () => {
    const app = await begin();
    const { deleteScenePatch } = await import('../day/scenes');
    const way = { lora: false, script: true };
    await fill(app, 'A', ['nora'], way);
    await start(app, 'A');
    await save(app);
    await close(app, 'A');
    disks.set('B', structuredClone(disks.get('A')!));
    ahead += 10 * MINUTE;
    // B has her Shots but not her Short: an earlier version let another browser's save drop it.
    await load(app, 'B');
    const cache = app.cache.loadSettingsCache();
    app.cache.saveSettingsCache({ ...cache, tools: { scene: cache.tools.scene } });
    open(app, 'mia');
    write(app, 'mia', way);
    const scene = app.cache.loadToolSettings('scene', app.play.DEFAULT_SCENE_TOOL_CACHE);
    const shot = scene.scenes?.find(it => it.castId === 'nora' && it.fromDaySlot === 'morning');
    app.cache.saveToolSettings('scene', { ...scene, ...deleteScenePatch(scene, shot!.id) });
    await close(app, 'B');
    ahead += 10 * MINUTE;
    await start(app, 'B');
    assert.ok(!app.cache.loadSettingsCache().tools.scene?.scenes?.some(it => it.id === shot!.id));
    const said = (slots?: Array<{ sceneHints?: string }>) =>
      slots?.map(slot => slot.sceneHints).filter(Boolean);
    const both = ['nora pours tea, morning', 'nora pours tea, evening'];
    assert.deepEqual(said(day(app).parkedDays?.nora?.slots), both, 'put away');
    await save(app);
    open(app, 'nora');
    assert.deepEqual(said(app.stored.loadDayBoard().slots), both, 'on the board');
  });

  it('more than six stay, also when another Cast is opened', async () => {
    const app = await begin();
    const way = { lora: true, script: false };
    await fill(app, 'B', CASTS.slice(0, 4), way);
    ahead += 10 * MINUTE;
    await fill(app, 'A', CASTS.slice(4), way);
    await start(app, 'A');
    await save(app);
    ahead += 10 * MINUTE;
    await start(app, 'B');
    assert.equal(shortsHere(app).length, CASTS.length);
    openEach(app, CASTS, way);
    assert.equal(shortsHere(app).length, CASTS.length);
  });

  it('the same Cast in both: one version stays, as before', async () => {
    const app = await begin();
    const way = { lora: true, script: false };
    await fill(app, 'B', ['mia'], way);
    ahead += 10 * MINUTE;
    await fill(app, 'A', ['mia'], way);
    await start(app, 'A');
    write(app, 'mia', way, 'newer');
    await save(app);
    ahead += 10 * MINUTE;
    await start(app, 'B');
    assert.deepEqual(shortsHere(app), ['mia']);
    assert.equal(day(app).slots?.[0]?.sceneHints, 'newer pours tea, morning');
  });

  /** The morning of this Cast's Short changed on the board, and in its script's Shot. */
  function editMorning(app: Modules, id: string, said: string) {
    open(app, id);
    const board = app.stored.loadDayBoard();
    const slots = board.slots?.map(slot => (slot.id === 'morning' ? { ...slot, sceneHints: said } : slot));
    app.cache.saveToolSettings('day', { ...board, slots } as never);
    const made = app.links.saveDayAsShort({ day: day(app), castId: id, leadName: id, link: board.shortLink });
    assert.ok('link' in made);
    app.cache.saveToolSettings('day', { shortLink: made.link });
  }
  const morning = (app: Modules) => app.stored.loadDayBoard().slots?.[0]?.sceneHints;

  it('the same moment of the same Short changed in both within a minute: a start takes neither browser its own', async () => {
    const app = await begin();
    await fill(app, 'A', ['mia'], { lora: false, script: true });
    await start(app, 'A');
    await save(app);
    await close(app, 'A');
    disks.set('B', structuredClone(disks.get('A')!));
    ahead += 60 * MINUTE;
    await start(app, 'A');
    editMorning(app, 'mia', 'said in A');
    await save(app);
    await close(app, 'A');
    ahead += 10_000;
    await load(app, 'B');
    editMorning(app, 'mia', 'said in B');
    await close(app, 'B');
    for (const browser of ['B', 'A', 'B', 'A']) {
      ahead += 10 * MINUTE;
      await start(app, browser);
      await save(app);
      assert.equal(morning(app), `said in ${browser}`);
      await close(app, browser);
    }
  });

  for (const lora of [false, true]) {
    const way = { lora, script: true };
    /** What a browser that has nothing yet gets from the server, by Cast. */
    const gets = async (app: Modules) => {
      await close(app, 'aside');
      disks.delete('new');
      await start(app, 'new');
      const words = Object.fromEntries(
        ['mia', 'nora'].map(id => {
          open(app, id);
          return [id, morning(app)];
        })
      );
      return words;
    };

    /** A page left open: in step with the server since it started. */
    const page = async (app: Modules, browser: string) => {
      await load(app, browser);
      app.pushes.markSettingsSyncedWithServer();
    };

    it(`both know both Casts, each edits its own: an older copy put away here never replaces the newer one: ${name(way)}`, async () => {
      const app = await begin();
      await fill(app, 'A', ['nora', 'mia'], way);
      await start(app, 'A');
      await save(app);
      await close(app, 'A');
      disks.set('B', structuredClone(disks.get('A')!));
      // Two pages left open: neither starts again between its saves.
      for (const round of [1, 2, 3]) {
        for (const [browser, id] of [
          ['A', 'mia'],
          ['B', 'nora'],
        ] as const) {
          ahead += MINUTE;
          await page(app, browser);
          editMorning(app, id, `${id} ${round}`);
          await save(app);
          await close(app, browser);
        }
        assert.deepEqual(await gets(app), { mia: `mia ${round}`, nora: `nora ${round}` });
      }
      // And each has the other's newer one after its next start.
      for (const browser of ['A', 'B', 'A']) {
        ahead += 10 * MINUTE;
        await start(app, browser);
        await save(app);
        for (const id of ['mia', 'nora']) {
          open(app, id);
          assert.equal(morning(app), `${id} 3`, `${id} in ${browser}`);
        }
        await close(app, browser);
      }
      assert.deepEqual(await gets(app), { mia: 'mia 3', nora: 'nora 3' });
    });

    it(`put away here before it had its script, edited in the other since: the newer one stays: ${name(way)}`, async () => {
      const app = await begin();
      await fill(app, 'B', [], way);
      await load(app, 'B');
      open(app, 'mia');
      writeWordsOnly(app, 'mia');
      await close(app, 'B');
      disks.set('A', structuredClone(disks.get('B')!));
      await page(app, 'A');
      editMorning(app, 'mia', 'mia 1');
      await save(app);
      await close(app, 'A');
      ahead += MINUTE;
      await page(app, 'B');
      open(app, 'nora');
      write(app, 'nora', way);
      await save(app);
      assert.deepEqual(await gets(app), { mia: 'mia 1', nora: 'nora pours tea, morning' });
    });
  }

  it('pictures put away here without a script stay, also when the other browser has a script for them', async () => {
    const app = await begin();
    const way = { lora: false, script: false };
    await fill(app, 'A', ['mia'], { ...way, script: true });
    await start(app, 'A');
    await save(app);
    await close(app, 'A');
    ahead += MINUTE;
    await fill(app, 'B', ['mia', 'nora'], way);
    await load(app, 'B');
    app.pushes.markSettingsSyncedWithServer();
    await save(app);
    openEach(app, ['mia'], way);
    const stored = server.store.get('settings-cache') as Stored;
    assert.equal(
      (stored.tools.day?.parkedDays?.mia as { shortLink?: unknown } | undefined)?.shortLink,
      undefined
    );
  });

  it('the open cut edited in both within a minute: a start leaves the one here, the next save keeps both', async () => {
    const app = await begin();
    const cutHere = () => app.cache.loadSettingsCache().tools.cut as Record<string, unknown>;
    const edit = (said: string) => {
      const cache = app.cache.loadSettingsCache();
      const cut = {
        ...cache.tools.cut,
        sources: [{ id: said, url: `/${said}.mp4` }],
        extras: { title: said },
        options: { note: said },
        editedAt: Date.now(),
      };
      app.cache.saveSettingsCache({ ...cache, tools: { ...cache.tools, cut } } as never);
    };
    await fill(app, 'A', ['mia'], { lora: false, script: false });
    await start(app, 'A');
    await save(app);
    await close(app, 'A');
    disks.set('B', structuredClone(disks.get('A')!));
    ahead += 60 * MINUTE;
    await load(app, 'B');
    edit('cut-in-b');
    const before = structuredClone(cutHere());
    await close(app, 'B');
    ahead += 10_000;
    await start(app, 'A');
    edit('cut-in-a');
    await save(app);
    await close(app, 'A');
    ahead += 10 * MINUTE;
    await start(app, 'B');
    for (const field of ['sources', 'extras', 'options', 'editedAt', 'editBase'])
      assert.deepEqual(cutHere()[field], before[field], field);
    assert.deepEqual(cutHere().versions ?? [], before.versions ?? []);
    await save(app);
    const kept = (server.store.get('settings-cache') as { tools: { cut: Record<string, unknown> } }).tools.cut;
    const sources = [kept, ...(kept.versions as Array<Record<string, unknown>>)].map(
      it => (it.sources as Array<{ id: string }>)[0]?.id
    );
    assert.deepEqual(sources.sort(), ['cut-in-a', 'cut-in-b']);
  });

  it('a Short that comes in brings its newer Shots with it', async () => {
    const app = await begin();
    await fill(app, 'A', ['nora'], { lora: false, script: true });
    await start(app, 'A');
    await save(app);
    await close(app, 'A');
    disks.set('B', structuredClone(disks.get('A')!));
    ahead += 60 * MINUTE;
    // B has her Shots as they were, and not her Short.
    await load(app, 'B');
    const cache = app.cache.loadSettingsCache();
    app.cache.saveSettingsCache({ ...cache, tools: { scene: cache.tools.scene } });
    open(app, 'mia');
    write(app, 'mia', { lora: false, script: true });
    await close(app, 'B');
    ahead += 10_000;
    await start(app, 'A');
    editMorning(app, 'nora', 'said later');
    await save(app);
    await close(app, 'A');
    ahead += 10 * MINUTE;
    await start(app, 'B');
    assert.equal(day(app).parkedDays?.nora?.slots?.[0]?.sceneHints, 'said later');
    await save(app);
    open(app, 'nora');
    assert.equal(morning(app), 'said later');
  });
});

describe('one browser: nothing comes back or is put away twice', () => {
  for (const way of WAYS) {
    /** Mia's Short, saved; then `edit`, its save, and a start `later`. */
    const visit = async (edit: (app: Modules) => void, saved: boolean, later: number) => {
      const app = await begin();
      await fill(app, 'A', ['mia'], way);
      await start(app, 'A');
      await save(app);
      ahead += 2 * MINUTE;
      edit(app);
      await save(app, saved);
      await close(app, 'A');
      ahead += later;
      await start(app, 'A');
      await save(app);
      assert.deepEqual(shortsHere(app), shortsOnServer());
      return app;
    };

    for (const [when, later] of [
      ['10 minutes', 10 * MINUTE],
      ['20 seconds', 20_000],
    ] as const) {
      it(`an edit whose save failed, ${when} later: ${name(way)}`, async () => {
        const app = await visit(it => write(it, 'mia', way, 'edited'), false, later);
        assert.deepEqual(shortsHere(app), ['mia']);
        const [first] = app.stored.loadDayBoard().slots ?? [];
        assert.equal(first?.sceneHints, 'edited pours tea, morning');
      });
    }

    for (const saved of [true, false]) {
      const how = saved ? 'saved' : 'its save failed';
      it(`another Cast opened, ${how}: ${name(way)}`, async () => {
        const app = await visit(
          it => {
            open(it, 'nora');
            write(it, 'nora', way);
          },
          saved,
          10 * MINUTE
        );
        assert.deepEqual(shortsHere(app), ['nora', 'mia']);
        assert.equal(openHere(app), 'nora');
        openEach(app, ['mia', 'nora'], way);
      });

      it(`the Cast closed and words written, ${how}: ${name(way)}`, async () => {
        const app = await visit(
          it => {
            open(it);
            writeWordsOnly(it, 'nobody');
          },
          saved,
          10 * MINUTE
        );
        assert.deepEqual(shortsHere(app), ['mia']);
        assert.equal(day(app).slots?.[0]?.sceneHints, 'nobody pours tea, morning');
      });
    }

    it(`a put-away Short opened again: ${name(way)}`, async () => {
      const app = await visit(
        it => {
          open(it, 'nora');
          write(it, 'nora', way);
          open(it, 'mia');
        },
        false,
        10 * MINUTE
      );
      assert.deepEqual(shortsHere(app), ['mia', 'nora']);
    });
  }

  it('fifty saves with three Casts: one Short each', async () => {
    const app = await begin();
    const way = { lora: false, script: false };
    await fill(app, 'A', ['ivy', 'nora', 'mia'], way);
    await start(app, 'A');
    for (let round = 0; round < 50; round += 1) {
      ahead += MINUTE;
      const id = ['nora', 'ivy', 'mia'][round % 3]!;
      open(app, id);
      write(app, id, way);
      await save(app);
      assert.equal(shortsOnServer().length, 3);
    }
    assert.equal(shortsHere(app).length, 3);
  });
});

describe('a start adds what only the server has, also when both copies have the same time', () => {
  /** Nora's Short here: on the board with her words and pictures, and both her Shots. */
  function noraIsHere(app: Modules, way: Options) {
    openEach(app, ['nora'], way);
    if (!way.script) return;
    const scenes = app.cache.loadSettingsCache().tools.scene?.scenes ?? [];
    assert.equal(scenes.filter(scene => scene.castId === 'nora').length, 2, 'her Shots');
  }

  /** The page's own steps after "Restore backup", up to the next start. */
  async function restore(app: Modules, file: unknown) {
    const { importStudioBackup } = await import('./studio-backup');
    const { reloadAfterRestore } = await import('./restore-finish');
    importStudioBackup(file as Parameters<typeof importStudioBackup>[0]);
    await new Promise<void>((resolve, reject) => {
      reloadAfterRestore('Backup restored.', {
        // No IndexedDB here: close() keeps what this browser holds.
        save: async () => true,
        delayMs: 0,
        reload: resolve,
      }).catch(reject);
    });
    await save(app);
    await close(app, 'A');
  }

  for (const way of WAYS) {
    it(`a backup without a Short the server has is restored: ${name(way)}`, async () => {
      const app = await begin();
      const { exportStudioBackup } = await import('./studio-backup');
      await fill(app, 'A', ['ivy', 'mia'], way);
      await start(app, 'A');
      await save(app);
      const file = structuredClone(exportStudioBackup());
      ahead += 60 * MINUTE;
      open(app, 'nora');
      write(app, 'nora', way);
      await save(app);
      await restore(app, file);
      ahead += 1000;
      await start(app, 'A');
      assert.deepEqual(shortsHere(app), ['mia', 'ivy', 'nora']);
      noraIsHere(app, way);
      // Going on with her keeps her Short: it is the one on the board.
      await save(app);
      open(app, 'mia');
      await save(app);
      assert.deepEqual(shortsOnServer().sort(), ['ivy', 'mia', 'nora']);
      noraIsHere(app, way);
    });

    for (const first of [false, true]) {
      it(`a restored backup's older put-away Short goes over the server's newer one${first ? ', also when a plain save went first' : ''}: ${name(way)}`, async () => {
        const app = await begin();
        const { exportStudioBackup, importStudioBackup } = await import('./studio-backup');
        await fill(app, 'A', ['mia', 'ivy'], way);
        await start(app, 'A');
        await save(app);
        const file = structuredClone(exportStudioBackup());
        ahead += 60 * MINUTE;
        open(app, 'mia');
        write(app, 'mia', way, 'changed since');
        open(app, 'ivy');
        await save(app);
        ahead += MINUTE;
        if (first) {
          // The save every change schedules, sent before the restore's own.
          importStudioBackup(file as Parameters<typeof importStudioBackup>[0]);
          await save(app);
        }
        await restore(app, file);
        for (const browser of ['A', 'new']) {
          ahead += MINUTE;
          if (browser === 'new') disks.delete('new');
          await start(app, browser);
          openEach(app, ['mia'], way);
        }
      });
    }

    it(`a page left open saves over another browser's new Short: ${name(way)}`, async () => {
      const app = await begin();
      await fill(app, 'A', ['mia'], way);
      await start(app, 'A');
      await save(app);
      await close(app, 'A');
      disks.set('B', structuredClone(disks.get('A')!));
      ahead += 60 * MINUTE;
      await start(app, 'A');
      open(app, 'nora');
      write(app, 'nora', way);
      await save(app);
      await close(app, 'A');
      // B's page has been open all along: it saves without having seen Nora's Short.
      ahead += 60 * MINUTE;
      await load(app, 'B');
      app.pushes.markSettingsSyncedWithServer();
      write(app, 'mia', way, 'later');
      await save(app);
      await close(app, 'B');
      ahead += 60 * MINUTE;
      await start(app, 'B');
      assert.deepEqual(shortsHere(app), ['mia', 'nora']);
      assert.equal(day(app).slots?.[0]?.sceneHints ?? 'later pours tea, morning', 'later pours tea, morning');
      noraIsHere(app, way);
    });

    for (const [had, noted] of [
      [[], false],
      [['mia'], false],
      [['mia', 'ivy'], false],
      [[], true],
      [['mia'], true],
    ] as Array<[string[], boolean]>) {
      it(`Nora opened here while only the server has her Short, ${had.length} here${noted ? ', and noted by the page' : ''}: ${name(way)}`, async () => {
        const app = await begin();
        await fill(app, 'A', had, way);
        await start(app, 'A');
        await save(app);
        await close(app, 'A');
        disks.set('B', structuredClone(disks.get('A')!));
        ahead += 60 * MINUTE;
        await start(app, 'A');
        open(app, 'nora');
        write(app, 'nora', way);
        await save(app);
        await close(app, 'A');
        // B's page has been open all along. The last Cast's words stay on the board.
        ahead += 60 * MINUTE;
        await load(app, 'B');
        app.pushes.markSettingsSyncedWithServer();
        open(app, 'nora');
        // What Short writes by itself soon after a Cast is opened with nothing of theirs to keep.
        if (noted) app.cache.saveToolSettings('day', { shortLinkedFor: [...had, 'nora'] });
        await save(app);
        assert.deepEqual(shortsOnServer().sort(), [...had, 'nora'].sort());
        await close(app, 'B');
        ahead += 60 * MINUTE;
        await start(app, 'B');
        assert.equal(app.stored.loadDayBoard().stillsCharacterId, 'nora', 'on the board');
        await save(app);
        assert.deepEqual(shortsOnServer().sort(), [...had, 'nora'].sort());
        openEach(app, [...had, 'nora'], way);
      });
    }

    it(`an old copy that is joined doesn't count as newer: ${name(way)}`, async () => {
      const app = await begin();
      const detail = () => app.cache.loadSettingsCache().shared.detail;
      const setDetail = (value: 'concise' | 'rich') =>
        app.cache.saveSharedSettings({ ...app.cache.loadSettingsCache().shared, detail: value });
      await fill(app, 'A', ['mia'], way);
      await start(app, 'A');
      setDetail('concise');
      await save(app);
      await close(app, 'A');
      disks.set('B', structuredClone(disks.get('A')!));
      // Less than a minute later: B's start sees no difference, and only joins.
      ahead += 20_000;
      await start(app, 'A');
      open(app, 'nora');
      write(app, 'nora', way);
      setDetail('rich');
      await save(app);
      await close(app, 'A');
      ahead += 24 * 60 * MINUTE;
      await start(app, 'B');
      await save(app);
      assert.deepEqual(shortsHere(app), ['mia', 'nora']);
      await close(app, 'B');
      ahead += 10 * MINUTE;
      await start(app, 'A');
      assert.equal(detail(), 'rich', 'the later setting');
      assert.equal(openHere(app), 'nora');
    });

    for (const [when, later] of [
      ['20 seconds', 20_000],
      ['2 minutes', 2 * MINUTE],
    ] as const) {
      it(`a restored backup's Shorts stay when another browser saves ${when} later: ${name(way)}`, async () => {
        const app = await begin();
        const { exportStudioBackup } = await import('./studio-backup');
        await fill(app, 'A', ['ivy', 'rosa'], way);
        await start(app, 'A');
        await save(app);
        const file = structuredClone(exportStudioBackup());
        // Neither browser has them any more; both have Mia's. B's page stays open.
        server.store.clear();
        await fill(app, 'A', ['mia'], way);
        await start(app, 'A');
        await save(app);
        await close(app, 'A');
        disks.set('B', structuredClone(disks.get('A')!));
        ahead += 60 * MINUTE;
        await start(app, 'A');
        await restore(app, file);
        ahead += later;
        await load(app, 'B');
        app.pushes.markSettingsSyncedWithServer();
        write(app, 'mia', way);
        await save(app);
        await close(app, 'B');
        ahead += 1000;
        await start(app, 'A');
        await save(app);
        assert.deepEqual(shortsHere(app).sort(), ['ivy', 'mia', 'rosa']);
        assert.deepEqual(shortsOnServer().sort(), ['ivy', 'mia', 'rosa']);
        openEach(app, ['ivy', 'mia', 'rosa'], way);
      });
    }

    it(`words typed with no Cast open stay on the board when Nora is opened: ${name(way)}`, async () => {
      const app = await begin();
      await fill(app, 'A', ['mia'], way);
      await start(app, 'A');
      await save(app);
      await close(app, 'A');
      disks.set('B', structuredClone(disks.get('A')!));
      ahead += 60 * MINUTE;
      await start(app, 'A');
      open(app, 'nora');
      write(app, 'nora', way);
      await save(app);
      await close(app, 'A');
      ahead += 60 * MINUTE;
      await load(app, 'B');
      app.pushes.markSettingsSyncedWithServer();
      open(app);
      writeWordsOnly(app, 'nobody');
      open(app, 'nora');
      await save(app);
      await close(app, 'B');
      ahead += 60 * MINUTE;
      await start(app, 'B');
      assert.equal(day(app).slots?.[0]?.sceneHints, 'nobody pours tea, morning');
      openEach(app, ['mia'], way);
    });

    it(`words of her own on the board stay there: ${name(way)}`, async () => {
      const app = await begin();
      await fill(app, 'A', ['mia'], way);
      await start(app, 'A');
      open(app, 'nora');
      writeWordsOnly(app, 'typed');
      const { withOpenCastShort } = await import('./tool-record-merge');
      const { tools } = app.cache.loadSettingsCache();
      const away = { ...tools.day?.parkedDays, nora: { at: 0, slots: wordsFor('older') } };
      const withHers = { ...tools, day: { ...tools.day, parkedDays: away } };
      assert.equal(withOpenCastShort(withHers, 'nora'), withHers);
    });

    it(`nothing to add: the start saves nothing and sends nothing: ${name(way)}`, async () => {
      const app = await begin();
      await fill(app, 'A', ['ivy', 'mia'], way);
      await start(app, 'A');
      await save(app);
      await close(app, 'A');
      ahead += 60 * MINUTE;
      await load(app, 'A');
      const before = structuredClone(app.cache.loadSettingsCache());
      const saves = settingsSaves;
      await app.sync.autoPullStorageIfEmpty();
      await settleSync();
      app.sync.flushAutoPushStorage();
      await settleSync();
      assert.equal(settingsSaves - saves, 0);
      assert.equal(app.cache.loadSettingsCache().updatedAt, before.updatedAt);
      assert.deepEqual(app.cache.loadSettingsCache().tools, before.tools);
    });
  }
});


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
async function start(serverIs: 'older' | 'newer', open: object = { activeCharacterId: 'mia' }) {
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
    change(app, open);
    app.cache.saveToolSettings('day', {
      ...app.play.DEFAULT_DAY_TOOL_CACHE,
      slots: words('mia'),
      stills: [{ slotId: 'morning', status: 'completed', imageUrl: '/mia.png' }],
      stillsCharacterId: 'mia',
    } as never);
    // (Its save finishes a little later, and is stamped then.)
    await new Promise(done => setTimeout(done, 30));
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

type Shared = Record<string, unknown>;
/** What belongs to a Cast: her face picture, its lock and what is locked for her. */
const FIELDS = [
  'ipAdapterImageFilename',
  'ipAdapterStrength',
  'identityKind',
  'lockedLocation',
  'lockedWardrobeId',
  'lockedVariationSeed',
  'activeLookId',
  'activeCharacterDescriptor',
] as const;
const MIAS: Shared = {
  ipAdapterImageFilename: 'mia.png',
  ipAdapterStrength: 0.9,
  identityKind: 'pulid',
  lockedLocation: 'mia-place',
  lockedWardrobeId: 'mia-outfit',
  lockedVariationSeed: 'mia-seed',
  activeLookId: 'mia-look',
  activeCharacterDescriptor: 'mia in words',
};
const PICKED = { ipAdapterImageFilename: 'picked.png', ipAdapterStrength: 0.4 };
const NORAS = { ...PICKED, identityKind: 'instantid', lockedLocation: 'nora-place' };

type Row = {
  /** The Cast open here as the start begins, and what is set for her. */
  here?: 'mia' | 'nora';
  set?: Shared;
  /** The Cast open in the server's settings, which have MIAS. */
  there?: 'mia';
  /** Done during the wait, or before the start. */
  open?: 'mia' | 'nora';
  before?: true;
  own?: true;
  pick?: true;
  /** How the fields the opened Cast has nothing in are stored: `undefined`, or not at all. */
  cleared?: 'empty' | 'missing';
  ends: 'mia' | 'nora' | undefined;
  /** All of MIAS, or the face picture there is with nothing of hers. */
  has: 'mias' | string | undefined;
};
const ROWS: Record<string, Row | ((serverIs: 'older' | 'newer') => Row)> = {
  'no Cast here, mia there': { there: 'mia', ends: 'mia', has: 'mias' },
  'mia here, no Cast there and a loose face': { here: 'mia', ends: 'mia', has: 'mias' },
  'mia on both': { here: 'mia', there: 'mia', ends: 'mia', has: 'mias' },
  'mia on both, a face on each': serverIs => ({
    here: 'mia',
    set: PICKED,
    there: 'mia',
    ends: 'mia',
    has: serverIs === 'newer' ? 'mias' : undefined,
  }),
  'nora opened, the cleared fields empty': {
    ...{ here: 'mia', there: 'mia', open: 'nora', cleared: 'empty' },
    ...{ ends: 'nora', has: undefined },
  },
  'nora opened, the cleared fields missing': {
    ...{ here: 'mia', there: 'mia', open: 'nora', cleared: 'missing' },
    ...{ ends: 'nora', has: undefined },
  },
  'nora opened, with her own face': {
    ...{ here: 'mia', there: 'mia', open: 'nora', own: true },
    ...{ ends: 'nora', has: 'nora.png' },
  },
  'no Cast here, nora opened, the cleared fields empty': {
    ...{ there: 'mia', open: 'nora', cleared: 'empty' },
    ...{ ends: 'nora', has: undefined },
  },
  'no Cast here, nora opened, the cleared fields missing': {
    ...{ there: 'mia', open: 'nora', cleared: 'missing' },
    ...{ ends: 'nora', has: undefined },
  },
  'no Cast here, nora opened, with her own face': {
    ...{ there: 'mia', open: 'nora', own: true },
    ...{ ends: 'nora', has: 'nora.png' },
  },
  'no Cast here, mia opened': { there: 'mia', open: 'mia', ends: 'mia', has: 'mias' },
  'no Cast there, nora opened, the cleared fields empty': {
    ...{ here: 'mia', open: 'nora', cleared: 'empty' },
    ...{ ends: 'nora', has: undefined },
  },
  'nora opened before the start': {
    ...{ here: 'mia', there: 'mia', open: 'nora', before: true },
    ...{ ends: 'nora', has: undefined },
  },
  // Opened here before the server's settings were saved: the newer side's Cast stays open (#716).
  'nora here, mia there': serverIs => ({
    here: 'nora',
    there: 'mia',
    ends: serverIs === 'newer' ? 'mia' : 'nora',
    has: serverIs === 'newer' ? 'mias' : undefined,
  }),
  'nora here with a face, mia there': serverIs => ({
    here: 'nora',
    set: NORAS,
    there: 'mia',
    ends: serverIs === 'newer' ? 'mia' : 'nora',
    has: serverIs === 'newer' ? 'mias' : 'picked.png',
  }),
  'a face picked, no Cast there and a loose face': {
    ...{ here: 'mia', pick: true },
    ...{ ends: 'mia', has: 'picked.png' },
  },
};

describe('a Cast keeps to her own face picture, look, place and seed over a start', () => {
  for (const serverIs of ['older', 'newer'] as const) {
    for (const [name, given] of Object.entries(ROWS)) {
      it(`${name}: the server's settings ${serverIs}`, async () => {
        const row = typeof given === 'function' ? given(serverIs) : given;
        const app = await start(serverIs, { activeCharacterId: row.here, ...row.set });
        if (row.own) {
          // (Her face picture is her look's.)
          const nora = app.cast.getCharacter('nora')!;
          const ipAdapter = { imageFilename: 'nora.png' };
          const looks = nora.looks!.map(look => ({ ...look, ipAdapter }));
          app.cast.upsertCharacter({ ...nora, looks });
        }
        const there = server.store.get('settings-cache') as { shared: Shared };
        const plain = Object.fromEntries(
          Object.entries(there.shared).filter(([key]) => !(key in NORAS))
        );
        server.store.set('settings-cache', {
          ...there,
          shared: { ...plain, activeCharacterId: row.there, ...MIAS },
        });
        const act = () => {
          if (row.pick) change(app, PICKED);
          if (!row.open) return;
          const opened: Shared = {
            ...shared(app),
            ...app.cast.applyCharacterRecord(app.cast.getCharacter(row.open)!),
          };
          for (const key of row.cleared ? FIELDS : []) {
            if (key === 'activeLookId' || key === 'activeCharacterDescriptor') continue;
            if (row.cleared === 'empty') opened[key] = undefined;
            else delete opened[key];
          }
          app.cache.saveSharedSettings(opened as never);
        };
        if (row.before) act();
        await startWhile(app, true, row.before ? () => {} : act);
        await app.sync.autoPushStorageDebounced();
        const sent = server.store.get('settings-cache') as { shared: Shared };
        for (const [where, now] of [
          ['here', shared(app) as Shared],
          ['on the server', sent.shared],
        ] as const) {
          assert.equal(now.activeCharacterId || undefined, row.ends, where);
          for (const key of FIELDS) {
            const note = `${key} ${where}`;
            // (Mia opened here has her record's look and words.)
            if (row.open === 'mia' && key.startsWith('active')) continue;
            if (row.has === 'mias') assert.equal(now[key], MIAS[key], note);
            else if (row.ends === 'nora') assert.notEqual(now[key], MIAS[key], note);
          }
          if (row.ends === 'nora' || row.pick)
            assert.equal(now.ipAdapterImageFilename, row.has, where);
        }
      });
    }
  }
});

describe('a browser without pictures: a link opens nora, mia is open on the server', () => {
  const noras: Shared = { ...PICKED, identityKind: 'instantid', lockedLocation: 'nora-place' };
  /** What the link does: nora opened, and noted as the link's. `had`: the Cast open here before. */
  async function linked(
    had: 'mia' | 'nora',
    opened: 'before' | 'during',
    set: Shared,
    link = true,
    elsewhere: (app: Modules) => void = () => {}
  ) {
    const app = await start('newer', { activeCharacterId: had, model: 'flux' });
    app.history.savePromptHistoryStore([]);
    const there = server.store.get('settings-cache') as { shared: Shared };
    server.store.set('settings-cache', {
      ...there,
      shared: {
        ...there.shared,
        ...MIAS,
        activeCharacterId: 'mia',
        model: 'qwen',
        sessionActiveLoraIds: ['mias'],
        sessionActiveLoraIdsByModel: { flux: ['server'], qwen: ['mias'] },
      },
    });
    const { noteCastFromLink } = await import('./linked-cast');
    const act = () => {
      const patch = { ...app.cast.applyCharacterRecord(app.cast.getCharacter('nora')!), ...set };
      if (link) noteCastFromLink(patch);
      change(app, patch);
    };
    elsewhere(app);
    if (opened === 'before') act();
    await startWhile(app, true, opened === 'during' ? act : () => {});
    await app.sync.autoPushStorageDebounced();
    const sent = server.store.get('settings-cache') as { shared: Shared };
    return [
      ['here', shared(app) as Shared],
      ['on the server', sent.shared],
    ] as const;
  }

  for (const had of ['mia', 'nora'] as const) {
    for (const opened of ['before', 'during'] as const) {
      const when = `${had} was open here, the link ${opened} the start`;
      it(`nora stays, with nothing of mia's: ${when}`, async () => {
        for (const [where, now] of await linked(had, opened, {})) {
          assert.equal(now.activeCharacterId, 'nora', where);
          for (const key of FIELDS) assert.notEqual(now[key], MIAS[key], `${key} ${where}`);
          // She brings no model or LoRAs of her own: those go on as they are.
          assert.equal(now.model, 'qwen', where);
          assert.deepEqual(now.sessionActiveLoraIds, ['mias'], where);
        }
      });

      it(`her own face, place and LoRAs stay: ${when}`, async () => {
        const set = { ...noras, sessionActiveLoraIds: ['noras'] };
        for (const [where, now] of await linked(had, opened, set)) {
          for (const key of Object.keys(noras)) assert.equal(now[key], noras[key], where);
          assert.deepEqual(now.sessionActiveLoraIds, ['noras'], where);
          const byModel = { flux: ['server'], qwen: ['noras'] };
          assert.deepEqual(now.sessionActiveLoraIdsByModel, byModel, where);
        }
      });
    }
  }

  it('nora was open here and removed on another device since: mia opens, here and there', async () => {
    const rows = await linked('nora', 'before', {}, true, app => {
      const mia = app.cast.getCharacter('mia')!;
      const at = Date.now() + 1000;
      server.store.set('studio-extras', {
        updatedAt: at,
        characters: [mia],
        characterRemovedIds: ['nora'],
        characterRemovedAt: { nora: at },
      });
    });
    const { getCharacter } = await import('../character/os');
    assert.equal(Boolean(getCharacter('nora')), false);
    for (const [where, now] of rows) {
      assert.equal(now.activeCharacterId, 'mia', where);
      for (const key of FIELDS) assert.equal(now[key], MIAS[key], `${key} ${where}`);
    }
  });

  it('no link: the server’s Cast opens, as before', async () => {
    for (const [where, now] of await linked('nora', 'before', {}, false)) {
      assert.equal(now.activeCharacterId, 'mia', where);
      for (const key of FIELDS) assert.equal(now[key], MIAS[key], `${key} ${where}`);
    }
  });
});

describe('"Merge" in the conflict window, another Cast open on each side', () => {
  for (const serverIs of ['older', 'newer'] as const) {
    it(`takes all that is a Cast's from the newer side: the server's settings ${serverIs}`, async () => {
      const app = await start(serverIs, { activeCharacterId: 'nora', ...NORAS });
      const there = server.store.get('settings-cache') as { shared: Shared };
      server.store.set('settings-cache', {
        ...there,
        shared: {
          activeCharacterId: 'mia',
          ipAdapterImageUrl: '/mia.png',
          lockedVariationSeed: 'm',
        },
      });
      await app.sync.applyStorageMerge({ 'settings-cache': 'merge' });
      const sent = server.store.get('settings-cache') as { shared: Shared };
      for (const now of [shared(app) as Shared, sent.shared]) {
        const has = (key: string) => now[key];
        if (serverIs === 'older') {
          assert.equal(has('activeCharacterId'), 'nora');
          for (const [key, value] of Object.entries(NORAS)) assert.equal(has(key), value, key);
          assert.equal(has('ipAdapterImageUrl'), undefined);
          assert.equal(has('lockedVariationSeed'), undefined);
        } else {
          assert.equal(has('activeCharacterId'), 'mia');
          assert.equal(has('ipAdapterImageUrl'), '/mia.png');
          assert.equal(has('lockedVariationSeed'), 'm');
          for (const [key, value] of Object.entries(NORAS)) assert.notEqual(has(key), value, key);
        }
      }
    });
  }
});

describe('LoRA strengths over a start', () => {
  const HERS = { bea: { strengthModel: 0.45 } };
  const ADAS = { ada: { strengthModel: 0.55 } };
  const BOTH = { ...ADAS, ...HERS };
  const strengths = (byModel: Shared, open: object = {}) => ({
    sessionLoraStrengthOverrides: open,
    sessionLoraStrengthOverridesByModel: byModel,
  });
  const own = { sessionActiveLoraIds: ['bea'], sessionActiveLoraIdsByModel: { flux: ['bea'] } };
  /** The strengths, here and on the server after a push. */
  async function kept(app: Modules, want: Shared) {
    await app.sync.autoPushStorageDebounced();
    const sent = server.store.get('settings-cache') as { shared: Shared };
    assert.deepEqual(shared(app).sessionLoraStrengthOverridesByModel, want, 'here');
    assert.deepEqual(sent.shared.sessionLoraStrengthOverridesByModel, want, 'on the server');
  }
  function onServer(patch: Shared) {
    const there = server.store.get('settings-cache') as { shared: Shared };
    server.store.set('settings-cache', { ...there, shared: { ...there.shared, ...patch } });
  }
  const [ONE, OTHER] = ['qwen-image-2512', 'flux-2-klein-9b'] as const;
  /** What a render on that model is queued with: the active LoRAs and their strengths. */
  async function rendersWith(model: typeof ONE | typeof OTHER) {
    const { resolveRuntimeForQueue } = await import('../comfyui/runtime-for-model');
    const active = resolveRuntimeForQueue(model).loraLibrary?.filter(lora => lora.enabled);
    return Object.fromEntries((active ?? []).map(lora => [lora.id, lora.strengthModel]));
  }
  async function withLibrary() {
    const { loadComfyUiSettings, saveComfyUiSettings } = await import('../comfyui/settings');
    const loraLibrary = ['ada', 'bea'].map(id => ({
      ...{ id, label: id, tokenValue: `${id}.safetensors`, enabled: false },
      ...{ strengthModel: 1, strengthClip: 1 },
    }));
    saveComfyUiSettings({ ...loadComfyUiSettings(), loraLibrary } as never);
  }
  const TWO_CASTS = {
    'one model for both Casts': {
      there: { model: ONE, ...strengths({ [ONE]: BOTH }, BOTH) },
      active: { [ONE]: ['ada', 'bea'] },
      opens: ONE,
      ends: { [ONE]: BOTH },
      open: BOTH,
      renders: [{ ada: 0.55, bea: 0.45 }, {}],
    },
    'a model each': {
      there: { model: ONE, ...strengths({ [ONE]: ADAS, [OTHER]: HERS }, ADAS) },
      active: { [ONE]: ['ada'], [OTHER]: ['bea'] },
      opens: OTHER,
      ends: { [ONE]: ADAS, [OTHER]: HERS },
      open: HERS,
      renders: [{ ada: 0.55 }, { bea: 0.45 }],
    },
  };
  for (const serverIs of ['older', 'newer'] as const) {
    for (const [name, row] of Object.entries(TWO_CASTS)) {
      for (const browser of ['used', 'new'] as const) {
        const what = `only the server has them, ${name}, a ${browser} browser`;
        it(`${what}, another Cast opened with her own face and LoRA: ${serverIs}`, async () => {
          const app = await start(serverIs, { activeCharacterId: 'mia', model: ONE });
          if (browser === 'new') app.history.savePromptHistoryStore([]);
          onServer({
            ...{ ...MIAS, ...row.there, sessionActiveLoraIds: row.active[ONE] },
            sessionActiveLoraIdsByModel: row.active,
          });
          const ids = (row.active as Record<string, string[]>)[row.opens];
          await startWhile(app, true, () =>
            change(app, {
              ...{ activeCharacterId: 'nora', ...PICKED, model: row.opens },
              ...{ sessionActiveLoraIds: ids, sessionActiveLoraIdsByModel: { [row.opens]: ids } },
            })
          );
          await kept(app, row.ends);
          assert.equal(shared(app).activeCharacterId, 'nora');
          assert.equal(shared(app).model, row.opens);
          const sent = server.store.get('settings-cache') as { shared: Shared };
          assert.deepEqual(shared(app).sessionLoraStrengthOverrides, row.open);
          assert.deepEqual(sent.shared.sessionLoraStrengthOverrides, row.open);
          await withLibrary();
          assert.deepEqual(await rendersWith(row.opens), row.renders[row.opens === ONE ? 0 : 1]);
          if (browser === 'used' && row.opens !== ONE)
            assert.deepEqual(await rendersWith(ONE), row.renders[0]);
        });
      }
    }
    it(`only this browser has them: the server's settings ${serverIs}`, async () => {
      const mine = { ...own, ...strengths({ flux: BOTH }, BOTH) };
      const app = await start(serverIs, { activeCharacterId: 'mia', model: 'flux', ...mine });
      onServer(strengths({}));
      await startWhile(app, true, () => {});
      await kept(app, { flux: BOTH });
    });
    it(`a new browser, the server's older settings have only the flat field: ${serverIs}`, async () => {
      const app = await start(serverIs, { activeCharacterId: 'mia', model: ONE });
      app.history.savePromptHistoryStore([]);
      onServer({
        sessionLoraStrengthOverrides: BOTH,
        sessionLoraStrengthOverridesByModel: undefined,
      });
      await startWhile(app, true, () => {});
      await kept(app, { [ONE]: BOTH });
      assert.deepEqual(shared(app).sessionLoraStrengthOverrides, BOTH);
    });
    it(`a model's last one cleared in an ordinary session stays cleared: ${serverIs}`, async () => {
      const mine = { ...own, ...strengths({ flux: HERS }, HERS) };
      const app = await start(serverIs, { activeCharacterId: 'mia', model: 'flux', ...mine });
      await startWhile(app, true, () => {});
      change(app, strengths({}));
      await kept(app, {});
      assert.deepEqual(shared(app).sessionLoraStrengthOverrides, {});
    });
    it(`the server's older settings have only the flat field, a LoRA picked meanwhile: ${serverIs}`, async () => {
      const app = await start(serverIs, { activeCharacterId: 'mia', model: ONE });
      onServer({
        sessionLoraStrengthOverrides: BOTH,
        sessionLoraStrengthOverridesByModel: undefined,
      });
      await startWhile(app, true, () =>
        change(app, { ...own, ...strengths({ [OTHER]: HERS }, {}) })
      );
      await kept(app, { [ONE]: BOTH, [OTHER]: HERS });
      assert.deepEqual(shared(app).sessionLoraStrengthOverrides, BOTH);
    });
    it(`a model's last one cleared during the wait stays cleared: ${serverIs}`, async () => {
      const mine = { ...own, ...strengths({ flux: HERS }, HERS) };
      const app = await start(serverIs, { activeCharacterId: 'mia', model: 'flux', ...mine });
      await startWhile(app, true, () => change(app, strengths({})));
      await kept(app, {});
    });
    for (const browser of ['used', 'new'] as const) {
      for (const [what, set] of [
        ['one of the server’s two changed', { bea: { strengthModel: 0.9 } }],
        ['one set for another LoRA of the model', { eve: { strengthModel: 0.9 } }],
      ] as const) {
        it(`a ${browser} browser without any, ${what}: the others stay: ${serverIs}`, async () => {
          const app = await start(serverIs, { activeCharacterId: 'mia', model: 'flux' });
          if (browser === 'new') app.history.savePromptHistoryStore([]);
          onServer(strengths({ flux: BOTH }, BOTH));
          await startWhile(app, true, () =>
            change(app, { ...own, ...strengths({ flux: set }, set) })
          );
          await kept(app, { flux: { ...BOTH, ...set } });
          assert.deepEqual(shared(app).sessionLoraStrengthOverrides, { ...BOTH, ...set });
        });
      }
    }
    it(`one of a model's two cleared during the wait stays cleared: ${serverIs}`, async () => {
      const mine = { ...own, ...strengths({ flux: BOTH }, BOTH) };
      const app = await start(serverIs, { activeCharacterId: 'mia', model: 'flux', ...mine });
      await startWhile(app, true, () => change(app, strengths({ flux: HERS }, HERS)));
      await kept(app, { flux: HERS });
    });
  }
});

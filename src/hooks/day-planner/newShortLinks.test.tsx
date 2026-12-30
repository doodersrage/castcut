/**
 * Short's links that start something by themselves: once, whatever is opened again after. The real
 * page hooks and the real board-and-script sync run here; only ComfyUI, the encoder and the router
 * are stood in for. The router changes the address a moment later, as Next's does.
 */
import assert from 'node:assert/strict';
import { after, before, beforeEach, describe, it, mock } from 'node:test';
import { act, createElement } from 'react';
import { useDayShortSync } from '../../components/day-planner/useDayShortSync';
import { createBlankCharacter, loadCharacters, saveCharacters } from '../../lib/character/os';
import { normalizeDayShortLink, saveDayAsShort } from '../../lib/day/scene-links';
import { loadSceneScriptStore } from '../../lib/day/scene-script-store-client';
import * as realAssemble from '../../lib/film/character-film-assemble-lazy';
import { DEFAULT_DAY_TOOL_CACHE, DEFAULT_SCENE_TOOL_CACHE } from '../../lib/play/settings';
import {
  loadSettingsCache,
  loadToolSettings,
  saveSharedSettings,
  saveToolSettings,
} from '../../lib/settings/cache';
import { resetBrowserStorageCache } from '../../lib/storage/browser-storage';
import * as realActions from '../usePromptResultActions';

const address = { pathname: '/day', search: '', hash: '', href: '' };
const go = (href: string) => {
  const [pathname, query = ''] = href.split('?');
  Object.assign(address, { pathname, search: query && `?${query}`, href: `http://localhost${href}` });
};
let sent = 0;
let comfyUp = false;
/** Holds the answer to whether ComfyUI is there. */
let health: Promise<void> | undefined;
/** The test holds something back that the link waits for. */
let held = false;
/** The films Short cut by itself: the pictures of each. */
let films: string[][] = [];
/** The encoder makes the film, but it isn't kept yet. */
let makes = false;
/** The cut each film was saved to the Cast with: its pictures, in order. */
let savedWith: (string[] | undefined)[] = [];
/** The same one on every draw, as Next's is. */
const router = {
  push() {},
  replace: (href: string) => void setTimeout(() => go(href), 5),
  prefetch() {},
};
mock.module('next/navigation', {
  namedExports: {
    useRouter: () => router,
    usePathname: () => '/day',
    useSearchParams: () => new URLSearchParams(address.search),
  },
});
mock.module('../usePromptResultActions', {
  namedExports: {
    usePromptResultActions: (input: Parameters<typeof realActions.usePromptResultActions>[0]) => ({
      ...realActions.usePromptResultActions(input),
      sendComfyUi: async () => `job-${(sent += 1)}`,
    }),
  },
});

mock.module('../../lib/film/character-film-assemble-lazy', {
  namedExports: {
    ...realAssemble,
    assembleAndStampFilm: async ({ shots }: { shots: { url: string }[] }) => {
      films.push(shots.map(shot => shot.url));
      if (!makes) throw new Error('Not made in this test.');
      const cutRecipe = { version: 1, shots: shots.map(shot => ({ ...shot })) };
      return { blob: new Blob(['a film']), filename: 'a.mp4', persisted: false, cutNotes: [], cutRecipe };
    },
    downloadFilmBlob: () => {},
    stampAssembledFilm: async ({ cutRecipe }: { cutRecipe?: { shots: { url: string }[] } }) => {
      savedWith.push(cutRecipe?.shots.map(shot => shot.url));
      return { persisted: true, entryId: 'saved' };
    },
  },
});

type Hook = typeof import('../useDayPlannerToolOrchestration').useDayPlannerToolOrchestration;
let useShort: Hook;
let createRoot: typeof import('react-dom/client').createRoot;
let root: ReturnType<typeof createRoot> | null = null;
let short: ReturnType<Hook>;
const show = (vm: ReturnType<Hook>) => void (short = vm);
function ShortPage() {
  const vm = useShort('day');
  show(vm);
  useDayShortSync({
    character: vm.character,
    toolSettings: vm.toolSettings,
    slots: vm.slots,
    stills: vm.stills,
    link: normalizeDayShortLink(vm.toolSettings.shortLink),
    updateDay: vm.updateToolSettings,
  });
  return null;
}
const waitOnce = (ms: number) =>
  act(async () => {
    await new Promise(done => setTimeout(done, ms));
  });
/** In short steps: the page draws what a timer set only at the end of each. */
const wait = async (ms: number) => {
  const until = Date.now() + ms;
  do await waitOnce(Math.min(200, Math.max(1, until - Date.now())));
  while (Date.now() < until);
};
/** What the page is doing, by what it shows and what its address still asks for: null when nothing. */
const shortWorks = (search: string) => {
  if (!short.character) return 'loading its Cast';
  if (short.busy) return 'busy';
  if (short.writingTomorrow) return 'writing the next day';
  if (short.assemblingFilm) return 'cutting a film';
  if (/queueing/.test(short.filmStatus ?? '')) return short.filmStatus;
  return /[?&](remix|autoqueue)=1/.test(search) ? `asked for by its address, ${search}` : null;
};
/**
 * Waits until the page has done what it was asked, and does nothing for 8 ticks on end, however slow
 * the machine is: that nothing was sent says nothing while it is still at work. Fails after 15 s.
 */
const untilDone = async (works: () => string | null, tick: () => Promise<unknown>) => {
  const end = performance.now() + 15_000;
  for (let quiet = 0; quiet < 8; quiet += 1) {
    await tick();
    const now = works();
    if (now) quiet = -1;
    assert.ok(!now || performance.now() < end, `After 15 s the page is still at work: ${now}`);
  }
};
const done = () => untilDone(() => shortWorks(held ? '' : address.search), () => wait(20));
async function open(href = `${address.pathname}${address.search}`) {
  go(href);
  const container = Object.assign(new EventTarget(), {
    nodeType: 1,
    nodeName: 'DIV',
    tagName: 'DIV',
    namespaceURI: 'http://www.w3.org/1999/xhtml',
    ownerDocument: document,
  });
  root = createRoot(container as never);
  await act(async () => root!.render(createElement(ShortPage)));
  await done();
}
async function leave() {
  await act(async () => root?.unmount());
  root = null;
}
const reload = async () => {
  await leave();
  resetBrowserStorageCache();
  await open();
};

before(async () => {
  const kept = new Map<string, string>();
  const storage = {
    getItem: (key: string) => kept.get(key) ?? null,
    setItem: (key: string, value: string) => void kept.set(key, value),
    removeItem: (key: string) => void kept.delete(key),
    clear: () => kept.clear(),
  };
  const view = Object.assign(new EventTarget(), {
    localStorage: storage,
    sessionStorage: { ...storage, getItem: () => null, setItem: () => undefined },
    location: address,
    history: { replaceState: (_state: unknown, _title: string, href: string) => go(href) },
    navigator,
    HTMLIFrameElement: class {},
    matchMedia: () => ({ matches: false, addEventListener() {}, removeEventListener() {} }),
    setTimeout: (run: () => void, ms?: number) => setTimeout(run, ms).unref(),
    setInterval: (run: () => void, ms?: number) => setInterval(run, ms).unref(),
    clearTimeout,
    clearInterval,
  });
  const doc = Object.assign(new EventTarget(), {
    nodeType: 9,
    nodeName: '#document',
    defaultView: view,
    activeElement: null,
    querySelector: () => null,
    visibilityState: 'visible',
    documentElement: { style: {}, dataset: {}, classList: { add() {}, remove() {}, toggle() {} } },
    createElement: () => ({ style: {}, setAttribute() {}, appendChild() {} }),
  });
  Object.assign(view, { window: view, document: doc });
  Object.defineProperty(globalThis, 'window', { configurable: true, value: view });
  Object.defineProperty(globalThis, 'document', { configurable: true, value: doc });
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true, BroadcastChannel: undefined });
  globalThis.fetch = (async (url: unknown) => {
    // (A cutout that is never done.)
    if (String(url).includes('plate.png')) await new Promise(() => {});
    if (!String(url).startsWith('/api/health')) return new Response('{}');
    await health;
    return new Response(JSON.stringify({ comfyui: { ok: comfyUp } }));
  }) as typeof fetch;
  await import('../../lib/play/features');
  // No server to start from: the start is over.
  (await import('../../lib/storage/sync-status')).noteStartupPull(true);
  ({ createRoot } = await import('react-dom/client'));
  useShort = (await import('../useDayPlannerToolOrchestration')).useDayPlannerToolOrchestration;
});

const MOMENTS = ['morning', 'night'] as const;
const words = () => short.slots.map(slot => slot.sceneHints ?? '');
const type = async (text: string) => {
  await act(async () => short.updateSlot(short.slots[0]!.id, { sceneHints: text }));
  await wait(20);
};
beforeEach(async () => {
  await leave();
  window.localStorage.clear();
  resetBrowserStorageCache();
  sent = 0;
  films = [];
  makes = false;
  savedWith = [];
  comfyUp = false;
  health = undefined;
  held = false;
  saveCharacters(['ada', 'bea'].map(id => ({ ...createBlankCharacter(id), id, name: id })));
  saveSharedSettings({ ...loadSettingsCache().shared, activeCharacterId: 'ada' });
  saveToolSettings('day', {
    ...DEFAULT_DAY_TOOL_CACHE,
    isolateSubject: false,
    autoReviewStills: false,
    bestOfTwoHardPoses: false,
    dayLength: MOMENTS.length,
    stillsCharacterId: 'ada',
    slots: MOMENTS.map(id => ({ id, label: id, location: 'kitchen', sceneHints: `old ${id}` })),
    stills: MOMENTS.map(slotId => ({ slotId, status: 'completed', promptId: `old-${slotId}`, imageUrl: `/old-${slotId}.png` })),
  } as never);
});
after(leave);


/** The board's own writing into its script, and the settings', are done. */
const SYNCED = 1900;
const query = () => Object.fromEntries(new URLSearchParams(address.search));

for (const path of ['/day', '/m/day']) {
  const link = (more: string) => `${path}?character=ada&from=look&${more}`;
  describe(`A link to ${path} starts what it asks for once`, () => {
    for (const up of [true, false])
      for (const theme of ['', '&theme=workday'])
        for (const queue of ['&autoqueue=1', ''])
          it(`Same look, new short${theme && ', themed'}${queue && ', queued'}, ComfyUI ${up ? 'on' : 'off'}: opened again it is the same short`, async () => {
            comfyUp = up;
            const href = link(`remix=1${theme}${queue}`);
            await open(href);
            const jobs = sent;
            if (!jobs) assert.notEqual(words()[1], 'old night');
            assert.equal(jobs > 0, up && Boolean(queue));
            await type('typed after');
            const made = words();
            await wait(SYNCED);
            for (let times = 0; times < 2; times += 1) {
              await reload();
              await done();
              assert.deepEqual([words(), sent], [made, jobs]);
            }
            assert.deepEqual(query(), { character: 'ada', from: 'look', autocut: '1' });
            // The link pressed again is a new one.
            await leave();
            await open(href);
            if (jobs) assert.ok(sent > jobs);
            else assert.equal(words().includes('typed after'), false);
          });

    it('opened again before ComfyUI has answered: the same short', async () => {
      const answer = Promise.withResolvers<void>();
      health = answer.promise;
      held = true;
      await open(link('remix=1&autoqueue=1'));
      await type('typed after');
      const made = words();
      await reload();
      assert.deepEqual(words(), made);
      held = false;
      await act(async () => answer.resolve());
      await done();
      assert.deepEqual([words(), sent], [made, 0]);
    });

    it('another page opened before its stills are queued: that page’s address stays', async () => {
      const answer = Promise.withResolvers<void>();
      health = answer.promise;
      held = true;
      comfyUp = true;
      await open(link('remix=1&autoqueue=1'));
      go('/cut?from=day');
      held = false;
      await act(async () => answer.resolve());
      await done();
      assert.ok(sent > 0);
      assert.deepEqual([address.pathname, address.search], ['/cut', '?from=day']);
    });

    it('the starter film: its stills are queued once', async () => {
      comfyUp = true;
      await open(`${path}?character=ada&starter=1&autoqueue=1`);
      const jobs = sent;
      assert.ok(jobs > 0);
      await type('typed after');
      const made = words();
      await wait(SYNCED);
      await reload();
      assert.deepEqual([words(), sent], [made, jobs]);
      assert.deepEqual([query(), films], [{ character: 'ada', starter: '1', autocut: '1' }, []]);
    });

    for (const ask of ['autocut=1', 'starter=1'])
      it(`${ask}, every still there: the film is cut once`, async () => {
        await open(`${path}?character=ada&${ask}`);
        await done();
        assert.deepEqual(films, [['/old-morning.png', '/old-night.png']]);
        await reload();
        await done();
        assert.equal(films.length, 1);
        assert.deepEqual(query(), { character: 'ada' });
      });

    it('Save film to Cast: with the shots it was cut from, though the board changed since', async () => {
      makes = true;
      await open(`${path}?character=ada&autocut=1`);
      await done();
      const cut = ['/old-morning.png', '/old-night.png'];
      assert.deepEqual(films, [cut]);
      const stills = MOMENTS.map(slotId => ({ slotId, status: 'completed' as const, promptId: `new-${slotId}`, imageUrl: `/new-${slotId}.png` }));
      await act(async () => short.updateToolSettings({ stills, stillsCharacterId: 'ada' }));
      await act(async () => short.saveFilmToCast());
      await done();
      assert.deepEqual(savedWith, [cut]);
    });

    it('Same look, new short: its film is cut once its stills are there, and not again', async () => {
      await open(link('remix=1'));
      assert.equal(films.length, 0);
      const stills = MOMENTS.map(slotId => ({ slotId, status: 'completed' as const, promptId: `new-${slotId}`, imageUrl: `/new-${slotId}.png` }));
      await act(async () => short.updateToolSettings({ stills, stillsCharacterId: 'ada' }));
      await done();
      assert.deepEqual(films, [['/new-morning.png', '/new-night.png']]);
      await reload();
      await done();
      assert.equal(films.length, 1);
    });
  });
}

const day = () => loadToolSettings('day', DEFAULT_DAY_TOOL_CACHE);
/** Every script as stored, each with its Shots: their words, takes and stills. */
const scripts = () => {
  const scenes = loadToolSettings('scene', DEFAULT_SCENE_TOOL_CACHE).scenes ?? [];
  const all = loadSceneScriptStore().scripts.map(script => ({
    script,
    shots: scenes.filter(scene => scene.fromScript?.scriptId === script.id),
  }));
  return JSON.parse(JSON.stringify(all)) as typeof all;
};
/** The Short on the board has a script; one of its moments has no still yet. */
const withScript = () => {
  saveToolSettings('day', {
    dayLength: 3,
    slots: [
      ...day().slots!,
      { id: 'afternoon', label: 'afternoon', location: 'kitchen', sceneHints: 'old afternoon' },
    ],
  } as never);
  const made = saveDayAsShort({ day: day(), castId: 'ada', leadName: 'ada' });
  assert.ok('link' in made);
  saveToolSettings('day', { shortLink: made.link } as never);
  return made.link.scriptId;
};
const cast = async (id: string) => {
  await leave();
  saveSharedSettings({ ...loadSettingsCache().shared, activeCharacterId: id });
  await open(address.pathname);
  await wait(SYNCED);
};
const WAYS: Array<[string, () => unknown]> = [
  ['Next short', () => act(async () => short.startTomorrow())],
  ['Same look', () => act(async () => short.remixSameLookDay())],
  ['a theme', () => act(async () => short.remixThemeDay('workday'))],
  ...['', '&theme=workday'].map((theme): [string, () => unknown] => [
    `the link${theme && ', themed'}`,
    async () => {
      await leave();
      await open(`${address.pathname}?character=ada&from=look&remix=1${theme}&autoqueue=1`);
    },
  ]),
];
describe('A new short leaves the last one’s script as it is', () => {
  for (const [path, up] of [
    ['/day', true],
    ['/m/day', false],
  ] as const)
      for (const [name, start] of WAYS)
        it(`${name}, ${path}, ComfyUI ${up ? 'on' : 'off'}`, async () => {
          const old = withScript();
          comfyUp = up;
          await open(path);
          await wait(SYNCED);
          const before = scripts();
          assert.equal(before.length, 1);
          for (const what of ['old morning', 'old-morning', 'old night', 'old-night', 'old afternoon'])
            assert.ok(JSON.stringify(before[0]!.shots).includes(what), what);
          const kept = () => scripts().find(({ script }) => script.id === old);
          await start();
          assert.equal(day().shortLink, undefined);
          await wait(SYNCED);
          assert.deepEqual(kept(), before[0]);
          await type('typed after');
          await wait(SYNCED);
          const [board, link] = [words(), day().shortLink?.scriptId];
          const settled = () => {
            assert.deepEqual(kept(), before[0]);
            const own = scripts().filter(({ script }) => script.id !== old && script.castId === 'ada');
            assert.deepEqual(own.map(({ script }) => script.id), [link]);
            assert.match(JSON.stringify(own[0]!.shots), /typed after/);
            assert.deepEqual(words(), board);
          };
          settled();
          await reload();
          await wait(SYNCED);
          settled();
          await cast('bea');
          assert.deepEqual(kept(), before[0]);
          await cast('ada');
          settled();
        });

  for (const [name, start] of WAYS)
    it(`${name}, no script before: it gets one of its own`, async () => {
      await open('/day');
      await start();
      await type('typed after');
      await wait(SYNCED);
      assert.equal(scripts().length, 1);
      assert.match(JSON.stringify(scripts()[0]!.shots), /typed after/);
      assert.equal(day().shortLink?.scriptId, scripts()[0]!.script.id);
    });

  it('Same short, new outfit: still its script’s', async () => {
    const old = withScript();
    await open('/day');
    await act(async () => short.remixNewOutfitDay());
    await wait(SYNCED);
    assert.deepEqual([day().shortLink?.scriptId, scripts().length], [old, 1]);
    assert.deepEqual(words().sort(), ['old afternoon', 'old morning', 'old night']);
  });
});

const BEAS = MOMENTS.map(id => ({ id, label: id, location: 'hall', sceneHints: `bea ${id}` }));
const beasShort = () =>
  saveToolSettings('day', {
    parkedDays: {
      bea: {
        slots: BEAS,
        dayLength: BEAS.length,
        stills: BEAS.map(({ id: slotId }) => ({
          ...{ slotId, status: 'completed', promptId: `bea-${slotId}`, imageUrl: `/bea-${slotId}.png` },
        })),
        at: 1,
      },
    },
  } as never);
const shows = () => [words(), short.stills.map(still => still.imageUrl)];
const BEAS_BOARD = [BEAS.map(slot => slot.sceneHints), MOMENTS.map(id => `/bea-${id}.png`)];
describe('A link’s stills are for the Short it opened', () => {
  for (const path of ['/day', '/m/day'])
    for (const ask of ['starter=1', 'remix=1'])
      for (const up of [true, false]) {
        const begin = async () => {
          beasShort();
          const answer = Promise.withResolvers<void>();
          health = answer.promise;
          held = true;
          comfyUp = up;
          await open(`${path}?character=ada&${ask}&autoqueue=1`);
          return answer.resolve;
        };
        const what = `${path}, ${ask}, ComfyUI ${up ? 'on' : 'off'}`;
        it(`${what}: another Cast opened before it answers keeps their Short`, async () => {
          const answer = await begin();
          await act(async () => short.updateShared({ activeCharacterId: 'bea' }));
          await wait(50);
          assert.deepEqual(shows(), BEAS_BOARD);
          held = false;
          await act(async () => answer());
          await done();
          assert.deepEqual([shows(), sent], [BEAS_BOARD, 0]);
          assert.equal('autoqueue' in query(), false);
          assert.doesNotMatch(short.filmStatus ?? '', /offline/);
        });
        it(`${what}: the page left before it answers sends nothing`, async () => {
          const answer = await begin();
          await leave();
          answer();
          await new Promise(done => setTimeout(done, 100));
          assert.equal(sent, 0);
        });
      }

  it('another Cast opened while the cutout is waited for: theirs can be cut by itself after that', async () => {
    beasShort();
    const reference = { originalFilename: 'plate.png', originalUrl: '/plate.png' };
    saveCharacters(
      loadCharacters().map(one => {
        if (one.id !== 'ada') return one;
        return { ...one, reference, looks: one.looks?.map(look => ({ ...look, reference })) };
      })
    );
    saveToolSettings('day', { isolateSubject: true });
    held = true;
    comfyUp = true;
    await open('/day?character=ada&starter=1&autoqueue=1');
    assert.equal(query().autoqueue, '1');
    await act(async () => short.updateShared({ activeCharacterId: 'bea' }));
    await wait(50);
    assert.deepEqual([shows(), sent, 'autoqueue' in query()], [BEAS_BOARD, 0, false]);
    held = false;
    await act(async () => short.remixSameLookDay());
    await done();
    assert.ok(sent > 0);
    const stills = MOMENTS.map(slotId => ({
      ...{ slotId, status: 'completed' as const, promptId: `new-${slotId}`, imageUrl: `/new-${slotId}.png` },
    }));
    await act(async () => short.updateToolSettings({ stills, stillsCharacterId: 'bea' }));
    await done();
    assert.deepEqual(films, [['/new-morning.png', '/new-night.png']]);
  });

  for (const ask of ['starter=1', 'remix=1'])
    it(`${ask} for a Cast that isn’t open yet: theirs are made, the open one’s Short stays`, async () => {
      beasShort();
      comfyUp = true;
      await open(`/day?character=bea&${ask}&autoqueue=1`);
      await done();
      assert.ok(sent > 0);
      assert.deepEqual(films, []);
      assert.equal(words().some(text => text.startsWith('old')), false);
      const adas = day().parkedDays?.ada;
      assert.deepEqual(
        [adas?.slots?.map(slot => slot.sceneHints), adas?.stills?.map(still => still.imageUrl)],
        [MOMENTS.map(id => `old ${id}`), MOMENTS.map(id => `/old-${id}.png`)]
      );
    });
});

describe('A link that opens another Cast with an outfit or a look', () => {
  const LOOK = {
    ...{ version: 1, source: 'moodboard', characterId: 'bea', savedAt: Date.now() },
    ...{ locationNotes: 'cafe', moodNotes: 'dreamy', wardrobeId: 'kit-red' },
  };
  for (const ask of ['wardrobe=kit-red', 'from=look', 'from=look&wardrobe=kit-red'])
    for (const after of [0, SYNCED])
      it(`${ask}: each Cast’s cards stay their own${after ? ', written into their scripts too' : ''}`, async () => {
        beasShort();
        const session = window.sessionStorage as { getItem: (key: string) => string | null };
        const before = session.getItem;
        session.getItem = key => (/look/i.test(key) ? JSON.stringify(LOOK) : null);
        try {
          await open(`/day?character=bea&${ask}`);
          await wait(200 + after);
        } finally {
          session.getItem = before;
        }
        const cards = (board: { slots?: { sceneHints?: string; location?: string }[] } | undefined) =>
          board?.slots?.flatMap(slot => (slot.sceneHints ? [[slot.sceneHints, slot.location]] : []));
        assert.deepEqual(shows(), BEAS_BOARD);
        assert.deepEqual(cards(day()), BEAS.map(slot => [slot.sceneHints, slot.location]));
        assert.deepEqual(cards(day().parkedDays?.ada), MOMENTS.map(id => [`old ${id}`, 'kitchen']));
        // What the link brings is there: the outfit, and the look's notes.
        assert.equal(loadSettingsCache().shared.lockedWardrobeId, 'kit-red');
        if (ask.includes('look')) assert.match(day().notes ?? '', /dreamy/);
      });

  // The opened Cast's cards: one outfit picked by hand, and one the app picked or none at all.
  const HAND = { wardrobeId: 'kit-hand', outfitByHand: true };
  const KEEP = 'Moments with clothes of their own keep them.';
  const openDressed = async (href: string, look: object, night: object, oldNotice: boolean) => {
    const cards = BEAS.map((slot, at) => ({ ...slot, ...(at ? night : HAND) }));
    beasShort();
    saveToolSettings('day', {
      slots: MOMENTS.map(id => ({ id, label: id, location: 'kitchen', sceneHints: `old ${id}`, ...HAND })),
      // The notice is about Ada's cards.
      ...(oldNotice ? { outfitHandoffKept: { slotIds: [...MOMENTS], at: 1 } } : {}),
      parkedDays: { bea: { ...day().parkedDays!.bea!, slots: cards } },
    } as never);
    const session = window.sessionStorage as { getItem: (key: string) => string | null };
    const before = session.getItem;
    session.getItem = key => (/look/i.test(key) ? JSON.stringify({ ...LOOK, ...look }) : null);
    let said: string | null;
    try {
      await open(href);
      said = short.filmStatus;
      await wait(SYNCED);
    } finally {
      session.getItem = before;
    }
    const worn = (slots: { sceneHints?: string; wardrobeId?: string }[]) =>
      slots.map(slot => [slot.sceneHints, slot.wardrobeId]);
    for (const slots of [short.slots, day().slots!]) assert.deepEqual(worn(slots), worn(cards));
    return said;
  };
  const AUTO = { wardrobeId: 'kit-auto', wardrobeAuto: true };
  for (const path of ['/day', '/m/day']) {
    const link = `${path}?character=bea&`;
    for (const ask of ['wardrobe=kit-red', 'from=look'])
      it(`${link}${ask}: their outfits stay, and the notice about the last Cast’s cards goes`, async () => {
        await openDressed(link + ask, {}, AUTO, true);
        assert.deepEqual(short.differingSlotIds, [...MOMENTS]);
        assert.deepEqual([short.handoffKeptSlotIds, day().outfitHandoffKept], [[], undefined]);
      });
    for (const [look, status] of [
      [{}, 'Outfit and notes set.'],
      [{ wardrobeId: undefined }, 'Notes set.'],
      [{ locationNotes: '', moodNotes: '' }, 'Outfit set.'],
    ] as const)
      it(`${link}from=look: their outfits stay, and it says “${status}”`, async () => {
        assert.equal(await openDressed(`${link}from=look`, look, AUTO, false), `${status} ${KEEP}`);
      });
    for (const ask of ['wardrobe=kit-red', 'from=look'])
      it(`${link}${ask}: a card with no outfit of its own wears the one brought`, async () => {
        await openDressed(link + ask, {}, {}, false);
        assert.equal(loadSettingsCache().shared.lockedWardrobeId, 'kit-red');
        assert.deepEqual(short.differingSlotIds, ['morning']);
      });
  }
});

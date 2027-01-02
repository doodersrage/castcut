/**
 * A new take asked for on one Shot, and another Shot opened before it is queued: the real Shot
 * hooks, run by React with their effects on a page with no elements. Only the queue is a stand-in:
 * it holds each job back until the test takes it. Short's own takes, last, on the same page.
 */
import assert from 'node:assert/strict';
import { after, before, beforeEach, describe, it, mock } from 'node:test';
import { act, createElement } from 'react';
import { useDayShortSync } from '../../components/day-planner/useDayShortSync';
import * as realActions from '../usePromptResultActions';
import * as realAnimate from './day-animate-run';
import * as realRequeue from '../../lib/comfyui/requeue';
import * as realDressing from '../../lib/day/dress-plate-client';
import * as realWiden from '../../lib/film/widen-client';
import * as realNarration from '../../lib/film/narration-client';
import * as realAngles from '../../lib/film/angles-client';
import * as realReview from '../../lib/day/still-review';
import * as realPoseCheck from '../../lib/day/pose-check';
import * as realThumbs from '../../lib/wardrobe/garment-thumbs';
import { clearSystemTrayMessages, getSystemTrayMessages } from '../../lib/app/system-tray-messages';
import {
  applyCharacterRecordFresh,
  createBlankCharacter,
  saveCharacters,
} from '../../lib/character/os';
import type { DaySlot } from '../../lib/day/planner';
import { pressedBoard } from '../../lib/day/pressed-board';
import { normalizeDayShortLink } from '../../lib/day/scene-links';
import { scriptsCacheOf } from '../../lib/day/scene-script-store';
import { applySceneScriptsPatch, loadSceneScriptStore } from '../../lib/day/scene-script-store-client';
import { addScriptPatch, removeScriptPatch, type SavedScript } from '../../lib/day/scene-scripts';
import { openScenePatch, type SavedScene, type SceneToolCache } from '../../lib/day/scenes';
import { loadComfyGallery, saveComfyGallery } from '../../lib/gallery/comfyui-gallery';
import * as galleryStore from '../../lib/gallery/db-store';
import {
  DEFAULT_DAY_TOOL_CACHE,
  DEFAULT_SCENE_TOOL_CACHE,
  type DayToolCache,
} from '../../lib/play/settings';
import {
  loadSettingsCache,
  loadToolSettings,
  saveSharedSettings,
  saveToolSettings,
  SETTINGS_CACHE_KEY,
} from '../../lib/settings/cache';
import { resetBrowserStorageCache } from '../../lib/storage/browser-storage';
import { scriptsNotOnServer } from '@/lib/day/__tests__/scripts-not-on-server';

mock.module('next/navigation', {
  namedExports: {
    useRouter: () => ({ push() {}, replace() {}, prefetch() {} }),
    usePathname: () => '/scene',
    useSearchParams: () => new URLSearchParams(),
  },
});
type Sent = {
  id: string;
  take: () => void;
  refuse: () => void;
  /** As the real queue refuses: nothing thrown, and no job id. */
  none: () => void;
  asked: unknown[];
};
let sent: Sent[] = [];
/** The Gallery outlives a test: job ids are a test's own. */
let test = 0;
/** Holds a job back while its pictures are uploaded, before it is posted. */
let uploads: Promise<void> | null = null;
const sendComfyUi = async (...asked: unknown[]) => {
  await uploads;
  if ((asked[3] as { stillWanted?: () => boolean } | undefined)?.stillWanted?.() === false) return;
  const { promise, resolve, reject } = Promise.withResolvers<string | undefined>();
  const id = `new-${test}-${sent.length + 1}`;
  sent.push({ id, asked, take: () => resolve(id), none: () => resolve(undefined), refuse: () => reject(new Error('It broke.')) });
  return promise;
};
/** Holds a take back early on: what it is made from is then still to be read. */
let clothesRead: Promise<void> | null = null;
mock.module('../../lib/wardrobe/garment-thumbs', {
  namedExports: {
    ...realThumbs,
    loadWardrobeGarmentThumbManifest: async () => {
      await clothesRead;
      return realThumbs.loadWardrobeGarmentThumbManifest();
    },
  },
});
/** Holds back a still widened to 16:9. */
let widening: Promise<void> | null = null;
mock.module('../../lib/film/widen-client', {
  namedExports: {
    ...realWiden,
    stillIsWide: async () => false,
    widenStillForFilm: async () => {
      await widening;
      return '/widened.png';
    },
  },
});
/** Holds back a narration line read aloud, a moment's close-ups, or a dub's lines. */
let made: Promise<void> | null = null;
mock.module('../../lib/film/narration-client', {
  namedExports: {
    ...realNarration,
    renderNarrationLine: async () => {
      await made;
      return '/late-narration.wav';
    },
  },
});
mock.module('../../lib/film/angles-client', {
  namedExports: {
    ...realAngles,
    makeFilmAngles: async () => {
      await made;
      return [{ kind: 'face', imageUrl: '/late-face.png' }];
    },
  },
});
/** What Auto-review says of a take, and the pose check, once a test has them say something. */
let verdict: Promise<'reroll' | 'flag'> | null = null;
mock.module('../../lib/day/still-review', {
  namedExports: {
    ...realReview,
    reviewStill: async (...asked: Parameters<typeof realReview.reviewStill>) => {
      if (!verdict) return realReview.reviewStill(...asked);
      // (Only of the takes made here, not of the other Cast's finished stills.)
      const ours = asked[0].imageUrl.includes('new-');
      const decision = { action: ours ? await verdict : 'keep', reasons: ['hands'], warnings: [] };
      const report = { flags: [] };
      return { decision, report, poseMatch: null, faceMatch: null, detectedPeople: [], checks: {} };
    },
  },
});
let poseVerdict: Promise<void> | null = null;
mock.module('../../lib/day/pose-check', {
  namedExports: {
    ...realPoseCheck,
    checkTakePose: async (...asked: Parameters<typeof realPoseCheck.checkTakePose>) => {
      if (!poseVerdict) return realPoseCheck.checkTakePose(...asked);
      await poseVerdict;
      const redo = { reason: 'realism' };
      return { kind: 'checked', checks: {}, decision: { redo: true }, realism: { rating: 2 }, redo };
    },
  },
});
/** Holds a clip back at its start. */
let clipRead: Promise<void> | null = null;
mock.module('./day-animate-run', {
  namedExports: {
    ...realAnimate,
    runDayAnimate: async (...asked: Parameters<typeof realAnimate.runDayAnimate>) => {
      await clipRead;
      return realAnimate.runDayAnimate(...asked);
    },
  },
});
/** The Cast dressed for a take: what for, once a test has it ready at once. */
let dressed: unknown[] | null = null;
mock.module('../../lib/day/dress-plate-client', {
  namedExports: {
    ...realDressing,
    ensureDayDressPlate: async (...asked: Parameters<typeof realDressing.ensureDayDressPlate>) => {
      if (!dressed) return realDressing.ensureDayDressPlate(...asked);
      dressed.push(asked[0]);
      return { entry: { filename: 'dressed.png', imageUrl: '/dressed.png' }, fresh: false };
    },
  },
});
mock.module('../usePromptResultActions', {
  namedExports: {
    usePromptResultActions: (config: Parameters<typeof realActions.usePromptResultActions>[0]) => ({
      ...realActions.usePromptResultActions(config),
      sendComfyUi,
    }),
  },
});
mock.module('../../lib/comfyui/requeue', {
  namedExports: {
    ...realRequeue,
    requeueComfyJob: async () => ({ ok: true, promptId: await sendComfyUi() }),
  },
});

/** The clothes to pick from: loaded once per run of the tests, held back by the first. */
const KITS = ['kit-1', 'kit-a', 'kit-b'].map(value => ({
  value,
  label: `Shirt and jeans ${value}`,
  group: 'Full outfits',
}));
const THUMBS = Object.fromEntries(
  KITS.map(({ value, label }) => [value, { file: `${value}.webp`, label, source: 'comfy' }])
);
const catalogLoads = Promise.withResolvers<void>();
const IDS_OF_DUB = [1, 2, 3, 4];

type Engine = ReturnType<
  typeof import('../useDayPlannerToolOrchestration').useDayPlannerToolOrchestration
>;
type Page = ReturnType<typeof import('./useScenePage').useScenePage>;
let useEngine: typeof import('../useDayPlannerToolOrchestration').useDayPlannerToolOrchestration;
/** How much of the Gallery is read. */
let galleryRead: 'part' | 'all' = 'all';
let usePage: typeof import('./useScenePage').useScenePage;
let createRoot: typeof import('react-dom/client').createRoot;
let root: ReturnType<typeof createRoot> | null = null;
let engine: Engine;
let page: Page;
const show = (vm: Engine, now: Page) => {
  engine = vm;
  page = now;
};
function ShotPage() {
  const vm = useEngine('scene');
  show(vm, usePage(vm as never));
  return null;
}

function ShortPage() {
  show(useEngine('day'), page);
  return null;
}

/** Short with what keeps it and its script in step. */
function SyncedShortPage() {
  const vm = useEngine('day');
  show(vm, page);
  const settings = vm.toolSettings as DayToolCache;
  useDayShortSync({
    character: vm.character,
    toolSettings: settings,
    slots: vm.slots,
    stills: vm.stills,
    link: normalizeDayShortLink(settings.shortLink),
    updateDay: vm.updateToolSettings as (patch: Partial<DayToolCache>) => void,
  });
  return null;
}

const settle = () => act(async () => void (await new Promise(done => setTimeout(done, 20))));
async function open(Page = ShotPage) {
  const container = Object.assign(new EventTarget(), {
    nodeType: 1,
    nodeName: 'DIV',
    tagName: 'DIV',
    namespaceURI: 'http://www.w3.org/1999/xhtml',
    ownerDocument: document,
  });
  root = createRoot(container as never);
  await act(async () => root!.render(createElement(Page)));
  await settle();
}
async function leave() {
  await act(async () => root?.unmount());
  root = null;
}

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
    location: { pathname: '/scene', search: '', hash: '', href: 'http://localhost/scene' },
    history: {
      replaceState: (_state: unknown, _title: string, href: string) => {
        const { search } = new URL(href, 'http://localhost');
        Object.assign(window.location, { search });
      },
    },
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
    documentElement: { style: {}, dataset: {} },
    createElement: () => ({ style: {}, setAttribute() {}, appendChild() {} }),
  });
  Object.assign(view, { window: view, document: doc });
  Object.defineProperty(globalThis, 'window', { configurable: true, value: view });
  Object.defineProperty(globalThis, 'document', { configurable: true, value: doc });
  // (An open channel to other tabs would keep the test process running.)
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true, BroadcastChannel: undefined });
  globalThis.fetch = (async (url: string) => {
    if (String(url).includes('/api/health')) return Response.json({ comfyui: { ok: true } });
    if (String(url).includes('wardrobe-thumbs')) return Response.json({ thumbs: THUMBS });
    if (String(url).includes('/api/dub-lines')) {
      await made;
      return Response.json({ lines: IDS_OF_DUB.map(id => `dubbed ${id}`) });
    }
    // The scripts that are gone here are gone on the server too.
    const script = scriptsNotOnServer(url);
    if (script) return script;
    if (!String(url).includes('type=clothing-options')) return new Response('{}');
    await catalogLoads.promise;
    return Response.json({ options: KITS });
  }) as typeof fetch;
  mock.module('@/lib/gallery/db-store', {
    namedExports: { ...galleryStore, galleryReadState: () => galleryRead },
  });
  await import('../../lib/play/features');
  // No server to start from: the start is over.
  (await import('../../lib/storage/sync-status')).noteStartupPull(true);
  ({ createRoot } = await import('react-dom/client'));
  useEngine = (await import('../useDayPlannerToolOrchestration')).useDayPlannerToolOrchestration;
  usePage = (await import('./useScenePage')).useScenePage;
});
beforeEach(async () => {
  await leave();
  window.localStorage.clear();
  resetBrowserStorageCache();
  clearSystemTrayMessages();
  sent = [];
  test += 1;
});
after(leave);

const shotOf = (id: string, { castId = 'mia', at = 'afternoon', slot = {} } = {}) => ({
  id,
  castId,
  name: `Shot ${id}`,
  createdAt: 1,
  updatedAt: 1,
  slot: {
    id: at,
    label: 'Afternoon',
    location: 'kitchen',
    sceneHints: `beat of ${id}`,
    line: `line of ${id}`,
    replyLine: `reply of ${id}`,
    ...slot,
  },
  takes: [{ id: `take-${id}`, promptId: `take-${id}`, imageUrl: `/${id}.png`, at: 1 }],
  keptTakeId: `take-${id}`,
});
type SavedPlate = NonNullable<ReturnType<typeof createBlankCharacter>['reference']>;
const PLATE = { isolatedUrl: '/mia.png', isolatedFilename: 'mia.png', isolated: true };
/** Mia's plate, for the one test that needs it. */
let plate: SavedPlate | undefined;
/** (A Cast is made up at random: the same ones for every test.) */
const CAST = ['Mia', 'Nora'].map(name => ({
  ...createBlankCharacter(name),
  id: name.toLowerCase(),
}));
const plateOf = (id: string) =>
  saveCharacters(
    CAST.map(entry => (entry.id === id ? { ...entry, reference: PLATE } : entry)) as never
  );
/** The page with Shot a open. */
const start = async (...shots: ReturnType<typeof shotOf>[]) => {
  saveSharedSettings({ ...loadSettingsCache().shared, activeCharacterId: 'mia' });
  saveCharacters([{ ...CAST[0]!, reference: plate }, CAST[1]!]);
  const cache = { ...DEFAULT_SCENE_TOOL_CACHE, scenes: shots } as unknown as SceneToolCache;
  saveToolSettings('scene', { ...cache, ...openScenePatch(cache, 'a') });
  await open();
};
const stored = () => loadToolSettings('scene', DEFAULT_SCENE_TOOL_CACHE);
const saved = (id: string) => stored().scenes?.find(scene => scene.id === id);
/** All of a Shot but its counters: its words, takes and what else it holds. */
const all = (scene: SavedScene | undefined) => {
  const { rev: _rev, updatedAt: _at, ...rest } = scene ?? ({} as SavedScene);
  return JSON.parse(JSON.stringify(rest)) as Partial<SavedScene>;
};
const job = (count: number) => `new-${test}-${count}`;
const takes = (id: string) => saved(id)?.takes.map(take => take.id);
const card = () => stored().stills?.filter(still => still.promptId).map(still => still.promptId);
const notices = () => getSystemTrayMessages().map(message => message.text);
const go = async (id: string) => {
  await act(async () => page.openScene(id));
  await settle();
};
/** (A page takes in what is stored once nothing was typed on it for half a second.) */
const quiet = () => new Promise(done => setTimeout(done, 520));
/** New take on the open Shot, on its way to the queue. */
const ask = async () => {
  const count = sent.length + 1;
  await act(async () => void engine.queueSlot(engine.slots[0]!));
  for (let tries = 0; tries < 60 && sent.length < count; tries += 1) await settle();
  assert.equal(sent.length, count, 'sent to the queue');
};
const queued = async (index = 0) => {
  await act(async () => sent[index]!.take());
  await settle();
};
const rendered = async (index = 0, more: object = {}) => {
  const id = sent[index]!.id;
  await act(async () => {
    saveComfyGallery([
      ...loadComfyGallery(),
      {
        id: `entry-${id}`,
        promptId: id,
        prompt: 'x',
        status: 'completed',
        createdAt: Date.now(),
        images: [{ filename: `${id}.png`, subfolder: '', type: 'output' }],
        imageUrls: [`/${id}.png`],
        ...more,
      },
    ] as never);
    window.dispatchEvent(new Event('comfyui-gallery-updated'));
  });
  await settle();
};
const inGallery = (index = 0) => loadComfyGallery().some(e => e.promptId === sent[index]!.id);
const GOES_TO_A = 'Another shot is open now: the new take goes to Shot a when it’s done.';

describe('a new take goes onto the Shot it was asked for', () => {
  // (First: the clothes load once.)
  it('the outfit picked for it is not put on the Shot opened meanwhile', async () => {
    // (A Cast with a plate is dressed from the clothes by itself. Its picture never
    // loads here, so the take gets no further than that.)
    plate = { isolatedUrl: '/mia.png', isolatedFilename: 'mia.png', isolated: true };
    await start(shotOf('a'), shotOf('b'));
    plate = undefined;
    await act(async () => void engine.queueSlot(engine.slots[0]!));
    await go('b');
    const before = JSON.stringify([stored().slots, saved('b')]);
    catalogLoads.resolve();
    for (let tries = 0; tries < 10; tries += 1) await settle();
    assert.equal(JSON.stringify([stored().slots, saved('b')]), before);
  });

  for (const [name, other] of [
    ['at the same time of day', shotOf('b')],
    ['at another time of day', shotOf('b', { at: 'night' })],
    ['of another Cast', shotOf('b', { castId: 'nora' })],
  ] as const)
    for (const kind of ['a take', 'an empty place'])
      it(`${kind}, another Shot ${name} opened meanwhile`, async () => {
        const place = kind === 'an empty place';
        await start(shotOf('a', place ? { slot: { placeOnly: true } } : {}), other);
        await ask();
        if (other.castId === 'mia') await go('b');
        else {
          await act(async () => engine.updateShared({ activeCharacterId: 'nora' }));
          await settle();
        }
        assert.equal(stored().activeSceneId, 'b');
        const [a, b, slots] = [all(saved('a')), all(saved('b')), JSON.stringify(stored().slots)];
        await queued();
        assert.deepEqual(all(saved('b')), b);
        assert.equal(JSON.stringify(stored().slots), slots);
        assert.deepEqual(card(), ['take-b']);
        await rendered();
        assert.deepEqual(takes('a'), ['take-a', job(1)]);
        assert.deepEqual(all({ ...saved('a')!, takes: saved('a')!.takes.slice(0, 1) }), a);
        assert.deepEqual(all(saved('b')), b);
        assert.deepEqual(notices(), [GOES_TO_A]);
      });

  it('opened again while it renders: on its card', async () => {
    await start(shotOf('a'), shotOf('b'));
    await ask();
    await go('b');
    await queued();
    await go('a');
    assert.deepEqual(card(), [job(1)]);
    await rendered();
    assert.deepEqual(takes('a'), ['take-a', job(1)]);
    assert.deepEqual(takes('b'), ['take-b']);
  });

  it('two takes, one for each Shot', async () => {
    await start(shotOf('a'), shotOf('b'));
    await ask();
    await go('b');
    await ask();
    await queued(0);
    await queued(1);
    assert.deepEqual(card(), [job(2)]);
    await rendered(0);
    await rendered(1);
    assert.deepEqual(takes('a'), ['take-a', job(1)]);
    assert.deepEqual(takes('b'), ['take-b', job(2)]);
    assert.equal(saved('a')?.slot.line, 'line of a');
  });

  it('two takes for one Shot, queued in the same moment', async () => {
    await start(shotOf('a'), shotOf('b'));
    await ask();
    await ask();
    await go('b');
    await act(async () => {
      sent[0]!.take();
      sent[1]!.take();
    });
    await settle();
    await rendered(0);
    await rendered(1);
    assert.deepEqual(takes('a'), ['take-a', job(1), job(2)]);
    assert.deepEqual(takes('b'), ['take-b']);
  });

  it('no Shot open by then: the notice doesn’t speak of another', async () => {
    await start(shotOf('a'));
    await ask();
    await act(async () => engine.updateShared({ activeCharacterId: 'nora' }));
    await settle();
    assert.equal(stored().activeSceneId, undefined);
    await queued();
    await rendered();
    assert.deepEqual(takes('a'), ['take-a', job(1)]);
    assert.deepEqual(notices(), ['The new take goes to Shot a when it’s done.']);
  });

  it('its Shot deleted meanwhile: on none, and said', async () => {
    await start(shotOf('a'), shotOf('b'));
    await ask();
    await act(async () => page.deleteScene('a'));
    await settle();
    const b = all(saved('b'));
    await queued();
    await rendered();
    assert.deepEqual(all(saved('b')), b);
    assert.equal(saved('a'), undefined);
    assert.ok(inGallery());
    assert.deepEqual(notices(), [
      'Shot a was deleted meanwhile, so its new take isn’t on a shot.',
    ]);
  });

  for (const at of ['afternoon', 'night'])
    it(`the page left and opened again on another Shot (${at})`, async () => {
      await start(shotOf('a'), shotOf('b', { at }));
      await ask();
      await leave();
      await open();
      await go('b');
      const [a, b] = [all(saved('a')), all(saved('b'))];
      const before = JSON.stringify([stored().slots, stored().stills]);
      await queued();
      assert.equal(JSON.stringify([stored().slots, stored().stills]), before);
      await rendered();
      await leave();
      await open();
      assert.deepEqual(all(saved('a')), a);
      assert.deepEqual(all(saved('b')), b);
      assert.ok(inGallery());
      assert.deepEqual(notices(), [
        'Another shot is open now, so the new take for Shot a isn’t on a shot.',
      ]);
    });

  it('refused without an error, another Shot open: said with its Shot’s name', async () => {
    for (const other of [true, false]) {
      await leave();
      sent = [];
      await start(shotOf('a'), shotOf('b'));
      await ask();
      if (other) await go('b');
      const before = JSON.stringify([stored().slots, stored().stills, saved('a'), saved('b')]);
      await act(async () => sent[0]!.none());
      await settle();
      const now = JSON.stringify([stored().slots, stored().stills, saved('a'), saved('b')]);
      if (other) assert.equal(now, before);
      else assert.ok(stored().stills?.some(still => still.status === 'error'));
      const said = 'The new take for Shot a wasn’t made: it wasn’t queued.';
      assert.equal(engine.error, other ? said : null);
      assert.deepEqual(notices(), []);
    }
  });

  it('refused with another Shot open: that one keeps its card, and the line names the Shot', async () => {
    await start(shotOf('a'), shotOf('b'));
    await ask();
    await go('b');
    const before = JSON.stringify([stored().slots, stored().stills, saved('a'), saved('b')]);
    await act(async () => sent[0]!.refuse());
    await settle();
    const now = JSON.stringify([stored().slots, stored().stills, saved('a'), saved('b')]);
    assert.equal(now, before);
    assert.equal(engine.error, 'The new take for Shot a wasn’t made: It broke.');
  });
});

describe('a new take is made from the Shot it was asked for, as it was then', () => {
  const link = (script: string, shotId: string) => ({
    fromScript: { scriptId: `script-${script}`, sceneId: `scene-${script}`, shotId },
  });
  const PLACES = { a: 'library', b: 'pier' };
  const TWO = { allowCompanions: true, intimateMix: 'duo', partnerCharacterId: 'new:man' };
  /** A Shot with a partner and a place, and another of its script in this Shot's outfit. */
  const scriptShots = (id: 'a' | 'b', script: boolean, over: Parameters<typeof shotOf>[1] = {}) => {
    const slot = {
      location: PLACES[id],
      sceneHints: `she reads a letter to her friend at the ${PLACES[id]}`,
      ...over.slot,
    };
    const shot = { ...shotOf(id, { ...over, slot }), ...TWO, ...(script ? link(id, '1') : {}) };
    const next = shotOf(`${id}2`, { castId: over.castId, slot: { wardrobeId: `kit-${id}` } });
    return script ? [shot, { ...next, ...link(id, '2') }] : [shot];
  };
  const face = (name: string) => ({ look: `${name} man`, noun: 'man', filename: `${name}.png` });
  const PAGE = {
    partnerStandIn: face('stand-in-a'),
    scriptPartners: { 'script-a': face('film-a'), 'script-b': face('film-b') },
    scriptRooms: { 'script-a|scene-a': 'room-a.png', 'script-b|scene-b': 'room-b.png' },
    run: { id: 'run', state: 'paused', startedAt: 1, sceneIds: [], auto: { oneRoom: true } },
  };
  const seeded = (id: string) => ({
    id: `entry-take-${id}`,
    promptId: `take-${id}`,
    prompt: 'x',
    status: 'completed',
    createdAt: 1,
    images: [{ filename: `${id}.png`, subfolder: '', type: 'output' }],
    imageUrls: [`/${id}.png`],
    queueParams: { seed: id === 'a' ? 111 : 222 },
  });
  /** The whole job sent for Shot a, with `during` done while it is prepared. */
  const jobSent = async (
    shots: object[],
    during?: () => Promise<unknown>,
    options?: Parameters<Engine['queueSlot']>[1]
  ) => {
    await leave();
    window.localStorage.clear();
    resetBrowserStorageCache();
    sent = [];
    dressed = [];
    catalogLoads.resolve();
    saveComfyGallery([seeded('a'), seeded('b')] as never);
    plate = { isolatedUrl: '/mia.png', isolatedFilename: 'mia.png', isolated: true };
    await start(...(shots as ReturnType<typeof shotOf>[]));
    plate = undefined;
    await act(async () => engine.updateToolSettings(PAGE as never));
    await settle();
    const { promise, resolve } = Promise.withResolvers<void>();
    clothesRead = promise;
    let seed = 7;
    const next = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
    const random = mock.method(Math, 'random', next);
    await act(async () => void engine.queueSlot(engine.slots[0]!, options));
    await settle();
    await during?.();
    clothesRead = null;
    resolve();
    for (let tries = 0; tries < 200 && !sent.length; tries += 1) await settle();
    random.mock.restore();
    assert.equal(sent.length, 1, engine.error ?? 'sent to the queue');
    const whole = JSON.stringify([dressed, ...sent[0]!.asked]).replace(/look-[\da-f-]{36}/g, 'a look');
    dressed = null;
    await queued();
    return whole;
  };
  const others = () =>
    stored()
      .scenes?.filter(({ id }) => id !== 'a')
      .map(all);
  const toB = async () => {
    await go('b');
    const partnerStandIn = face('stand-in-b');
    await act(async () => engine.updateToolSettings({ partnerStandIn } as never));
    await settle();
    assert.equal(stored().activeSceneId, 'b');
  };
  const inKitB = { slot: { wardrobeId: 'kit-b' } };
  const A = scriptShots('a', true);
  const B = scriptShots('b', true, inKitB);
  const blank = { slot: { sceneHints: '', location: '' } };
  type Case = [string, object[], () => Promise<unknown>, { sameSeed?: boolean }?];
  const cases: Case[] = [
    ['another script, partner, room and outfit', [...A, ...B], toB],
    ['a Shot of no script opened', [...A, ...scriptShots('b', false, inKitB)], toB],
    ['a script’s Shot opened over one of none', [...scriptShots('a', false), ...B], toB],
    ['an empty beat and place, filled in', [...scriptShots('a', false, blank), ...B], toB],
    ['the same seed', [...A, ...B], toB, { sameSeed: true }],
  ];
  for (const [name, shots, during, options] of cases)
    it(`${name}: the same job as with the Shot left open`, async () => {
      const alone = await jobSent(shots, undefined, options);
      let before: unknown;
      const change = async () => {
        await during();
        before = others();
      };
      assert.equal(await jobSent(shots, change, options), alone);
      // All that is stored of the other Shots, as it was before the take was queued.
      assert.deepEqual(others(), before);
    });

  it('left and opened again meanwhile, on no script: its partner’s stand-in is held', async () => {
    const shots = [...scriptShots('a', false), ...B];
    const alone = await jobSent(shots);
    const and = async () => {
      await toB();
      await go('a');
    };
    assert.match(alone, /stand-in-a\.png/);
    assert.equal(await jobSent(shots, and), alone);
  });

  it('a film partner another take added meanwhile stays', async () => {
    const film = () => Object.keys((stored() as { scriptPartners?: object }).scriptPartners ?? {});
    await jobSent([...A, ...B], async () => {
      await toB();
      const scriptPartners = { ...PAGE.scriptPartners, 'script-c': face('film-c') };
      await act(async () => engine.updateToolSettings({ scriptPartners } as never));
      await settle();
    });
    assert.deepEqual(film().sort(), ['script-a', 'script-b', 'script-c']);
  });
});

describe('what is changed while a new take is prepared stays', () => {
  const NEW = {
    sceneHints: 'new beat',
    location: 'new place',
    line: 'new line',
    replyLine: 'new reply',
    lineTone: 'whisper',
    narration: 'new narration',
    poseLayout: 'phone',
  } as const;
  const change = async (patch: Partial<DaySlot>) => {
    await act(async () => engine.updateSlot(engine.slots[0]!.id, patch));
    await settle();
  };
  /** Of `patch`, what the Shot has now, on the card and in the list. */
  const has = (patch: object) => {
    const pick = (slot: object | undefined) =>
      Object.fromEntries(Object.keys(patch).map(key => [key, (slot as never)?.[key]]));
    assert.deepEqual(pick(stored().slots?.[0]), pick(saved('a')?.slot), 'the card and its Shot');
    return pick(saved('a')?.slot);
  };
  const again = async () => {
    await leave();
    await open();
    await settle();
  };
  const madeFrom = () => stored().stills?.find(still => still.promptId === job(1))?.madeFrom;
  const TONE = { slot: { lineTone: 'tender' } };

  it('the page stays open', async () => {
    await start(shotOf('a', TONE), shotOf('b'));
    await ask();
    await change(NEW);
    await queued();
    assert.deepEqual(has(NEW), NEW);
    await rendered();
    await again();
    assert.deepEqual(has(NEW), NEW);
  });

  for (const [name, patch] of [
    ['a line', { line: 'new line' }],
    ['a reply', { replyLine: 'new reply' }],
    ['a tone', { lineTone: 'whisper' }],
  ] as const)
    it(`only ${name} changed: the rest was for the old picture, and is cleared`, async () => {
      await start(shotOf('a', TONE));
      await ask();
      await change(patch);
      await queued();
      const none = { line: undefined, replyLine: undefined, lineTone: undefined };
      assert.deepEqual(has(none), { ...none, ...patch });
    });

  it('the page left and opened again, changed there', async () => {
    await start(shotOf('a', TONE), shotOf('b'));
    await ask();
    await again();
    await change(NEW);
    await queued();
    assert.deepEqual(has(NEW), NEW);
    await rendered();
    await again();
    assert.deepEqual(has(NEW), NEW);
  });

  it('changed, then the page left', async () => {
    await start(shotOf('a', TONE), shotOf('b'));
    await ask();
    await change(NEW);
    await leave();
    await queued();
    await open();
    assert.deepEqual(has(NEW), NEW);
  });

  it('the page left and opened again, only the beat changed: the line is cleared', async () => {
    await start(shotOf('a', TONE));
    await ask();
    await again();
    await change({ sceneHints: 'new beat' });
    await quiet();
    await queued();
    const now = { sceneHints: 'new beat', line: undefined, replyLine: undefined };
    assert.deepEqual(has(now), now);
  });

  it('a line changed and changed back is the old picture’s', async () => {
    await start(shotOf('a'));
    await ask();
    await change({ line: 'new line' });
    await change({ line: 'line of a' });
    await queued();
    assert.deepEqual(has({ line: 1, replyLine: 1 }), { line: undefined, replyLine: undefined });
  });

  it('an outfit picked by hand stays, and the one picked for the take is not saved', async () => {
    await start(shotOf('a'));
    plateOf('mia');
    const { promise, resolve } = Promise.withResolvers<void>();
    clothesRead = promise;
    dressed = [];
    await again();
    await act(async () => void engine.queueSlot(engine.slots[0]!));
    await settle();
    await change({ wardrobeId: 'kit-b' });
    clothesRead = null;
    resolve();
    for (let tries = 0; tries < 60 && !sent.length; tries += 1) await settle();
    await queued();
    assert.deepEqual(has({ wardrobeId: 1 }), { wardrobeId: 'kit-b' });
  });

  it('the take is made from the words it was sent with', async () => {
    await start(shotOf('a'));
    await ask();
    await queued();
    const plain = madeFrom();
    assert.ok(plain?.beat);
    await leave();
    window.localStorage.clear();
    resetBrowserStorageCache();
    sent = [];
    test += 1;
    await start(shotOf('a'));
    await ask();
    await change(NEW);
    await queued();
    assert.deepEqual(madeFrom(), plain);
  });

  it('two takes: each clears only what it was asked with', async () => {
    await start(shotOf('a'));
    await ask();
    await change({ line: 'new line' });
    await ask();
    await queued(0);
    assert.deepEqual(has({ line: 1, replyLine: 1 }), { line: 'new line', replyLine: undefined });
    await queued(1);
    assert.deepEqual(has({ line: 1, replyLine: 1 }), { line: 'new line', replyLine: undefined });
    assert.deepEqual(card(), [job(2)]);
  });
});

describe('a new take with its Shot still open is as before', () => {
  it('on its card, its line cleared, and nothing else saved', async () => {
    await start(shotOf('a'), shotOf('b'));
    const b = all(saved('b'));
    await ask();
    await queued();
    assert.deepEqual(card(), [job(1)]);
    assert.equal(stored().slots?.[0]?.line, undefined);
    assert.equal(stored().slots?.[0]?.replyLine, undefined);
    assert.equal(saved('a')?.renderingTakeIds, undefined);
    await rendered();
    assert.deepEqual(takes('a'), ['take-a', job(1)]);
    assert.deepEqual(all(saved('b')), b);
    assert.deepEqual(notices(), []);
  });

  it('another Shot opened and closed again before it is queued', async () => {
    await start(shotOf('a'), shotOf('b'));
    await ask();
    await go('b');
    await go('a');
    await queued();
    assert.deepEqual(card(), [job(1)]);
    assert.deepEqual(notices(), []);
  });

  it('the page left: on its card when it is opened again', async () => {
    await start(shotOf('a'), shotOf('b'));
    await ask();
    await leave();
    await queued();
    await open();
    assert.deepEqual(card(), [job(1)]);
    await rendered();
    assert.deepEqual(takes('a'), ['take-a', job(1)]);
    assert.deepEqual(notices(), []);
  });

  it('refused: the card says so', async () => {
    await start(shotOf('a'), shotOf('b'));
    await ask();
    await act(async () => sent[0]!.refuse());
    await settle();
    assert.equal(engine.error, 'It broke.');
    assert.equal(stored().stills?.find(still => still.promptId)?.status, 'error');
  });
});

describe('Short: what is changed while its takes are prepared stays', () => {
  const WORDS = { line: 'new line', replyLine: 'new reply', lineTone: 'whisper' } as const;
  const EDIT = { ...WORDS, sceneHints: 'new beat', narration: 'new narration' } as const;
  const OLD = { line: 'old line', replyLine: 'old reply', lineTone: 'tender' } as const;
  const NONE = { line: undefined, replyLine: undefined, lineTone: undefined };
  const BEATS = ['she pours a cup of coffee', 'she waits for the bus', 'she reads on the sofa', 'she looks at the stars'];
  const PLACES = ['kitchen', 'bus stop', 'living room', 'roof'];
  const IDS = ['morning', 'afternoon', 'evening', 'night'];
  const day = () => loadToolSettings('day', DEFAULT_DAY_TOOL_CACHE);
  const short = async (over: (index: number) => object = () => ({})) => {
    catalogLoads.resolve();
    saveSharedSettings({ ...loadSettingsCache().shared, activeCharacterId: 'mia' });
    saveCharacters([{ ...CAST[0]!, reference: plate }, CAST[1]!]);
    saveToolSettings('day', {
      ...DEFAULT_DAY_TOOL_CACHE,
      dayLength: 4,
      stillsCharacterId: 'mia',
      autoReviewStills: false,
      slots: IDS.map((id, index) => ({
        id,
        label: id,
        location: PLACES[index],
        sceneHints: BEATS[index],
        ...OLD,
        ...over(index),
      })),
      stills: IDS.map(id => ({
        slotId: id,
        promptId: `old-${id}`,
        status: 'completed',
        imageUrl: `/${id}.png`,
      })),
    } as never);
    await open(ShortPage);
  };
  const again = async () => {
    await leave();
    await open(ShortPage);
  };
  const type = async (index: number, patch: Partial<DaySlot> = EDIT) => {
    await act(async () => engine.updateSlot(engine.slots[index]!.id, patch));
    await settle();
  };
  const sentUp = async (count: number) => {
    for (let tries = 0; tries < 60 && sent.length < count; tries += 1) await settle();
    assert.equal(sent.length, count, 'sent to the queue');
  };
  const take = async (index = 0) => {
    const count = sent.length + 1;
    await act(async () => void engine.queueSlot(engine.slots[index]!));
    await sentUp(count);
  };
  const queueDay = async () => {
    await act(async () => void engine.queueAll());
    await sentUp(1);
  };
  /** Of `patch`, what a moment has, on the page and stored. */
  const has = (index: number, patch: object = EDIT) => {
    const pick = (slot: object | undefined) =>
      Object.fromEntries(Object.keys(patch).map(key => [key, (slot as never)?.[key]]));
    const kept = pick(day().slots?.find(slot => slot.id === IDS[index]));
    assert.deepEqual(pick(engine.slots[index]), kept, 'the page and the stored Short');
    return kept;
  };

  it('New take, the page stays open', async () => {
    await short();
    await take();
    await type(0);
    await type(1);
    await queued();
    assert.deepEqual([has(0), has(1)], [EDIT, EDIT]);
  });

  it('New take, a line that is unchanged is cleared, in as many saves as before', async () => {
    await short();
    await take();
    let saves = 0;
    const { setItem } = window.localStorage;
    window.localStorage.setItem = (key, value) => {
      if (key === SETTINGS_CACHE_KEY) saves += 1;
      setItem(key, value);
    };
    await queued();
    window.localStorage.setItem = setItem;
    assert.deepEqual([has(0, OLD), has(1, OLD), has(2, OLD)], [NONE, OLD, OLD]);
    assert.equal(saves, 2);
  });

  it('one event: a moment made from the one before', async () => {
    const event = { text: 'dinner', place: 'trattoria', time: 'evening' };
    const moves = () => ({ eventMove: 'she sits down' });
    for (const left of [false, true]) {
      await leave();
      sent = [];
      await short(moves);
      await act(async () => engine.updateToolSettings({ dayEvent: event } as never));
      await settle();
      await take(1);
      if (left) await again();
      await type(0);
      await type(1, { ...EDIT, lineTone: undefined });
      await queued();
      assert.deepEqual([has(0), has(1), has(2, OLD)], [EDIT, { ...EDIT, lineTone: undefined }, OLD]);
    }
  });

  it('a redo of a take that looks wrong', async () => {
    await short();
    await act(async () => void engine.looksWrongSlot(engine.slots[0]!.id));
    await sentUp(1);
    await type(0);
    await queued();
    assert.deepEqual(has(0), EDIT);
  });

  it('New take, the page left and opened again', async () => {
    await short();
    await take();
    await again();
    await type(0);
    await type(1);
    await queued();
    assert.deepEqual([has(0), has(1), has(2, OLD)], [EDIT, EDIT, OLD]);
    await again();
    assert.deepEqual([has(0), has(1), has(2, OLD)], [EDIT, EDIT, OLD]);
  });

  it('New take, the page left: an unchanged line is cleared, a new beat stays', async () => {
    await short();
    await take();
    await again();
    await type(0, { sceneHints: 'new beat' });
    await type(1);
    await quiet();
    await queued();
    const now = { ...NONE, sceneHints: 'new beat' };
    assert.deepEqual([has(0, now), has(1)], [now, EDIT]);
  });

  it('Queue day: waiting, being prepared and done', async () => {
    await short();
    await queueDay();
    // The first is being prepared, the third waits: that one is made from the new words.
    await type(0);
    await type(2);
    await queued(0);
    await sentUp(2);
    assert.deepEqual([has(0), has(1, OLD), has(2)], [EDIT, OLD, EDIT]);
    await type(0, { line: 'newer line' });
    await type(1);
    await queued(1);
    await sentUp(3);
    assert.match(JSON.stringify(sent[2]!.asked), /new beat/);
    await queued(2);
    assert.deepEqual(has(0), { ...EDIT, line: 'newer line' });
    assert.deepEqual([has(1), has(2)], [EDIT, EDIT]);
  });

  it('Queue day, the page left and opened again in the middle', async () => {
    await short();
    await queueDay();
    await queued(0);
    await sentUp(2);
    await again();
    for (const index of [0, 1, 2]) await type(index);
    await queued(1);
    await sentUp(3);
    assert.deepEqual([has(0), has(1), has(2)], [EDIT, EDIT, EDIT]);
    await type(1, { line: 'newer line' });
    await queued(2);
    await again();
    assert.deepEqual([has(0), has(1), has(2)], [EDIT, { ...EDIT, line: 'newer line' }, EDIT]);
  });

  it('the outfit picked for a take, once the page is left: only that is added', async () => {
    plate = PLATE;
    await short();
    plate = undefined;
    const { promise, resolve } = Promise.withResolvers<void>();
    clothesRead = promise;
    await act(async () => void engine.queueSlot(engine.slots[0]!));
    await again();
    await type(0);
    await type(1, { ...EDIT, wardrobeId: 'kit-b' });
    clothesRead = null;
    resolve();
    for (let tries = 0; tries < 20; tries += 1) await settle();
    assert.deepEqual(day().slots?.[0]?.wardrobeId, 'kit-1');
    assert.deepEqual([has(0), has(1)], [EDIT, EDIT]);
    assert.equal(day().slots?.[1]?.wardrobeId, 'kit-b');
  });

  it('a beat filled in for a take that waited while the page was left', async () => {
    await short(index => (index === 0 ? { sceneHints: '' } : {}));
    await take();
    await again();
    assert.ok(day().slots?.[0]?.sceneHints);
    await type(1);
    await quiet();
    await queued();
    assert.deepEqual([has(0, OLD), has(1)], [NONE, EDIT]);
  });

  it('another Short opened meanwhile keeps its moments, with the same line too', async () => {
    const theirs = IDS.map(id => ({ id, label: id, ...OLD, sceneHints: 'theirs', location: 'x' }));
    const mine = { castId: 'mia', scriptId: 'mine' };
    for (const [link, other] of [
      [undefined, { activeCharacterId: 'nora' }],
      [undefined, {}],
      [mine, { shortLink: { ...mine, scriptId: 'another' } }],
    ] as const) {
      await leave();
      sent = [];
      await short();
      if (link) await act(async () => engine.updateToolSettings({ shortLink: link } as never));
      await take();
      await leave();
      const { activeCharacterId = 'mia', ...patch } = other as Record<string, never>;
      saveSharedSettings({ ...loadSettingsCache().shared, activeCharacterId });
      saveToolSettings('day', { ...day(), slots: theirs, ...patch } as never);
      const before = JSON.stringify(day());
      await queued();
      assert.equal(JSON.stringify(day()), before);
    }
  });
});

describe('another Cast opened while a take or clip is prepared', () => {
  const IDS = ['morning', 'afternoon', 'evening', 'night'];
  const boardOf = (who: string) => ({
    dayLength: 4,
    slots: IDS.map((id, index) => ({
      id,
      label: id,
      location: `${who}’s kitchen ${index}`,
      sceneHints: `${who} makes tea ${index}`,
      line: `${who} says ${index}`,
    })),
    stills: IDS.map(id => ({
      slotId: id,
      promptId: `${who}-${id}`,
      status: 'completed',
      imageUrl: `/${who}-${id}.png`,
    })),
  });
  let Page = ShortPage;
  const person = (index: number) => applyCharacterRecordFresh(CAST[index]!);
  const begin = async (tool: string, theirs = true) => {
    catalogLoads.resolve();
    clothesRead = clipRead = uploads = null;
    Page = tool === 'Short' ? ShortPage : ShotPage;
    const shots = [shotOf('a'), ...(theirs ? [shotOf('n', { castId: 'nora' })] : [])];
    if (tool === 'Shot') return start(...shots);
    saveCharacters([{ ...CAST[0]!, reference: plate }, CAST[1]!]);
    saveSharedSettings({ ...loadSettingsCache().shared, ...person(0) });
    saveToolSettings('day', {
      ...DEFAULT_DAY_TOOL_CACHE,
      ...boardOf('mia'),
      stillsCharacterId: 'mia',
      autoReviewStills: false,
      ...(theirs ? { parkedDays: { nora: { ...boardOf('nora'), at: 1 } } } : {}),
    } as never);
    await open(Page);
  };
  const again = async () => {
    await leave();
    await open(Page);
    await settle();
  };
  const pick = async (index: number) => {
    await act(async () => engine.updateShared(person(index)));
    await settle();
  };
  const pickAway = async () => {
    await leave();
    saveSharedSettings({ ...loadSettingsCache().shared, ...person(1) });
  };
  type Board = { slots?: DaySlot[]; stills?: Record<string, unknown>[] };
  type Whole = [cast: string, day: Board, scene: { scenes?: SavedScene[] }];
  /** Who is open, and all that is stored of every Short and Shot (not its pictures' addresses). */
  const whole = (): Whole => {
    const { shared, tools } = loadSettingsCache();
    const skip = new Set(['imageUrl', 'updatedAt', 'rev', 'at']);
    return JSON.parse(
      JSON.stringify([shared.activeCharacterId, tools.day ?? {}, tools.scene ?? {}], (key, value) =>
        skip.has(key) ? undefined : value
      )
    );
  };
  /** The same, with a take under way on Shot a: that Shot's own entry, and nothing else. */
  const withTakeOnA = ([cast, day, scene]: Whole): Whole => [
    cast,
    day,
    {
      ...scene,
      scenes: scene.scenes?.map(shot =>
        shot.id === 'a' ? { ...shot, renderingTakeIds: [job(1)] } : shot
      ),
    },
  ];
  /** Of both Shorts and every Shot: the words, the stills, the clips, and whose they are. */
  const gist = () => {
    const of = (board: Board | undefined) => [
      board?.slots?.map(({ id, location, sceneHints, line }) => [id, location, sceneHints, line]),
      board?.stills?.map(still => [still.slotId, still.promptId, still.status, still.clipStatus]),
    ];
    const day = loadToolSettings('day', DEFAULT_DAY_TOOL_CACHE);
    const parked = Object.entries(day.parkedDays ?? {}).map(([id, board]) => [
      id,
      of(board as Board),
    ]);
    const shots = stored().scenes?.map(shot => [
      [shot.id, shot.castId, shot.slot.location, shot.slot.sceneHints, shot.slot.line],
      shot.takes.map(take => take.id),
    ]);
    const cast = loadSettingsCache().shared.activeCharacterId;
    return JSON.parse(
      JSON.stringify([cast, day.stillsCharacterId, of(day as Board), parked, shots])
    );
  };
  const ASK: Record<string, () => Promise<unknown>> = {
    take: () => engine.queueSlot(engine.slots[0]!),
    clip: () => engine.animateSlot(engine.slots[0]!),
  };
  const PREPARED = 'while it is prepared';
  const UPLOADED = 'while its pictures are uploaded';
  const SENT = 'while it is sent';
  const REFUSED = 'and it is refused';
  /** Asked for, and held back at a point: lets it go on. */
  const held = async (what: string, point: string) => {
    const { promise, resolve } = Promise.withResolvers<void>();
    if (point === PREPARED) clothesRead = clipRead = promise;
    if (point === UPLOADED) uploads = promise;
    const sending = point === SENT || point === REFUSED;
    await act(async () => void ASK[what]!());
    for (let tries = 0; tries < (sending ? 60 : 15) && !sent.length; tries += 1) await settle();
    assert.equal(sent.length, sending ? 1 : 0);
    const release = () => {
      clothesRead = clipRead = uploads = null;
      resolve();
    };
    const goOn = async () => {
      release();
      if (point === SENT) await queued();
      if (point === REFUSED) await act(async () => sent[0]!.refuse());
      for (let tries = 0; tries < 15; tries += 1) await settle();
    };
    return Object.assign(goOn, { release });
  };
  const said = (tool: string, what: string, queued: boolean) => {
    const why = tool === 'Short' ? 'Mia’s Short isn’t open any more' : 'Another Cast is open now';
    const of = tool === 'Short' ? 'morning' : what === 'take' ? 'Shot a' : 'Afternoon';
    const it = tool === 'Short' ? 'it' : 'the shot';
    const made = `new ${what} for ${of}`;
    return `${why}, so ${queued ? `${it} didn’t get the ${made}` : `the ${made} wasn’t made`}.`;
  };

  for (const tool of ['Short', 'Shot'])
    for (const what of ['take', 'clip'])
      for (const point of [PREPARED, UPLOADED, SENT, REFUSED])
        for (const left of [false, true])
          for (const theirs of [true, false])
            it(`${tool}, a ${what}, ${point}, page ${left ? 'left' : 'open'}, ${theirs ? 'with' : 'without'} one of their own`, async () => {
              await begin(tool, theirs);
              const goOn = await held(what, point);
              if (left) {
                await pickAway();
                await open(Page);
                await settle();
              } else await pick(1);
              await act(async () =>
                engine.updateSlot(engine.slots[0]!.id, { sceneHints: 'typed' })
              );
              await settle();
              const [before, short] = [whole(), gist()];
              assert.equal(before[0], 'nora');
              await goOn();
              assert.equal(sent.length, point === SENT || point === REFUSED ? 1 : 0);
              // A take on its way goes onto its own Shot (from a page that was left, on none, and
              // that is said); everything else is as it was.
              const ofShot = tool === 'Shot' && what === 'take' && point === SENT;
              const onA = ofShot && !left;
              assert.deepEqual(whole(), onA ? withTakeOnA(before) : before);
              if (onA) assert.match(notices().join(), /he new take goes to Shot a/);
              else if (ofShot) assert.match(notices().join(), /he new take for Shot a isn’t on a shot/);
              else assert.deepEqual(notices(), [said(tool, what, point === SENT)]);
              await again();
              assert.deepEqual(gist(), short);
            });

  it('Shot, a take, another Cast opened in the moment it is queued: only on its own Shot', async () => {
    await begin('Shot');
    await held('take', SENT);
    const theirs = all(saved('n')).slot;
    await act(async () => {
      engine.updateShared(person(1));
      sent[0]!.take();
    });
    for (let tries = 0; tries < 15; tries += 1) await settle();
    await rendered();
    await again();
    assert.deepEqual([takes('a'), takes('n')], [['take-a', job(1)], ['take-n']]);
    assert.deepEqual([whole()[0], all(saved('n')).slot], ['nora', theirs]);
  });

  it('Shot, a take, its Shot deleted and another Cast opened while it is sent', async () => {
    await begin('Shot');
    const goOn = await held('take', SENT);
    await act(async () => page.deleteScene('a'));
    await pick(1);
    const before = whole();
    await goOn();
    assert.deepEqual(whole(), before);
  });

  for (const tool of ['Short', 'Shot'])
    for (const what of ['take', 'clip']) {
      it(`${tool}, a ${what}, opened in the moment it goes on`, async () => {
        await begin(tool);
        const goOn = await held(what, PREPARED);
        await act(async () => {
          engine.updateShared(person(1));
          goOn.release();
        });
        for (let tries = 0; tries < 20; tries += 1) await settle();
        assert.equal(sent.length, 0);
        assert.equal(whole()[0], 'nora');
        assert.deepEqual(notices(), [said(tool, what, false)]);
        await again();
        assert.doesNotMatch(JSON.stringify(gist()), /error/);
      });

      it(`${tool}, a ${what}, opened and closed again: on its own as ever`, async () => {
        await begin(tool);
        const goOn = await held(what, PREPARED);
        await pick(1);
        await pick(0);
        const theirs = JSON.stringify(gist()).match(/nora[^"]*/g);
        await goOn();
        for (let tries = 0; tries < 60 && !sent.length; tries += 1) await settle();
        await queued();
        await again();
        assert.equal(whole()[0], 'mia');
        const still = engine.stills.find(({ slotId }) => slotId === engine.slots[0]!.id);
        assert.equal(what === 'take' ? still?.promptId : still?.clipPromptId, job(1));
        assert.deepEqual(JSON.stringify(gist()).match(/nora[^"]*/g), theirs);
      });
    }

  it('Queue day stops, and says which moments aren’t queued', async () => {
    for (const left of [false, true]) {
      await leave();
      clearSystemTrayMessages();
      sent = [];
      await begin('Short');
      await act(async () => void engine.queueAll());
      for (let tries = 0; tries < 60 && !sent.length; tries += 1) await settle();
      await queued(0);
      for (let tries = 0; tries < 60 && sent.length < 2; tries += 1) await settle();
      const { promise, resolve } = Promise.withResolvers<void>();
      clothesRead = promise;
      await queued(1);
      if (left) {
        await pickAway();
        await open(Page);
        await settle();
      } else await pick(1);
      const before = whole();
      clothesRead = null;
      resolve();
      for (let tries = 0; tries < 20; tries += 1) await settle();
      assert.equal(sent.length, 2);
      assert.deepEqual(whole(), before);
      assert.deepEqual(notices(), [
        'Mia’s Short isn’t open any more: 2 of 4 moments are queued. Not queued: evening, night.',
      ]);
    }
  });

  it('no late save puts one Cast’s stills, or their mark, on another’s Short', async () => {
    // (What every other late result does: the closures of a page that was left, or one not yet
    // drawn again, save the stills they know.)
    for (const left of [false, true]) {
      await leave();
      await begin('Short');
      const { updateToolSettings } = engine;
      const stills = engine.stills.map(still => ({ ...still, wideUrl: '/late.png' }));
      const late = () =>
        act(async () => updateToolSettings({ stills, stillsCharacterId: 'mia' } as never));
      if (left) {
        await pickAway();
        await open(Page);
        await settle();
      } else await pick(1);
      const [before, short] = [whole(), gist()];
      await late();
      await settle();
      assert.deepEqual(whole(), before);
      await again();
      assert.deepEqual(gist(), short);
      // Their own again: saved, with the page left too.
      await pick(0);
      if (left) await leave();
      await late();
      await settle();
      assert.match(JSON.stringify(whole()[1].stills), /late\.png/);
      assert.equal(loadToolSettings('day', DEFAULT_DAY_TOOL_CACHE).stillsCharacterId, 'mia');
    }
  });

  it('a redo nobody pressed is dropped without a word', async () => {
    await begin('Short');
    const { promise, resolve } = Promise.withResolvers<void>();
    clothesRead = promise;
    await act(async () => void engine.queueSlot(engine.slots[0]!, { redo: true }));
    await act(async () => void engine.queueSlot(engine.slots[1]!, { strongAgeLine: true }));
    await pick(1);
    clothesRead = null;
    resolve();
    for (let tries = 0; tries < 20; tries += 1) await settle();
    assert.deepEqual([sent.length, notices()], [0, []]);
  });

  it('Queue day started with the Cast opened just before goes through', async () => {
    // As the Cast page does it: the Cast opened, then their Short, which queues its stills.
    await begin('Short');
    await pickAway();
    const { location } = window as unknown as { location: { search: string } };
    location.search = '?starter=1&autoqueue=1';
    await open(Page);
    for (let count = 1; count <= 4; count += 1) {
      for (let tries = 0; tries < 60 && sent.length < count; tries += 1) await settle();
      assert.equal(sent.length, count);
      await queued(count - 1);
    }
    location.search = '';
    assert.deepEqual([notices(), whole()[0]], [[], 'nora']);
    assert.deepEqual(
      engine.stills.map(still => still.promptId),
      [1, 2, 3, 4].map(job)
    );
  });

  it('a still widened for a clip is kept on its own still only', async () => {
    for (const tool of ['Short', 'Shot'])
      for (const other of [true, false]) {
        await leave();
        clearSystemTrayMessages();
        sent = [];
        await begin(tool);
        await act(async () => engine.updateToolSettings({ widescreenFilm: true } as never));
        await settle();
        const { promise, resolve } = Promise.withResolvers<void>();
        widening = promise;
        await act(async () => void engine.animateSlot(engine.slots[0]!));
        for (let tries = 0; tries < 10; tries += 1) await settle();
        if (other) await pick(1);
        const before = whole();
        widening = null;
        resolve();
        for (let tries = 0; tries < 15; tries += 1) await settle();
        if (other) {
          assert.deepEqual([sent.length, whole()], [0, before]);
          assert.deepEqual(notices(), [said(tool, 'clip', false)]);
        } else {
          assert.equal(sent.length, 1);
          assert.match(JSON.stringify(whole()), /widened/);
          await queued();
        }
      }
  });

  it('Animate all stops, and says which clips aren’t queued', async () => {
    await begin('Short');
    await act(async () => void engine.animateAllClips());
    for (let tries = 0; tries < 60 && !sent.length; tries += 1) await settle();
    await pick(1);
    const before = whole();
    await queued();
    for (let tries = 0; tries < 15; tries += 1) await settle();
    assert.equal(sent.length, 1);
    assert.deepEqual(whole(), before);
    assert.deepEqual(notices(), [
      'Mia’s Short isn’t open any more: 1 of 4 clips is queued. Not queued: afternoon, evening, night.',
    ]);
  });

  it('another Shot of the same Cast opened while a clip is sent: nothing on that one', async () => {
    for (const point of [SENT, REFUSED]) {
      await leave();
      clearSystemTrayMessages();
      sent = [];
      await begin('Shot');
      await leave();
      await start(shotOf('a'), shotOf('b'));
      const goOn = await held('clip', point);
      await go('b');
      const before = whole();
      await goOn();
      assert.deepEqual(whole(), before);
      assert.deepEqual(notices(), [
        `Another shot is open now, so the ${point === REFUSED ? 'new clip for Afternoon wasn’t made' : 'shot didn’t get the new clip for Afternoon'}.`,
      ]);
    }
  });

  const LATE: Record<string, [run: () => Promise<unknown>, what: string, queued: boolean]> = {
    'close-ups': [() => engine.addCloseUps('morning'), 'close-ups of morning', true],
    narration: [
      () => engine.recordDayNarration([{ slotId: 'morning', label: 'morning', line: 'It rains.' }]),
      '',
      false,
    ],
    dub: [() => engine.dubDay('French'), 'dub', false],
    film: [() => engine.cutDayFilm(), 'film', false],
  };
  for (const [name, [run, what, isQueued]] of Object.entries(LATE))
    for (const left of [false, true])
      it(`${name}, page ${left ? 'left' : 'open'}: nothing on the Short opened meanwhile`, async () => {
        await begin('Short');
        if (name === 'film') {
          await act(async () => engine.updateSlot('morning', { narration: 'It rains.' }));
          await settle();
        }
        const { promise, resolve } = Promise.withResolvers<void>();
        made = promise;
        await act(async () => void run());
        for (let tries = 0; tries < 10; tries += 1) await settle();
        if (left) {
          await pickAway();
          await open(Page);
          await settle();
        } else await pick(1);
        const [before, short] = [whole(), gist()];
        made = null;
        resolve();
        for (let tries = 0; tries < 15; tries += 1) await settle();
        assert.equal(sent.length, 0);
        assert.deepEqual(whole(), before);
        const why = 'Mia’s Short isn’t open any more';
        assert.deepEqual(
          notices(),
          what ? [`${why}, so ${isQueued ? `it didn’t get the ${what}` : `the ${what} wasn’t made`}.`] : []
        );
        await again();
        assert.deepEqual(gist(), short);
      });

  it('Dub stops queueing its clips, and says which aren’t', async () => {
    await begin('Short');
    await act(async () => void engine.dubDay('French'));
    for (let tries = 0; tries < 60 && !sent.length; tries += 1) await settle();
    await pick(1);
    const before = whole();
    await queued();
    for (let tries = 0; tries < 15; tries += 1) await settle();
    assert.equal(sent.length, 1);
    assert.deepEqual(whole(), before);
    assert.deepEqual(notices(), [
      'Mia’s Short isn’t open any more: 1 of 4 talking clips is queued. Not queued: afternoon, evening, night.',
    ]);
  });

  const upTo = async (count: number) => {
    for (let tries = 0; tries < 250 && sent.length < count; tries += 1) await settle();
    assert.equal(sent.length, count);
  };
  const wait = (ms: number) =>
    act(async () => void (await new Promise(done => setTimeout(done, ms))));
  const type = async (index: number, line: string) => {
    await act(async () => engine.updateSlot(engine.slots[index]!.id, { line }));
    await settle();
  };
  const line = (index: number) =>
    loadToolSettings('day', DEFAULT_DAY_TOOL_CACHE).slots?.[index]?.line;

  for (const check of ['Auto-review', 'the pose check'])
    for (const stays of [true, false])
      it(`a take ${check} wants redone, ${stays ? 'nothing opened: redone, and no line cleared' : 'another Cast opened: not redone'}`, async () => {
        const auto = check === 'Auto-review';
        // (The pose check runs for a Cast with a plate only.)
        if (!auto) [plate, dressed] = [PLATE, []];
        await begin('Short');
        plate = undefined;
        const checks = { autoReviewStills: auto, redoPoseMisses: !auto, faceFinish: false };
        await act(async () => engine.updateToolSettings(checks as never));
        await settle();
        const { promise, resolve } = Promise.withResolvers<void>();
        if (auto) verdict = promise.then(() => 'reroll');
        else poseVerdict = promise;
        await act(async () => void engine.queueSlot(engine.slots[0]!));
        await upTo(1);
        await queued(0);
        assert.equal(line(0), undefined);
        await type(0, 'typed for the new picture');
        await rendered(0);
        for (let tries = 0; tries < 10; tries += 1) await settle();
        if (!stays) await pick(1);
        const before = whole();
        await act(async () => resolve());
        if (stays) {
          await upTo(2);
          await queued(1);
          assert.equal(line(0), 'typed for the new picture');
        } else {
          await wait(500);
          assert.deepEqual([sent.length, whole()], [1, before]);
        }
        assert.deepEqual(notices(), []);
        verdict = poseVerdict = dressed = null;
      });

  it('a redo the adult check asks for clears no line', async () => {
    const redos = ['strongAgeLine', 'coverageLine', 'anatomyLine', 'backdropRedo'];
    for (const redo of redos) {
      await leave();
      sent = [];
      await begin('Short');
      await act(async () => void engine.queueSlot(engine.slots[0]!, { [redo]: true }));
      await upTo(1);
      await queued(0);
      assert.equal(line(0), 'mia says 0', redo);
    }
  });

  for (const stays of [true, false])
    it(`Retry flagged ${stays ? 'keeps a line typed while its moment waits' : 'stops, and says which aren’t queued'}`, async () => {
      await begin('Short');
      await act(async () => engine.updateToolSettings({ autoReviewStills: true } as never));
      await settle();
      verdict = Promise.resolve('flag');
      for (const index of [0, 1]) {
        await act(async () => void engine.queueSlot(engine.slots[index]!));
        await upTo(index + 1);
        await queued(index);
        await rendered(index);
        for (let tries = 0; tries < 10; tries += 1) await settle();
      }
      assert.equal(engine.flaggedRetryCount, 2);
      await act(async () => void engine.retryFlagged());
      await upTo(3);
      if (stays) {
        await type(1, 'typed while it waits');
        await queued(2);
        await upTo(4);
        await queued(3);
        assert.equal(line(1), 'typed while it waits');
        assert.deepEqual(notices(), []);
      } else {
        await pick(1);
        const before = whole();
        await queued(2);
        await wait(500);
        assert.deepEqual([sent.length, whole()], [3, before]);
        assert.deepEqual(notices(), [
          'Mia’s Short isn’t open any more: 1 of 2 retries is queued. Not queued: afternoon.',
        ]);
      }
    verdict = null;
  });

  const event = async (done: number) => {
    await begin('Short');
    await act(async () =>
      engine.updateToolSettings({
        dayEvent: { text: 'dinner', place: 'trattoria', time: 'evening' },
        stills: engine.stills.slice(0, done),
        slots: engine.slots.map(slot => ({ ...slot, eventMove: 'she sits down' })),
      } as never)
    );
    await settle();
    await act(async () => void engine.queueAll());
    await upTo(1);
  };

  it('One event stops at the moment another Cast is opened', async () => {
    await event(1);
    await pick(1);
    const before = whole();
    await queued(0);
    await wait(500);
    assert.deepEqual([sent.length, whole()], [1, before]);
    assert.deepEqual(notices(), [
      'Mia’s Short isn’t open any more: 1 of 3 moments is queued. Not queued: evening, night.',
    ]);
  });

  for (const stays of [true, false])
    it(`One event: its ending, ${stays ? 'nothing' : 'another Cast'} opened meanwhile`, async () => {
    const endings = () => JSON.stringify(whole()).match(/"endPose"/g)?.length ?? 0;
      await event(3);
      await queued(0);
      await rendered(0);
      await upTo(2);
      await queued(1);
      if (!stays) await pick(1);
      const before = whole();
      await rendered(1);
      await wait(3_500);
      assert.equal(sent.length, 2);
      assert.equal(endings(), stays ? 1 : 0);
      if (!stays) assert.deepEqual(whole(), before);
  });

  it('One event: a line typed on the first moment while it renders stays', async () => {
    await event(0);
    await queued(0);
    await type(0, 'typed while it renders');
    await rendered(0);
    await upTo(2);
    await queued(1);
    assert.equal(line(0), 'typed while it renders');
  });

  const words = (slots: DaySlot[] | undefined) =>
    slots?.map(({ location, sceneHints }) => [location, sceneHints]);
  const onCards = () => words(loadToolSettings('day', DEFAULT_DAY_TOOL_CACHE).slots)!;
  /** A Short without a script whose beats don't fit its mood: a take redraws all of them. */
  const misfit = async () => {
    await begin('Short');
    await leave();
    const now = loadToolSettings('day', DEFAULT_DAY_TOOL_CACHE);
    saveToolSettings('day', { ...now, dayMood: 'cosplay' } as never);
    await open(Page);
    return onCards();
  };
  /** Every moment has other words than before, and job `index` was made from its card's. */
  const redrawn = (before: ReturnType<typeof onCards>, slot = 0, index = 0) => {
    const now = onCards();
    now.forEach(([, beat], at) => assert.notEqual(beat, before[at]![1]));
    const asked = JSON.stringify(sent[index]!.asked);
    // (The job says "his" for a man, and fits what is held to the place: the start is enough.)
    const [place, beat] = now[slot]!;
    const start = beat!.split(' ').slice(0, 2).join(' ');
    for (const part of [place!, start]) assert.ok(asked.includes(part), `${part} in ${asked}`);
  };
  const still = (slot: number) =>
    loadToolSettings('day', DEFAULT_DAY_TOOL_CACHE).stills?.find(
      ({ slotId }) => slotId === IDS[slot]
    )?.promptId;
  /** Another Short of the same Cast, without a script either. */
  const another = () =>
    act(async () =>
      engine.updateToolSettings({
        slots: IDS.map((id, at) => ({ id, label: id, location: `park ${at}`, sceneHints: `runs ${at}` })),
        stills: IDS.map(id => ({ slotId: id, promptId: `other-${id}`, status: 'completed' })),
        dayMood: 'everyday',
      } as never)
    );

  for (const left of [false, true])
    it(`moments a take redraws are on their cards, page ${left ? 'left' : 'open'}`, async () => {
      const before = await misfit();
      await act(async () => {
        void engine.queueSlot(engine.slots[0]!);
        if (left) root!.unmount();
      });
      await upTo(1);
      redrawn(before);
      await queued(0);
      assert.equal(still(0), job(1));
      assert.deepEqual(notices(), []);
      await leave();
      await open(Page);
      redrawn(before);
    });

  for (const how of ['Retry flagged', 'Queue day'])
    it(`${how} goes on after a take that redraws the moments`, async () => {
      await begin('Short');
      const retry = how === 'Retry flagged';
      const count = retry ? 2 : 4;
      if (retry) {
        await act(async () => engine.updateToolSettings({ autoReviewStills: true } as never));
        await settle();
        verdict = Promise.resolve('flag');
        for (const index of [0, 1]) {
          await act(async () => void engine.queueSlot(engine.slots[index]!));
          await upTo(index + 1);
          await queued(index);
          await rendered(index);
          for (let tries = 0; tries < 10; tries += 1) await settle();
        }
        verdict = null;
      }
      const from = sent.length;
      await act(async () => engine.updateToolSettings({ dayMood: 'cosplay' } as never));
      await settle();
      const before = onCards();
      await act(async () => void (retry ? engine.retryFlagged() : engine.queueAll()));
      for (let at = 0; at < count; at += 1) {
        await upTo(from + at + 1);
        await queued(from + at);
        redrawn(before, at, from + at);
      }
      assert.deepEqual(IDS.slice(0, count).map((_, at) => still(at)), IDS.slice(0, count).map((_, at) => job(from + at + 1)));
      assert.deepEqual(notices(), []);
    });

  for (const when of ['before it is queued', 'while it is sent'])
    it(`another Short of the same Cast opened after a take redrew the moments, ${when}`, async () => {
      await misfit();
      const sending = when === 'while it is sent';
      const { promise, resolve } = Promise.withResolvers<void>();
      if (!sending) clothesRead = promise;
      await act(async () => void engine.queueSlot(engine.slots[0]!));
      if (sending) await upTo(1);
      else await settle();
      await another();
      await settle();
      const before = whole();
      if (sending) await queued(0);
      clothesRead = null;
      await act(async () => resolve());
      await wait(500);
      assert.deepEqual([sent.length, whole()], [sending ? 1 : 0, before]);
      assert.deepEqual(notices(), [said('Short', 'take', sending)]);
    });

  it('another Short of the same Cast opened while Queue day sends a moment it redrew', async () => {
    await misfit();
    // (As Retry flagged does it: the loop starts before its first take redraws the moments.)
    await act(async () => {
      const loop = engine.pressBoard();
      void loop.inTurn(engine.slots, 'moments', slot =>
        engine.queueSlot(slot, { manageBusy: false, loop })
      );
    });
    await upTo(1);
    await another();
    await settle();
    const before = whole();
    await queued(0);
    await wait(500);
    assert.deepEqual([sent.length, whole()], [1, before]);
    assert.deepEqual(notices(), [
      'Mia’s Short isn’t open any more: 1 of 4 moments is queued. Not queued: afternoon, evening, night.',
    ]);
  });

  it('another Short of the same Cast opened while a moment of One event renders', async () => {
    await event(1);
    await queued(0);
    await another();
    await settle();
    await rendered(0);
    const before = whole();
    await wait(3_500);
    assert.deepEqual([sent.length, whole()], [1, before]);
    assert.deepEqual(notices(), [
      'Mia’s Short isn’t open any more: 1 of 3 moments is queued. Not queued: evening, night.',
    ]);
  });

  const scriptIds = () => loadSceneScriptStore().scripts.map(({ id }) => id);
  const scriptOf = (id: string) =>
    ({ id, castId: 'mia', name: id, source: 'INT. ROOM - DAY\n\nShe waits.', createdAt: 1, updatedAt: 1 }) as SavedScript;
  const addScript = (id: string) =>
    applySceneScriptsPatch(addScriptPatch(scriptsCacheOf(loadSceneScriptStore()), scriptOf(id)));
  const linkTo = (scriptId: string) => ({ castId: 'mia', scriptId, fingerprint: 'then', syncedAt: 1 });
  const linkedTo = () => loadToolSettings('day', DEFAULT_DAY_TOOL_CACHE).shortLink?.scriptId;

  /** Mia's Short, linked to a script that is gone; her picture dressed for it is ready. */
  const beginGone = async () => {
    await begin('Short');
    await leave();
    plateOf('mia');
    dressed = [];
    const day = loadToolSettings('day', DEFAULT_DAY_TOOL_CACHE);
    saveToolSettings('day', { ...day, shortLink: linkTo('gone') } as never);
    Page = SyncedShortPage;
    await open(Page);
    assert.deepEqual([linkedTo(), scriptIds()], ['gone', []]);
  };
  /** Short makes the board a script, 1.5 s after a change and as long after "gone". */
  const newScript = async (old = 'gone') => {
    for (let tries = 0; tries < 160 && [old, undefined].includes(linkedTo()); tries += 1)
      await wait(50);
    assert.notEqual(linkedTo(), old);
    assert.deepEqual(scriptIds(), [linkedTo()], 'a new script, of this board');
  };
  /** Its script made by the page itself, before anything is asked for. */
  const beginLinked = async () => {
    await beginGone();
    await type(3, 'an earlier line');
    await newScript();
    return linkedTo()!;
  };
  const deleteScript = (id: string) =>
    act(async () =>
      applySceneScriptsPatch(removeScriptPatch(scriptsCacheOf(loadSceneScriptStore()), id))
    );
  const stillOf = (index: number) => engine.stills.find(({ slotId }) => slotId === IDS[index]);
  const landed = (what: string) => {
    if (what === 'take') assert.equal(stillOf(0)?.promptId, job(1));
    else assert.equal(stillOf(0)?.clipPromptId, job(1));
    assert.deepEqual(notices(), []);
  };

  for (const what of ['take', 'clip'])
    for (const point of [PREPARED, UPLOADED, SENT])
      it(`its Short’s script is gone at the press: the ${what} goes through, a new script made ${point}`, async () => {
        await beginGone();
        const goOn = await held(what, point);
        // (Dressed for a take, the board changes by itself. A clip leaves it as it is.)
        if (what === 'clip' || point === PREPARED) await type(2, 'typed meanwhile');
        await newScript();
        await goOn();
        if (point !== SENT) {
          await upTo(1);
          await queued();
        }
        landed(what);
        dressed = null;
      });

  it('its Short’s script is gone at the press, all ready: the take is sent before a new one is made', async () => {
    await beginGone();
    await act(async () => void engine.queueSlot(engine.slots[0]!));
    await upTo(1);
    assert.equal(linkedTo(), 'gone');
    await queued();
    await newScript();
    landed('take');
    await rendered();
    assert.equal(stillOf(0)?.status, 'completed');
    dressed = null;
  });

  for (const point of [UPLOADED, SENT])
    it(`its Short’s script is gone at the press, the page left once it has a new one: a take ${point} lands`, async () => {
      await beginGone();
      const goOn = await held('take', point);
      await newScript();
      await leave();
      await goOn();
      if (point !== SENT) {
        await upTo(1);
        await queued();
      }
      await open(Page);
      landed('take');
      dressed = null;
    });

  for (const how of ['Queue day', 'Retry flagged'])
    it(`its Short’s script is gone at the press: ${how} goes through`, async () => {
      await beginGone();
      const retry = how === 'Retry flagged';
      let from = 0;
      if (retry) {
        await act(async () => engine.updateToolSettings({ autoReviewStills: true } as never));
        await settle();
        verdict = Promise.resolve('flag');
        for (const index of [0, 1]) {
          await act(async () => void engine.queueSlot(engine.slots[index]!));
          await upTo(index + 1);
          await queued(index);
          await rendered(index);
          for (let tries = 0; tries < 10; tries += 1) await settle();
        }
        verdict = null;
        assert.equal(engine.flaggedRetryCount, 2);
        from = 2;
        // (Those takes gave the board a script: gone as well now.)
        await newScript();
        await deleteScript(linkedTo()!);
      }
      const old = linkedTo()!;
      await act(async () => void (retry ? engine.retryFlagged() : engine.queueAll()));
      await upTo(from + 1);
      await type(3, 'typed meanwhile');
      await newScript(old);
      const count = retry ? 2 : 4;
      for (let at = 0; at < count; at += 1) {
        await upTo(from + at + 1);
        await queued(from + at);
      }
      assert.deepEqual(
        IDS.slice(0, count).map((_, at) => stillOf(at)?.promptId),
        IDS.slice(0, count).map((_, at) => job(from + at + 1))
      );
      assert.deepEqual(notices(), []);
      dressed = null;
    });

  for (const what of ['take', 'clip'])
    for (const point of [PREPARED, SENT])
      it(`its Short’s script deleted ${point}: the ${what} lands on its moment`, async () => {
        const old = await beginLinked();
        const goOn = await held(what, point);
        await deleteScript(old);
        await type(2, 'typed meanwhile');
        await newScript(old);
        await goOn();
        if (point !== SENT) {
          await upTo(1);
          await queued();
        }
        landed(what);
        dressed = null;
      });

  for (const point of [PREPARED, SENT])
    for (const [name, link] of [
      ['with a script of its own', 'theirs'],
      ['whose script is gone too', 'gone-too'],
      ['without a script', undefined],
    ] as const)
      it(`its Short’s script is gone, another Short ${name} opened ${point}: stopped, and said`, async () => {
        await beginGone();
        addScript('theirs');
        const goOn = await held('take', point);
        await another();
        await act(async () =>
          engine.updateToolSettings({ shortLink: link && linkTo(link) } as never)
        );
        await settle();
        const before = stillOf(0)?.promptId;
        await goOn();
        assert.deepEqual([sent.length, stillOf(0)?.promptId], [point === SENT ? 1 : 0, before]);
        assert.deepEqual(notices(), [said('Short', 'take', point === SENT)]);
        dressed = null;
      });

  it('its script deleted and a new one made meanwhile, then another Short opened: stopped', async () => {
    const old = await beginLinked();
    addScript('theirs');
    const goOn = await held('take', PREPARED);
    await deleteScript(old);
    await act(async () => applySceneScriptsPatch({ scripts: [scriptOf('theirs'), scriptOf('new')] }));
    await act(async () => engine.updateToolSettings({ shortLink: linkTo('new') } as never));
    await another();
    await act(async () => engine.updateToolSettings({ shortLink: linkTo('theirs') } as never));
    await settle();
    await goOn();
    assert.equal(sent.length, 0);
    assert.deepEqual(notices(), [said('Short', 'take', false)]);
    dressed = null;
  });

  describe('the Short pressed for, its script gone', () => {
    type Case = [name: string, link: string | undefined, words: string[], there: string[], same: boolean];
    const [WAS, EDITED, OTHER] = [['tea', 'tea'], ['tea', 'coffee'], ['run', 'run']];
    const TWO = [...WAS, ...WAS];
    const cases: Case[] = [
      ['its link as it was', 'gone', WAS, [], true],
      ['a new script of it', 'new', WAS, ['new'], true],
      ['a new script, its beat edited', 'new', EDITED!, ['new'], true],
      ['a new script, one of its two moments another', 'new', [...WAS, ...OTHER], ['new'], true],
      ['another Short, its script made since', 'new', OTHER, ['new'], false],
      ['another Short without a script', undefined, OTHER, [], false],
      ['another Short with the same moments, its script there before', 'old', WAS, ['old'], false],
      ['another Short with the same moments, its script gone as well', 'gone-too', WAS, [], false],
      ['its script loaded meanwhile, another one linked', 'new', WAS, ['gone', 'new'], false],
    ];
    for (const [name, link, words, there, same] of cases)
      for (const count of words.length > 2 ? [2] : [1, 2])
        it(`${name}, ${count} moment${count > 1 ? 's' : ''}`, () => {
          const board = (say: string[], scriptId?: string) => ({
            castId: 'mia',
            short: {
              shortLink: scriptId ? linkTo(scriptId) : undefined,
              slots: IDS.slice(0, count).map((id, at) => ({
                id,
                label: id,
                location: say[at * 2] ?? say[0],
                sceneHints: say[at * 2 + 1] ?? say[1],
              })) as DaySlot[],
            },
          });
          saveSharedSettings({ ...loadSettingsCache().shared, activeCharacterId: 'mia' });
          if (there.includes('old')) addScript('old');
          let now = board(count > 1 ? TWO : WAS, 'gone');
          const pressed = pressedBoard('day', { id: 'mia' }, () => now);
          for (const id of there) addScript(id);
          now = board(words, link);
          assert.equal(pressed.same(), same);
        });
  });
});

describe('a take whose adult check gave no answer', () => {
  /** The first take asked for, as the Gallery has it now. */
  const checked = async (adultCheck: object) => {
    const { id } = sent[0]!;
    await act(async () => {
      saveComfyGallery(
        loadComfyGallery().map(entry =>
          entry.promptId === id ? { ...entry, adultCheck: { at: 1, ...adultCheck } } : entry
        ) as never
      );
      window.dispatchEvent(new Event('comfyui-gallery-updated'));
    });
    await settle();
    await settle();
  };
  const waits = async () => {
    catalogLoads.resolve();
    await start(shotOf('a'), shotOf('b'));
    await ask();
    await queued();
    const reason = 'the adult check could not run (no vision model found)';
    await rendered(0, { adultCheck: { state: 'pending', sweep: true, reason, at: 1 } });
    await settle();
  };
  const onCard = () => {
    const still = stored().stills?.find(one => one.promptId);
    return [still?.promptId, still?.status, still?.adultHold, still?.imageUrl];
  };
  /** Shot a's list: its takes, the kept one, those at the check. */
  const listed = () => {
    const shot = saved('a')!;
    return [takes('a'), shot.keptTakeId, shot.checkingTakeIds];
  };

  it('waits off the card and is not kept, whatever Shot is opened', async () => {
    await waits();
    assert.deepEqual(onCard(), [job(1), 'error', 'checking', undefined]);
    assert.deepEqual(listed(), [['take-a'], 'take-a', [job(1)]]);
    await go('b');
    assert.deepEqual(onCard().slice(0, 3), ['take-b', 'completed', undefined]);
    assert.deepEqual(listed(), [['take-a'], 'take-a', [job(1)]]);
    await go('a');
    assert.deepEqual(onCard().slice(0, 3), ['take-a', 'completed', undefined]);
    assert.deepEqual(listed(), [['take-a'], 'take-a', [job(1)]]);
  });
  for (const at of ['its card', 'another Shot', 'its Shot, opened again'] as const) {
    it(`a later yes, with ${at} open: it is among the takes, not kept, not placed`, async () => {
      await waits();
      if (at !== 'its card') await go('b');
      if (at === 'its Shot, opened again') await go('a');
      // The picture by its file: a row left by an earlier test gives it another address.
      const shown = () => {
        const [id, status, hold, url] = onCard();
        return [id, status, hold, /[\w-]+\.png/.exec(url ?? '')?.[0]];
      };
      const before = shown();
      await checked({ state: 'passed' });
      assert.deepEqual(listed(), [['take-a', job(1)], 'take-a', undefined]);
      assert.deepEqual(shown(), before);
      if (at !== 'its card') return;
      await act(async () => engine.showWaitedTake(engine.slots[0]!.id));
      await settle();
      assert.deepEqual(onCard().slice(0, 3), [job(1), 'completed', undefined]);
      assert.equal(onCard()[3]?.includes(job(1)), true);
      assert.deepEqual(listed(), [['take-a', job(1)], 'take-a', undefined]);
    });
  }
  it('its row not read yet: it stays on its list, and is there once it has passed', async () => {
    await waits();
    await go('b');
    const all = loadComfyGallery();
    galleryRead = 'part';
    const show = async (rows: unknown[]) => {
      await act(async () => {
        saveComfyGallery(rows as never);
        window.dispatchEvent(new Event('comfyui-gallery-updated'));
      });
      await settle();
    };
    await show(all.filter(entry => entry.promptId !== sent[0]!.id));
    assert.deepEqual(listed(), [['take-a'], 'take-a', [job(1)]]);
    galleryRead = 'all';
    await show(all);
    await checked({ state: 'passed' });
    assert.deepEqual(listed(), [['take-a', job(1)], 'take-a', undefined]);
  });
  it('a later no: it is on no list, and its card says so', async () => {
    await waits();
    await checked({ state: 'withheld', cause: 'age' });
    assert.deepEqual(listed(), [['take-a'], 'take-a', undefined]);
    assert.deepEqual(onCard(), [job(1), 'error', 'withheld', undefined]);
  });
  it('made again by hand meanwhile: the new take has the card, and the first still waits', async () => {
    await waits();
    await ask();
    await queued(1);
    assert.deepEqual(card(), [job(2)]);
    assert.deepEqual(listed(), [['take-a'], 'take-a', [job(1)]]);
    await checked({ state: 'passed' });
    assert.deepEqual([card(), listed()], [[job(2)], [['take-a', job(1)], 'take-a', undefined]]);
  });
});

/**
 * Real-hook tests for #841: mounting useDayPlannerToolOrchestration('day') with a Short of
 * 3 shown moments (dayLength: 3) and 2 hidden moments ('morning-2', 'evening') keeps the two
 * hidden moments byte-for-byte identical in the stored Short after mood, People, Mix, Look pack,
 * and wardrobe hand-over; calling setDayLength(2) shrinks the Short and drops the removed moment.
 */
import assert from 'node:assert/strict';
import { afterEach, before, beforeEach, describe, it, mock } from 'node:test';
import { act, createElement } from 'react';
import { createBlankCharacter, saveCharacters } from '../../lib/character/os';
import { DEFAULT_DAY_TOOL_CACHE, DEFAULT_SCENE_TOOL_CACHE } from '../../lib/play/settings';
import {
  loadSettingsCache,
  loadToolSettings,
  saveSharedSettings,
  saveToolSettings,
} from '../../lib/settings/cache';
import { resetBrowserStorageCache } from '../../lib/storage/browser-storage';

const address = { pathname: '/day', search: '', href: 'http://localhost/day' };
const router = { push() {}, replace() {}, prefetch() {} };

mock.module('next/navigation', {
  namedExports: {
    useRouter: () => router,
    usePathname: () => address.pathname,
    useSearchParams: () => new URLSearchParams(address.search),
  },
});

type Hook = typeof import('../useDayPlannerToolOrchestration').useDayPlannerToolOrchestration;
let useShort: Hook;
let createRoot: typeof import('react-dom/client').createRoot;
let root: ReturnType<typeof createRoot> | null = null;
let short: ReturnType<Hook>;
const show = (vm: ReturnType<Hook>) => void (short = vm);
function ShortPage() {
  show(useShort('day'));
  return null;
}

const pause = (ms = 20) =>
  act(async () => {
    await new Promise(done => setTimeout(done, ms));
  });

const go = (href: string) => {
  const [pathname, query = ''] = href.split('?');
  Object.assign(address, {
    pathname,
    search: query ? `?${query}` : '',
    href: `http://localhost${href}`,
  });
  if (typeof window !== 'undefined') {
    Object.assign(window.location, { pathname, search: address.search, href: address.href });
  }
};

const HIDDEN_A = {
  id: 'morning-2' as const,
  label: 'Midday Hidden',
  location: 'secret-garden',
  sceneHints: 'Hidden midday beat.',
  line: 'Hidden line one.',
  wardrobeId: 'kept-outfit-a',
};
const HIDDEN_B = {
  id: 'evening' as const,
  label: 'Evening Hidden',
  location: 'rooftop-terrace',
  sceneHints: 'Hidden evening beat.',
  line: 'Hidden line two.',
  wardrobeId: 'kept-outfit-b',
};
const FIVE_SLOTS = [
  { id: 'morning' as const, label: 'Morning', location: 'kitchen', sceneHints: 'Tea.' },
  HIDDEN_A,
  { id: 'afternoon' as const, label: 'Afternoon', location: 'cafe', sceneHints: 'Coffee.' },
  HIDDEN_B,
  { id: 'night' as const, label: 'Night', location: 'bedroom', sceneHints: 'Sleep.' },
];

function seedFiveWithThreeShown(query = '') {
  const alice = { ...createBlankCharacter('Alice'), id: 'cast-a' };
  saveCharacters([alice]);
  saveSharedSettings({
    ...loadSettingsCache().shared,
    activeCharacterId: alice.id,
    intimateUnlocked: true,
  } as never);
  saveToolSettings('scene', { ...DEFAULT_SCENE_TOOL_CACHE, scenes: [] } as never);
  saveToolSettings('day', {
    ...DEFAULT_DAY_TOOL_CACHE,
    dayLength: 3,
    dayMood: 'everyday',
    intimateMix: 'solo',
    allowCompanions: false,
    stillsCharacterId: alice.id,
    slots: FIVE_SLOTS.map(s => ({ ...s })),
    stills: [],
  } as never);
  go(`/day${query}`);
}

async function mount() {
  const container = Object.assign(new EventTarget(), {
    nodeType: 1,
    nodeName: 'DIV',
    tagName: 'DIV',
    namespaceURI: 'http://localhost',
    ownerDocument: document,
    appendChild() {},
    removeChild() {},
    insertBefore() {},
  });
  root = createRoot(container as never);
  await act(async () => root!.render(createElement(ShortPage)));
  await pause(30);
}

function assertHiddenByteForByte() {
  const stored = loadToolSettings('day', DEFAULT_DAY_TOOL_CACHE).slots ?? [];
  assert.deepEqual(
    stored.find(s => s.id === 'morning-2'),
    HIDDEN_A,
    'morning-2 must stay byte-for-byte identical'
  );
  assert.deepEqual(
    stored.find(s => s.id === 'evening'),
    HIDDEN_B,
    'evening must stay byte-for-byte identical'
  );
}

before(async () => {
  Object.assign(globalThis, { BroadcastChannel: undefined });
  globalThis.fetch = (async () => new Response('{}')) as typeof fetch;
  const kept = new Map<string, string>();
  const keptSession = new Map<string, string>();
  const storage = {
    getItem: (key: string) => kept.get(key) ?? null,
    setItem: (key: string, value: string) => void kept.set(key, value),
    removeItem: (key: string) => void kept.delete(key),
    clear: () => kept.clear(),
  };
  const sessionStore = {
    getItem: (key: string) => keptSession.get(key) ?? null,
    setItem: (key: string, value: string) => void keptSession.set(key, value),
    removeItem: (key: string) => void keptSession.delete(key),
    clear: () => keptSession.clear(),
  };
  const view = Object.assign(new EventTarget(), {
    localStorage: storage,
    sessionStorage: sessionStore,
    location: { ...address },
    navigator,
    HTMLIFrameElement: class {},
    matchMedia: () => ({ matches: false, addEventListener() {}, removeEventListener() {} }),
    setTimeout: (run: () => void, ms?: number) => setTimeout(run, ms).unref(),
    setInterval: (run: () => void, ms?: number) => setInterval(run, ms).unref(),
    clearTimeout,
    clearInterval,
    requestAnimationFrame: () => 0,
    cancelAnimationFrame: () => undefined,
  });
  const doc = Object.assign(new EventTarget(), {
    nodeType: 9,
    defaultView: view,
    documentElement: { style: {} },
    body: { appendChild() {}, removeChild() {} },
    createElement: (tag: string) => ({
      tagName: tag.toUpperCase(),
      setAttribute() {},
      removeAttribute() {},
      style: {},
    }),
    querySelector: () => null,
    querySelectorAll: () => [],
  });
  Object.defineProperty(globalThis, 'window', { value: view, configurable: true });
  Object.defineProperty(globalThis, 'document', { value: doc, configurable: true });
  Object.defineProperty(globalThis, 'localStorage', { value: storage, configurable: true });
  Object.defineProperty(globalThis, 'IS_REACT_ACT_ENVIRONMENT', {
    value: true,
    configurable: true,
  });
  await import('../../lib/play/features');
  ({ useDayPlannerToolOrchestration: useShort } = await import(
    '../useDayPlannerToolOrchestration'
  ));
  ({ createRoot } = await import('react-dom/client'));
});

beforeEach(() => {
  localStorage.clear();
  resetBrowserStorageCache();
  go('/day');
});

afterEach(async () => {
  if (root) {
    const prev = root;
    root = null;
    await act(async () => prev.unmount());
  }
});

describe('useDayPlannerToolOrchestrationCore keeps hidden moments (#841)', () => {
  it('mood change keeps both hidden moments byte-for-byte identical', async () => {
    seedFiveWithThreeShown();
    await mount();
    await act(async () => {
      short.setDayMood('vacation');
    });
    await pause(30);
    assert.equal(loadToolSettings('day', DEFAULT_DAY_TOOL_CACHE).dayMood, 'vacation');
    assertHiddenByteForByte();
  });

  it('People change keeps both hidden moments byte-for-byte identical', async () => {
    seedFiveWithThreeShown();
    await mount();
    await act(async () => {
      short.setPeople('duo');
    });
    await pause(30);
    assert.equal(loadToolSettings('day', DEFAULT_DAY_TOOL_CACHE).intimateMix, 'duo');
    assert.equal(loadToolSettings('day', DEFAULT_DAY_TOOL_CACHE).allowCompanions, true);
    assertHiddenByteForByte();
  });

  it('Mix change keeps both hidden moments byte-for-byte identical', async () => {
    seedFiveWithThreeShown();
    saveToolSettings('day', {
      ...loadToolSettings('day', DEFAULT_DAY_TOOL_CACHE),
      dayMood: 'date-night',
      intimateMix: 'solo',
    });
    await mount();
    await act(async () => {
      short.setIntimateMix('duo');
    });
    await pause(30);
    assert.equal(loadToolSettings('day', DEFAULT_DAY_TOOL_CACHE).intimateMix, 'duo');
    assertHiddenByteForByte();
  });

  it('Queue day keeps both hidden moments byte-for-byte identical when filling a blank beat', async () => {
    seedFiveWithThreeShown();
    const seeded = loadToolSettings('day', DEFAULT_DAY_TOOL_CACHE);
    saveToolSettings('day', {
      ...seeded,
      slots: (seeded.slots ?? []).map(s => (s.id === 'morning' ? { ...s, sceneHints: '' } : s)),
    });
    await mount();
    await act(async () => {
      await short.queueAll();
    });
    await pause(30);
    const after = loadToolSettings('day', DEFAULT_DAY_TOOL_CACHE).slots ?? [];
    assert.ok(
      (after.find(s => s.id === 'morning')?.sceneHints ?? '').trim().length > 0,
      'queueAll filled the blank shown beat'
    );
    assertHiddenByteForByte();
  });

  it('Look hand-over with a pack keeps both hidden moments byte-for-byte identical', async () => {
    const { saveLookPack } = await import('../../lib/look/pack');
    seedFiveWithThreeShown('?from=look&wardrobe=wardrobe-look');
    saveLookPack({
      id: 'lp-1',
      characterId: 'cast-a',
      wardrobeId: 'wardrobe-look',
      notes: 'Red dress',
      createdAt: 1000,
    } as never);
    await mount();
    await pause(30);
    assert.equal(loadSettingsCache().shared.lockedWardrobeId, 'wardrobe-look');
    assertHiddenByteForByte();
  });

  it('wardrobe hand-over without a pack keeps both hidden moments byte-for-byte identical', async () => {
    seedFiveWithThreeShown('?wardrobe=wardrobe-hand');
    await mount();
    await pause(30);
    assert.equal(loadSettingsCache().shared.lockedWardrobeId, 'wardrobe-hand');
    assertHiddenByteForByte();
  });

  it('taking the outfits off keeps both hidden moments byte-for-byte identical', async () => {
    seedFiveWithThreeShown();
    await mount();
    await act(async () => short.clearDayKitLocks());
    await pause(30);
    assertHiddenByteForByte();
  });

  it('a saved clothing photo keeps both hidden moments byte-for-byte identical', async () => {
    const { saveFittingGarment } = await import('../../lib/fitting/saved-garments');
    seedFiveWithThreeShown();
    const coat = saveFittingGarment({
      imageFilename: 'coat.png',
      imageUrl: '/api/comfyui/view?filename=coat.png',
      description: 'a blue coat',
    });
    await mount();
    await act(async () => short.applySavedCustomGarment(coat.id));
    await pause(30);
    const day = loadToolSettings('day', DEFAULT_DAY_TOOL_CACHE);
    assert.equal(day.customGarmentDescription, 'a blue coat');
    assertHiddenByteForByte();
  });

  const makeStill = () => short.queueSlot(short.slots.find(slot => slot.id === 'afternoon')!);
  const KEEP_THREE: [string, () => unknown, { day?: object; beat?: object }?][] = [
    ['Suggest', () => short.suggestDayScenes()],
    ['leaving an event', () => short.leaveDayEvent(), { day: { dayEvent: { id: 'party' } } }],
    ['a new scene for one card', () => short.rerollActiveSlotScene({ slotId: 'afternoon' })],
    ['a still of a blank moment', () => makeStill()],
    [
      'a still whose place cannot host its beat',
      () => makeStill(),
      { beat: { sceneHints: 'cooking at the stove', location: 'city-street' } },
    ],
  ];
  for (const [name, press, start] of KEEP_THREE) {
    it(`${name}: three moments stay three`, async () => {
      seedFiveWithThreeShown();
      const three = FIVE_SLOTS.filter(slot => slot !== HIDDEN_A && slot !== HIDDEN_B).map(slot => ({
        ...slot,
        ...(slot.id === 'afternoon' ? (start?.beat ?? { sceneHints: '', location: '' }) : {}),
      }));
      saveToolSettings('day', {
        ...loadToolSettings('day', DEFAULT_DAY_TOOL_CACHE),
        slots: three,
        ...start?.day,
      } as never);
      await mount();
      await act(async () => {
        await Promise.resolve(press()).catch(() => undefined);
      });
      await pause(30);
      const stored = loadToolSettings('day', DEFAULT_DAY_TOOL_CACHE).slots ?? [];
      assert.ok(stored.find(slot => slot.id === 'afternoon')?.sceneHints?.trim(), 'it was filled');
      assert.deepEqual(stored.map(slot => slot.id).sort(), ['afternoon', 'morning', 'night']);
    });
  }

  it('shrinking via setDayLength(2) removes the dropped moment from stored list', async () => {
    seedFiveWithThreeShown();
    await mount();
    await act(async () => {
      short.setDayLength(2);
    });
    await pause(30);
    const stored = loadToolSettings('day', DEFAULT_DAY_TOOL_CACHE).slots ?? [];
    assert.equal(stored.length, 2);
    assert.equal(
      stored.some(s => s.id === 'afternoon'),
      false,
      'removed moment must stay removed'
    );
  });
});

/**
 * Opening another Cast never drops a Short that was put away (#690): only the six newest were
 * kept, and the oldest went without a word. The real Short and Story hooks, the settings they save
 * to, this browser's storage read back as after a reload, and the server's own save and read.
 */
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, afterEach, before, beforeEach, describe, it, mock } from 'node:test';
import { act, createElement, useEffect, type ReactElement } from 'react';
import type { Root } from 'react-dom/client';
import { forgetCastWithStorySession, restoreCastWithStorySession } from '../character/cast-remove';
import {
  applyCharacterRecord,
  applyCharacterRecordFresh,
  createBlankCharacter,
  getCharacter,
  saveCharacters,
} from '../character/os';
import {
  DEFAULT_DAY_TOOL_CACHE,
  DEFAULT_ROLEPLAY_TOOL_CACHE,
  type DayToolCache,
} from '../play/settings';
import {
  invalidateSettingsCache,
  loadSettingsCache,
  loadToolSettings,
  saveSharedSettings,
  saveToolSettings,
} from '../settings/cache';
import { flushBrowserStorageNow, resetBrowserStorageCache } from '../storage/browser-storage';
import { useCachedSettings } from '../../hooks/useCachedSettings';
import { useRoleplayLookPackDeepLink } from '../../hooks/useRoleplayLookPackDeepLink';
import { scriptsNotOnServer } from './__tests__/scripts-not-on-server';

const router = { push() {}, replace() {}, prefetch() {} };
mock.module('next/navigation', {
  namedExports: {
    useRouter: () => router,
    usePathname: () => '/day',
    useSearchParams: () => new URLSearchParams(),
  },
});

type ShortHook = typeof import('../../hooks/useDayPlannerToolOrchestration').useDayPlannerToolOrchestration;
type Short = ReturnType<ShortHook>;
let useShort: ShortHook;
let createRoot: typeof import('react-dom/client').createRoot;
let server: typeof import('../../app/api/storage/route');
let sync: typeof import('../storage/auto-storage-sync');
let root: Root | null = null;
let short: Short | null = null;
let dataDir = '';
let jobsWait = false;
const previousDataDir = process.env.PROMPT_DATA_DIR;

function ShortPage() {
  const vm = useShort('day');
  useEffect(() => {
    short = vm;
  });
  return null;
}

/** Story's part that opens the Cast its link names. */
function StoryPage() {
  const { mounted, shared, updateShared, updateToolSettings } = useCachedSettings(
    'roleplay',
    DEFAULT_ROLEPLAY_TOOL_CACHE
  );
  useRoleplayLookPackDeepLink({
    mounted,
    activeCharacterId: shared.activeCharacterId,
    updateShared,
    updateToolSettings,
  });
  return null;
}

const wait = (ms = 10) =>
  act(async () => {
    await new Promise(done => setTimeout(done, ms));
  });

async function leave() {
  const open = root;
  root = null;
  short = null;
  if (open) await act(async () => open.unmount());
}

async function visit(page: ReactElement, search = '') {
  await leave();
  window.location.search = search;
  const element = Object.assign(new EventTarget(), {
    nodeType: 1,
    nodeName: 'DIV',
    tagName: 'DIV',
    namespaceURI: 'http://www.w3.org/1999/xhtml',
    ownerDocument: document,
  });
  root = createRoot(element as unknown as Element);
  await act(async () => root!.render(page));
  await wait();
  await wait();
  window.location.search = '';
}

/** Short's page, open already or opened now. */
async function onShort(): Promise<Short> {
  if (!short) await visit(createElement(ShortPage));
  return short!;
}

function installBrowser() {
  const kept = new Map<string, string>();
  const storage = {
    getItem: (key: string) => kept.get(key) ?? null,
    setItem: (key: string, value: string) => void kept.set(key, String(value)),
    removeItem: (key: string) => void kept.delete(key),
    clear: () => kept.clear(),
    key: (index: number) => [...kept.keys()][index] ?? null,
    get length() {
      return kept.size;
    },
  };
  const view = Object.assign(new EventTarget(), {
    localStorage: storage,
    sessionStorage: { ...storage, getItem: () => null, setItem: () => undefined },
    location: { pathname: '/day', search: '', href: 'http://localhost/day' },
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
  resetBrowserStorageCache();
  invalidateSettingsCache();
}

before(async () => {
  dataDir = mkdtempSync(join(tmpdir(), 'castcut-put-away-'));
  process.env.PROMPT_DATA_DIR = dataDir;
  installBrowser();
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true, BroadcastChannel: undefined });
  server = await import('../../app/api/storage/route');
  globalThis.fetch = (async (input: string | URL, init?: RequestInit) => {
    const url = new URL(String(input), 'http://localhost');
    const method = init?.method?.toUpperCase() ?? 'GET';
    if (url.pathname === '/api/health') return Response.json({ storage: { enabled: true } });
    if (url.pathname === '/api/storage' && (method === 'POST' || method === 'PUT')) {
      const { body, headers } = init!;
      return server[method](new Request(url, { method, body, headers }));
    }
    // Jobs go out and stay out: no picture comes, and none is refused.
    if (jobsWait && !/premise|llm/.test(url.pathname)) return new Promise(() => undefined);
    return scriptsNotOnServer(url, init) ?? Response.json({ ok: true });
  }) as typeof fetch;
  await import('../play/features');
  ({ createRoot } = await import('react-dom/client'));
  useShort = (await import('../../hooks/useDayPlannerToolOrchestration')).useDayPlannerToolOrchestration;
  sync = await import('../storage/auto-storage-sync');
});

after(async () => {
  sync.cancelScheduledAutoPush();
  sync.resetStartupPullRetryForTests();
  if (previousDataDir === undefined) delete process.env.PROMPT_DATA_DIR;
  else process.env.PROMPT_DATA_DIR = previousDataDir;
  rmSync(dataDir, { recursive: true, force: true });
});

const castId = (index: number) => `lead-${index}`;

/** A Cast's Short: words, a still, a clip; every other one has a saved short. */
function shortOf(index: number): Partial<DayToolCache> {
  const id = castId(index);
  return {
    slots: ['morning', 'afternoon'].map(slot => ({
      id: slot,
      label: slot,
      location: `kitchen ${index}`,
      sceneHints: `reads letter ${index} in the ${slot}`,
      line: `Letter ${index}.`,
    })) as never,
    dayLength: 2,
    stills: [
      {
        slotId: 'morning',
        promptId: `still-${index}`,
        // A take put back, not one that just landed: the checks on a new take leave it alone.
        restoredFor: `still-${index}`,
        status: 'completed',
        imageUrl: `/view/still-${index}.png`,
        clipPromptId: `clip-${index}`,
        clipUrl: `/view/clip-${index}.mp4`,
        clipStatus: 'completed',
      },
    ] as never,
    stillsCharacterId: id,
    shortLink: index % 2
      ? { castId: id, scriptId: `script-${index}`, fingerprint: 'f', syncedAt: 1 }
      : undefined,
  };
}

/** What a Short holds: its words, stills, clips and the saved short it is linked to. */
function holds(day: Partial<DayToolCache> | undefined) {
  return {
    words: (day?.slots ?? []).map(slot => [slot.id, slot.location, slot.sceneHints, slot.line]),
    pictures: (day?.stills ?? []).map(still => [
      still.slotId,
      still.promptId,
      still.imageUrl,
      still.clipPromptId,
      still.clipUrl,
    ]),
    link: day?.shortLink?.scriptId,
  };
}

const board = () => loadToolSettings('day', DEFAULT_DAY_TOOL_CACHE);
const openCast = () => loadSettingsCache().shared.activeCharacterId;

/** Every Cast's Short is there: the open Cast's on the board, the others put away. */
function assertAllThere(count: number, when: string) {
  const day = board();
  for (let index = 0; index < count; index += 1) {
    const id = castId(index);
    const own = id === openCast() ? day : day.parkedDays?.[id];
    assert.deepEqual(holds(own), holds(shortOf(index)), `${id}'s Short, ${when}`);
  }
}

const saveShared = (patch: object) =>
  act(async () => saveSharedSettings({ ...loadSettingsCache().shared, ...patch }));

async function pickOnShort(id: string) {
  const page = await onShort();
  await act(async () => page.updateShared(applyCharacterRecordFresh(getCharacter(id)!)));
  await wait();
}

async function openOnCastPage(id: string) {
  await leave();
  await saveShared(applyCharacterRecord(getCharacter(id)!));
}

/** Each way the Cast changes, by what its page calls. */
const WAYS: Record<string, (id: string) => Promise<void>> = {
  'the Cast list on Short': pickOnShort,
  'the Cast page': openOnCastPage,
  'a link to Short': id => visit(createElement(ShortPage), `?character=${id}`),
  'None, then the next Cast': async id => {
    const page = await onShort();
    await act(async () =>
      page.updateShared({ activeCharacterId: undefined, activeLookId: undefined })
    );
    await wait();
    assert.equal(openCast(), undefined);
    await pickOnShort(id);
  },
  'the open Cast deleted and brought back, then the next Cast': async id => {
    await leave();
    const removed = openCast() ? forgetCastWithStorySession(openCast()!) : null;
    if (removed) {
      assert.equal(openCast(), undefined);
      restoreCastWithStorySession({ ...removed, wasActive: false });
    }
    await openOnCastPage(id);
  },
};

/** Opens each Cast this way and gives it its Short. */
async function makeShorts(count: number, way: (id: string) => Promise<void> = openOnCastPage) {
  for (let index = 0; index < count; index += 1) {
    await way(castId(index));
    assert.equal(openCast(), castId(index));
    const page = short;
    await act(async () => {
      if (page) page.updateToolSettings(shortOf(index));
      else saveToolSettings('day', { ...board(), ...shortOf(index) });
    });
    await wait();
  }
}

async function reload() {
  await leave();
  await flushBrowserStorageNow();
  resetBrowserStorageCache();
  invalidateSettingsCache();
}

function startEmpty() {
  // A server with nothing saved yet.
  process.env.PROMPT_DATA_DIR = mkdtempSync(join(dataDir, 'server-'));
  installBrowser();
  saveCharacters(
    Array.from({ length: 21 }, (_, index) => ({
      ...createBlankCharacter(`Lead ${index}`),
      id: castId(index),
    }))
  );
}

async function stopAll() {
  jobsWait = false;
  await leave();
  sync.cancelScheduledAutoPush();
}

describe('opening another Cast keeps every Short put away (#690)', () => {
  beforeEach(startEmpty);
  afterEach(stopAll);

  for (const [name, way] of Object.entries(WAYS)) {
    for (const count of [7, 8, 20]) {
      it(`${name}: ${count} Casts`, async () => {
        await makeShorts(count, way);
        assertAllThere(count, 'once all are made');
        for (let index = 0; index < count; index += 1) {
          await way(castId(index));
          assert.equal(openCast(), castId(index));
          assertAllThere(count, `with ${castId(index)} open`);
        }
      });
    }
  }

  for (const count of [7, 8, 20]) {
    it(`links to Story: ${count} Casts`, async () => {
      await makeShorts(count);
      for (let index = 0; index < count; index += 1) {
        await visit(createElement(StoryPage), `?character=${castId(index)}`);
        // Which Cast Story then stays on isn't asked here: the Cast changes on the way either way.
        assertAllThere(count, `after Story's link to ${castId(index)}`);
      }
    });
  }

  it('a deleted Cast: the other Casts’ Shorts stay', async () => {
    await makeShorts(9);
    forgetCastWithStorySession(castId(8));
    await openOnCastPage(castId(0));
    assertAllThere(8, 'after the ninth Cast was deleted');
  });

  for (const count of [7, 8, 20]) {
    it(`a reload: ${count} Casts, saved and read back`, async () => {
      await makeShorts(count);
      await reload();
      assertAllThere(count, 'after a reload');
      await pickOnShort(castId(0));
      await reload();
      assert.equal(openCast(), castId(0));
      assertAllThere(count, 'after another Cast and a second reload');
    });

    it(`the server: ${count} Casts, saved there and taken by an empty browser`, async () => {
      await makeShorts(count);
      await act(async () => void (await sync.autoPullStorageIfEmpty()));
      await sync.autoPushStorageDebounced();
      await openOnCastPage(castId(0));
      await sync.autoPushStorageDebounced();
      sync.cancelScheduledAutoPush();

      installBrowser();
      assert.equal(board().parkedDays, undefined);
      await act(async () => void (await sync.autoPullStorageIfEmpty()));
      assert.equal(openCast(), castId(0));
      assertAllThere(count, 'read from the server');
      await pickOnShort(castId(1));
      assertAllThere(count, 'after another Cast in that browser');
    });
  }
});

/** The words on a board, in its order. */
const wordsOf = (day: Partial<DayToolCache> | undefined) => JSON.stringify(holds(day).words);
const awayWords = (id: string) => wordsOf(board().parkedDays?.[id]);

/** Types a first moment on Short; nothing is rendered and no short is saved. */
async function type(words: string) {
  const page = await onShort();
  await act(async () =>
    page.updateSlot(page.slots[0]!.id, { location: 'pier', sceneHints: words })
  );
  assert.ok(wordsOf(board()).includes(words));
}

const planOf = (words: string) => ({
  slots: [{ id: 'morning', label: 'Morning', location: 'pier', sceneHints: words }] as never,
  dayLength: 1,
});

/** A plan with only words on the board, each way it gets there. Returns its Cast. */
const PLANS: Record<string, () => Promise<string>> = {
  'a typed plan': async () => {
    await openOnCastPage(castId(5));
    await type('waits for the ferry');
    return castId(5);
  },
  'Next short': async () => {
    await pickOnShort(castId(0));
    const before = wordsOf(board());
    jobsWait = true;
    await act(async () => void (await short!.startTomorrow()));
    assert.notEqual(wordsOf(board()), before);
    return castId(0);
  },
  'a Cast file’s plan': async () => {
    const { importCastData } = await import('../cast/transfer-client');
    const { character } = await importCastData({
      kind: 'castcut-cast',
      version: 1,
      exportedAt: 1,
      character: { ...createBlankCharacter('Away'), id: 'from-file' },
      stories: [],
      day: planOf('sells flowers'),
    } as never);
    await openOnCastPage(character.id);
    assert.ok(wordsOf(board()).includes('sells flowers'));
    return character.id;
  },
};

describe('a plan with only words is put away too (#690)', () => {
  beforeEach(startEmpty);
  afterEach(stopAll);

  for (const [plan, make] of Object.entries(PLANS)) {
    for (const wait of ['at once', 'after a reload']) {
      for (const from of ['the Cast list on Short', 'the Cast page']) {
        for (const [next, id] of [
          ['with a Short', castId(1)],
          ['without one', castId(9)],
        ] as const) {
          it(`${plan}, left ${wait} from ${from} for a Cast ${next}`, async () => {
            await makeShorts(2);
            const owner = await make();
            const words = wordsOf(board());
            assert.notEqual(board().shortLink?.castId, owner);
            assert.equal(board().stills?.length ?? 0, 0, 'only words');
            if (wait === 'after a reload') await reload();
            await WAYS[from]!(id);
            assert.equal(openCast(), id);
            assert.equal(awayWords(owner), words, 'put away');
            if (id === castId(1)) assert.deepEqual(holds(board()), holds(shortOf(1)));
            await reload();
            await WAYS[from]!(owner);
            assert.equal(wordsOf(board()), words, 'back on the board');
            if (from !== 'the Cast page') assert.equal(wordsOf(short!.toolSettings), words);
            const one = openCast() === castId(1) ? board() : board().parkedDays?.[castId(1)];
            assert.deepEqual(holds(one), holds(shortOf(1)));
          });
        }
      }
    }
  }

  for (const [name, way] of Object.entries(WAYS)) {
    for (const count of [7, 8, 20]) {
      it(`${name}: ${count} Casts with only a typed plan`, async () => {
        for (let index = 0; index < count; index += 1) {
          await way(castId(index));
          await type(`beat of ${castId(index)}.`);
        }
        await reload();
        for (let index = 0; index < count; index += 1) {
          await way(castId(index));
          for (let other = 0; other < count; other += 1) {
            const words = other === index ? wordsOf(board()) : awayWords(castId(other));
            assert.ok(words.includes(`beat of ${castId(other)}.`), `${castId(other)} at ${index}`);
          }
        }
      });
    }
  }

  it('an open Short page shows the picked Cast’s plan, and the next edit is theirs', async () => {
    await openOnCastPage(castId(1));
    await type('first plan');
    await pickOnShort(castId(2));
    await type('second plan');
    const second = wordsOf(board());
    await pickOnShort(castId(1));
    assert.ok(wordsOf(short!.toolSettings).includes('first plan'));
    await type('first plan, changed');
    assert.equal(awayWords(castId(2)), second);
    await pickOnShort(castId(2));
    assert.equal(wordsOf(short!.toolSettings), second);
    assert.ok(awayWords(castId(1)).includes('first plan, changed'));
  });

  it('words left over from another Cast are not put away as this one’s, until edited', async () => {
    await makeShorts(1);
    await openOnCastPage(castId(1));
    await type('waits');
    await pickOnShort(castId(2));
    assert.ok(wordsOf(board()).includes('waits'), 'still on the board, as before');
    await pickOnShort(castId(3));
    await pickOnShort(castId(0));
    assert.deepEqual(Object.keys(board().parkedDays ?? {}), [castId(1)]);
    await pickOnShort(castId(2));
    await type('leaves');
    await pickOnShort(castId(0));
    assert.ok(awayWords(castId(1)).includes('waits'));
    assert.ok(awayWords(castId(2)).includes('leaves'));
  });

  it('a Cast with no plan leaves nothing behind', async () => {
    await openOnCastPage(castId(1));
    await onShort();
    await pickOnShort(castId(2));
    await openOnCastPage(castId(3));
    assert.equal(board().parkedDays, undefined);
  });

  it('a starter film with a new Cast: the open Cast’s plan is put away, not the starter’s', async () => {
    const { startStarterPlayFilm } = await import('../play/starter');
    await makeShorts(1);
    for (const only of ['a Short', 'words']) {
      if (only === 'words') {
        await openOnCastPage(castId(5));
        await type('waits');
      }
      const last = openCast()!;
      const words = wordsOf(board());
      await leave();
      const lead = startStarterPlayFilm({ name: 'Nova' }).characterId;
      const starter = wordsOf(board());
      assert.equal(awayWords(last), words, only);
      assert.notEqual(starter, words);
      await openOnCastPage(last);
      assert.equal(wordsOf(board()), words);
      assert.equal(awayWords(lead), starter);
    }
  });

  it('a starter film with a Cast you have already: its moments are not put away as the last Cast’s', async () => {
    const { startStarterPlayFilm } = await import('../play/starter');
    await makeShorts(1);
    await openOnCastPage(castId(5));
    await type('waits');
    await leave();
    startStarterPlayFilm({ existingCharacterId: castId(6) });
    const starter = wordsOf(board());
    assert.equal(openCast(), castId(6));
    assert.notEqual(awayWords(castId(5)), starter);
    await openOnCastPage(castId(0));
    assert.deepEqual(holds(board()), holds(shortOf(0)));
    assert.equal(awayWords(castId(6)), starter);
  });

  it('the server: a second browser gets them, and what it puts away comes back', async () => {
    await makeShorts(2);
    await openOnCastPage(castId(5));
    await type('waits');
    const waits = wordsOf(board());
    await act(async () => void (await sync.autoPullStorageIfEmpty()));
    await pickOnShort(castId(0));
    await sync.autoPushStorageDebounced();
    sync.cancelScheduledAutoPush();

    await leave();
    installBrowser();
    await act(async () => void (await sync.autoPullStorageIfEmpty()));
    assert.equal(awayWords(castId(5)), waits);
    await openOnCastPage(castId(6));
    await type('leaves');
    const leaves = wordsOf(board());
    await pickOnShort(castId(5));
    assert.equal(wordsOf(board()), waits);
    await sync.autoPushStorageDebounced();
    sync.cancelScheduledAutoPush();

    await leave();
    installBrowser();
    await act(async () => void (await sync.autoPullStorageIfEmpty()));
    assert.equal(wordsOf(board()), waits);
    assert.equal(awayWords(castId(6)), leaves);
    for (const index of [0, 1])
      assert.deepEqual(holds(board().parkedDays?.[castId(index)]), holds(shortOf(index)));
  });
});

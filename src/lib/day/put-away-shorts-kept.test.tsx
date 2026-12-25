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
  const { mounted, shared, toolSettings, updateShared, updateToolSettings } = useCachedSettings(
    'roleplay',
    DEFAULT_ROLEPLAY_TOOL_CACHE
  );
  useRoleplayLookPackDeepLink({
    mounted,
    activeCharacterId: shared.activeCharacterId,
    activeSessionId: toolSettings.activeSessionId,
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
    return Response.json({ ok: true });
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

describe('opening another Cast keeps every Short put away (#690)', () => {
  beforeEach(() => {
    // A server with nothing saved yet.
    process.env.PROMPT_DATA_DIR = mkdtempSync(join(dataDir, 'server-'));
    installBrowser();
    saveCharacters(
      Array.from({ length: 21 }, (_, index) => ({
        ...createBlankCharacter(`Lead ${index}`),
        id: castId(index),
      }))
    );
  });
  afterEach(async () => {
    await leave();
    sync.cancelScheduledAutoPush();
  });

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

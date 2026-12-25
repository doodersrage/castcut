/**
 * What another browser saved since stays, with Story left open here or closed. The real desk and phone Story hooks with their
 * own times, this browser's storage, the startup load, and the server's own save and read. All
 * names are made up.
 */
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, afterEach, before, beforeEach, describe, it, mock } from 'node:test';
import { act, createElement, useEffect } from 'react';
import type { Root } from 'react-dom/client';
import {
  applyCharacterRecordFresh,
  createBlankCharacter,
  getCharacter,
  saveCharacters,
  type CharacterRecord,
} from '../character/os';
import { DEFAULT_ROLEPLAY_TOOL_CACHE, type RoleplayToolCache } from '../play/settings';
import { savePromptHistoryStore } from '../prompt/history';
import {
  invalidateSettingsCache,
  loadSettingsCache,
  saveSettingsCache,
  saveSharedSettings,
  type SettingsCache,
} from '../settings/cache';
import { markSettingsNotSyncedWithServer } from '../settings/push-flush';
import { flushBrowserStorageNow, resetBrowserStorageCache } from '../storage/browser-storage';
import { pullNamespaceFromServer, resetServerStorageFingerprints } from '../storage/sync';
import type { RoleplayStoryBeat } from './roleplay';
import {
  saveRoleplayLibrary,
  type RoleplayLibrarySession,
} from './roleplay-library';

const router = { push() {}, replace() {}, prefetch() {} };
mock.module('next/navigation', {
  namedExports: {
    useRouter: () => router,
    usePathname: () => '/story',
    useSearchParams: () => new URLSearchParams(),
  },
});

const NAMES = ['Ada', 'Bea'];
const TOLD = ['the pier at dawn', 'the letter'];
type Story = {
  story: RoleplayStoryBeat[];
  update: (patch: Partial<RoleplayToolCache>) => void;
};
let useDesk: typeof import('../../hooks/useRoleplayToolOrchestration').useRoleplayToolOrchestration;
let usePhone: typeof import('../../hooks/useMobilePlayToolOrchestration').useMobilePlayToolOrchestration;
let createRoot: typeof import('react-dom/client').createRoot;
let route: typeof import('../../app/api/storage/route');
let sync: typeof import('../storage/auto-storage-sync');
let root: Root | null = null;
let story: Story | null = null;

function DeskStory() {
  const vm = useDesk();
  useEffect(() => {
    story = { story: vm.story, update: vm.updateToolSettings };
  });
  return null;
}
function PhoneStory() {
  const vm = usePhone();
  useEffect(() => {
    story = { story: vm.story, update: vm.updateToolSettings };
  });
  return null;
}

/** Added to the clock. */
let later = 0;
const clock = Date.now;
Date.now = () => clock() + later;

/** In short steps: what the page draws only comes at the end of each. */
async function wait(ms: number) {
  for (const end = clock() + ms; clock() < end; ) {
    await act(async () => void (await new Promise(done => setTimeout(done, 10))));
  }
}

let kept = new Map<string, string>();
/** Opens a browser holding `data`, as a new page does. */
function openBrowser(data = new Map<string, string>()) {
  kept = new Map(data);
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
    location: { pathname: '/story', search: '', href: 'http://localhost/story' },
    navigator,
    HTMLIFrameElement: class {},
    matchMedia: () => ({ matches: false, addEventListener() {}, removeEventListener() {} }),
    setTimeout: (run: () => void, ms = 0) => setTimeout(run, ms).unref(),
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
  sync.cancelScheduledAutoPush();
  sync.resetStartupPullRetryForTests();
  markSettingsNotSyncedWithServer();
  resetServerStorageFingerprints();
  resetBrowserStorageCache();
  invalidateSettingsCache();
}

async function leave() {
  const open = root;
  root = null;
  story = null;
  if (open) await act(async () => open.unmount());
}
async function closed() {
  await leave();
  sync.cancelScheduledAutoPush();
  await flushBrowserStorageNow();
  return new Map(kept);
}
const load = async () => {
  await act(async () => void (await sync.autoPullStorageIfEmpty()));
  await wait(50);
};
const push = () => act(async () => void (await sync.autoPushStorageDebounced()));

const lead = (index: number): CharacterRecord => ({
  ...createBlankCharacter(NAMES[index]!),
  id: `lead-${index}`,
  characterName: NAMES[index]!,
  descriptor: 'a tall person in a grey coat',
  bio: { name: NAMES[index]!, look: 'a tall person in a grey coat', personality: 'counts twice' },
  updatedAt: 1000 + index,
});
const savedStory = (index: number): RoleplayLibrarySession => ({
  id: `cast-lead-${index}`,
  createdAt: 5000 + index,
  updatedAt: 100_000 + index,
  title: NAMES[index]!,
  beatCount: 2,
  snapshot: {
    ...DEFAULT_ROLEPLAY_TOOL_CACHE,
    activeSessionId: `cast-lead-${index}`,
    characterName: NAMES[index]!,
    bio: lead(index).bio,
    story: TOLD.map((words, at) => ({
      id: `scene-${at}`,
      title: `Scene ${at}`,
      blurb: `${words} ${index}`,
      at: at + 1,
    })),
  },
});

/** Opens a Cast's story from a link. */
async function open(page: () => null, index = 0) {
  await leave();
  saveSharedSettings({
    ...loadSettingsCache().shared,
    ...applyCharacterRecordFresh(getCharacter(`lead-${index}`)!),
  });
  window.location.search = `?character=lead-${index}`;
  const element = Object.assign(new EventTarget(), {
    nodeType: 1,
    nodeName: 'DIV',
    tagName: 'DIV',
    namespaceURI: 'http://www.w3.org/1999/xhtml',
    ownerDocument: document,
  });
  root = createRoot(element as unknown as Element);
  await act(async () => root!.render(createElement(page)));
  await wait(50);
  window.location.search = '';
  // What opening it changes is saved.
  await wait(2500);
  assert.deepEqual(
    story!.story.map(beat => beat.blurb),
    TOLD.map(words => `${words} ${index}`)
  );
}

let awake: ReturnType<typeof setInterval>;
let dataDir = '';
const previousDataDir = process.env.PROMPT_DATA_DIR;
before(async () => {
  awake = setInterval(() => undefined, 1000);
  dataDir = mkdtempSync(join(tmpdir(), 'castcut-story-idle-'));
  process.env.PROMPT_DATA_DIR = dataDir;
  sync = await import('../storage/auto-storage-sync');
  openBrowser();
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true, BroadcastChannel: undefined });
  route = await import('../../app/api/storage/route');
  globalThis.fetch = (async (input: string | URL, init?: RequestInit) => {
    const url = new URL(String(input), 'http://localhost');
    const method = init?.method?.toUpperCase() ?? 'GET';
    if (url.pathname === '/api/health') {
      return Response.json({ storage: { enabled: true }, comfyui: { ok: true } });
    }
    if (url.pathname === '/api/storage' && (method === 'POST' || method === 'PUT')) {
      const { body, headers } = init!;
      return route[method](new Request(url, { method, body, headers }));
    }
    return Response.json({ ok: true });
  }) as typeof fetch;
  await import('../play/features');
  ({ createRoot } = await import('react-dom/client'));
  useDesk = (await import('../../hooks/useRoleplayToolOrchestration')).useRoleplayToolOrchestration;
  usePhone = (await import('../../hooks/useMobilePlayToolOrchestration')).useMobilePlayToolOrchestration;
});
after(() => {
  clearInterval(awake);
  sync.cancelScheduledAutoPush();
  sync.resetStartupPullRetryForTests();
  if (previousDataDir === undefined) delete process.env.PROMPT_DATA_DIR;
  else process.env.PROMPT_DATA_DIR = previousDataDir;
  rmSync(dataDir, { recursive: true, force: true });
});
beforeEach(async () => {
  later = 0;
  process.env.PROMPT_DATA_DIR = mkdtempSync(join(dataDir, 'server-'));
  openBrowser();
  // Not an empty browser: its start merges the server's copy into its own.
  savePromptHistoryStore([
    { id: 'p', tool: 'flux', prompt: 'a pier', model: 'flux', timestamp: 1 } as never,
  ]);
  saveCharacters([lead(0), lead(1)]);
  saveRoleplayLibrary([savedStory(0), savedStory(1)]);
  await load();
  await push();
});
afterEach(async () => {
  await leave();
  sync.cancelScheduledAutoPush();
});

const changedHere = ({ shared, tools }: SettingsCache) => [
  shared.autoFixRules,
  (tools?.topics as { theme?: string } | undefined)?.theme,
];

describe("another browser's newer settings stay after a reload here", () => {
  for (const [page, element] of [
    ['desk', DeskStory],
    ['phone', PhoneStory],
  ] as const)
  for (const [when, leftOpen] of [
    ['left open', true],
    ['closed first', false],
  ] as const)
    // Closed first is a plain start: the older settings can still win there (#716).
    it(`${page} Story ${when}`, leftOpen ? {} : { todo: '#716' }, async () => {
      const settings = (autoFixRules: boolean, title: string) => (now: SettingsCache) =>
        ({
          ...now,
          shared: { ...now.shared, autoFixRules, ...(leftOpen ? { sessionEmbeddingTokens: ['grain'] } : {}) },
          tools: { ...now.tools, topics: { ...now.tools?.topics, theme: title } },
        }) as SettingsCache;
      saveSettingsCache(settings(false, 'harbours')(loadSettingsCache()));
      await push();
      await open(element);
      await push();
      const server = (await pullNamespaceFromServer<SettingsCache>('settings-cache'))!;
      assert.deepEqual(changedHere(server), [false, 'harbours']);
      if (!leftOpen) await leave();
      // Ten minutes later the other browser saves its change on the server.
      later = 600_000;
      await wait(3000);
      const data = { ...settings(true, 'lighthouses')(server), updatedAt: Date.now() };
      const answer = await route.POST(
        new Request('http://localhost/api/storage', {
          method: 'POST',
          body: JSON.stringify({ namespace: 'settings-cache', data }),
          headers: { 'content-type': 'application/json' },
        })
      );
      assert.equal(answer.status, 200);
      await wait(3000);
      openBrowser(await closed());
      await load();
      const here = changedHere(loadSettingsCache());
      await push();
      const now = (await pullNamespaceFromServer<SettingsCache>('settings-cache'))!;
      const theirs = [true, 'lighthouses'];
      assert.deepEqual({ here, server: changedHere(now) }, { here: theirs, server: theirs });
    });
});

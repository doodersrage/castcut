/**
 * Opening Story never replaces a saved story with an empty one. The real desk and phone Story hooks
 * with their autosaves, this browser's storage read back as after a reload, the startup load, and
 * the server's own save and read. All names are made up.
 */
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, afterEach, before, beforeEach, describe, it, mock } from 'node:test';
import { act, createElement, useEffect, useState, type ReactElement } from 'react';
import type { Root } from 'react-dom/client';
import {
  applyCharacterRecord,
  applyCharacterRecordFresh,
  createBlankCharacter,
  getCharacter,
  saveCharacters,
  subscribeCharacters,
  type CharacterRecord,
} from '../character/os';
import { saveCastSettings } from '../../hooks/useRoleplayLibraryPersist';
import { forgetCastWithStorySession } from '../character/cast-remove';
import { clearCharacterBio, saveCharacterBio } from '../play/cast';
import {
  clearSystemTrayMessages,
  getSystemTrayMessages,
  rememberToastPreference,
  subscribeSystemTrayMessages,
  type SystemTrayMessage,
} from '../app/system-tray-messages';
import { DEFAULT_ROLEPLAY_TOOL_CACHE, type RoleplayToolCache } from '../play/settings';
import { savePromptHistoryStore } from '../prompt/history';
import {
  invalidateSettingsCache,
  loadSettingsCache,
  loadToolSettings,
  saveSharedSettings,
} from '../settings/cache';
import { markSettingsNotSyncedWithServer } from '../settings/push-flush';
import { flushBrowserStorageNow, resetBrowserStorageCache } from '../storage/browser-storage';
import { pullNamespaceFromServer, resetServerStorageFingerprints } from '../storage/sync';
import type { RoleplayScene, RoleplayStoryBeat } from './roleplay';
import {
  clearRoleplayLibraryBioFromCharacter,
  clearStorySessionBioForCast,
  getRoleplayLibrarySession,
  loadRoleplayLibrary,
  saveRoleplayLibrary,
  isBibleAskedAbout,
  snapshotStoryBioForCast,
  syncRoleplayLibraryBioFromCharacter,
  undoClearBible,
  type RoleplayLibrarySession,
} from './roleplay-library';

const went: string[] = [];
const router = { push: (href: string) => void went.push(href), replace() {}, prefetch() {} };
mock.module('next/navigation', {
  namedExports: {
    useRouter: () => router,
    usePathname: () => '/story',
    useSearchParams: () => new URLSearchParams(),
  },
});

/** Story's timers run this many times faster. */
const FAST = 20;
/** The same now: 1 where the waits that go by the clock count too. */
let fast = FAST;
/** The same for Story's own save, after 900 ms. */
let saveFast = FAST;
const CAST = 'lead-0';
const SESSION = `cast-${CAST}`;
const NAMES = Array.from({ length: 25 }, (_, index) => `Lead ${index}`);

type Desk = typeof import('../../hooks/useRoleplayToolOrchestration').useRoleplayToolOrchestration;
type Phone = typeof import('../../hooks/useMobilePlayToolOrchestration').useMobilePlayToolOrchestration;
type Clears = typeof import('../../hooks/roleplay/useStoryClears').useStoryClears;
type StartOver = typeof import('../../hooks/roleplay/useStoryStartOver').useStoryStartOver;
type CastHome = typeof import('../../hooks/useCharacterHomeOrchestration').useCharacterHomeOrchestration;
type Story = {
  story: RoleplayStoryBeat[];
  updateToolSettings: (patch: Partial<RoleplayToolCache>) => void;
  restartStory: () => void;
  undoLastScene: () => Promise<void>;
  playScene: (scene: RoleplayScene) => Promise<void>;
  writeBio: () => Promise<void>;
  /** "Start the story over?". */
  startOver: ReturnType<StartOver>;
};
let useStartOver: StartOver;
let BibleSection: typeof import('../../components/character/CharacterBibleSection').default;
let useDesk: Desk, usePhone: Phone, useClears: Clears, useCastHome: CastHome;
let createRoot: typeof import('react-dom/client').createRoot;
let route: typeof import('../../app/api/storage/route');
let sync: typeof import('../storage/auto-storage-sync');
let root: Root | null = null;
let story: Story | null = null;
let castHome: ReturnType<CastHome> | null = null;
let undo: (() => void) | null = null;
/** The answer to a yes / no question; `signal` closes it. */
let answerQuestion: (options: { signal?: AbortSignal }) => Promise<boolean> = async () => true;
let serverAway = false;
/** The server answers a read once this is done. */
let serverSlow: Promise<void> | null = null;
/** The scene writer's answer. */
let writer: () => Promise<Response> = async () => Response.json({ ok: true });
/** Every notice shown, by its id: they go again after a while. */
const notices = new Map<string, string>();
subscribeSystemTrayMessages(() => {
  for (const { id, text } of getSystemTrayMessages() as SystemTrayMessage[]) notices.set(id, text);
});
let dataDir = '';
const previousDataDir = process.env.PROMPT_DATA_DIR;

function DeskStory() {
  const vm = useDesk();
  const startOver = useStartOver({
    clearStory: vm.session.restartStory,
    clearScenes: () => vm.sceneFlow.setScenes([]),
    writeBio: vm.bioFlow.writeBio,
    leadName: vm.toolSettings.characterName,
    sessionId: vm.toolSettings.activeSessionId,
    story: vm.story,
    sessionRef: vm.sessionRef,
    storyRef: vm.storyRef,
  });
  useEffect(() => {
    story = {
      story: vm.story,
      updateToolSettings: vm.updateToolSettings,
      restartStory: vm.session.restartStory,
      undoLastScene: vm.session.undoLastScene,
      playScene: vm.sceneFlow.playScene,
      writeBio: vm.bioFlow.writeBio,
      startOver,
    };
  });
  return null;
}

/** The phone page's hooks, joined as MobilePlayToolSections joins them. */
function PhoneStory() {
  const { story: reel, storyRef, sessionRef, toolSettings, ...vm } = usePhone();
  const clears = useClears({
    storyRef,
    sessionRef,
    rejectedScenes: toolSettings.rejectedScenes,
    updateToolSettings: vm.updateToolSettings,
    setScenes: vm.setScenes,
  });
  const startOver = useStartOver({
    clearStory: clears.restartStory,
    clearScenes: () => vm.setScenes([]),
    writeBio: vm.writeBio,
    leadName: toolSettings.characterName,
    sessionId: toolSettings.activeSessionId,
    story: reel,
    sessionRef,
    storyRef,
  });
  useEffect(() => {
    story = {
      story: reel,
      updateToolSettings: vm.updateToolSettings,
      playScene: vm.playScene,
      writeBio: vm.writeBio,
      startOver,
      ...clears,
    };
  });
  return null;
}

function CastPage() {
  const vm = useCastHome(CAST);
  useEffect(() => {
    castHome = vm;
  });
  return null;
}

const wait = (ms: number) =>
  act(async () => {
    await new Promise(done => setTimeout(done, ms));
  });
/** The page's timers still to fire, with their time, and its requests to storage under way. */
const timers = new Map<unknown, number>();
let requests = 0;
/** Until `done`, however slow this computer is. */
async function until(done: () => boolean, what: string) {
  const end = Date.now() + 20_000;
  while (!done()) {
    if (Date.now() > end) assert.fail(`never came: ${what}`);
    await wait(5);
  }
}
/** Until nothing is under way: no request, and no page timer of up to `ms` left to fire. */
async function settled(ms = 100) {
  for (let quiet = 0; quiet < 3; quiet += 1) {
    await wait(5);
    await until(() => {
      if (requests === 0 && ![...timers.values()].some(time => time <= ms)) return true;
      quiet = 0;
      return false;
    }, 'a quiet page');
  }
}
/** Story's autosave (900 ms) is through. */
const autosave = () => settled(1000);

async function leave() {
  const open = root;
  root = null;
  story = null;
  castHome = null;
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
  await settled();
  window.location.search = '';
}

type Browser = Map<string, string>;
let kept: Browser = new Map();

/** Opens a browser holding `data`, as a new page does. */
function openBrowser(data: Browser = new Map()) {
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
    setTimeout: (run: () => void, ms = 0) => {
      const timer = setTimeout(() => {
        timers.delete(timer);
        run();
      }, ms / (ms === 900 ? saveFast : fast)).unref();
      timers.set(timer, ms);
      return timer;
    },
    setInterval: (run: () => void, ms?: number) => setInterval(run, ms).unref(),
    clearTimeout: (timer: NodeJS.Timeout) => {
      timers.delete(timer);
      clearTimeout(timer);
    },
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

/** Leaves the page; what this browser holds then. */
async function closed(): Promise<Browser> {
  await leave();
  sync.cancelScheduledAutoPush();
  await flushBrowserStorageNow();
  return new Map(kept);
}
const load = async () => {
  await act(async () => void (await sync.autoPullStorageIfEmpty()));
  await settled();
};
const push = () => act(async () => void (await sync.autoPushStorageDebounced()));
async function reload() {
  openBrowser(await closed());
  await load();
}

const scene = (words: string, at: number): RoleplayStoryBeat => ({
  id: `scene-${at}`,
  title: `Scene ${at}`,
  blurb: words,
  at,
});
const listed = () => getRoleplayLibrarySession(SESSION);
const wordsOf = (entry: { snapshot?: { story?: RoleplayStoryBeat[] } } | null | undefined) =>
  (entry?.snapshot?.story ?? []).map(beat => beat.blurb);
const shown = () => story!.story.map(beat => beat.blurb);
async function onServer() {
  const extras = await pullNamespaceFromServer<{ roleplayLibrary?: RoleplayLibrarySession[] }>(
    'studio-extras'
  );
  return extras?.roleplayLibrary?.find(entry => entry.id === SESSION);
}
const TOLD = ['the pier at dawn', 'the letter', 'the last ferry'];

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
  beatCount: 3,
  snapshot: {
    ...DEFAULT_ROLEPLAY_TOOL_CACHE,
    activeSessionId: `cast-lead-${index}`,
    characterName: NAMES[index]!,
    bio: lead(index).bio,
    story: TOLD.map((words, at) => scene(index ? `${words} ${index}` : words, at + 1)),
  },
});
const activate = (id: string) =>
  saveSharedSettings({
    ...loadSettingsCache().shared,
    ...applyCharacterRecordFresh(getCharacter(id)!),
  });

/** A browser with `count` stories, all on the server, and the Casts. The browser, closed. */
async function begin(count = 4, cast: Partial<CharacterRecord> = {}): Promise<Browser> {
  openBrowser();
  // Not an empty browser: its start merges the server's lists into its own.
  savePromptHistoryStore([
    { id: 'p', tool: 'flux', prompt: 'a pier', model: 'flux', timestamp: 1 } as never,
  ]);
  saveCharacters(NAMES.map((_, index) => ({ ...lead(index), ...(index ? {} : cast) })));
  saveRoleplayLibrary(Array.from({ length: count }, (_, index) => savedStory(index)));
  activate(count > 1 ? 'lead-1' : CAST);
  await load();
  await push();
  assert.deepEqual(wordsOf(await onServer()), TOLD);
  return closed();
}

/** The same browser without this Cast's story: made elsewhere, or lost here. */
async function without(full: Browser): Promise<Browser> {
  openBrowser(full);
  saveRoleplayLibrary(loadRoleplayLibrary().filter(entry => entry.id !== SESSION));
  return closed();
}

/**
 * A link to a Cast's story, that Cast active. With another one active Story goes back to it (#643);
 * what a link does to the saved story then has its own test.
 */
const openLink = (page: () => null, id = CAST) => {
  activate(id);
  return visit(createElement(page), `?character=${id}`);
};

/** Each way to open this Cast's story. */
const WAYS: Record<string, () => Promise<void>> = {
  'desk, a link': () => openLink(DeskStory),
  'desk, the menu': async () => {
    activate(CAST);
    await visit(createElement(DeskStory));
  },
  'phone, a link': () => openLink(PhoneStory),
  'phone, the menu': async () => {
    activate(CAST);
    await visit(createElement(PhoneStory));
  },
  'Continue on the Cast page': async () => {
    await visit(createElement(CastPage));
    await act(async () => castHome!.continueRoleplay());
    assert.equal(went.at(-1), `/story?character=${CAST}`);
    await openLink(DeskStory);
  },
};

/** The server and a second browser that had the story still have it, and Story here shows it. */
async function assertKept(full: Browser) {
  await autosave();
  await push();
  assert.deepEqual(wordsOf(await onServer()), TOLD, 'on the server');
  await reload();
  await openLink(DeskStory);
  await autosave();
  await push();
  assert.deepEqual(shown(), TOLD, 'in Story after a reload');
  assert.deepEqual(wordsOf(await onServer()), TOLD, 'on the server after a second visit');
  await closed();
  openBrowser(full);
  await load();
  assert.deepEqual(wordsOf(listed()), TOLD, 'in the browser that had it');
}

// The page's timers are unref'd; a save that waits on one must not end the run.
let awake: ReturnType<typeof setInterval>;

before(async () => {
  awake = setInterval(() => undefined, 1000);
  dataDir = mkdtempSync(join(tmpdir(), 'castcut-story-opening-'));
  process.env.PROMPT_DATA_DIR = dataDir;
  sync = await import('../storage/auto-storage-sync');
  openBrowser();
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true, BroadcastChannel: undefined });
  const { default: _dialog, ...dialog } = await import('../../components/ui/ConfirmDialog');
  void _dialog;
  mock.module('../../components/ui/ConfirmDialog', {
    namedExports: { ...dialog, confirmAction: (options: { signal?: AbortSignal }) => answerQuestion(options) },
  });
  const notice = await import('../app/undo-notice');
  mock.module('../app/undo-notice', {
    namedExports: {
      ...notice,
      undoNotice: (input: { undo: () => void }) => {
        undo = input.undo;
        return true;
      },
    },
  });
  route = await import('../../app/api/storage/route');
  globalThis.fetch = (async (input: string | URL, init?: RequestInit) => {
    const url = new URL(String(input), 'http://localhost');
    const method = init?.method?.toUpperCase() ?? 'GET';
    if (serverAway) throw new TypeError('Failed to fetch');
    if (serverSlow && url.pathname === '/api/storage' && method === 'PUT') await serverSlow;
    if (url.pathname === '/api/health') return Response.json({ storage: { enabled: true } });
    if (url.pathname === '/api/storage' && (method === 'POST' || method === 'PUT')) {
      const { body, headers } = init!;
      requests += 1;
      try {
        return await route[method](new Request(url, { method, body, headers }));
      } finally {
        requests -= 1;
      }
    }
    if (url.pathname === '/api/roleplay') return writer();
    return Response.json({ ok: true });
  }) as typeof fetch;
  await import('../play/features');
  BibleSection = (await import('../../components/character/CharacterBibleSection')).default;
  ({ createRoot } = await import('react-dom/client'));
  useDesk = (await import('../../hooks/useRoleplayToolOrchestration')).useRoleplayToolOrchestration;
  usePhone = (await import('../../hooks/useMobilePlayToolOrchestration')).useMobilePlayToolOrchestration;
  useClears = (await import('../../hooks/roleplay/useStoryClears')).useStoryClears;
  useStartOver = (await import('../../hooks/roleplay/useStoryStartOver')).useStoryStartOver;
  useCastHome = (await import('../../hooks/useCharacterHomeOrchestration')).useCharacterHomeOrchestration;
});

after(() => {
  clearInterval(awake);
  sync.cancelScheduledAutoPush();
  sync.resetStartupPullRetryForTests();
  if (previousDataDir === undefined) delete process.env.PROMPT_DATA_DIR;
  else process.env.PROMPT_DATA_DIR = previousDataDir;
  rmSync(dataDir, { recursive: true, force: true });
});

beforeEach(() => {
  process.env.PROMPT_DATA_DIR = mkdtempSync(join(dataDir, 'server-'));
  serverAway = false;
  writer = async () => Response.json({ ok: true });
  clearSystemTrayMessages();
  notices.clear();
  undo = null;
  answerQuestion = async () => true;
});
afterEach(async () => {
  await leave();
  sync.cancelScheduledAutoPush();
});

describe('opening a Cast whose story this browser lacks', () => {
  for (const [way, open] of Object.entries(WAYS)) {
    it(`${way}: before the startup load, which ends before Story saves`, async () => {
      const full = await begin();
      openBrowser(await without(full));
      await open();
      await load();
      const inStory = shown();
      await assertKept(full);
      assert.deepEqual(inStory, TOLD, 'in Story once the load is done');
    });

    it(`${way}: before the startup load, which ends after Story saved`, async () => {
      const full = await begin();
      openBrowser(await without(full));
      await open();
      await autosave();
      await load();
      const inStory = shown();
      await assertKept(full);
      assert.deepEqual(inStory, TOLD, 'in Story once the load is done');
    });

    it(`${way}: the server away, then back`, async () => {
      const full = await begin();
      openBrowser(await without(full));
      serverAway = true;
      await load();
      await open();
      await autosave();
      serverAway = false;
      await load();
      const inStory = shown();
      await assertKept(full);
      assert.deepEqual(inStory, TOLD, 'in Story once the server is back');
    });

    it(`${way}: an empty draft left from an earlier visit`, async () => {
      const full = await begin();
      openBrowser(await without(full));
      serverAway = true;
      await open();
      await autosave();
      openBrowser(await closed());
      serverAway = false;
      await open();
      await autosave();
      await load();
      const inStory = shown();
      await assertKept(full);
      assert.deepEqual(inStory, TOLD, 'in Story once the load is done');
    });
  }

  for (const way of ['desk, a link', 'phone, a link']) {
    it(`${way}: the list changed after the load (an older backup put back)`, async () => {
      const full = await begin();
      openBrowser(full);
      await load();
      saveRoleplayLibrary(loadRoleplayLibrary().filter(entry => entry.id !== SESSION));
      await WAYS[way]!();
      await assertKept(full);
    });

    it(`${way}: the oldest of 25 stories, 24 kept here`, async () => {
      const full = await begin(24);
      openBrowser(full);
      await load();
      saveRoleplayLibrary([savedStory(24), ...loadRoleplayLibrary()]);
      await push();
      assert.equal(listed(), null, 'the oldest is not in this browser');
      await WAYS[way]!();
      await autosave();
      await push();
      assert.deepEqual(wordsOf(await onServer()), TOLD);
      assert.equal(loadRoleplayLibrary().length, 24);
      assert.ok(getRoleplayLibrarySession('cast-lead-1'), 'the next oldest is still here');
    });

    it(`${way}: another Cast's scene written while the load runs`, async () => {
      const full = await begin();
      openBrowser(await without(full));
      let answer = () => {};
      serverSlow = new Promise(done => (answer = done));
      const loading = sync.autoPullStorageIfEmpty();
      await settled();
      saveRoleplayLibrary(
        loadRoleplayLibrary().map(entry =>
          entry.id === 'cast-lead-1' ? { ...entry, updatedAt: Date.now() } : entry
        )
      );
      await WAYS[way]!();
      answer();
      serverSlow = null;
      await act(async () => void (await loading));
      await settled();
      const inStory = shown();
      await assertKept(full);
      assert.deepEqual(inStory, TOLD, 'in Story once the load is done');
    });

    it(`${way}, while another Cast is active`, async () => {
      const full = await begin();
      openBrowser(await without(full));
      await visit(
        createElement(way.startsWith('desk') ? DeskStory : PhoneStory),
        `?character=${CAST}`
      );
      await autosave();
      await load();
      await assertKept(full);
    });

    for (const [what, cast] of [
      ['no bible', { bio: undefined }],
      ['a bible with no personality', { bio: { name: 'Lead 0', look: 'grey', personality: '' } }],
    ] as const) {
      it(`${way}: a Cast with ${what}`, async () => {
        const full = await begin(4, cast);
        openBrowser(await without(full));
        const before = JSON.stringify(getCharacter(CAST)!.bio);
        await WAYS[way]!();
        await autosave();
        assert.equal(JSON.stringify(getCharacter(CAST)!.bio), before, 'its bible is as it was');
        await load();
        await assertKept(full);
      });
    }

    it(`${way}: another Cast opened from the empty story`, async () => {
      const full = await begin();
      openBrowser(await without(full));
      await WAYS[way]!();
      await act(async () =>
        saveSharedSettings({
          ...loadSettingsCache().shared,
          ...applyCharacterRecordFresh(getCharacter('lead-2')!),
        })
      );
      await autosave();
      await load();
      await assertKept(full);
    });

    it(`${way}: its bible changed, no scene written`, async () => {
      const full = await begin();
      openBrowser(await without(full));
      await WAYS[way]!();
      await act(async () =>
        story!.updateToolSettings({
          bio: { name: 'Lead 0', look: 'in a red coat', personality: 'counts once' },
        })
      );
      await autosave();
      assert.equal(getCharacter(CAST)!.bio?.look, 'in a red coat', 'the bible is on the Cast');
      await load();
      await assertKept(full);
    });
  }

  it('a Cast that Story made, its story not here', async () => {
    const made = 'char-rp-told';
    openBrowser();
    savePromptHistoryStore([
      { id: 'p', tool: 'flux', prompt: 'a pier', model: 'flux', timestamp: 1 } as never,
    ]);
    saveCharacters([{ ...lead(0), id: made }, lead(1)]);
    const saved = savedStory(0);
    saveRoleplayLibrary([
      { ...saved, id: 'told', snapshot: { ...saved.snapshot, activeSessionId: 'told' } },
      savedStory(1),
    ]);
    activate('lead-1');
    await load();
    await push();
    saveRoleplayLibrary(loadRoleplayLibrary().filter(entry => entry.id !== 'told'));
    openBrowser(await closed());
    await openLink(DeskStory, made);
    await autosave();
    assert.equal(getRoleplayLibrarySession('told'), null, 'nothing is saved');
    await load();
    assert.deepEqual(shown(), TOLD);
    await autosave();
    await push();
    const extras = await pullNamespaceFromServer<{ roleplayLibrary?: RoleplayLibrarySession[] }>(
      'studio-extras'
    );
    assert.deepEqual(wordsOf(extras?.roleplayLibrary?.find(entry => entry.id === 'told')), TOLD);
  });

  it('a browser that still has the scenes repairs a server that holds the empty story', async () => {
    const full = await begin();
    // The server as an earlier version left it: the empty story over the scenes.
    process.env.PROMPT_DATA_DIR = mkdtempSync(join(dataDir, 'server-'));
    const { snapshot, ...rest } = savedStory(0);
    const empty = { ...rest, createdAt: 9000, updatedAt: 900_000 };
    await route.POST(
      new Request('http://localhost/api/storage', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          namespace: 'studio-extras',
          data: { roleplayLibrary: [{ ...empty, snapshot: { ...snapshot, story: [] } }] },
        }),
      })
    );
    assert.deepEqual(wordsOf(await onServer()), []);
    openBrowser(full);
    await load();
    await push();
    assert.deepEqual(wordsOf(listed()), TOLD, 'here');
    assert.deepEqual(wordsOf(await onServer()), TOLD, 'on the server');
  });
});

describe("each of Story's own saves keeps the saved story", () => {
  for (const [who, page, save] of [
    ['the desk page', DeskStory, autosave],
    ['the phone page', PhoneStory, autosave],
    ["a link to another Cast's story", DeskStory, () => openLink(DeskStory, 'lead-2')],
  ] as const) {
    it(`${who}: a story only opened, the saved one not here yet`, async () => {
      const full = await begin();
      openBrowser(await without(full));
      await openLink(page);
      assert.deepEqual(shown(), []);
      await save();
      assert.equal(listed(), null, 'opening it saves nothing');
      await push();
      assert.deepEqual(wordsOf(await onServer()), TOLD, 'on the server');
      await load();
      await assertKept(full);
    });

    it(`${who}: a story with no scene, the saved one here`, async () => {
      const full = await begin();
      openBrowser(full);
      await load();
      await openLink(page);
      await autosave();
      const bio = { ...lead(0).bio!, personality: 'sings' };
      await act(async () => story!.updateToolSettings({ story: [], bio }));
      await save();
      assert.deepEqual(wordsOf(listed()), TOLD, 'in the list');
      await push();
      assert.deepEqual(wordsOf(await onServer()), TOLD, 'on the server');
      await assertKept(full);
    });
  }
});

describe('what Story opens is not an edit, what a person changes is', () => {
  for (const [name, page] of [
    ['desk', DeskStory],
    ['phone', PhoneStory],
  ] as const) {
    it(`${name}: the saved story arrives after Story opened an empty one`, async () => {
      const full = await begin();
      openBrowser(full);
      await load();
      saveRoleplayLibrary(
        loadRoleplayLibrary().map(entry =>
          entry.id === SESSION
            ? {
                ...entry,
                updatedAt: entry.updatedAt + 1,
                snapshot: { ...entry.snapshot, setting: 'a night train' },
              }
            : entry
        )
      );
      await push();
      openBrowser(await without(await closed()));
      const before = getCharacter(CAST)?.setting;
      assert.notEqual(before, 'a night train');
      await openLink(page);
      await load();
      await settled();
      assert.deepEqual(shown(), TOLD);
      await autosave();
      assert.equal(getCharacter(CAST)?.setting, before, 'the Cast');
    });

    it(`${name}: a setting typed before the first scene`, async () => {
      openBrowser(await begin());
      await load();
      await openLink(page, 'lead-5');
      await autosave();
      await act(async () => story!.updateToolSettings({ setting: 'a night train' }));
      await autosave();
      await openLink(page, 'lead-2');
      await autosave();
      await openLink(page, 'lead-5');
      assert.equal(
        loadToolSettings('roleplay', DEFAULT_ROLEPLAY_TOOL_CACHE).setting,
        'a night train'
      );
    });
  }
});

describe('Clear bible on the Cast page', () => {
  /** What the button does, and its Undo (CharacterBibleSection). */
  function clearBible(id = CAST) {
    const before = getCharacter(id)!.bio!;
    const snapshot = snapshotStoryBioForCast(id);
    const record = clearCharacterBio(id)!;
    clearRoleplayLibraryBioFromCharacter(record);
    clearStorySessionBioForCast(id);
    return () => undoClearBible(snapshot, before).outcome;
  }
  /** The bible section on the Cast page; `press` runs what its button does. */
  let press = (_testId: string) => {};
  let show = (_id: string) => {};
  function BiblePage() {
    const [id, setId] = useState(CAST);
    const [character, setCharacter] = useState(() => getCharacter(CAST)!);
    useEffect(() => {
      show = next => {
        setId(next);
        setCharacter(getCharacter(next)!);
      };
      return subscribeCharacters(() => setCharacter(getCharacter(id)!));
    }, [id]);
    const page = BibleSection({
      character,
      // As the Cast page does: the updated Cast is the active one.
      onUpdated: record => {
        setCharacter(record);
        activate(record.id);
      },
    });
    useEffect(() => {
      press = testId => {
        const find = (node: unknown): (() => void) | undefined => {
          if (Array.isArray(node)) return node.map(find).find(Boolean);
          const props = (node as ReactElement<Record<string, unknown>> | null)?.props;
          if (!props) return undefined;
          return props.testId === testId ? (props.onClick as () => void) : find(props.children);
        };
        find(page)!();
      };
    });
    return null;
  }

  for (const [when, asked, said] of [
    ['a new bible comes, then yes at once', 'same', true],
    ['a new bible comes and shows', 'shown', false],
    ['nothing comes', 'none', false],
  ] as const) {
    it(`Clear bible, notifications off, ${when}`, async () => {
      openBrowser(await begin());
      await load();
      rememberToastPreference(false);
      activate(CAST);
      await visit(createElement(BiblePage));
      let yes = () => {};
      let closed_ = false;
      answerQuestion = ({ signal }) =>
        new Promise(done => {
          yes = () => done(true);
          signal?.addEventListener('abort', () => {
            closed_ = true;
            done(false);
          });
        });
      await act(async () => press('cast-bible-clear'));
      const written = () => saveCharacterBio(CAST, NEW);
      if (asked === 'shown') await act(async () => void written());
      await settled();
      assert.equal(closed_, asked === 'shown');
      await act(async () => {
        yes();
        if (asked === 'same') written();
      });
      await settled();
      assert.equal(
        getCharacter(CAST)?.bio?.personality,
        asked === 'none' ? undefined : 'sings',
        'the bible'
      );
      const text = 'The bible has changed since, so nothing was cleared.';
      assert.equal([...notices.values()].includes(text), said);
    });
  }

  for (const [how, go] of [
    ['the page is left', leave],
    ['another Cast is shown', () => act(async () => show('lead-5'))],
  ] as const) {
    it(`Clear bible, notifications off, ${how} while the question is open`, async () => {
      openBrowser(await begin());
      await load();
      rememberToastPreference(false);
      activate(CAST);
      await visit(createElement(BiblePage));
      const before = getCharacter(CAST)?.bio;
      assert.ok(before);
      let yes = () => {};
      let closed_ = false;
      answerQuestion = ({ signal }) =>
        new Promise(done => {
          yes = () => done(true);
          signal?.addEventListener('abort', () => {
            closed_ = true;
            done(false);
          });
        });
      await act(async () => press('cast-bible-clear'));
      await settled();
      assert.equal(closed_, false);
      await go();
      activate('lead-5');
      await act(async () => yes());
      await settled();
      assert.deepEqual(getCharacter(CAST)?.bio, before, 'the bible is still there');
      assert.equal(loadSettingsCache().shared.activeCharacterId, 'lead-5', 'the active Cast');
      assert.equal(closed_, true, 'the question is closed');
    });
  }

  const draft = () => loadToolSettings('roleplay', DEFAULT_ROLEPLAY_TOOL_CACHE);
  const NEW = { name: NAMES[0]!, look: 'a tall person in a red coat', personality: 'sings' };

  for (const [page, element] of [
    ['desk', DeskStory],
    ['phone', PhoneStory],
  ] as const) {
    async function onCastPage() {
      openBrowser(await begin());
      await load();
      await openLink(element);
      await act(async () => story!.updateToolSettings({ rejectedScenes: [scene('no', 9)] }));
      await autosave();
      await leave();
    }
    async function assertScenes(words: string[], personality: string | undefined, when: string) {
      await autosave();
      await push();
      assert.deepEqual(shown(), words, `in Story ${when}`);
      assert.deepEqual(wordsOf(listed()), words, `in the list ${when}`);
      assert.deepEqual(wordsOf(await onServer()), words, `on the server ${when}`);
      assert.equal(getCharacter(CAST)?.bio?.personality, personality, `the Cast's bible ${when}`);
      assert.equal(draft().bio?.personality, personality, `Story's bible ${when}`);
    }

    it(`${page}: the scenes stay, the bible stays gone`, async () => {
      await onCastPage();
      clearBible();
      assert.deepEqual(
        draft().story?.map(beat => beat.blurb),
        TOLD
      );
      assert.equal(draft().rejectedScenes?.length, 1);
      await visit(createElement(element));
      await assertScenes(TOLD, undefined, 'at once');
      await act(async () => story!.updateToolSettings({ extraHints: 'rain' }));
      await assertScenes(TOLD, undefined, 'after another save');
      await reload();
      await openLink(element);
      await assertScenes(TOLD, undefined, 'after a reload');
    });

    it(`${page}: then a new bible on the Cast page, and a scene`, async () => {
      await onCastPage();
      clearBible();
      await visit(createElement(element));
      await autosave();
      await leave();
      syncRoleplayLibraryBioFromCharacter(saveCharacterBio(CAST, NEW)!);
      await openLink(element);
      await assertScenes(TOLD, 'sings', 'with the new bible');
      await act(async () =>
        story!.updateToolSettings({ story: [...story!.story, scene('a new one', 20)] })
      );
      await assertScenes([...TOLD, 'a new one'], 'sings', 'with a new scene');
    });

    /** The Cast's bible here, in the list and on the server, whatever Story holds open. */
    async function assertBible(personality: string | undefined, when: string) {
      await push();
      const extras = await pullNamespaceFromServer<{ characters?: CharacterRecord[] }>(
        'studio-extras'
      );
      assert.equal(getCharacter(CAST)?.bio?.personality, personality, `the Cast's ${when}`);
      assert.equal(listed()?.snapshot.bio?.personality, personality, `in the list ${when}`);
      assert.equal(
        extras?.characters?.find(entry => entry.id === CAST)?.bio?.personality,
        personality,
        `on the server ${when}`
      );
      assert.equal((await onServer())?.snapshot.bio?.personality, personality, `its story ${when}`);
      assert.deepEqual(wordsOf(listed()), TOLD, `the scenes ${when}`);
    }

    it(`${page}: then a new bible, and another Cast opened before Story`, async () => {
      await onCastPage();
      clearBible();
      syncRoleplayLibraryBioFromCharacter(saveCharacterBio(CAST, NEW)!);
      await openLink(element, 'lead-2');
      await autosave();
      await assertBible('sings', 'with another Cast open');
      await openLink(element);
      await assertScenes(TOLD, 'sings', 'back again');
      await reload();
      await assertBible('sings', 'after a reload');
    });

    it(`${page}: then a new bible while Story is open in a second tab`, async () => {
      await onCastPage();
      clearBible();
      await visit(createElement(element));
      await autosave();
      syncRoleplayLibraryBioFromCharacter(saveCharacterBio(CAST, NEW)!);
      await act(async () => story!.updateToolSettings({ extraHints: 'rain' }));
      await autosave();
      await assertBible('sings', "after the other tab's save");
      await openLink(element, 'lead-2');
      await autosave();
      await assertBible('sings', 'with another Cast open there');
    });

    it(`${page}: nothing new written, another Cast opened and back, the bible stays gone`, async () => {
      const full = await begin();
      await onCastPage();
      clearBible();
      await openLink(element, 'lead-2');
      await autosave();
      await assertBible(undefined, 'with another Cast open');
      await openLink(element);
      await act(async () => story!.updateToolSettings({ extraHints: 'rain' }));
      await assertScenes(TOLD, undefined, 'back again');
      await reload();
      await assertBible(undefined, 'after a reload');
      await closed();
      openBrowser(full);
      await load();
      await openLink(element);
      await autosave();
      await assertBible(undefined, 'in another browser');
    });

    for (const where of ['Cast page', 'Story, not saved yet'] as const) {
      it(`${page}: Undo once there is a new bible (${where}) keeps the new one`, async () => {
        await onCastPage();
        const putBack = clearBible();
        if (where === 'Cast page') {
          syncRoleplayLibraryBioFromCharacter(saveCharacterBio(CAST, NEW)!);
          assert.equal(putBack(), 'replaced');
          await assertBible('sings', 'after Undo');
        }
        await visit(createElement(element));
        if (where !== 'Cast page') {
          await act(async () => story!.updateToolSettings({ bio: NEW }));
          assert.equal(putBack(), 'replaced');
        }
        await assertScenes(TOLD, 'sings', 'after Undo');
      });
    }

    for (const first of [false, true]) {
      it(`${page}: no saved story, cleared before Story is opened${
        first ? ', a first scene written' : ''
      }, then Undo`, async () => {
        openBrowser(await begin());
        await load();
        const bible = () => getCharacter('lead-5')?.bio?.personality;
        const putBack = clearBible('lead-5');
        await openLink(element, 'lead-5');
        await act(async () => story!.updateToolSettings({ extraHints: 'rain' }));
        await autosave();
        assert.equal(draft().bio?.personality, 'to be discovered', 'what Story makes up');
        assert.equal(bible(), undefined, 'not saved by opening');
        assert.equal(getRoleplayLibrarySession('cast-lead-5'), null);
        const words = first ? ['a first scene'] : [];
        if (first) {
          await act(async () => story!.updateToolSettings({ story: [scene(words[0]!, 1)] }));
          await autosave();
        }
        await act(async () => assert.equal(putBack(), 'restored'));
        const check = (when: string) => {
          assert.equal(bible(), 'counts twice', `the Cast's ${when}`);
          assert.equal(draft().bio?.personality, 'counts twice', `Story's ${when}`);
          assert.deepEqual(shown(), words, `the scenes ${when}`);
        };
        await autosave();
        check('after Undo');
        await push();
        await reload();
        await openLink(element, 'lead-5');
        await autosave();
        check('after a reload');
      });
    }

    it(`${page}: "Clear the bible?" is about the bible there when it was asked`, async () => {
      await onCastPage();
      const bio = getCharacter(CAST)!.bio!;
      const asked = snapshotStoryBioForCast(CAST);
      await visit(createElement(element));
      await act(async () =>
        story!.updateToolSettings({ story: [...story!.story, scene('the harbour', 41)] })
      );
      await autosave();
      assert.ok(isBibleAskedAbout(asked, bio), 'a new scene changes nothing');
      await act(async () => story!.updateToolSettings({ bio: NEW }));
      await settled();
      assert.ok(!isBibleAskedAbout(asked, bio), 'a new bible in Story');
      await autosave();
      assert.ok(!isBibleAskedAbout(asked, bio), 'and on the Cast');
    });

    it(`${page}: Undo once the same bible is there again`, async () => {
      await onCastPage();
      const old = getCharacter(CAST)!.bio!;
      const putBack = clearBible();
      await visit(createElement(element));
      await act(async () => story!.updateToolSettings({ bio: old }));
      await act(async () => assert.equal(putBack(), 'restored'));
      await assertScenes(TOLD, 'counts twice', 'after Undo');
    });

    it(`${page}: Undo after a scene was added`, async () => {
      await onCastPage();
      const putBack = clearBible();
      await visit(createElement(element));
      await act(async () =>
        story!.updateToolSettings({ story: [...story!.story, scene('a new one', 20)] })
      );
      await autosave();
      await act(async () => putBack());
      await assertScenes([...TOLD, 'a new one'], 'counts twice', 'after Undo');
      await reload();
      await openLink(element);
      await assertScenes([...TOLD, 'a new one'], 'counts twice', 'after a reload');
    });

    it(`${page}: Start over with a new bible begins with the opening scene`, async () => {
      openBrowser(await begin());
      await load();
      await openLink(element);
      await act(async () =>
        story!.updateToolSettings({
          referenceImageFilename: 'plate.png',
          referenceImageUrl: '/view/plate.png',
        })
      );
      writer = async () => Response.json({ bio: NEW, prompt: 'a pier', scenes: [] });
      await act(async () => story!.writeBio());
      await autosave();
      assert.equal(shown().length, 1);
      assert.equal(TOLD.includes(shown()[0]!), false);
      await assertScenes(shown(), 'sings', 'after Start over');
    });
  }
});

describe('what a person clears stays cleared, what they write is saved', () => {
  for (const [page, element] of [
    ['desk', DeskStory],
    ['phone', PhoneStory],
  ] as const) {
    const open = () => openLink(element);
    /** Here after a reload, on the server, and in a browser that had it before. */
    async function assertEverywhere(full: Browser, words: string[]) {
      await push();
      assert.deepEqual(wordsOf(await onServer()), words, 'on the server');
      await reload();
      await open();
      await autosave();
      assert.deepEqual(shown(), words, 'after a reload');
      await push();
      await closed();
      openBrowser(full);
      await load();
      assert.deepEqual(wordsOf(listed()), words, 'in another browser');
      await open();
      await autosave();
      await push();
      assert.deepEqual(shown(), words, 'in Story there');
      assert.deepEqual(wordsOf(await onServer()), words, 'on the server after that');
    }

    it(`${page}: Start over`, async () => {
      const full = await begin();
      openBrowser(full);
      await load();
      await open();
      await act(async () => story!.restartStory());
      await autosave();
      await assertEverywhere(full, []);
    });

    it(`${page}: Start over, the page left at once`, async () => {
      const full = await begin();
      openBrowser(full);
      await load();
      await open();
      await act(async () => story!.restartStory());
      await settled();
      await reload();
      await open();
      await autosave();
      assert.deepEqual(shown(), []);
    });

    it(`${page}: Start over, then Undo`, async () => {
      const full = await begin();
      openBrowser(full);
      await load();
      await open();
      await act(async () => story!.restartStory());
      await autosave();
      await act(async () => undo!());
      await autosave();
      await assertEverywhere(full, TOLD);
    });

    it(`${page}: the only scene taken back`, async () => {
      const full = await begin();
      openBrowser(full);
      await load();
      await open();
      for (let left = TOLD.length; left > 0; left -= 1) {
        await act(async () => story!.undoLastScene());
        await settled();
      }
      await autosave();
      await assertEverywhere(full, []);
    });

    it(`${page}: a new Cast's first scene`, async () => {
      const full = await begin();
      openBrowser(full);
      await load();
      await openLink(element, 'lead-5');
      await autosave();
      await act(async () =>
        story!.updateToolSettings({ story: [scene('the first scene', 1)] })
      );
      await autosave();
      const saved = () => getRoleplayLibrarySession('cast-lead-5');
      assert.deepEqual(wordsOf(saved()), ['the first scene']);
      await push();
      await closed();
      openBrowser(full);
      await load();
      assert.deepEqual(wordsOf(saved()), ['the first scene'], 'in another browser');
    });

    /** Plays a scene; the writer answers when `fail` is called: it couldn't write it. */
    async function playUnwritten(id: string) {
      await act(async () =>
        story!.updateToolSettings({
          referenceImageFilename: 'plate.png',
          referenceImageUrl: '/view/plate.png',
        })
      );
      let answer = (_written: boolean) => {};
      writer = () =>
        new Promise(done => {
          answer = written =>
            done(
              written
                ? Response.json({ prompt: 'a pier', scenes: [] })
                : Response.json({ error: 'No writer.' }, { status: 500 })
            );
        });
      let playing = Promise.resolve();
      await act(async () => {
        playing = story!.playScene({ id, title: 'A door', blurb: 'She opens it.' });
      });
      return async (written = false) => {
        answer(written);
        await act(async () => playing);
        await autosave();
        await push();
        await settled();
      };
    }

    it(`${page}: a first scene that couldn't be written stays away, the next one is saved`, async () => {
      openBrowser(await begin());
      await load();
      await openLink(element, 'lead-5');
      const saved = () => getRoleplayLibrarySession('cast-lead-5');
      const fail = await playUnwritten('door');
      await autosave();
      assert.deepEqual(wordsOf(saved()), ['She opens it.'], 'listed while it is written');
      await fail();
      assert.deepEqual(shown(), [], 'once the writer failed');
      assert.deepEqual(wordsOf(saved()), []);
      await reload();
      await openLink(element, 'lead-5');
      await autosave();
      assert.deepEqual(shown(), [], 'after a reload');
      await act(async () => story!.updateToolSettings({ story: [scene('the next one', 2)] }));
      await autosave();
      assert.deepEqual(wordsOf(saved()), ['the next one']);
    });

    const said = () =>
      [...notices.values()].filter(text => text.includes("wasn't written yet"));
    const MINE = ' Your words: “She opens it.”';
    const AGAIN =
      "Lead 0's saved story is open again. The scene that wasn't written yet was not kept.";
    const LEFT = "Lead 0's saved story was kept. The scene that wasn't written yet was not.";

    for (const listedFirst of [false, true]) {
      for (const [then, act_] of [
        ['it is taken back', 'undo'],
        ['Start over', 'start-over'],
        ['it gets written', 'written'],
        ["it can't be written", 'failed'],
      ] as const) {
        it(`${page}: the real story arrives while a first scene ${
          listedFirst ? 'already listed ' : ''
        }is written, then ${then}`, async () => {
          const full = await begin();
          openBrowser(await without(full));
          await openLink(element);
          const answer = await playUnwritten('own-words');
          if (listedFirst) await autosave();
          await load();
          assert.deepEqual(shown(), TOLD, 'shown as soon as it is there');
          assert.deepEqual(said(), [AGAIN + MINE]);
          await autosave();
          await push();
          assert.deepEqual(wordsOf(await onServer()), TOLD, 'on the server while it is written');
          let words = TOLD;
          if (act_ === 'undo') {
            await act(async () => story!.undoLastScene());
            words = TOLD.slice(0, 2);
          } else if (act_ === 'start-over') {
            await act(async () => story!.restartStory());
            words = [];
          } else await answer(act_ === 'written');
          await autosave();
          assert.deepEqual(shown(), words);
          assert.equal(said().length, 1, 'said once');
          await assertEverywhere(full, words);
        });

        if (listedFirst && (act_ === 'undo' || act_ === 'start-over')) {
          it(`${page}: the real story in the list, not shown yet, then ${then}`, async () => {
            const full = await begin();
            openBrowser(await without(full));
            await openLink(element);
            await playUnwritten('own-words');
            // In the same step: the list has the story, Story hasn't shown it.
            await act(async () => {
              saveRoleplayLibrary([savedStory(0), ...loadRoleplayLibrary()]);
              if (act_ === 'undo') await story!.undoLastScene();
              else story!.restartStory();
            });
            await autosave();
            assert.deepEqual(shown(), TOLD);
            if (undo) await act(async () => undo!());
            await autosave();
            assert.deepEqual(shown(), TOLD, 'Undo leaves it');
            await assertEverywhere(full, TOLD);
          });
        }
      }
    }

    it(`${page}: Start over, the saved story arrives, then Undo`, async () => {
      const full = await begin();
      openBrowser(await without(full));
      await openLink(element);
      await act(async () => story!.updateToolSettings({ story: [scene('written here', 40)] }));
      await autosave();
      await act(async () => story!.restartStory());
      await autosave();
      await load();
      assert.deepEqual(shown(), TOLD);
      await act(async () => undo!());
      await autosave();
      assert.deepEqual(shown(), TOLD);
      await assertEverywhere(full, TOLD);
    });

    it(`${page}: Start over, a new first scene, then Undo`, async () => {
      openBrowser(await begin());
      await load();
      await open();
      await act(async () => story!.restartStory());
      await act(async () => story!.updateToolSettings({ story: [scene('a new one', 40)] }));
      await autosave();
      await act(async () => undo!());
      await autosave();
      assert.deepEqual(shown(), [...TOLD, 'a new one'], 'the new one stays');
      assert.deepEqual(wordsOf(listed()), [...TOLD, 'a new one']);
    });

    for (const notices_ of ['on', 'off'] as const) {
      it(`${page}: typed words stay in the message, Activity notifications ${notices_}`, async () => {
        const full = await begin();
        openBrowser(await without(full));
        rememberToastPreference(notices_ === 'on');
        await openLink(element);
        await playUnwritten('own-words');
        await load();
        assert.deepEqual(said(), [AGAIN + MINE]);
        const messages = () =>
          getSystemTrayMessages().filter(message => message.text === AGAIN + MINE);
        // Longer than the 20 seconds a message without words stays.
        await wait(20_000 / FAST + 50);
        assert.equal(messages().length, 1, 'still there');
        const copied: string[] = [];
        const before = Object.getOwnPropertyDescriptor(navigator, 'clipboard');
        Object.defineProperty(navigator, 'clipboard', {
          configurable: true,
          value: { writeText: async (text: string) => void copied.push(text) },
        });
        try {
          const button = messages()[0]?.buttons?.[0];
          assert.equal(button?.label, 'Copy text');
          button!.onClick();
        } finally {
          if (before) Object.defineProperty(navigator, 'clipboard', before);
          else delete (navigator as { clipboard?: unknown }).clipboard;
        }
        assert.deepEqual(copied, ['She opens it.']);
        assert.equal(messages().length, 1, 'after Copy text too');
        if (notices_ === 'on') {
          Object.defineProperty(navigator, 'clipboard', { configurable: true, value: undefined });
          messages()[0]!.buttons![0]!.onClick();
          await settled();
          assert.ok([...notices.values()].includes('Could not copy to clipboard.'));
          assert.equal(messages().length, 1, 'when it could not be copied');
          if (before) Object.defineProperty(navigator, 'clipboard', before);
          else delete (navigator as { clipboard?: unknown }).clipboard;
        }
      });

      it(`${page}: a card's scene goes with the short message, Activity notifications ${notices_}`, async () => {
        const full = await begin();
        openBrowser(await without(full));
        rememberToastPreference(notices_ === 'on');
        await openLink(element);
        await playUnwritten('door');
        await load();
        assert.deepEqual(said(), [AGAIN]);
      });
    }

    it(`${page}: every typed scene is in the message, and none takes another's place`, async () => {
      const full = await begin();
      openBrowser(await without(full));
      await openLink(element);
      const unwritten = (id: string, words: string, at: number, textEdited?: boolean) => ({
        ...scene(words, at),
        id,
        stillStatus: 'error' as const,
        textEdited,
      });
      await act(async () =>
        story!.updateToolSettings({
          story: [
            unwritten('own-1', 'my first words', 40),
            unwritten('door', 'a card, not mine', 41),
            unwritten('gate', 'a card I changed', 42, true),
          ],
        })
      );
      await load();
      const first = `${AGAIN} Your words: “my first words” “a card I changed”`;
      assert.deepEqual(said(), [first]);
      saveRoleplayLibrary(loadRoleplayLibrary().filter(entry => entry.id !== SESSION));
      await act(async () =>
        story!.updateToolSettings({ story: [unwritten('own-2', 'my other words', 43)] })
      );
      await act(async () => saveRoleplayLibrary([savedStory(0), ...loadRoleplayLibrary()]));
      await settled();
      const kept = getSystemTrayMessages().map(message => message.text);
      assert.ok(kept.includes(first), kept.join('\n'));
      assert.ok(kept.includes(`${AGAIN} Your words: “my other words”`), kept.join('\n'));
    });

    it(`${page}: the page left while a first scene is written`, async () => {
      openBrowser(await begin());
      await load();
      await openLink(element, 'lead-5');
      await playUnwritten('door');
      await autosave();
      await reload();
      await openLink(element, 'lead-5');
      await autosave();
      assert.deepEqual(shown(), ['She opens it.'], 'still there to write again');
      assert.equal(story!.story[0]?.stillStatus, 'error', 'which offers Retry');
      assert.deepEqual(said(), []);
      await act(async () => story!.undoLastScene());
      await autosave();
      await push();
      await reload();
      await openLink(element, 'lead-5');
      await autosave();
      assert.deepEqual(shown(), [], 'taken back');
    });

    for (const [when, end] of [
      ['the page closed', 'close'],
      ['the page closed, the story there only later', 'late'],
      ['another Cast opened', 'switch'],
    ] as const) {
      it(`${page}: a first scene never written, the real story there: ${when}`, async () => {
        const full = await begin();
        openBrowser(await without(full));
        await openLink(element);
        await playUnwritten('own-words');
        await autosave();
        openBrowser(await closed());
        if (end !== 'late') await load();
        if (end === 'switch') {
          await openLink(element, 'lead-2');
          await autosave();
          assert.deepEqual(said(), [LEFT + MINE]);
        }
        await openLink(element);
        await autosave();
        if (end === 'late') await load();
        await autosave();
        assert.deepEqual(shown(), TOLD);
        assert.deepEqual(said(), [(end === 'switch' ? LEFT : AGAIN) + MINE]);
        await assertEverywhere(full, TOLD);
      });
    }

    for (const stillStatus of ['error', 'writing'] as const)
    it(`${page}: the only scene's text changed (${stillStatus}), then another Cast opened`, async () => {
      openBrowser(await begin());
      await load();
      await openLink(element, 'lead-5');
      const first = { ...scene('a first scene', 1), prompt: 'a pier' };
      await act(async () => story!.updateToolSettings({ story: [first] }));
      await autosave();
      const changed = { ...first, blurb: 'my own words', prompt: undefined, textEdited: true };
      await act(async () =>
        story!.updateToolSettings({ story: [{ ...changed, stillStatus }] })
      );
      await openLink(element, 'lead-2');
      await autosave();
      await openLink(element, 'lead-5');
      await autosave();
      assert.deepEqual(shown(), ['my own words']);
      assert.deepEqual(said(), []);
    });

    it(`${page}: two scenes, the first unwritten, the second taken back`, async () => {
      openBrowser(await begin());
      await load();
      await openLink(element, 'lead-5');
      const first = { ...scene('a first scene', 1), stillStatus: 'error' as const };
      await act(async () => story!.updateToolSettings({ story: [first, scene('a second', 2)] }));
      await autosave();
      await act(async () => story!.undoLastScene());
      await reload();
      await openLink(element, 'lead-5');
      await autosave();
      assert.deepEqual(shown(), ['a first scene']);
      assert.deepEqual(wordsOf(getRoleplayLibrarySession('cast-lead-5')), ['a first scene']);
    });

    it(`${page}: the only scene's text changed, the page left while it is written again`, async () => {
      openBrowser(await begin());
      await load();
      await openLink(element, 'lead-5');
      const first = { ...scene('a first scene', 1), prompt: 'a pier' };
      await act(async () => story!.updateToolSettings({ story: [first] }));
      await autosave();
      const again = { ...first, blurb: 'my own words', prompt: undefined };
      await act(async () =>
        story!.updateToolSettings({ story: [{ ...again, textEdited: true, stillStatus: 'writing' }] })
      );
      await autosave();
      await reload();
      await openLink(element, 'lead-5');
      await autosave();
      assert.deepEqual(shown(), ['my own words']);
      assert.deepEqual(wordsOf(getRoleplayLibrarySession('cast-lead-5')), ['my own words']);
    });

    const NEW = { name: NAMES[0]!, look: 'a tall person in a red coat', personality: 'sings' };
    const ready = () =>
      act(async () =>
        story!.updateToolSettings({
          referenceImageFilename: 'plate.png',
          referenceImageUrl: '/view/plate.png',
        })
      );
    for (const fails of [false, true])
    it(`${page}: Start over with a new bible, another Cast opened ${
      fails ? "after its scene couldn't be written" : 'while its scene is written'
    }`, async () => {
      const full = await begin();
      openBrowser(full);
      await load();
      await open();
      await ready();
      let asked = 0;
      writer = () =>
        !asked++
          ? // Longer than a fixed wait would allow for.
            new Promise(done => setTimeout(() => done(Response.json({ bio: NEW })), 150))
          : fails
            ? Promise.resolve(Response.json({ error: 'No writer.' }, { status: 500 }))
            : new Promise(() => {});
      await act(async () => void story!.writeBio());
      await until(() => shown().length === 1, 'the new opening scene');
      if (fails) await until(() => asked > 1 && story!.story[0]?.stillStatus === 'error', 'its error');
      const opening = shown();
      await openLink(element, 'lead-2');
      await autosave();
      await open();
      await autosave();
      assert.deepEqual(shown(), opening, 'the new opening scene');
      assert.equal(getCharacter(CAST)?.bio?.personality, 'sings');
      await assertEverywhere(full, opening);
    });

    for (const [what, before, arrives, kept] of [
      ['then straight back', [], [CAST], 'sings'],
      ["then another Cast's story and back", [], ['lead-2', CAST], 'sings'],
      ["with another Cast's story open, then back", ['lead-2'], [CAST], 'sings'],
      ['with its own story open again, then a reload', [CAST], [], 'sings'],
      ['its Cast has another bible by then', 'edited', [CAST], 'counts stars'],
    ] as const)
      it(`${page}: a new bible arrives after leaving Story, ${what}`, async () => {
        const full = await begin();
        openBrowser(full);
        await load();
        await open();
        await ready();
        await autosave();
        const others = structuredClone(getCharacter('lead-2')?.bio);
        notices.clear();
        let answer = (_: Response) => {};
        writer = () => new Promise(done => (answer = done));
        await act(async () => void story!.writeBio());
        await leave();
        if (before === 'edited') {
          const own = { ...getCharacter(CAST)!.bio!, personality: 'counts stars' };
          syncRoleplayLibraryBioFromCharacter(saveCharacterBio(CAST, own)!);
        } else {
          for (const cast of before) await openLink(element, cast);
        }
        writer = async () => Response.json({ error: 'No writer.' }, { status: 500 });
        await act(async () => answer(Response.json({ bio: NEW })));
        await autosave();
        const said = [...notices.values()].filter(text => text.includes(`bible for ${NAMES[0]}`));
        assert.equal(said.length, before === 'edited' || before[0] === 'lead-2' ? 1 : 0);
        for (const cast of arrives) {
          await openLink(element, cast);
          await autosave();
        }
        for (const when of ['', ', after a reload']) {
          if (when) {
            await push();
            await reload();
            await openLink(element);
            await autosave();
          }
          await push();
          assert.equal(getCharacter(CAST)?.bio?.personality, kept, `the Cast's${when}`);
          if (when || arrives.length) {
            assert.equal(
              loadToolSettings('roleplay', DEFAULT_ROLEPLAY_TOOL_CACHE).bio?.personality,
              kept,
              `in Story${when}`
            );
          }
          assert.equal(listed()?.snapshot.bio?.personality, kept, `in the list${when}`);
          assert.equal((await onServer())?.snapshot.bio?.personality, kept, `its story${when}`);
          assert.deepEqual(getCharacter('lead-2')?.bio, others, `the other Cast's${when}`);
          assert.ok(wordsOf(listed()).length > 0, `the scenes${when}`);
          if (before === 'edited' || before[0] === 'lead-2') {
            assert.deepEqual(wordsOf(listed()), TOLD, `the scenes${when}`);
          }
        }
      });

    it(`${page}: a new bible arrives after leaving Story, its Cast was removed by then`, async () => {
      openBrowser(await begin());
      await load();
      await open();
      await ready();
      await autosave();
      notices.clear();
      let answer = (_: Response) => {};
      writer = () => new Promise(done => (answer = done));
      await act(async () => void story!.writeBio());
      await leave();
      forgetCastWithStorySession(CAST);
      await act(async () => answer(Response.json({ bio: NEW })));
      await autosave();
      assert.deepEqual(
        [...notices.values()].filter(text => text.includes('new')),
        [`${NAMES[0]} is no longer in your Cast, so the new bible was not used.`]
      );
      for (const when of ['', ', after a reload']) {
        if (when) await reload();
        await push();
        assert.equal(getCharacter(CAST), undefined, `the Cast stays removed${when}`);
        const extras = await pullNamespaceFromServer<{ characters?: CharacterRecord[] }>(
          'studio-extras'
        );
        assert.equal(
          extras?.characters?.some(entry => entry.id === CAST),
          false,
          `on the server${when}`
        );
      }
    });

    it(`${page}: Start over with a new bible that couldn't be written`, async () => {
      const full = await begin();
      openBrowser(full);
      await load();
      await open();
      await ready();
      writer = async () => Response.json({ error: 'No writer.' }, { status: 500 });
      await act(async () => story!.writeBio());
      await autosave();
      assert.equal(getCharacter(CAST)?.bio?.personality, 'counts twice');
      await assertEverywhere(full, TOLD);
    });

    it(`${page}: a later scene that couldn't be written, the others stay`, async () => {
      const full = await begin();
      openBrowser(full);
      await load();
      await open();
      const fail = await playUnwritten('door');
      await autosave();
      assert.equal(wordsOf(listed()).length, 4);
      await fail();
      await assertEverywhere(full, TOLD);
    });

    it(`${page}: a story of no Cast is saved, bible first`, async () => {
      openBrowser();
      await load();
      await visit(createElement(element));
      await act(async () =>
        story!.updateToolSettings({
          bio: { name: 'Nobody Yet', look: 'in a blue hat', personality: 'curious' },
        })
      );
      await autosave();
      assert.equal(loadRoleplayLibrary().length, 1);
      const id = loadToolSettings('roleplay', DEFAULT_ROLEPLAY_TOOL_CACHE).activeSessionId;
      assert.equal(loadRoleplayLibrary()[0]!.id, id);
      assert.equal(getCharacter(`char-rp-${id}`)?.name, 'Nobody Yet');
    });

    const stuck = (words: string): RoleplayStoryBeat => ({
      ...scene(words, 40),
      id: 'door',
      stillStatus: 'error',
    });
    /** The saved story here only once it is loaded; one scene in Story was never written. */
    async function oneStuck() {
      const full = await begin();
      openBrowser(await without(full));
      await openLink(element);
      await act(async () => story!.updateToolSettings({ story: [stuck('She opens it.')] }));
      await ready();
      return full;
    }
    const withOne = (words: string) => ({ story: [...story!.story, scene(words, 41)] });
    let written = 0;
    const bibleWriter = () => {
      written = 0;
      writer = async () => {
        written += 1;
        return Response.json({ bio: NEW, prompt: 'a pier', scenes: [] });
      };
    };

    for (const choice of ['keep-bible', 'new-bible'] as const) {
      it(`${page}: "Start the story over?" (${choice}) for one scene, the saved story comes`, async () => {
        const full = await oneStuck();
        bibleWriter();
        await act(async () => story!.startOver.ask());
        assert.ok(story!.startOver.open);
        const { resolve } = story!.startOver;
        await load();
        assert.deepEqual(shown(), TOLD);
        assert.ok(!story!.startOver.open, 'the question is closed');
        // The click that was already on its way, and one on the page as it is now.
        await act(async () => resolve(choice));
        await act(async () => story!.startOver.resolve(choice));
        await autosave();
        assert.equal(written, 0);
        assert.deepEqual(shown(), TOLD);
        await assertEverywhere(full, TOLD);
      });

      it(`${page}: "Start the story over?" (${choice}), answered as the saved story comes`, async () => {
        const full = await oneStuck();
        bibleWriter();
        await act(async () => story!.startOver.ask());
        await act(async () => {
          saveRoleplayLibrary([savedStory(0), ...loadRoleplayLibrary()]);
          story!.startOver.resolve(choice);
        });
        await autosave();
        assert.equal(written, 0);
        assert.deepEqual(shown(), TOLD);
        await assertEverywhere(full, TOLD);
      });

      it(`${page}: "Start the story over?" (${choice}), a scene is added`, async () => {
        openBrowser(await begin());
        await load();
        await open();
        await ready();
        bibleWriter();
        await act(async () => story!.startOver.ask());
        const { resolve } = story!.startOver;
        await act(async () => story!.updateToolSettings(withOne('the harbour')));
        assert.ok(!story!.startOver.open);
        await act(async () => resolve(choice));
        await autosave();
        assert.equal(written, 0);
        assert.deepEqual(shown(), [...TOLD, 'the harbour']);
      });

      it(`${page}: "Start the story over?" (${choice}), a still, a clip and a text get ready`, async () => {
        openBrowser(await begin());
        await load();
        await open();
        await ready();
        bibleWriter();
        await act(async () => story!.startOver.ask());
        await act(async () =>
          story!.updateToolSettings({
            story: story!.story.map((beat, at) => ({
              ...beat,
              ...[
                { imageUrl: '/view/still.png', stillStatus: 'completed' as const },
                { clipUrl: '/view/clip.mp4', clipStatus: 'completed' as const },
                { blurb: 'the last ferry, late', prompt: 'a ferry' },
              ][at],
            })),
          })
        );
        await autosave();
        assert.ok(story!.startOver.open, 'still asked');
        await act(async () => story!.startOver.resolve(choice));
        await autosave();
        if (choice === 'keep-bible') assert.deepEqual(shown(), []);
        else {
          await until(() => shown().length === 1, 'the new opening scene');
          assert.ok(!TOLD.includes(shown()[0]!));
        }
      });
    }

    it(`${page}: a new bible is being written, the saved story comes`, async () => {
      const full = await oneStuck();
      let answer = (_: Response) => {};
      writer = () => new Promise(done => (answer = done));
      await act(async () => void story!.writeBio());
      await load();
      assert.deepEqual(shown(), TOLD);
      await act(async () => answer(Response.json({ bio: NEW })));
      await autosave();
      assert.deepEqual(shown(), TOLD);
      assert.equal(getCharacter(CAST)?.bio?.personality, 'counts twice');
      await assertEverywhere(full, TOLD);
    });

    it(`${page}: Start over, a new bible is being written, then Undo`, async () => {
      const full = await begin();
      openBrowser(full);
      await load();
      await open();
      await ready();
      await act(async () => story!.restartStory());
      let answer = (_: Response) => {};
      writer = () => new Promise(done => (answer = done));
      await act(async () => void story!.writeBio());
      await act(async () => undo!());
      assert.deepEqual(shown(), TOLD);
      await act(async () => answer(Response.json({ bio: NEW })));
      await autosave();
      assert.deepEqual(shown(), TOLD);
      assert.equal(getCharacter(CAST)?.bio?.personality, 'counts twice');
      await assertEverywhere(full, TOLD);
    });

    for (const [what, change, words] of [
      ['the saved story comes', 'load', TOLD],
      ['a scene is added', 'add', ['She opens it.', 'the harbour']],
      ['its still gets ready', 'still', []],
    ] as const) {
      it(`${page}: "Undo the last scene?", ${what}`, async () => {
        await oneStuck();
        let closed_ = false;
        let yes = () => {};
        answerQuestion = ({ signal }) =>
          new Promise(done => {
            signal?.addEventListener('abort', () => (closed_ = true));
            yes = () => done(true);
          });
        await act(async () => void story!.undoLastScene());
        if (change === 'load') await load();
        if (change === 'add') {
          await act(async () => story!.updateToolSettings(withOne('the harbour')));
        }
        if (change === 'still') {
          await act(async () =>
            story!.updateToolSettings({
              story: [{ ...story!.story[0]!, imageUrl: '/view/still.png', stillStatus: 'completed' }],
            })
          );
        }
        await settled();
        assert.equal(closed_, change !== 'still', 'the question');
        await act(async () => yes());
        await autosave();
        assert.deepEqual(shown(), words);
      });
    }

    for (const [count, own] of [
      [11, false],
      [12, false],
      [12, true],
    ] as const) {
      it(`${page}: Start over with ${count} scenes, a new ${own ? 'typed ' : ''}one, then Undo`, async () => {
        openBrowser(await begin());
        await load();
        await open();
        const old = Array.from({ length: count }, (_, at) => `scene number ${at + 1}`);
        await act(async () =>
          story!.updateToolSettings({ story: old.map((words, at) => scene(words, at + 1)) })
        );
        await autosave();
        await act(async () => story!.restartStory());
        const added = { ...scene('She opens it.', 50), id: own ? 'own-1' : 'door' };
        await act(async () => story!.updateToolSettings({ story: [added] }));
        await autosave();
        await act(async () => undo!());
        await autosave();
        const words = count === 11 ? [...old, 'She opens it.'] : old;
        assert.deepEqual(shown(), words);
        assert.deepEqual(wordsOf(listed()), words);
        const full_ = 'The story is full, so 1 newer scene was not kept.';
        const told = getSystemTrayMessages().filter(({ text }) => text.startsWith(full_));
        assert.deepEqual(
          told.map(({ text }) => text),
          count === 11 ? [] : [own ? full_ + MINE : full_]
        );
        if (own) assert.equal(told[0]?.buttons?.[0]?.label, 'Copy text');
        await push();
        await reload();
        await open();
        await autosave();
        assert.deepEqual(shown(), words, 'after a reload');
      });
    }

    const REFUSED = 'The story has changed since, so nothing was cleared.';
    const refused = () => [...notices.values()].filter(text => text === REFUSED).length;
    const otherBrowser = () =>
      act(async () => {
        const now = listed()!;
        saveRoleplayLibrary([
          {
            ...now,
            updatedAt: Date.now() + 1,
            snapshot: {
              ...now.snapshot,
              story: [...now.snapshot.story!, scene('from the other browser', 50)],
            },
          },
          ...loadRoleplayLibrary().filter(entry => entry.id !== SESSION),
        ]);
      });
    for (const when of ['as Story is about to save', 'then a setting changes here'] as const) {
      it(`${page}: a scene from another browser, ${when}`, { todo: '#883' }, async t => {
        openBrowser(await begin());
        await load();
        t.after(() => (saveFast = FAST));
        // Slow enough for the scene to come before the save that opening Story sets off.
        if (when.startsWith('as')) saveFast = 0.5;
        await open();
        if (when.startsWith('then')) await autosave();
        const due = [...timers].find(([, time]) => time === 900)?.[0];
        assert.equal(Boolean(due), when.startsWith('as'), 'the save is due');
        await otherBrowser();
        saveFast = FAST;
        if (due) {
          await until(() => !timers.has(due), 'the save');
          await wait(200);
        } else {
          await act(async () => story!.updateToolSettings({ extraHints: 'rain' }));
          await autosave();
        }
        await push();
        const words = [...TOLD, 'from the other browser'];
        assert.deepEqual(wordsOf(listed()), words, 'in the list');
        assert.deepEqual(wordsOf(await onServer()), words, 'on the server');
      });
    }
    for (const question of ['Start over', 'Undo the last scene'] as const) {
      it(`${page}: "${question}?", a scene only in the list since, then yes`, async () => {
        openBrowser(await begin());
        await load();
        await open();
        // Else Story's own save, still due, puts its copy back over the other browser's scene (#883).
        await autosave();
        let yes = () => {};
        answerQuestion = () => new Promise(done => (yes = () => done(true)));
        await act(async () => {
          if (question === 'Start over') story!.startOver.ask();
          else void story!.undoLastScene();
        });
        const words = [...TOLD, 'from the other browser'];
        await otherBrowser();
        assert.deepEqual(shown(), TOLD, 'not on the page yet');
        await act(async () => {
          if (question === 'Start over') story!.startOver.resolve('keep-bible');
          else yes();
        });
        await settled();
        assert.deepEqual(shown(), TOLD);
        assert.deepEqual(wordsOf(listed()), words, 'nothing was cleared');
        assert.equal(refused(), 1);
      });
    }

    it(`${page}: a question that closes by itself says nothing`, async () => {
      openBrowser(await begin());
      await load();
      await open();
      await act(async () => story!.startOver.ask());
      await act(async () => story!.updateToolSettings(withOne('the harbour')));
      await act(async () => story!.startOver.resolve('cancel'));
      assert.ok(!story!.startOver.open);
      assert.equal(refused(), 0);
    });

    it(`${page}: Start over, a scene from another browser, then Undo`, async () => {
      openBrowser(await begin());
      await load();
      await open();
      await act(async () => story!.restartStory());
      await autosave();
      const now = listed()!;
      await act(async () =>
        saveRoleplayLibrary([
          {
            ...now,
            updatedAt: Date.now() + 1,
            snapshot: { ...now.snapshot, story: [scene('from the other browser', 50)] },
          },
          ...loadRoleplayLibrary().filter(entry => entry.id !== SESSION),
        ])
      );
      await act(async () => undo!());
      await autosave();
      assert.deepEqual(shown(), [...TOLD, 'from the other browser']);
      assert.deepEqual(wordsOf(listed()), [...TOLD, 'from the other browser']);
    });
  }
});

describe('Story left open, at real speed', () => {
  beforeEach(() => (fast = saveFast = 1));
  afterEach(() => (fast = saveFast = FAST));
  const time = () => loadSettingsCache().updatedAt!;
  /** The settings' times during `ms`, or until `done`, one for each save; what went to the server. */
  async function watch(ms: number, done: (sent: string[]) => boolean = () => false) {
    const times: number[] = [];
    const sent: string[] = [];
    const real = globalThis.fetch;
    globalThis.fetch = (async (input: string, init?: RequestInit) => {
      if (init?.method === 'POST' && String(input).includes('/api/storage')) {
        sent.push((JSON.parse(String(init.body)) as { namespace: string }).namespace);
      }
      return real(input, init);
    }) as typeof fetch;
    const first = time();
    for (const end = Date.now() + ms; Date.now() < end && !done(sent);) {
      await wait(50);
      if (time() !== (times.at(-1) ?? first)) times.push(time());
    }
    globalThis.fetch = real;
    return { saves: times.map(at => at - first), sent };
  }
  const PAGES = [
    ['desk', DeskStory],
    ['phone', PhoneStory],
  ] as const;
  for (const [page, element] of PAGES) {
    it(`${page}: untouched, it saves no settings`, async () => {
      openBrowser(await begin());
      await load();
      await openLink(element);
      await wait(1000);
      await push();
      assert.deepEqual(await watch(3000), { saves: [], sent: [] });
    });
  }

  for (const [page, element] of PAGES) {
    const settled = async () => {
      openBrowser(await begin());
      await load();
      await openLink(element);
      await wait(1500);
    };
    /** Another part of the app saving the settings as they are. */
    const elsewhere = () => act(async () => saveSharedSettings({ ...loadSettingsCache().shared }));

    it(`${page}: the settings saved elsewhere, it saves none itself`, async () => {
      await settled();
      await elsewhere();
      await wait(1200);
      assert.deepEqual((await watch(3000)).saves, []);
    });

    it(`${page}: another Cast's story opened after it, it saves no settings`, async () => {
      await settled();
      await leave();
      await openLink(element, 'lead-1');
      await wait(1500);
      await elsewhere();
      await wait(1200);
      assert.deepEqual((await watch(3000)).saves, []);
    });

    it(`${page}: only the list of stories written again, it saves no settings`, async () => {
      await settled();
      await act(async () =>
        saveRoleplayLibrary(loadRoleplayLibrary().map(entry => ({ ...entry })))
      );
      assert.deepEqual((await watch(3000)).saves, []);
    });

    it(`${page}: a setting changed just before its own save stays`, async () => {
      await settled();
      const { autoFixRules } = loadSettingsCache().shared;
      const bio = { ...lead(0).bio!, look: 'a tall person in a red coat' };
      await act(async () => story!.updateToolSettings({ bio }));
      await wait(850);
      // Not announced: the page doesn't know of it.
      saveSharedSettings(
        { ...loadSettingsCache().shared, autoFixRules: !autoFixRules },
        { notify: false }
      );
      await wait(1200);
      assert.equal(loadSettingsCache().shared.autoFixRules, !autoFixRules);
      assert.equal(getCharacter(CAST)!.bio?.look, bio.look);
    });
  }

  // The desk page alone writes the Cast's fields.
  it("desk: another browser's newer settings are taken in, not replaced", async t => {
    const clock = Date.now;
    let later = 0;
    t.mock.method(Date, 'now', () => clock() + later);
    openBrowser(await begin());
    await load();
    // A browser with no LoRAs picked saves its settings as it loads.
    saveSharedSettings({
      ...loadSettingsCache().shared,
      sessionActiveLoraIdsByModel: { flux: ['coat-lora'] },
    });
    await openLink(DeskStory);
    await wait(1000);
    await push();
    const now = (await pullNamespaceFromServer<ReturnType<typeof loadSettingsCache>>(
      'settings-cache'
    ))!;
    // The other browser saves five minutes on; this one loads again five minutes after that.
    later = 5 * 60_000;
    const theirs = { ...now.shared, autoRetryOnOom: false };
    await fetch('/api/storage', {
      method: 'POST',
      body: JSON.stringify({
        namespace: 'settings-cache',
        data: { ...now, shared: theirs, updatedAt: Date.now() },
      }),
    });
    later *= 2;
    await wait(1200);
    await act(async () => void (await sync.autoPullStorageIfEmpty()));
    assert.equal(loadSettingsCache().shared.autoRetryOnOom, false, 'here');
    const { saves } = await watch(1200);
    await push();
    const server = await pullNamespaceFromServer<typeof now>('settings-cache');
    assert.equal(server!.shared.autoRetryOnOom, false, 'on the server');
    assert.deepEqual(saves, []);
  });

  it('desk: a change is sent to the server while Story stays open', async () => {
    openBrowser(await begin());
    await load();
    await openLink(DeskStory);
    await wait(1000);
    await push();
    await act(async () => story!.updateToolSettings({ extraHints: 'rain' }));
    const { sent } = await watch(8000, names => names.includes('studio-extras'));
    assert.ok(sent.includes('studio-extras'), `sent: ${sent.join(', ')}`);
  });

  it('desk: another Cast is the active one, untouched', async () => {
    openBrowser(await begin());
    await load();
    await openLink(DeskStory);
    await wait(1500);
    await act(async () => activate('lead-1'));
    await wait(1200);
    assert.deepEqual((await watch(1800)).saves, []);
    assert.equal(loadSettingsCache().shared.activeCharacterId, 'lead-1');
  });
});

for (const [page, element] of [
  ['desk', DeskStory],
  ['phone', PhoneStory],
] as const) {
  it(`${page}: a changed bible still reaches the story and the Cast`, async () => {
    openBrowser(await begin());
    await load();
    await openLink(element);
    await autosave();
    const bio = { ...lead(0).bio!, look: 'a tall person in a red coat' };
    await act(async () => story!.updateToolSettings({ bio }));
    await autosave();
    assert.equal(listed()!.snapshot.bio?.look, bio.look);
    assert.equal(getCharacter(CAST)!.bio?.look, bio.look);
  });
}

describe("the Cast's fields in the settings, saved only when one is different", () => {
  const FIELDS = {
    model: 'flux',
    detail: 'rich',
    hints: 'rain',
    lockedWardrobeId: 'coat',
    lockedLocation: 'a pier',
    lockedVariationSeed: 7,
    alwaysIncludeClothing: true,
    negativeProfileId: 'plain',
    descriptor: 'a tall person in a grey coat',
    loraTriggerPhrases: ['grey coat'],
    ipAdapter: { imageFilename: 'coat.png', imageUrl: '/coat.png', strength: 0.7 },
  };
  const scarf = { id: 'scarf', name: 'scarf', ipAdapter: { imageFilename: 'scarf.png' } };
  /** A look's own fields are the Cast's while it is the active one. */
  const cast = ({ activeLookId = 'coat', loraLibraryIds, ...fields }: Record<string, unknown>) =>
    ({
      ...lead(0),
      ...fields,
      loraLibraryIds,
      looks: [{ id: 'coat', name: 'coat', ...fields }, scarf],
      activeLookId,
    }) as unknown as CharacterRecord;
  const ALL = { ...FIELDS, loraLibraryIds: ['lora-1', 'lora-2'] };
  const FULL = cast(ALL);
  const CHANGES: Record<string, Record<string, unknown>> = {
    model: { model: 'qwen-image-2512' },
    detail: { detail: 'balanced' },
    hints: { hints: 'snow' },
    'a locked outfit': { lockedWardrobeId: 'scarf' },
    'a locked place': { lockedLocation: 'a ferry' },
    'a locked seed': { lockedVariationSeed: 8 },
    'clothing always named': { alwaysIncludeClothing: false },
    'the negative profile': { negativeProfileId: 'strict' },
    'the description': { descriptor: 'a tall person in a red coat' },
    'the LoRAs': { loraLibraryIds: ['lora-2'] },
    "the LoRAs' order": { loraLibraryIds: ['lora-2', 'lora-1'] },
    'the LoRA words': { loraTriggerPhrases: ['red coat'] },
    'the look': { activeLookId: 'scarf' },
    "the look's picture": { ipAdapter: { ...FIELDS.ipAdapter, imageFilename: 'new.png' } },
    "the picture's address": { ipAdapter: { ...FIELDS.ipAdapter, imageUrl: '/moved.png' } },
    "the look's picture taken away": { ipAdapter: undefined },
    'the face strength': { ipAdapter: { ...FIELDS.ipAdapter, strength: 0.4 } },
    'the face model': { ipAdapter: { ...FIELDS.ipAdapter, modelFilename: 'face.bin' } },
    'the kind of face lock': { ipAdapter: { ...FIELDS.ipAdapter, kind: 'pulid' } },
  };
  for (const key of ['model', 'detail', 'hints', 'lockedWardrobeId', 'lockedLocation']) {
    CHANGES[`${key} cleared`] = { [key]: undefined };
  }
  for (const key of ['lockedVariationSeed', 'descriptor', 'loraLibraryIds', 'loraTriggerPhrases']) {
    CHANGES[`${key} cleared`] = { [key]: undefined };
  }
  const settings = () => JSON.stringify(loadSettingsCache().shared);
  /** Whether that saved: a save gives a new copy, even within the same millisecond. */
  const saved = (cast: CharacterRecord) => {
    const old = loadSettingsCache();
    saveCastSettings(cast);
    return loadSettingsCache() !== old;
  };
  for (const [what, change] of Object.entries(CHANGES)) {
    it(`${what}: the settings are as if always saved, and then left alone`, async () => {
      openBrowser();
      saveCastSettings(FULL);
      assert.equal(saved(FULL), false, 'nothing changed');
      const changed = cast({ ...ALL, ...change });
      const old = settings();
      const shared = loadSettingsCache().shared;
      const always = JSON.stringify({ ...shared, ...applyCharacterRecord(changed) });
      assert.equal(saved(changed), always !== old);
      if (!what.endsWith('cleared')) assert.notEqual(settings(), old);
      assert.equal(settings(), always);
      assert.equal(saved(changed), false, 'again');
      openBrowser(await closed());
      assert.equal(saved(changed), false, 'after a reload');
    });
  }

  it('a detail level this version does not know: saved once, then left alone', async () => {
    openBrowser();
    const old = cast({ ...ALL, detail: 'huge' });
    saveCastSettings(old);
    openBrowser(await closed());
    saveCastSettings(old);
    assert.equal(saved(old), false);
  });
});

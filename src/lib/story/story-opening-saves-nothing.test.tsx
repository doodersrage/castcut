/**
 * Opening Story never replaces a saved story with an empty one. The real desk and phone Story hooks
 * with their autosaves, this browser's storage read back as after a reload, the startup load, and
 * the server's own save and read. All names are made up.
 */
import assert from 'node:assert/strict';
import { noteStoryListPartial } from '../storage/story-list-complete';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, afterEach, before, beforeEach, describe, it, mock } from 'node:test';
import { act, createElement, useEffect, useState, type ReactElement } from 'react';
import type { Root } from 'react-dom/client';
import { normalizeDaySlots } from '../day/planner';
import {
  applyCharacterRecordFresh,
  createBlankCharacter,
  getCharacter,
  saveCharacters,
  subscribeCharacters,
  type CharacterRecord,
} from '../character/os';
import { clearCharacterBio, saveCharacterBio } from '../play/cast';
import {
  clearSystemTrayMessages,
  getSystemTrayMessages,
  rememberToastPreference,
  subscribeSystemTrayMessages,
  type SystemTrayMessage,
} from '../app/system-tray-messages';
import {
  DEFAULT_DAY_TOOL_CACHE,
  DEFAULT_ROLEPLAY_TOOL_CACHE,
  type RoleplayToolCache,
} from '../play/settings';
import { savePromptHistoryStore } from '../prompt/history';
import {
  invalidateSettingsCache,
  loadSettingsCache,
  loadToolSettings,
  saveSharedSettings,
  saveToolSettings,
  SETTINGS_CACHE_UPDATED_EVENT,
} from '../settings/cache';
import { markSettingsNotSyncedWithServer } from '../settings/push-flush';
import { flushBrowserStorageNow, resetBrowserStorageCache } from '../storage/browser-storage';
import { pullNamespaceFromServer, resetServerStorageFingerprints } from '../storage/sync';
import type { StoryFirstScene } from '../../hooks/roleplay/useStoryFirstScene';
import {
  endStoryClearWait,
  mayClearStory,
  storyClearLine,
  storyClearWaits,
} from './may-clear-story';
import { keepUnsentSceneText, unsentSceneText } from './own-scene-text';
import type { RoleplayScene, RoleplayStoryBeat } from './roleplay';
import {
  clearRoleplayLibraryBioFromCharacter,
  clearStorySessionBioForCast,
  getRoleplayLibrarySession,
  loadRoleplayLibrary,
  saveRoleplayLibrary,
  isBibleAskedAbout,
  resetServerStoriesForTests,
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
  rollScenes: () => Promise<void>;
  /** "Start from today's short". */
  fromShort?: () => void;
  firstScene?: StoryFirstScene;
};
let useStartOver: StartOver;
let BibleSection: typeof import('../../components/character/CharacterBibleSection').default;
let useDesk: Desk, usePhone: Phone, useClears: Clears, useCastHome: CastHome;
let useShort: typeof import('../../hooks/useDayStoryOpening').useDayStoryOpening;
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
/** Another browser hasn't sent this Cast's story yet; the next load brings it. */
let notSentYet = false;
let storageOff = false;
/** What happens to each read of the saved stories; it fails when this throws. */
let onRead: (() => Promise<void>) | null = null;
/** Each request takes this long once the list has this Cast's story: a load makes more then. */
let slowOnceListed = 0;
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
  const vm = useDesk() as ReturnType<Desk> & { firstScene?: StoryFirstScene };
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
  const short = useShort({
    story: vm.story,
    castId: CAST,
    updateToolSettings: vm.updateToolSettings,
    firstSceneWaits: vm.firstScene?.waits,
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
      rollScenes: vm.sceneFlow.rollScenes,
      fromShort: short?.use,
      firstScene: vm.firstScene,
    };
  });
  return null;
}

/** The phone page's hooks, joined as MobilePlayToolSections joins them. */
function PhoneStory() {
  const { story: reel, storyRef, sessionRef, toolSettings, ...vm } = usePhone() as ReturnType<Phone> & {
    firstScene?: StoryFirstScene;
  };
  const short = useShort({
    story: reel,
    castId: CAST,
    updateToolSettings: vm.updateToolSettings,
    firstSceneWaits: vm.firstScene?.waits,
  });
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
      rollScenes: vm.rollScenes,
      fromShort: short?.use,
      firstScene: vm.firstScene,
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
/** Story's save, while it is waiting. */
let dueSave: (() => void) | null = null;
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
      }, ms / FAST).unref();
      if (ms === 900) dueSave = run;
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
  noteStoryListPartial();
  resetServerStorageFingerprints();
  resetBrowserStorageCache();
  invalidateSettingsCache();
  resetServerStoriesForTests();
}

/** Leaves the page; what this browser holds then. */
async function closed(): Promise<Browser> {
  await leave();
  sync.cancelScheduledAutoPush();
  await flushBrowserStorageNow();
  return new Map(kept);
}
const load = async () => {
  notSentYet = false;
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

/** A browser with 24 stories: this Cast's, the oldest, is only on the server. */
async function begin25(): Promise<Browser> {
  openBrowser(await begin(24));
  await load();
  saveRoleplayLibrary([savedStory(24), ...loadRoleplayLibrary()]);
  await push();
  assert.equal(listed(), null);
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
    if (slowOnceListed && listed()) await new Promise(done => setTimeout(done, slowOnceListed));
    if (serverSlow && url.pathname === '/api/storage' && method === 'PUT') await serverSlow;
    if (url.pathname === '/api/health') {
      return Response.json({ storage: { enabled: !storageOff } });
    }
    if (storageOff && url.pathname === '/api/storage') {
      if (method === 'GET') return Response.json({ enabled: false });
      return Response.json({ error: 'Storage is off.' }, { status: 503 });
    }
    if (onRead && method === 'PUT' && url.searchParams.get('namespace') === 'studio-extras') {
      await onRead();
    }
    if (url.pathname === '/api/storage' && (method === 'POST' || method === 'PUT')) {
      const { body, headers } = init!;
      requests += 1;
      let answer: Response;
      try {
        answer = await route[method](new Request(url, { method, body, headers }));
      } finally {
        requests -= 1;
      }
      if (!notSentYet || method === 'POST') return answer;
      const pulled = await answer.json();
      const stories = pulled.data?.roleplayLibrary as { id: string }[] | undefined;
      if (stories) pulled.data.roleplayLibrary = stories.filter(({ id }) => id !== SESSION);
      return Response.json(pulled, { status: answer.status });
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
  useShort = (await import('../../hooks/useDayStoryOpening')).useDayStoryOpening;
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
  notSentYet = false;
  storageOff = false;
  onRead = null;
  slowOnceListed = 0;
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
          notSentYet = true;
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
            notSentYet = true;
            await openLink(element);
            await playUnwritten('own-words');
            // In the same step: the list has the story, Story hasn't shown it.
            notSentYet = false;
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
      notSentYet = true;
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
        notSentYet = true;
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
        notSentYet = true;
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
      notSentYet = true;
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
        notSentYet = true;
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
      notSentYet = true;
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
        notSentYet = false;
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
    for (const question of ['Start over', 'Undo the last scene'] as const) {
      it(`${page}: "${question}?", a scene only in the list since, then yes`, async () => {
        openBrowser(await begin());
        await load();
        await open();
        let yes = () => {};
        answerQuestion = () => new Promise(done => (yes = () => done(true)));
        await act(async () => {
          if (question === 'Start over') story!.startOver.ask();
          else void story!.undoLastScene();
        });
        const now = listed()!;
        const words = [...TOLD, 'from the other browser'];
        await act(async () =>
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
          ])
        );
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

it('a late answer for one story does not end the wait for another', async () => {
  openBrowser();
  const reads: (() => void)[] = [];
  onRead = () => new Promise(done => void reads.push(done));
  const story_ = [scene('here', 1)];
  const first = mayClearStory(() => ({ sessionId: 'cast-one', story: story_ }));
  await until(() => reads.length === 1, 'the first question');
  endStoryClearWait('cast-two');
  assert.equal(storyClearWaits(), false);
  const second = mayClearStory(() => ({ sessionId: 'cast-two', story: story_ }));
  await until(() => reads.length === 2, 'the second question');
  reads[0]!();
  assert.equal(await first, false);
  await settled();
  assert.equal(storyClearWaits(), true);
  reads[1]!();
  assert.equal(await second, true);
  assert.equal(storyClearWaits(), false);
});

describe("a Cast's first scene waits until the server has said whether there is a story", () => {
  const LOOKING = "Looking for Lead 0's saved story…";
  const NO_ANSWER =
    "Couldn't check the server for Lead 0's saved story. You can't write a first scene yet, so that a saved story isn't replaced.";
  const CARD: RoleplayScene = { id: 'door', title: 'A door', blurb: 'She opens it.' };
  /** As long as Story's own clock, which runs faster here. */
  const storySeconds = (seconds: number) => wait((seconds * 1000) / FAST);
  const line = () => story!.firstScene?.line ?? null;
  const waiting = () => Boolean(story!.firstScene?.waiting);

  /** Reads that each wait until the test answers or fails them, in the order they came. */
  function heldReads() {
    const reads: { answer: () => void; fail: () => void }[] = [];
    onRead = () =>
      new Promise<void>((answer, no) => {
        reads.push({ answer: () => answer(), fail: () => no(new TypeError('Failed to fetch')) });
      });
    return reads;
  }

  /** Ready to write, as after a photo: only the wait may stop a scene. */
  async function ready() {
    await act(async () =>
      story!.updateToolSettings({
        referenceImageFilename: 'plate.png',
        referenceImageUrl: '/view/plate.png',
      })
    );
  }
  function finishedShort() {
    saveToolSettings('day', {
      ...DEFAULT_DAY_TOOL_CACHE,
      stillsCharacterId: CAST,
      slots: normalizeDaySlots(undefined).map(slot => ({ ...slot, sceneHints: 'feeds the cat' })),
      stills: normalizeDaySlots(undefined).map(slot => ({
        slotId: slot.id,
        status: 'completed',
        imageUrl: '/view/cat.png',
        promptId: slot.id,
      })),
    } as never);
  }

  /** Every way to a first scene. */
  const FIRST: Record<string, () => Promise<unknown> | unknown> = {
    'Roll scenes': () => story!.rollScenes(),
    'a scene card': () => story!.playScene(CARD),
    'an own scene': () => story!.playScene({ ...CARD, id: 'own-1' }),
    "today's short": () => {
      assert.ok(story!.fromShort, 'the short is offered');
      story!.fromShort();
    },
    'a new bible': () => story!.writeBio(),
  };

  for (const [page, element] of [
    ['desk', DeskStory],
    ['phone', PhoneStory],
  ] as const) {
    for (const [way, first] of Object.entries(FIRST)) {
      for (const [when, away] of [
        ['the server is slow', false],
        ['the server is away', true],
      ] as const) {
        it(`${page}: ${way} while ${when}, then it answers`, async () => {
          const full = await begin();
          openBrowser(await without(full));
          finishedShort();
          let written = 0;
          writer = async () => {
            written += 1;
            return Response.json({
              prompt: 'a pier',
              scenes: [CARD],
              bio: { name: 'Lead 0', look: 'new', personality: 'new' },
            });
          };
          const reads = heldReads();
          if (away) serverAway = true;
          await openLink(element);
          await ready();
          await act(async () => void (await first()));
          await autosave();
          assert.equal(written, 0, 'nothing is asked of the writer');
          assert.deepEqual(shown(), [], 'no first scene');
          assert.equal(listed(), null);
          assert.ok(waiting(), 'the ways to one are off');
          serverAway = false;
          onRead = null;
          await act(async () => reads.forEach(read => read.answer()));
          if (away) await load();
          await settled();
          assert.deepEqual(shown(), TOLD, 'the saved story, once the server answers');
          assert.ok(!waiting());
          assert.equal(line(), null);
          await assertKept(full);
        });
      }
    }

    it(`${page}: an answer after 15 seconds still counts`, async () => {
      openBrowser(await without(await begin()));
      const reads = heldReads();
      await openLink(element);
      assert.equal(line(), null, 'nothing is said at once');
      await until(() => line() === LOOKING, LOOKING);
      await until(() => line() === NO_ANSWER, NO_ANSWER);
      assert.ok(story!.firstScene!.tryAgain, 'with Try again');
      assert.equal(reads.length, 1, 'the first request runs on');
      await storySeconds(5);
      await act(async () => reads[0]!.answer());
      await settled();
      assert.deepEqual(shown(), TOLD);
      assert.equal(line(), null);
    });

    it(`${page}: an answer after another Cast was opened changes nothing there`, async () => {
      const full = await begin();
      openBrowser(await without(full));
      const reads = heldReads();
      await openLink(element);
      assert.equal(reads.length, 1);
      await openLink(element, 'lead-5');
      await act(async () => reads[0]!.answer());
      await autosave();
      assert.deepEqual(shown(), []);
      assert.equal(
        loadToolSettings('roleplay', DEFAULT_ROLEPLAY_TOOL_CACHE).activeSessionId,
        'cast-lead-5'
      );
      assert.equal(listed(), null);
      assert.equal(getRoleplayLibrarySession('cast-lead-5'), null);
      onRead = null;
      await act(async () => reads.forEach(read => read.answer()));
      await assertKept(full);
    });

    it(`${page}: another Cast picked on the open page while the server is slow`, async () => {
      const full = await begin();
      openBrowser(await without(full));
      const reads = heldReads();
      activate(CAST);
      await visit(createElement(element));
      activate('lead-5');
      // As another tab tells it; the page takes it once its own last change is a moment old.
      await until(() => {
        window.dispatchEvent(new Event(SETTINGS_CACHE_UPDATED_EVENT));
        const { activeSessionId } = loadToolSettings('roleplay', DEFAULT_ROLEPLAY_TOOL_CACHE);
        return activeSessionId === 'cast-lead-5';
      }, 'Story on the other Cast');
      await act(async () => reads[0]!.answer());
      await autosave();
      assert.deepEqual(shown(), []);
      assert.equal(getRoleplayLibrarySession('cast-lead-5'), null);
      onRead = null;
      await act(async () => reads.forEach(read => read.answer()));
      await settled();
      assert.ok(!waiting(), "the other Cast's own answer counts");
    });

    it(`${page}: Try again, the first request fails while the second runs, which counts`, async () => {
      openBrowser(await without(await begin()));
      const reads = heldReads();
      await openLink(element);
      await until(() => line() === NO_ANSWER, NO_ANSWER);
      await act(async () => story!.firstScene!.tryAgain!());
      assert.equal(reads.length, 2);
      assert.equal(line(), null);
      await act(async () => reads[0]!.fail());
      await settled();
      assert.notEqual(line(), NO_ANSWER, 'the second is still running');
      assert.ok(waiting());
      await act(async () => reads[1]!.answer());
      await settled();
      assert.deepEqual(shown(), TOLD);
    });

    it(`${page}: Try again, both requests fail: said once`, async () => {
      openBrowser(await without(await begin()));
      const reads = heldReads();
      await openLink(element);
      await until(() => line() === NO_ANSWER, NO_ANSWER);
      await act(async () => story!.firstScene!.tryAgain!());
      const lines: (string | null)[] = [];
      const read = () => lines.at(-1) !== line() && lines.push(line());
      read();
      await act(async () => reads[0]!.fail());
      await settled();
      read();
      await act(async () => reads[1]!.fail());
      await settled();
      read();
      await storySeconds(12);
      read();
      assert.deepEqual(lines, [null, NO_ANSWER]);
      assert.deepEqual(shown(), []);
      assert.ok(waiting());
    });

    it(`${page}: an error, then a load that works`, async () => {
      openBrowser(await without(await begin()));
      serverAway = true;
      await openLink(element);
      await settled();
      assert.equal(line(), NO_ANSWER);
      serverAway = false;
      await load();
      assert.deepEqual(shown(), TOLD);
      assert.equal(line(), null);
    });

    it(`${page}: no story on the server, then a first scene`, async () => {
      openBrowser(await begin());
      await openLink(element, 'lead-5');
      await settled();
      assert.ok(!waiting());
      assert.equal(line(), null);
      await act(async () => story!.updateToolSettings({ story: [scene('the first scene', 1)] }));
      await autosave();
      assert.deepEqual(wordsOf(getRoleplayLibrarySession('cast-lead-5')), ['the first scene']);
    });

    it(`${page}: storage off: nobody waits, nothing is said`, async () => {
      openBrowser(await without(await begin()));
      storageOff = true;
      await openLink(element);
      await settled();
      assert.ok(!waiting());
      assert.equal(line(), null);
      await openLink(element, 'lead-5');
      assert.ok(!waiting(), 'nor for the next Cast');
    });

    it(`${page}: a listed story with scenes, the server away: nobody waits`, async () => {
      openBrowser(await begin());
      serverAway = true;
      await openLink(element);
      await storySeconds(11);
      assert.deepEqual(shown(), TOLD);
      assert.ok(!waiting());
      assert.equal(line(), null);
    });

    it(`${page}: a new Cast after a finished load, the server away: nobody waits`, async () => {
      openBrowser(await begin());
      await load();
      serverAway = true;
      await openLink(element, 'lead-5');
      await storySeconds(11);
      assert.ok(!waiting());
      assert.equal(line(), null);
    });

    it(`${page}: the load not finished: Story asks`, async () => {
      openBrowser(await begin());
      const reads = heldReads();
      const loading = sync.autoPullStorageIfEmpty();
      await openLink(element, 'lead-5');
      await settled();
      assert.ok(waiting());
      onRead = null;
      await act(async () => reads.forEach(read => read.answer()));
      await act(async () => void (await loading));
      await settled();
      assert.ok(!waiting());
    });

    it(`${page}: 24 stories here: Story asks`, async () => {
      openBrowser(await begin25());
      await load();
      assert.equal(loadRoleplayLibrary().length, 24);
      const reads = heldReads();
      await openLink(element);
      assert.ok(waiting());
      assert.equal(reads.length, 1);
      await act(async () => reads[0]!.answer());
    });

    it(`${page}: the list filled up since the load, which dropped the story: Story asks`, async () => {
      openBrowser(await begin(23));
      await load();
      await visit(createElement(element));
      for (const index of [23, 24]) {
        saveRoleplayLibrary([savedStory(index), ...loadRoleplayLibrary()]);
      }
      assert.equal(listed(), null, 'dropped');
      const reads = heldReads();
      await openLink(element);
      await settled();
      assert.ok(waiting());
      onRead = null;
      await act(async () => reads.forEach(read => read.answer()));
      await settled();
      assert.deepEqual(shown(), TOLD);
    });

    it(`${page}: a backup restored since the load: Story asks`, async () => {
      const full = await begin();
      openBrowser(full);
      await load();
      await visit(createElement(element));
      const { applyStudioExtras } = await import('../app/studio-extras');
      await act(async () =>
        applyStudioExtras({ roleplayLibrary: [savedStory(1), savedStory(2)] } as never)
      );
      await openLink(element);
      await autosave();
      assert.deepEqual(shown(), TOLD, 'the story the backup lacks');
      await assertKept(full);
    });

    it(`${page}: the oldest of 25 is shown, not saved, and goes on after a reload`, async () => {
      openBrowser(await begin25());
      await load();
      const before = loadRoleplayLibrary().map(entry => entry.id);
      assert.equal(listed(), null);
      await openLink(element);
      await autosave();
      assert.deepEqual(shown(), TOLD);
      await reload();
      await openLink(element);
      await autosave();
      assert.deepEqual(shown(), TOLD, 'after a reload');
      assert.deepEqual(loadRoleplayLibrary().map(entry => entry.id).sort(), before.sort());
      await act(async () =>
        story!.updateToolSettings({ story: [...story!.story, scene('the harbour', 9)] })
      );
      await autosave();
      assert.equal(listed()?.createdAt, 5000, 'still begun when it was');
      await push();
      await reload();
      await openLink(element);
      assert.deepEqual(shown(), [...TOLD, 'the harbour']);
      assert.deepEqual(wordsOf(await onServer()), [...TOLD, 'the harbour']);
    });

    for (const [then, words] of [
      ['Start over', []],
      ['Start over, then Undo', TOLD],
      ['the last scene taken back', TOLD.slice(0, 2)],
    ] as const) {
      it(`${page}: the oldest of 25 is shown, then ${then}`, async () => {
        openBrowser(await begin25());
        await load();
        await openLink(element);
        await autosave();
        assert.deepEqual(shown(), TOLD);
        if (then.startsWith('Start')) await act(async () => story!.restartStory());
        else await act(async () => story!.undoLastScene());
        if (then.endsWith('Undo')) await act(async () => undo!());
        await autosave();
        assert.deepEqual(shown(), words);
        await push();
        await reload();
        await openLink(element);
        await autosave();
        assert.deepEqual(shown(), words, 'after a reload');
        assert.deepEqual(wordsOf(await onServer()), words, 'on the server');
      });
    }

    /** The oldest of 25 open in Story, then the page reloaded there; the load runs meanwhile. */
    async function reloaded(meanwhile: () => Promise<void> = async () => {}) {
      openBrowser(await begin25());
      await load();
      await openLink(element);
      await autosave();
      assert.deepEqual(shown(), TOLD);
      const mine = await closed();
      await meanwhile();
      openBrowser(mine);
    }
    /** Another browser with this story adds a scene. */
    async function addedElsewhere() {
      openBrowser();
      await load();
      await openLink(element);
      await autosave();
      const story_ = [...story!.story, scene('from the other browser', 50)];
      await act(async () => story!.updateToolSettings({ story: story_ }));
      await autosave();
      await push();
      await closed();
    }
    const visitWhileLoading = async () => {
      const reads = heldReads();
      const loading = sync.autoPullStorageIfEmpty();
      await visit(createElement(element));
      onRead = null;
      await act(async () => reads.forEach(read => read.answer()));
      await act(async () => void (await loading));
      await settled();
    };
    const NOT_CHECKED =
      "Couldn't check the server for Lead 0's saved story. Nothing was cleared.";

    for (const [then, words] of [
      ['Start over', []],
      ['Start over, then Undo', TOLD],
      ['the last scene taken back', TOLD.slice(0, 2)],
    ] as const) {
      for (const when of ['before', 'after']) {
        it(`${page}: the oldest of 25, a reload, then ${then} ${when} Story's own save`, async () => {
          await reloaded();
          await visit(createElement(element));
          if (when === 'after') await autosave();
          if (then.startsWith('Start')) await act(async () => story!.restartStory());
          else await act(async () => story!.undoLastScene());
          await until(() => shown().length < 3, 'the scenes gone');
          if (then.endsWith('Undo')) await act(async () => undo!());
          await autosave();
          await load();
          await push();
          assert.deepEqual(wordsOf(listed()), words, 'in the list');
          assert.deepEqual(wordsOf(await onServer()), words, 'on the server');
          await reload();
          await openLink(element);
          await autosave();
          assert.deepEqual(shown(), words, 'after a reload');
        });
      }
    }

    it(`${page}: the oldest of 25, a reload, nothing touched: nothing is saved`, async () => {
      await reloaded();
      const before = loadRoleplayLibrary().map(entry => entry.id);
      const saved = JSON.stringify(await onServer());
      await visitWhileLoading();
      await autosave();
      await push();
      assert.deepEqual(shown(), TOLD);
      assert.deepEqual(loadRoleplayLibrary().map(entry => entry.id).sort(), before.sort());
      assert.equal(JSON.stringify(await onServer()), saved);
      const draft = loadSettingsCache().tools.roleplay as Record<string, unknown>;
      assert.ok(!('shownFromServer' in draft), 'nothing about it in the stored draft');
    });

    for (const how of ['the load at the same time', 'the load after it']) {
      it(`${page}: the oldest of 25, a scene added elsewhere, a reload, ${how}`, async () => {
        await reloaded(addedElsewhere);
        if (how.endsWith('time')) await visitWhileLoading();
        else {
          await visit(createElement(element));
          await autosave();
          await load();
        }
        await autosave();
        await push();
        const words = [...TOLD, 'from the other browser'];
        assert.deepEqual(shown(), words);
        assert.deepEqual(wordsOf(await onServer()), words, 'on the server');
        await reload();
        await openLink(element);
        await autosave();
        assert.deepEqual(shown(), words, 'after a reload');
      });
    }

    it(`${page}: the oldest of 25, a scene added elsewhere, a save due as the load writes the list`, async () => {
      await reloaded(async () => {
        // Its Cast is as here: only the story tells.
        openBrowser();
        await load();
        const { snapshot, ...entry } = savedStory(0);
        const story_ = [...snapshot.story!, scene('from the other browser', 50)];
        saveRoleplayLibrary([
          { ...entry, updatedAt: Date.now(), snapshot: { ...snapshot, story: story_ } },
          ...loadRoleplayLibrary(),
        ]);
        await push();
        await closed();
      });
      // Story's own question stays unanswered; the load reads for itself.
      const asked = heldReads();
      await visit(createElement(element));
      assert.equal(asked.length, 1);
      onRead = async () => {
        void (async () => {
          // The first moment a timer could run once the list is written.
          while (!listed()) await new Promise(done => setImmediate(done));
          dueSave!();
          saved = wordsOf(listed()).length;
        })();
      };
      let saved = 0;
      slowOnceListed = 40;
      const loading = sync.autoPullStorageIfEmpty();
      await act(async () => void (await loading));
      onRead = null;
      slowOnceListed = 0;
      await act(async () => asked.forEach(read => read.answer()));
      await autosave();
      await push();
      const words = [...TOLD, 'from the other browser'];
      assert.equal(saved, 4, 'in the list as the save was due');
      assert.deepEqual(shown(), words);
      assert.deepEqual(wordsOf(await onServer()), words, 'on the server');
    });

    it(`${page}: the oldest of 25, a scene added elsewhere is shown, then one goes here: saved`, async () => {
      await reloaded(addedElsewhere);
      await visitWhileLoading();
      await autosave();
      assert.equal(shown().length, 4);
      const [, ...rest] = story!.story;
      await act(async () => story!.updateToolSettings({ story: rest }));
      await autosave();
      await push();
      const words = [...TOLD.slice(1), 'from the other browser'];
      assert.deepEqual(wordsOf(listed()), words, 'in the list');
      assert.deepEqual(wordsOf(await onServer()), words, 'on the server');
    });

    it(`${page}: the oldest of 25, a reload, a scene edited: it keeps when it was begun`, async () => {
      await reloaded();
      const [first, ...rest] = loadToolSettings('roleplay', DEFAULT_ROLEPLAY_TOOL_CACHE).story!;
      const reads = heldReads();
      await visit(createElement(element));
      await act(async () =>
        story!.updateToolSettings({ story: [{ ...first!, blurb: 'edited' }, ...rest] })
      );
      await storySeconds(2);
      assert.equal(listed(), null, 'the autosave waits');
      onRead = null;
      await act(async () => reads.forEach(read => read.answer()));
      await autosave();
      const words = ['edited', ...TOLD.slice(1)];
      assert.deepEqual(wordsOf(listed()), words);
      assert.equal(listed()?.createdAt, 5000);
    });

    it(`${page}: the oldest of 25, a reload, the server away: an edit stays, nothing is cleared`, async () => {
      await reloaded();
      serverAway = true;
      await visit(createElement(element));
      const [first, ...rest] = story!.story;
      await act(async () =>
        story!.updateToolSettings({ story: [{ ...first!, blurb: 'edited' }, ...rest] })
      );
      await autosave();
      openBrowser(await closed());
      await visit(createElement(element));
      const words = ['edited', ...TOLD.slice(1)];
      assert.deepEqual(shown(), words);
      await ready();
      for (const clear of [
        () => story!.restartStory(),
        () => story!.undoLastScene(),
        () => story!.writeBio(),
      ]) {
        notices.clear();
        await act(async () => void clear());
        await until(() => [...notices.values()].includes(NOT_CHECKED), 'the message');
        assert.deepEqual(shown(), words);
      }
      serverAway = false;
      await load();
      await autosave();
      await act(async () => story!.restartStory());
      await autosave();
      await push();
      assert.deepEqual(wordsOf(await onServer()), [], 'cleared once the server is back');
    });

    /** After a reload, with Story's questions to the server unanswered; Start over pressed. */
    async function startOverWaits(meanwhile?: () => Promise<void>) {
      await reloaded(meanwhile);
      const reads = heldReads();
      await visit(createElement(element));
      notices.clear();
      await act(async () => story!.restartStory());
      assert.equal(storyClearWaits(), true);
      return reads;
    }
    const CHANGED = 'The story has changed since, so nothing was cleared.';
    const answerAll = async (reads: ReturnType<typeof heldReads>) => {
      onRead = null;
      await act(async () => reads.forEach(read => read.answer()));
    };

    it(`${page}: while Start over waits, a line says so and no second press counts`, async () => {
      const reads = await startOverWaits();
      assert.equal(storyClearLine(), null);
      await storySeconds(0.6);
      assert.equal(storyClearLine(), LOOKING);
      const asked = reads.length;
      await act(async () => {
        story!.restartStory();
        void story!.undoLastScene();
        void story!.writeBio();
        story!.startOver.ask();
      });
      assert.equal(story!.startOver.open, false);
      await storySeconds(7);
      assert.equal(storyClearLine(), LOOKING, 'until the answer');
      assert.equal(reads.length, asked);
      assert.deepEqual([...notices.values()], []);
      assert.deepEqual(shown(), TOLD);
      await answerAll(reads);
      await autosave();
      assert.deepEqual(shown(), []);
      assert.ok(![...notices.values()].includes(CHANGED));
    });

    const ENDINGS: [string, (reads: ReturnType<typeof heldReads>) => Promise<unknown>, string | null][] = [
      ['the answer', answerAll, null],
      ['no answer', () => storySeconds(10.5), NOT_CHECKED],
      [
        'a failed request',
        async reads => {
          serverAway = true;
          await act(async () => reads.forEach(read => read.fail()));
          await settled();
          serverAway = false;
        },
        NOT_CHECKED,
      ],
      [
        'one more scene',
        async reads => {
          const more = [...story!.story, scene('one more', 60)];
          await act(async () => story!.updateToolSettings({ story: more }));
          await answerAll(reads);
        },
        CHANGED,
      ],
      ['another Cast opened', () => openLink(element, 'lead-3'), CHANGED],
      ['the page left', () => visit(createElement(element)), CHANGED],
    ];
    for (const [ending, end, says] of ENDINGS) {
      it(`${page}: Start over waits, then ${ending}: the buttons are back`, async () => {
        const reads = await startOverWaits();
        await storySeconds(0.6);
        await end(reads);
        await settled();
        assert.equal(storyClearWaits(), false);
        assert.equal(storyClearLine(), null);
        if (says) {
          assert.ok([...notices.values()].includes(says), says);
          assert.ok(shown().length >= 3, 'nothing cleared');
        } else assert.deepEqual(shown(), []);
        // What was still out may answer now; it clears nothing.
        const before = shown();
        await answerAll(reads);
        await settled();
        assert.deepEqual(shown(), before);
        await act(async () => story!.startOver.ask());
        assert.equal(story!.startOver.open, true, 'a new press counts');
      });
    }

    it(`${page}: Undo last scene waits, without an answer: the button is back`, async () => {
      await reloaded();
      heldReads();
      await visit(createElement(element));
      await act(async () => void story!.undoLastScene());
      await until(storyClearWaits, 'the wait');
      await storySeconds(10.5);
      assert.equal(storyClearWaits(), false);
      assert.ok([...notices.values()].includes(NOT_CHECKED));
      assert.deepEqual(shown(), TOLD);
    });

    it(`${page}: Start over before the answer keeps a scene another browser added`, async () => {
      const reads = await startOverWaits(addedElsewhere);
      await answerAll(reads);
      await autosave();
      await load();
      await push();
      assert.deepEqual(shown(), ['from the other browser']);
      assert.deepEqual(wordsOf(await onServer()), ['from the other browser'], 'on the server');
    });

    it(`${page}: a new bible asked for before the answer is written, the old scenes stay gone`, async () => {
      await reloaded();
      const reads = heldReads();
      await visit(createElement(element));
      await ready();
      writer = async () =>
        Response.json({ bio: { name: 'Lead 0', look: 'a red coat', personality: 'new' } });
      await act(async () => void story!.writeBio());
      assert.equal(storyClearWaits(), true);
      await answerAll(reads);
      await autosave();
      const { bio } = loadToolSettings('roleplay', DEFAULT_ROLEPLAY_TOOL_CACHE);
      assert.equal(bio?.personality, 'new');
      assert.ok(!shown().some(words => TOLD.includes(words)));
      await load();
      await push();
      await reload();
      await openLink(element);
      await autosave();
      assert.ok(!shown().some(words => TOLD.includes(words)), 'after a reload');
      assert.ok(!wordsOf(await onServer()).some(words => TOLD.includes(words)), 'on the server');
    });

    it(`${page}: words typed before the story has its id stay with it`, async () => {
      openBrowser();
      await visit(createElement(element));
      const id = () => loadToolSettings('roleplay', DEFAULT_ROLEPLAY_TOOL_CACHE).activeSessionId;
      assert.ok(!id());
      keepUnsentSceneText('', 'She misses the ferry');
      await act(async () =>
        story!.updateToolSettings({ bio: lead(0).bio, story: [scene('the first', 1)] })
      );
      await autosave();
      assert.ok(id());
      assert.equal(unsentSceneText(id()!), 'She misses the ferry');
      assert.equal(unsentSceneText(''), '');
    });

    it(`${page}: the oldest of 25, a reload, another Cast opened before the answer`, async () => {
      await reloaded();
      const reads = heldReads();
      activate(CAST);
      await visit(createElement(element));
      await storySeconds(1);
      await openLink(element, 'lead-3');
      const there = shown();
      assert.deepEqual(wordsOf(listed()), TOLD, 'the draft that was left is saved');
      onRead = null;
      await act(async () => reads.forEach(read => read.answer()));
      await autosave();
      assert.deepEqual(shown(), there);
      assert.deepEqual(there, TOLD.map(words => `${words} 3`));
    });

    /** The oldest of 25: a reload, another Cast opened before the server's answer, and back. */
    async function leftAndBack() {
      await reloaded();
      const reads = heldReads();
      await visit(createElement(element));
      await storySeconds(0.3);
      await openLink(element, 'lead-3');
      onRead = null;
      await act(async () => reads.forEach(read => read.answer()));
      await openLink(element);
      assert.deepEqual(shown(), TOLD);
    }
    // Left before the answer, the draft is saved as begun just now; once that has reached the
    // server a clear holds (#883).
    it(`${page}: the oldest of 25, left before the answer, back, then Start over`, { todo: '#883' }, async () => {
      await leftAndBack();
      await act(async () => story!.restartStory());
      await autosave();
      assert.deepEqual(shown(), []);
    });
    it(`${page}: the oldest of 25, left before the answer, back, then Start over again once it is sent`, async () => {
      await leftAndBack();
      await act(async () => story!.restartStory());
      await autosave();
      await load();
      await push();
      await act(async () => story!.restartStory());
      await autosave();
      assert.deepEqual(shown(), []);
      await reload();
      await openLink(element);
      await autosave();
      assert.deepEqual(shown(), [], 'after a reload');
      assert.deepEqual(wordsOf(await onServer()), [], 'on the server');
    });

    it(`${page}: Start over while the server is away: the old scenes stay gone`, async () => {
      openBrowser(await begin());
      serverAway = true;
      await openLink(element);
      await act(async () => story!.restartStory());
      await autosave();
      assert.ok(waiting(), 'no first scene until the server answers');
      openBrowser(await closed());
      serverAway = false;
      await openLink(element);
      await settled();
      assert.deepEqual(shown(), []);
      assert.ok(!waiting());
    });
  }
});

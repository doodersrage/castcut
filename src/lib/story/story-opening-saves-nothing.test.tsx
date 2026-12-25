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
import { saveComfyGallery } from '../gallery/comfyui-gallery';
import { DEFAULT_ROLEPLAY_TOOL_CACHE, type RoleplayToolCache } from '../play/settings';
import { savePromptHistoryStore } from '../prompt/history';
import {
  invalidateSettingsCache,
  loadSettingsCache,
  loadToolSettings,
  saveSharedSettings,
  saveToolSettings,
} from '../settings/cache';
import { markSettingsNotSyncedWithServer } from '../settings/push-flush';
import { flushBrowserStorageNow, resetBrowserStorageCache } from '../storage/browser-storage';
import { pullNamespaceFromServer, resetServerStorageFingerprints } from '../storage/sync';
import { patchRoleplayStoryBeat, type RoleplayScene, type RoleplayStoryBeat } from './roleplay';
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
  /** A scene written again, its still or its clip made again. */
  rewrite: (scene: RoleplayStoryBeat) => Promise<void>;
  still: (scene: RoleplayStoryBeat) => Promise<void>;
  clip: (scene: RoleplayStoryBeat) => Promise<void>;
  saveLine: (scene: RoleplayStoryBeat, line: string) => void;
  saveText: (scene: RoleplayStoryBeat, text: { title: string; blurb: string }) => void;
  /** The story as it is now, changed. */
  change: (next: (now: RoleplayStoryBeat[]) => RoleplayStoryBeat[]) => void;
  bio?: RoleplayToolCache['bio'];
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
/** A still or clip is sent: its job number. Not set: it's sent for real, which fails here. */
let sender: (() => Promise<string>) | null = null;
/** Every notice shown, by its id: they go again after a while. */
const notices = new Map<string, string>();
subscribeSystemTrayMessages(() => {
  for (const { id, text } of getSystemTrayMessages() as SystemTrayMessage[]) notices.set(id, text);
});
/** The clip writer's answer. */
let clipWriter: () => Promise<Response> = async () => Response.json({ ok: true });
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
      rewrite: vm.beatEdit.rewriteBeat,
      still: beat => vm.beatQueue.queueBeat(beat, { retry: true }),
      clip: beat => vm.beatQueue.queueBeatMotion(beat, { retry: true }),
      saveLine: vm.beatEdit.saveBeatLine,
      saveText: vm.beatEdit.saveBeatText,
      change: next => vm.updateToolSettings({ story: next(vm.storyRef.current) }),
      bio: vm.toolSettings.bio,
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
      rewrite: vm.beatEdit.rewriteBeat,
      still: beat => vm.queueBeat(beat, { retry: true }),
      clip: async beat => void vm.retryClip(beat),
      saveLine: vm.beatEdit.saveBeatLine,
      saveText: vm.beatEdit.saveBeatText,
      change: next => vm.updateToolSettings({ story: next(storyRef.current) }),
      bio: toolSettings.bio,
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
      }, ms / (ms === 900 ? saveFast : FAST)).unref();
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
const OLD_TAKE = {
  promptId: 'old',
  imageUrl: '/view/old.png',
  stillStatus: 'completed' as const,
};
const NEW_TAKE = { ...OLD_TAKE, promptId: 'new', imageUrl: '/view/new.png' };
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
  const { usePromptResultActions: useActions } = await import('../../hooks/usePromptResultActions');
  mock.module('../../hooks/usePromptResultActions', {
    namedExports: {
      usePromptResultActions: (config: Parameters<typeof useActions>[0]) => {
        const real = useActions(config);
        return { ...real, sendComfyUi: ((...sent) => sender?.() ?? real.sendComfyUi(...sent)) as typeof real.sendComfyUi };
      },
    },
  });
  route = await import('../../app/api/storage/route');
  globalThis.fetch = (async (input: string | URL, init?: RequestInit) => {
    const url = new URL(String(input), 'http://localhost');
    const method = init?.method?.toUpperCase() ?? 'GET';
    if (serverAway) throw new TypeError('Failed to fetch');
    if (serverSlow && url.pathname === '/api/storage' && method === 'PUT') await serverSlow;
    if (url.pathname === '/api/health') {
      return Response.json({ storage: { enabled: true }, comfyui: { ok: true } });
    }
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
    if (url.pathname === '/api/video-prompt') return clipWriter();
    if (url.pathname === '/api/lint') return Response.json({ issues: [] });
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
  sender = null;
  clipWriter = async () => Response.json({ ok: true });
  clearSystemTrayMessages();
  notices.clear();
  undo = null;
  answerQuestion = async () => true;
});
afterEach(async () => {
  await leave();
  saveComfyGallery([], { syncRemote: false });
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
  afterEach(() => (saveFast = FAST));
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

    /** In short steps: the page shows a change only when a step ends. */
    async function pause(ms: number) {
      for (const end = Date.now() + ms; Date.now() < end;) await wait(10);
    }
    /** Story's own save is through. Not until the page is quiet: desk Story saves on and on (#734). */
    const storySaved = () => pause(saveFast === FAST ? 200 : 1200);
    const PLATE = { referenceImageFilename: 'plate.png', referenceImageUrl: '/view/plate.png' };
    /** Plays a scene, with Story at its real speed; the writer answers once `finish` is called. */
    async function beginScene() {
      await act(async () => story!.updateToolSettings(PLATE));
      saveFast = 1;
      let answer = () => {};
      const written = new Promise<void>(done => (answer = done));
      writer = async () => {
        await written;
        return Response.json({ prompt: 'a pier', scenes: [] });
      };
      let playing = Promise.resolve();
      await act(async () => {
        playing = story!.playScene({ id: 'door', title: 'A door', blurb: 'She opens it.' });
      });
      return () =>
        act(async () => {
          answer();
          await playing;
        });
    }

    for (const made of ['Story makes up', 'written in Story'] as const) {
      it(`${page}: a Cast without a bible, the first scene finishes: the one ${made} is kept`, async () => {
        openBrowser(await begin());
        await load();
        clearCharacterBio('lead-5');
        await openLink(element, 'lead-5');
        const written = made === 'written in Story';
        if (written) {
          await act(async () => story!.updateToolSettings({ ...PLATE, bio: undefined }));
          writer = async () => Response.json({ bio: NEW, prompt: 'a pier', scenes: [] });
          await act(async () => story!.writeBio());
        } else {
          await (await beginScene())();
        }
        await storySaved();
        await push();
        await reload();
        await openLink(element, 'lead-5');
        await storySaved();
        assert.equal(story!.story[0]?.prompt?.includes('a pier'), true, 'the scene was written');
        const personality = written ? 'sings' : 'to be discovered';
        assert.equal(getCharacter('lead-5')?.bio?.personality, personality, "the Cast's");
        assert.equal(draft().bio?.personality, personality, "Story's");
        const saved = getRoleplayLibrarySession('cast-lead-5');
        assert.equal(saved?.snapshot.bio?.personality, personality, 'the saved one');
      });
    }

    it(`${page}: a bible typed in Story while a scene is written stays when it finishes`, async () => {
      await onCastPage();
      await openLink(element);
      const finish = await beginScene();
      await act(async () => story!.updateToolSettings({ bio: NEW }));
      await pause(1200);
      await finish();
      assert.equal(story!.story.at(-1)?.prompt?.includes('a pier'), true, 'the scene was written');
      for (const when of ['once saved', 'after a reload']) {
        await storySaved();
        assert.deepEqual(draft().bio, NEW, `Story's ${when}`);
        assert.deepEqual(getCharacter(CAST)?.bio, NEW, `the Cast's ${when}`);
        assert.deepEqual(listed()?.snapshot.bio, NEW, `the saved one ${when}`);
        assert.deepEqual(shown(), [...TOLD, 'She opens it.'], `the scenes ${when}`);
        if (when === 'once saved') {
          await push();
          await reload();
          await openLink(element);
        }
      }
    });

    describe(`${page}: Clear bible on the active Cast, Story never opened before`, () => {
      const ID = 'lead-5';
      const OLD = { name: 'Captain Five', look: 'in a blue coat', personality: 'counts twice' };
      const saved = () => getRoleplayLibrarySession(`cast-${ID}`);
      /** Cleared with the section's own button, then Story opened, with a first scene or not. */
      async function clearedThenStory(first: boolean) {
        openBrowser(await begin());
        await load();
        rememberToastPreference(true);
        saveCharacterBio(ID, OLD);
        activate(ID);
        assert.equal(draft().activeSessionId, undefined, 'Story was never opened');
        await visit(createElement(BiblePage));
        await act(async () => show(ID));
        await act(async () => press('cast-bible-clear'));
        assert.equal(getCharacter(ID)?.bio, undefined);
        assert.ok(undo, 'Undo is offered');
        await openLink(element, ID);
        if (first) {
          await act(async () => story!.updateToolSettings({ story: [scene('a first scene', 1)] }));
        }
        await storySaved();
        assert.equal(draft().bio?.personality, 'to be discovered', 'what Story makes up');
        assert.equal(saved()?.snapshot.bio?.personality, first ? 'to be discovered' : undefined);
        // An open page takes no change from elsewhere for half a second after its own edit.
        await pause(600);
      }
      /** The bible on the Cast, in its saved story and in Story, and the scenes. */
      function assertAll(bio: typeof OLD, words: string[], when: string) {
        assert.deepEqual(getCharacter(ID)?.bio, bio, `the Cast's ${when}`);
        assert.deepEqual(draft().bio, bio, `Story's ${when}`);
        assert.deepEqual(shown(), words, `the scenes ${when}`);
        assert.deepEqual(saved()?.snapshot.bio, words.length ? bio : undefined, `the saved one ${when}`);
        assert.deepEqual(wordsOf(saved()), words, `the saved scenes ${when}`);
      }
      async function assertStays(bio: typeof OLD, words: string[]) {
        await storySaved();
        assertAll(bio, words, "after Story's save");
        await act(async () => story!.updateToolSettings({ extraHints: 'rain' }));
        await storySaved();
        assertAll(bio, words, 'after another save');
        await push();
        await reload();
        await openLink(element, ID);
        await storySaved();
        assertAll(bio, words, 'after a reload');
      }
      const refused = () =>
        [...notices.values()].some(text => text.startsWith("Couldn't put the old bible back"));

      for (const words of [['a first scene'], []]) {
        const scenes = words.length ? 'a first scene written' : 'no scene';
        it(`${scenes}, then Undo: the old bible is back everywhere`, async () => {
          await clearedThenStory(words.length > 0);
          await act(async () => undo!());
          assertAll(OLD, words, 'at once');
          await assertStays(OLD, words);
          assert.equal(refused(), false);
        });

        it(`${scenes}, a new bible in Story, then Undo: the new one stays`, async () => {
          await clearedThenStory(words.length > 0);
          await act(async () => story!.updateToolSettings({ bio: NEW }));
          await act(async () => undo!());
          assert.equal(refused(), true, 'it is said');
          await storySaved();
          assert.deepEqual(getCharacter(ID)?.bio, NEW);
          assert.deepEqual(draft().bio, NEW);
          assert.deepEqual(saved()?.snapshot.bio, NEW);
        });
      }

      for (const [when, ms] of [
        ['at once', 100],
        ['once Story has saved it', 1500],
      ] as const) {
        it(`a scene still being written at Undo, ${when}, and finished 2 s later`, async () => {
          await clearedThenStory(false);
          const finish = await beginScene();
          await pause(ms);
          await act(async () => undo!());
          await pause(2000);
          assert.equal(story!.story[0]?.stillStatus, 'writing');
          await finish();
          assert.notEqual(story!.story[0]?.stillStatus, 'writing');
          await assertStays(OLD, ['She opens it.']);
        });
      }

      it('a new bible written in Story after Undo is on the Cast', async () => {
        await clearedThenStory(true);
        await act(async () => undo!());
        await storySaved();
        await act(async () => story!.updateToolSettings({ bio: NEW }));
        await assertStays(NEW, ['a first scene']);
      });

      it('a new bible on the Cast page, then Undo: the new one stays', async () => {
        await clearedThenStory(true);
        await leave();
        syncRoleplayLibraryBioFromCharacter(saveCharacterBio(ID, NEW)!);
        await act(async () => undo!());
        assert.equal(refused(), true, 'it is said');
        await openLink(element, ID);
        await assertStays(NEW, ['a first scene']);
      });

      it("another Cast's story open, then Undo: that one stays as it is", async () => {
        await clearedThenStory(true);
        await openLink(element, 'lead-2');
        await storySaved();
        const other = () =>
          structuredClone([draft(), getCharacter('lead-2'), getRoleplayLibrarySession('cast-lead-2')]);
        const before = other();
        await act(async () => undo!());
        assert.deepEqual(other(), before, 'at once');
        assert.equal(loadSettingsCache().shared.activeCharacterId, 'lead-2');
        assert.deepEqual(getCharacter(ID)?.bio, OLD, "the Cast's");
        assert.deepEqual(saved()?.snapshot.bio, OLD, 'the saved one');
        await storySaved();
        await openLink(element, ID);
        await assertStays(OLD, ['a first scene']);
      });
    });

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

describe('a job ends after Story was left', () => {
  const HERS = [scene('the mill', 101), scene('the mill at night', 102)];
  const OTHER = 'cast-lead-1';
  const draft = () => loadToolSettings('roleplay', DEFAULT_ROLEPLAY_TOOL_CACHE);
  const herBible = { ...lead(1).bio!, personality: 'whistles' };
  const said = (title: string) => `Another story was opened, so “${title}” was not updated.`;
  const told = () => [...notices.values()].filter(text => text.startsWith('Another story was'));
  /** What the writer answers, once `end` is called. */
  function held(answer: () => Response) {
    let end = () => {};
    const waited = new Promise<void>(done => (end = done));
    return { end: () => end(), answer: () => waited.then(answer) };
  }
  type Job = { title: string; start: () => { done: Promise<void>; end: () => void } };
  const door = { id: 'door', title: 'A door', blurb: 'She opens it.' };
  const written = () => Response.json({ prompt: 'a pier', scenes: [] });
  const sent = (id: string, start: () => Promise<void>) => () => {
    const job = held(written);
    sender = () => job.answer().then(() => id);
    return { done: start(), end: job.end };
  };
  const wrote = (answer: () => Response, start: () => Promise<void>) => () => {
    const job = held(answer);
    writer = job.answer;
    return { done: start(), end: job.end };
  };
  const JOBS: Record<string, Job> = {
    'a scene is written': { title: 'A door', start: wrote(written, () => story!.playScene(door)) },
    "a scene can't be written": {
      title: 'A door',
      start: wrote(
        () => Response.json({ error: 'No writer.' }, { status: 500 }),
        () => story!.playScene(door)
      ),
    },
    'a still is sent': { title: TOLD[1]!, start: sent('job-still', () => story!.still(story!.story[1]!)) },
    'a clip is sent': { title: TOLD[1]!, start: sent('job-clip', () => story!.clip(story!.story[1]!)) },
    "a new bible's first scene is written": {
      title: 'First look',
      start: () => {
        const job = held(written);
        writer = async () => {
          writer = job.answer;
          return Response.json({ bio: { ...lead(0).bio!, personality: 'sings' } });
        };
        return { done: story!.writeBio(), end: job.end };
      },
    },
  };

  for (const [page, element] of [
    ['desk', DeskStory],
    ['phone', PhoneStory],
  ] as const) {
    const photo =
      page === 'phone'
        ? {
            playAs: 'photo' as const,
            isolateSubject: false,
            referenceIsolated: true,
            referenceImageUrl: '/plate.png',
            referenceImageFilename: 'plate.png',
          }
        : {};
    /** Two stories; the first Cast's is open. */
    async function begun() {
      openBrowser(await begin(2));
      await load();
      saveCharacterBio('lead-1', herBible);
      saveRoleplayLibrary(
        loadRoleplayLibrary().map(entry => {
          const hers = entry.id === OTHER;
          const story = (hers ? HERS : entry.snapshot.story!).map(beat => ({
            ...beat,
            title: beat.blurb,
            prompt: 'a pier',
            stillStatus: 'completed' as const,
            imageUrl: '/view/still.png',
            // Each has its clip: none starts by itself.
            clipStatus: 'completed' as const,
            clipUrl: '/view/clip.mp4',
          }));
          const bio = hers ? herBible : entry.snapshot.bio;
          const cast = { referenceCharacterId: hers ? 'lead-1' : CAST };
          return {
            ...entry,
            updatedAt: Date.now(),
            snapshot: {
              ...entry.snapshot,
              ...photo,
              ...cast,
              autoQueue: false,
              beatOutput: 'still',
              bio,
              story,
            },
          };
        })
      );
      await push();
      await openLink(element);
      await settled();
      // The link turns it on.
      await act(async () => story!.updateToolSettings({ autoQueue: false }));
      await autosave();
      assert.deepEqual(shown(), TOLD);
    }
    async function starts(job: Job) {
      let run!: ReturnType<Job['start']>;
      await act(async () => {
        run = job.start();
      });
      await settled();
      return () =>
        act(async () => {
          run.end();
          await run.done;
        });
    }
    /** The open page has read what was stored: it takes nothing from elsewhere right after its own edit. */
    async function readAgain() {
      await wait(1100);
      await act(async () => saveSharedSettings({ ...loadSettingsCache().shared }));
      await settled();
    }
    async function assertHers(words: string[], when: string) {
      await push();
      assert.deepEqual(shown(), words, `on the page, ${when}`);
      assert.equal(draft().activeSessionId, OTHER, `the draft is hers, ${when}`);
      assert.deepEqual(draft().story?.map(beat => beat.blurb), words, `the draft, ${when}`);
      const server = await pullNamespaceFromServer<{ roleplayLibrary?: RoleplayLibrarySession[] }>(
        'studio-extras'
      );
      const saved = getRoleplayLibrarySession(OTHER);
      const onServer = server?.roleplayLibrary?.find(entry => entry.id === OTHER);
      assert.deepEqual(wordsOf(saved), words, `the list, ${when}`);
      assert.deepEqual(wordsOf(onServer), words, `the server, ${when}`);
      for (const [where, bio] of [
        ['the Cast', getCharacter('lead-1')?.bio],
        ['the draft', draft().bio],
        ['the list', saved?.snapshot.bio],
        ['the server', onServer?.snapshot.bio],
      ] as const) {
        assert.deepEqual(bio, herBible, `her bible: ${where}, ${when}`);
      }
    }
    const hers = HERS.map(beat => beat.blurb);
    /** A card picked in her story comes after her scenes, and they are all there after a reload. */
    async function assertCardAdded() {
      sender = null;
      writer = async () => written();
      // A change of the active Cast takes the photo out of Story.
      await act(async () => story!.updateToolSettings({ autoQueue: false, ...photo }));
      await act(async () => story!.playScene({ id: 'card', title: 'A card', blurb: 'a card' }));
      await autosave();
      await assertHers([...hers, 'a card'], 'with a card picked');
      await reload();
      await openLink(element, 'lead-1');
      await autosave();
      await assertHers([...hers, 'a card'], 'after a reload');
    }

    for (const [what, job] of Object.entries(JOBS)) {
      it(`${page}: ${what} while another Cast's story is open: that one keeps its scenes`, async () => {
        await begun();
        const finish = await starts(job);
        await openLink(element, 'lead-1');
        await readAgain();
        await assertHers(hers, 'before');
        await finish();
        await readAgain();
        assert.deepEqual(shown(), hers, 'the other story does not come on the page');
        await assertHers(hers, 'once the job ended');
        assert.deepEqual(told(), [said(job.title)]);
        await assertCardAdded();
      });
    }

    it(`${page}: clips that start together in the open story each keep their job number`, async () => {
      await begun();
      let sends = 0;
      clipWriter = async () => Response.json({ prompt: 'she turns' });
      sender = async () => `job-${(sends += 1)}`;
      const all = story!.story.map(beat => ({ ...beat, clipStatus: undefined, clipUrl: undefined }));
      await act(async () =>
        story!.updateToolSettings({ autoQueue: true, beatOutput: 'clip', story: all })
      );
      await until(() => sends === TOLD.length, 'the clips');
      await wait(200);
      const numbers = story!.story.map(beat => beat.clipPromptId);
      assert.deepEqual([...numbers].sort(), ['job-1', 'job-2', 'job-3']);
      assert.equal(sends, TOLD.length, 'once each');
    });

    for (const what of ['still', 'clip'] as const) {
      const number = (beat: RoleplayStoryBeat) =>
        what === 'still' ? beat.promptId : beat.clipPromptId;
      const press = (at: number) => story![what](story!.story[at]!);
      /** What the Gallery knows of the first scene's job. */
      const inGallery = (done: boolean) =>
        saveComfyGallery(
          [
            {
              id: 'gallery-1',
              promptId: 'job-1',
              prompt: 'a pier',
              tool: 'roleplay',
              model: 'flux',
              status: done ? 'completed' : 'running',
              comfyUrl: 'http://comfy',
              createdAt: 1,
              images: done ? [{ filename: 'out-1.png', type: 'output', subfolder: '' }] : [],
            } as never,
          ],
          { syncRemote: false }
        );

      it(`${page}: three ${what}s whose jobs are taken in the same moment each keep their number`, async () => {
        await begun();
        clipWriter = async () => Response.json({ prompt: 'she turns' });
        let sends = 0;
        let taken = () => {};
        const all = new Promise<void>(done => (taken = done));
        sender = async () => {
          const mine = (sends += 1);
          await all;
          return `job-${mine}`;
        };
        const runs: Promise<void>[] = [];
        for (const at of TOLD.keys()) {
          await act(async () => void runs.push(press(at)));
          await until(() => sends === at + 1, 'the job');
        }
        await act(async () => {
          taken();
          await Promise.all(runs);
        });
        await wait(200);
        assert.deepEqual(story!.story.map(number), ['job-1', 'job-2', 'job-3']);
      });

      it(`${page}: a ${what} that is done as the next one's job is taken: both are kept`, async () => {
        await begun();
        clipWriter = async () => Response.json({ prompt: 'she turns' });
        sender = async () => 'job-1';
        await act(async () => press(0));
        await until(() => Boolean(number(story!.story[0]!)), 'the first job');
        await act(async () => inGallery(false));
        let taken: (() => void) | undefined;
        sender = () => new Promise(done => (taken = () => done('job-2')));
        let run!: Promise<void>;
        await act(async () => void (run = press(1)));
        await until(() => Boolean(taken), 'the second job');
        await act(async () => {
          taken!();
          await run;
          inGallery(true);
        });
        await wait(200);
        const [first, second] = story!.story as [RoleplayStoryBeat, RoleplayStoryBeat];
        assert.equal(what === 'still' ? first.stillStatus : first.clipStatus, 'completed');
        assert.match((what === 'still' ? first.imageUrl : first.clipUrl) ?? '', /out-1/);
        assert.equal(number(second), 'job-2');
      });
    }

    const second = (patch: Partial<RoleplayStoryBeat>) => (now: RoleplayStoryBeat[]) =>
      patchRoleplayStoryBeat(now, now[1]!, patch);
    /** What a person changes while a clip is on its way, and how it shows that it stayed. */
    const CHANGES: Record<string, [() => void | Promise<void>, () => unknown, unknown]> = {
      "a scene's line emptied": [
        () => story!.saveLine(story!.story[1]!, ''),
        () => story!.story[1]!.line,
        undefined,
      ],
      'an earlier still taken out': [
        () => story!.change(second({ stillTakes: [NEW_TAKE], stillTakeIndex: 0 })),
        () => story!.story[1]!.stillTakes?.map(take => take.imageUrl),
        [NEW_TAKE.imageUrl],
      ],
      "a scene's words written anew": [
        () => story!.saveText(story!.story[1]!, { title: 'The note', blurb: 'the short note' }),
        () => [story!.story[1]!.title, story!.story[1]!.blurb],
        ['The note', 'the short note'],
      ],
      'a scene moved': [
        () => story!.change(([one, two, three]) => [one!, three!, two!]),
        () => shown(),
        [TOLD[0], TOLD[2], TOLD[1]],
      ],
      'the last scene taken back': [
        () => story!.undoLastScene(),
        () => shown(),
        TOLD.slice(0, 2),
      ],
      'the bible typed': [
        () => story!.updateToolSettings({ bio: { ...story!.bio!, look: 'a red coat' } }),
        () => story!.bio?.look,
        'a red coat',
      ],
    };
    for (const [what, [change, now, wanted]] of Object.entries(CHANGES)) {
      for (const first of ['the change', "the clip's job"] as const) {
        it(`${page}: ${what} in the moment a clip's job is taken, ${first} first: both stay`, async () => {
          await begun();
          clipWriter = async () => Response.json({ prompt: 'she turns' });
          await act(async () => {
            story!.change(second({ line: 'Not yet.', stillTakes: [OLD_TAKE, NEW_TAKE], stillTakeIndex: 1 }));
          });
          let taken: (() => void) | undefined;
          sender = () => new Promise(done => (taken = () => done('job-1')));
          let run!: Promise<void>;
          await act(async () => void (run = story!.clip(story!.story[0]!)));
          await until(() => Boolean(taken), 'the job');
          await act(async () => {
            const changes = async () => void (await change());
            const lands = async () => {
              taken!();
              await run;
            };
            for (const step of first === 'the change' ? [changes, lands] : [lands, changes])
              await step();
          });
          await wait(200);
          assert.deepEqual(now(), wanted);
          assert.equal(story!.story[0]!.clipPromptId, 'job-1');
          await autosave();
          await reload();
          await openLink(element);
          assert.deepEqual(now(), wanted, 'after a reload');
          assert.equal(story!.story[0]!.clipPromptId, 'job-1', 'after a reload');
        });
      }
    }

    it(`${page}: a scene's still and clip whose jobs are taken in the same moment: it keeps both`, async () => {
      await begun();
      clipWriter = async () => Response.json({ prompt: 'she turns' });
      const taken: (() => void)[] = [];
      sender = () =>
        new Promise(done => {
          const mine = taken.length ? 'still-1' : 'clip-1';
          taken.push(() => done(mine));
        });
      const runs: Promise<void>[] = [];
      await act(async () => void runs.push(story!.clip(story!.story[0]!)));
      await until(() => taken.length === 1, 'the clip');
      await act(async () => void runs.push(story!.still(story!.story[0]!)));
      await until(() => taken.length === 2, 'the still');
      await act(async () => {
        for (const done of taken) done();
        await Promise.all(runs);
      });
      await wait(200);
      assert.equal(story!.story[0]!.clipPromptId, 'clip-1');
      assert.equal(story!.story[0]!.promptId, 'still-1');
    });

    // Sending the still makes the first Cast the active one, and the page goes to her story (#920).
    for (const [what, start] of [
      ['a scene is written and its still sent', () => story!.playScene(door)],
      ['a scene is written again and its still sent', () => story!.rewrite(story!.story[1]!)],
    ] as const) {
      it(`${page}: ${what} while another Cast's story is open: that one stays saved`, async () => {
        await begun();
        await act(async () => story!.updateToolSettings({ autoQueue: true }));
        sender = async () => 'job-still';
        const finish = await starts({ title: '', start: wrote(written, start) });
        await openLink(element, 'lead-1');
        await readAgain();
        await finish();
        await readAgain();
        await openLink(element, 'lead-1');
        await autosave();
        await assertHers(hers, 'opened again');
        await assertCardAdded();
      });
    }

    it(`${page}: a scene is written after another Cast's story was opened and left`, async () => {
      await begun();
      const finish = await starts(JOBS['a scene is written']!);
      await openLink(element, 'lead-1');
      await readAgain();
      await leave();
      await finish();
      await autosave();
      assert.deepEqual(draft().story?.map(beat => beat.blurb), hers);
      assert.deepEqual(told(), [said('A door')]);
      await openLink(element, 'lead-1');
      await autosave();
      await assertHers(hers, 'opened again');
    });

    for (const again of [false, true]) {
      it(`${page}: a scene is written after its story was ${again ? 'left and opened again' : 'left'}: it lands`, async () => {
        await begun();
        const finish = await starts(JOBS['a scene is written']!);
        await (again ? openLink(element) : leave());
        await autosave();
        await finish();
        if (!again) await openLink(element);
        await readAgain();
        assert.deepEqual(shown(), [...TOLD, 'She opens it.']);
        assert.ok(story!.story.at(-1)?.prompt?.includes('a pier'), 'written');
        assert.deepEqual(told(), []);
      });
    }

    it(`${page}: a story without an id gets one after it was left: the scene lands`, async () => {
      openBrowser(await begin());
      await load();
      await openLink(element, 'lead-5');
      await act(async () =>
        story!.updateToolSettings({
          referenceImageFilename: 'plate.png',
          referenceImageUrl: '/view/plate.png',
          activeSessionId: undefined,
        })
      );
      const finish = await starts(JOBS['a scene is written']!);
      await leave();
      saveToolSettings('roleplay', { ...draft(), activeSessionId: 'cast-lead-5' });
      await finish();
      assert.ok(draft().story?.at(-1)?.prompt?.includes('a pier'), 'written');
      assert.deepEqual(told(), []);
    });

    it(`${page}: Start over, Story left, then Undo: the scenes are back`, async () => {
      await begun();
      await act(async () => story!.restartStory());
      await autosave();
      await leave();
      await act(async () => undo!());
      assert.deepEqual(draft().story?.map(beat => beat.blurb), TOLD);
      assert.deepEqual(told(), []);
      await openLink(element);
      await autosave();
      assert.deepEqual(shown(), TOLD);
    });
  }
});

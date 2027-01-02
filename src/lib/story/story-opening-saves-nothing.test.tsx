/**
 * Opening Story never replaces a saved story with an empty one. The real desk and phone Story hooks
 * with their autosaves, this browser's storage read back as after a reload, the startup load, and
 * the server's own save and read. All names are made up.
 */
import type { AdultGateReply } from '@/lib/adult/adult-appearance-gate';
import assert from 'node:assert/strict';
import { noteStoryListPartial } from '../storage/story-list-complete';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, afterEach, before, beforeEach, describe, it, mock, type TestContext } from 'node:test';
import { act, createElement, useEffect, useState, type ReactElement } from 'react';
import type { Root } from 'react-dom/client';
import { normalizeDaySlots } from '../day/planner';
import {
  applyCharacterRecord,
  applyCharacterRecordFresh,
  createBlankCharacter,
  getCharacter,
  loadCharacters,
  saveCharacters,
  subscribeCharacters,
  upsertCharacter,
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
import { loadComfyGallery, saveComfyGallery } from '../gallery/comfyui-gallery';
import {
  DEFAULT_DAY_TOOL_CACHE,
  DEFAULT_ROLEPLAY_TOOL_CACHE,
  type RoleplayToolCache,
} from '../play/settings';
import {
  forgetStillsWrittenHereForTest,
  storyBeatAwaitsRewrite,
  storyBeatTextLocked,
} from '../../hooks/roleplay/story-beat-edit';
import type { StoryFirstScene } from '../../hooks/roleplay/useStoryFirstScene';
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
import {
  pullNamespaceFromServer,
  resetServerStorageFingerprints,
  syncNamespaceToServer,
} from '../storage/sync';
import {
  patchRoleplayStoryBeat,
  pinRoleplayStillTakePatch,
  roleplayClipTakes,
  roleplayStillTakes,
  type RoleplayScene,
  type RoleplayStoryBeat,
} from './roleplay';
import {
  endStoryClearWait,
  mayClearStory,
  storyClearLine,
  storyClearWaits,
} from './may-clear-story';
import { keepUnsentSceneText, unsentSceneText } from './own-scene-text';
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
// There is no video element here to read a frame from.
mock.module('../video/last-frame', {
  namedExports: {
    extractVideoLastFrame: async () => new Blob(['frame'], { type: 'image/jpeg' }),
    extractVideoFirstFrame: async () => new Blob(['frame'], { type: 'image/jpeg' }),
  },
});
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
  error: string | null;
  /** Desk: a photo picked by hand. */
  pickPhoto?: ReturnType<Desk>['reference']['applyReference'];
  /** A scene written again, its still or its clip made again. */
  rewrite: (scene: RoleplayStoryBeat) => Promise<void>;
  still: (scene: RoleplayStoryBeat) => Promise<void>;
  clip: (scene: RoleplayStoryBeat) => Promise<void>;
  saveLine: (scene: RoleplayStoryBeat, line: string) => void;
  saveText: (scene: RoleplayStoryBeat, text: { title: string; blurb: string }) => void;
  /** The story as it is now, changed. */
  change: (next: (now: RoleplayStoryBeat[]) => RoleplayStoryBeat[]) => void;
  bio?: RoleplayToolCache['bio'];
  /** What a scene's menu makes from its still or its clip. */
  tools: ReturnType<Desk>['beatEdit'];
  closeUps: (beat: RoleplayStoryBeat) => unknown;
  /** "Continue" on its clip. */
  extendClip: (beat: RoleplayStoryBeat) => void;
  /** "Start the story over?". */
  startOver: ReturnType<StartOver>;
  /** "Retry N flagged". */
  retryFlagged: (() => void) | undefined;
  rollScenes: () => Promise<void>;
  /** "Start from today's short". */
  fromShort?: () => void;
  firstScene?: StoryFirstScene;
};
let useStartOver: StartOver;
let RetryFlagged: typeof import('../../components/roleplay/StoryRetryFlagged').default;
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
/** Answers of the row's own, by path. */
const answers = new Map<string, () => Response | Promise<Response>>();
/** Another browser hasn't sent this Cast's story yet; the next load brings it. */
let notSentYet = false;
let storageOff = false;
/** Each request to storage is refused with this status. */
let refusedWith = 0;
/** What happens to each read of the saved stories; it fails when this throws. */
let onRead: (() => Promise<void>) | null = null;
/** Each request takes this long once the list has this Cast's story: a load makes more then. */
let slowOnceListed = 0;
/** Every request takes this long, in real ms. */
let lateBy = 0;
/** Those still on their way. */
let lateOut = 0;
/** The server answers a read once this is done. */
let serverSlow: Promise<void> | null = null;
/** The scene writer's answer. */
let writer: () => Promise<Response> = async () => Response.json({ ok: true });
/** A still or clip is sent: its job number. Not set: it's sent for real, which fails here. */
let sender: ((...sent: unknown[]) => Promise<string>) | null = null;
/** Every notice shown, by its id: they go again after a while. */
const notices = new Map<string, string>();
subscribeSystemTrayMessages(() => {
  for (const { id, text } of getSystemTrayMessages() as SystemTrayMessage[]) notices.set(id, text);
});
/** What a still waits for before it is sent, and the clip writer's answer. */
let pictures: Promise<unknown> | null = null;
let clipWriter: () => Promise<Response> = async () => Response.json({ ok: true });
/** A finished still's answer. */
let checked: () => Promise<{
  verdict: 'pass' | 'requeue';
  reason: string;
  cause?: 'age';
  reply?: AdultGateReply;
}> = async () => ({
  verdict: 'pass',
  reason: '',
});
/** The button of a rendered part, by its test id. */
function buttonIn(node: unknown, testId: string): (() => void) | undefined {
  if (Array.isArray(node)) return node.map(entry => buttonIn(entry, testId)).find(Boolean);
  const props = (node as ReactElement<Record<string, unknown>> | null)?.props;
  if (!props) return undefined;
  return props['data-testid'] === testId
    ? (props.onClick as () => void)
    : buttonIn(props.children, testId);
}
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
  // As the page joins them.
  const flagged = RetryFlagged({
    sessionId: vm.toolSettings.activeSessionId,
    story: vm.story,
    onRetry: beat =>
      storyBeatAwaitsRewrite(beat)
        ? vm.beatEdit.rewriteBeat(beat)
        : vm.beatQueue.queueBeat(beat, { retry: true }),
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
      retryFlagged: buttonIn(flagged, 'story-retry-flagged-button'),
      updateToolSettings: vm.updateToolSettings,
      restartStory: vm.session.restartStory,
      undoLastScene: vm.session.undoLastScene,
      playScene: vm.sceneFlow.playScene,
      writeBio: vm.bioFlow.writeBio,
      error: vm.error,
      pickPhoto: vm.reference.applyReference,
      rewrite: vm.beatEdit.rewriteBeat,
      still: beat => vm.beatQueue.queueBeat(beat, { retry: true }),
      clip: beat => vm.beatQueue.queueBeatMotion(beat, { retry: true }),
      tools: vm.beatEdit,
      closeUps: vm.beatQueue.addStoryCloseUps,
      extendClip: vm.extendBeat,
      saveLine: vm.beatEdit.saveBeatLine,
      saveText: vm.beatEdit.saveBeatText,
      change: next => vm.updateToolSettings({ story: next(vm.storyRef.current) }),
      bio: vm.toolSettings.bio,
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
  const flagged = RetryFlagged({
    sessionId: toolSettings.activeSessionId,
    story: reel,
    onRetry: beat =>
      storyBeatAwaitsRewrite(beat)
        ? vm.beatEdit.rewriteBeat(beat)
        : vm.queueBeat(beat, { retry: true }),
  });
  useEffect(() => {
    story = {
      story: reel,
      retryFlagged: buttonIn(flagged, 'story-retry-flagged-button'),
      updateToolSettings: vm.updateToolSettings,
      playScene: vm.playScene,
      writeBio: vm.writeBio,
      error: vm.error,
      rewrite: vm.beatEdit.rewriteBeat,
      still: beat => vm.queueBeat(beat, { retry: true }),
      clip: async beat => void vm.retryClip(beat),
      tools: vm.beatEdit,
      closeUps: vm.addStoryCloseUps,
      extendClip: vm.extendBeat,
      saveLine: vm.beatEdit.saveBeatLine,
      saveText: vm.beatEdit.saveBeatText,
      change: next => vm.updateToolSettings({ story: next(storyRef.current) }),
      bio: toolSettings.bio,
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
function OtherCastPage() {
  const vm = useCastHome('lead-3');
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
  // A page opened anew remembers no job the last one was running (#922).
  forgetStillsWrittenHereForTest();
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
const wordsIn = (beats: RoleplayStoryBeat[]) => beats.map(beat => beat.blurb);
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
  const { usePromptResultActions: useActions } = await import('../../hooks/usePromptResultActions');
  mock.module('../../hooks/usePromptResultActions', {
    namedExports: {
      usePromptResultActions: (config: Parameters<typeof useActions>[0]) => {
        const real = useActions(config);
        return { ...real, sendComfyUi: ((...sent) => sender?.(...sent) ?? real.sendComfyUi(...sent)) as typeof real.sendComfyUi };
      },
    },
  });
  const thumbs = await import('../wardrobe/garment-thumbs');
  mock.module('../wardrobe/garment-thumbs', {
    namedExports: {
      ...thumbs,
      loadWardrobeGarmentThumbManifest: async () => {
        await pictures;
        return thumbs.loadWardrobeGarmentThumbManifest();
      },
    },
  });
  const client = await import('../adult/adult-appearance-gate-client');
  mock.module('../adult/adult-appearance-gate-client', {
    namedExports: { ...client, checkStillAdultAppearance: () => checked() },
  });
  route = await import('../../app/api/storage/route');
  globalThis.fetch = (async (input: string | URL, init?: RequestInit) => {
    const url = new URL(String(input), 'http://localhost');
    const method = init?.method?.toUpperCase() ?? 'GET';
    if (serverAway) throw new TypeError('Failed to fetch');
    if (lateBy) {
      lateOut += 1;
      await new Promise(done => setTimeout(done, lateBy));
      lateOut -= 1;
    }
    if (slowOnceListed && listed()) await new Promise(done => setTimeout(done, slowOnceListed));
    if (serverSlow && url.pathname === '/api/storage' && method === 'PUT') await serverSlow;
    if (url.pathname === '/api/health') {
      return Response.json({ storage: { enabled: !storageOff }, comfyui: { ok: true } });
    }
    if (refusedWith && url.pathname === '/api/storage') {
      return Response.json({ error: 'Refused.' }, { status: refusedWith });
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
    if (url.pathname === '/api/video-prompt') return clipWriter();
    const answer = answers.get(url.pathname);
    if (answer) return answer();
    if (/^\/(made-|api\/comfyui\/view)/.test(url.pathname)) return new Response(new Blob(['x']));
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
  RetryFlagged = (await import('../../components/roleplay/StoryRetryFlagged')).default;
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
  answers.clear();
  notSentYet = false;
  storageOff = false;
  refusedWith = 0;
  onRead = null;
  slowOnceListed = 0;
  lateBy = 0;
  writer = async () => Response.json({ ok: true });
  sender = null;
  pictures = null;
  clipWriter = async () => Response.json({ ok: true });
  checked = async () => ({ verdict: 'pass', reason: '' });
  saveComfyGallery([]);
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
        // Once its story is here, a Cast without a bible takes the one in it.
        notSentYet = true;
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
      notSentYet = true;
      await openLink(page);
      assert.deepEqual(shown(), []);
      await save();
      assert.equal(listed(), null, 'opening it saves nothing');
      notSentYet = false;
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

      // The page reads nothing from elsewhere for 2 s after it opened; its own save comes before that.
      it('no scene, then Undo half a second after Story opened: nothing is listed', async () => {
        await clearedThenStory(false);
        await leave();
        saveFast = 1;
        await openLink(element, ID);
        await pause(500);
        await act(async () => undo!());
        for (let look = 1; look <= 6; look += 1) {
          await pause(500);
          assertAll(OLD, [], `${look / 2} s after Undo`);
        }
      });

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

    const draft = () => loadToolSettings('roleplay', DEFAULT_ROLEPLAY_TOOL_CACHE);
    /** A new bible asked for in the open story, and its answer. */
    async function askBible() {
      notices.clear();
      let answer = (_: Response) => {};
      writer = () => new Promise(done => (answer = done));
      await act(async () => void story!.writeBio());
      writer = async () => Response.json({ error: 'No writer.' }, { status: 500 });
      return async () => {
        await act(async () => answer(Response.json({ bio: NEW })));
        await autosave();
        return [...notices.values()].filter(text => text.includes('new'));
      };
    }
    /** Story stays open, and its session goes to another Cast's. */
    const switchTo = (id: string) =>
      act(async () => {
        activate(id);
        story!.updateToolSettings({ ...getRoleplayLibrarySession(`cast-${id}`)!.snapshot });
      });

    for (const [what, meanwhile, kept, said] of [
      ['', () => {}, 'sings', `The new bible for ${NAMES[0]} is saved on the Cast. The scenes in Story were kept.`],
      [
        ', whose bible was edited meanwhile',
        () => {
          const own = { ...getCharacter(CAST)!.bio!, personality: 'counts stars' };
          syncRoleplayLibraryBioFromCharacter(saveCharacterBio(CAST, own)!);
        },
        'counts stars',
        `The bible for ${NAMES[0]} has changed since, so the new one was not used.`,
      ],
      [
        ', who was removed meanwhile',
        () => forgetCastWithStorySession(CAST),
        undefined,
        `${NAMES[0]} is no longer in your Cast, so the new bible was not used.`,
      ],
    ] as const)
      it(`${page}: a new bible arrives with another Cast picked in the open Story${what}`, async () => {
        openBrowser(await begin());
        await load();
        await open();
        await ready();
        await autosave();
        const others = structuredClone(getCharacter('lead-2')!.bio);
        const arrives = await askBible();
        await switchTo('lead-2');
        await autosave();
        assert.equal(draft().activeSessionId, 'cast-lead-2');
        await act(async () => meanwhile());
        const [reel, open2] = [shown(), structuredClone(draft().bio)];
        assert.deepEqual(await arrives(), [said]);
        assert.equal(getCharacter(CAST)?.bio?.personality, kept, "the Cast's");
        if (kept) {
          assert.equal(listed()?.snapshot.bio?.personality, kept, 'its saved story');
          assert.deepEqual(wordsOf(listed()), TOLD, 'its scenes');
        }
        assert.deepEqual(getCharacter('lead-2')!.bio, others, "the other Cast's");
        assert.deepEqual([shown(), draft().bio], [reel, open2], 'the open story');
      });

    it(`${page}: a new bible arrives, the bible was edited in Story meanwhile: the edit stays`, async () => {
      const full = await begin();
      openBrowser(full);
      await load();
      await open();
      await ready();
      await autosave();
      const arrives = await askBible();
      const edited = { ...draft().bio!, personality: 'counts stars' };
      await act(async () => story!.updateToolSettings({ bio: edited }));
      await autosave();
      await arrives();
      assert.equal(draft().bio?.personality, 'counts stars', 'in Story');
      assert.equal(getCharacter(CAST)?.bio?.personality, 'counts stars', "the Cast's");
      assert.deepEqual(shown(), TOLD, 'the scenes');
      assert.equal(story!.error, 'The bible has changed since, so the new one was not used.');
    });

    it(`${page}: a story without an id gets one while its new bible is written: it is used`, async () => {
      openBrowser(await begin());
      await load();
      await open();
      await ready();
      await act(async () => story!.updateToolSettings({ activeSessionId: undefined }));
      const arrives = await askBible();
      await act(async () => story!.updateToolSettings({ activeSessionId: 'rp-own' }));
      await settled();
      await arrives();
      assert.equal(draft().bio?.personality, 'sings');
      assert.equal(shown().length, 1, 'its opening scene');
    });

    it(`${page}: a new bible for a story without an id, a Cast picked meanwhile: said, and no Cast gets it`, async () => {
      openBrowser(await begin());
      await load();
      await open();
      await ready();
      await autosave();
      await act(async () => story!.updateToolSettings({ activeSessionId: undefined }));
      const bibles = () => [CAST, 'lead-2'].map(id => getCharacter(id)!.bio?.personality);
      const before = bibles();
      const arrives = await askBible();
      await switchTo('lead-2');
      await settled();
      assert.deepEqual(await arrives(), [
        'Another story was opened while a new bible was written, so the new bible was not used.',
      ]);
      assert.deepEqual(bibles(), before);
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

describe('a job ends after Story was left', () => {
  afterEach(() => (saveFast = FAST));
  const HERS = [scene('the mill', 101), scene('the mill at night', 102)];
  const OTHER = 'cast-lead-1';
  const draft = () => loadToolSettings('roleplay', DEFAULT_ROLEPLAY_TOOL_CACHE);
  const herBible = {
    name: NAMES[1]!,
    look: 'a small person with a red scarf',
    personality: 'whistles',
    catchphrase: 'Not today.',
  };
  const said = (title: string) => `Another story was opened, so “${title}” was not updated.`;
  const told = () => [...notices.values()].filter(text => text.startsWith('Another story was'));
  /** What the writer answers, once `end` is called. */
  function held(answer: () => Response) {
    let end = () => {};
    const waited = new Promise<void>(done => (end = done));
    return { end: () => end(), answer: () => waited.then(answer) };
  }
  /** `lost`: its result has no scene to go to. */
  type Job = { title: string; lost?: true; start: () => { done: Promise<void>; end: () => void } };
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
      lost: true,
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
        assert.deepEqual(told(), job.lost ? [said(job.title)] : []);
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

    // Sending puts nothing on the Cast that the job began with (#920).
    for (const [what, start] of [
      ['a scene is written', () => story!.playScene(door)],
      ['a scene is written again', () => story!.rewrite(story!.story[1]!)],
      ['a clip is written', () => story!.clip(story!.story[1]!)],
    ] as const) {
      const NEW = { ...lead(0).bio!, look: 'in a red coat', personality: 'sings' };
      type Sent = Record<string, unknown> & { queueParamsBase?: Record<string, unknown> };
      /** Begins it, with a photo; `finish` brings the words. What was sent then. */
      async function begins(content: 'pg13' | 'suggestive' = 'pg13') {
        await begun();
        const face = { imageFilename: 'face.png', imageUrl: '/view/face.png' };
        // Without what is rolled for each run: the words sent follow it.
        const { bio, descriptor } = lead(0);
        const her = { id: CAST, name: NAMES[0]!, characterName: NAMES[0]!, version: 1 as const };
        const began = { setting: 'a pier', tone: 'cinematic', content, playAs: 'photo' } as const;
        saveCharacters([
          { ...her, ...began, bio, descriptor, ipAdapter: face, loraLibraryIds: ['lora-1'], updatedAt: 1 },
          ...loadCharacters().filter(entry => entry.id !== CAST),
        ]);
        await act(async () =>
          story!.updateToolSettings({
            ...began,
            autoQueue: true,
            isolateSubject: false,
            referenceIsolated: true,
            referenceImageUrl: '/plate.png',
            referenceImageFilename: 'plate.png',
          })
        );
        await autosave();
        const sends: [string, Sent][] = [];
        sender = async (prompt, _hook, _more, options) => {
          sends.push([String(prompt), options as Sent]);
          return `job-${sends.length}`;
        };
        const job = held(written);
        writer = clipWriter = job.answer;
        const finish = await starts({ title: '', start: () => ({ done: start(), end: job.end }) });
        return async () => {
          await finish();
          assert.equal(sends.length, 1, 'sent once');
          return sends[0]!;
        };
      }
      const cast = () => {
        const { name, characterName, bio, setting, tone, content, playAs } = getCharacter(CAST)!;
        return { name, characterName, bio, setting, tone, content, playAs };
      };
      /** On the Cast, and in Story once it is opened again. */
      async function assertStays(wanted: Partial<CharacterRecord>) {
        const now = { ...cast(), ...wanted };
        assert.deepEqual(cast(), now, 'right after');
        await autosave();
        assert.deepEqual(cast(), now, 'once Story has saved');
        await leave();
        await openLink(element);
        await autosave();
        assert.deepEqual(cast(), now, 'opened again');
        const open = draft();
        for (const key of ['bio', 'setting', 'tone', 'content'] as const) {
          assert.deepEqual(open[key], now[key], `${key} in Story`);
        }
      }

      it(`${page}: ${what}, the Cast is changed on its page meanwhile: that stays`, async () => {
        const finish = await begins();
        const changed = {
          name: 'Lead Zero',
          characterName: 'Lead Zero',
          bio: { ...NEW, name: 'Lead Zero' },
          setting: 'a mill',
          tone: 'noir',
          content: 'clean',
        } as const;
        await act(async () => void upsertCharacter({ ...getCharacter(CAST)!, ...changed }));
        await finish();
        await assertStays(changed);
      });

      it(`${page}: ${what}, a bible typed in Story meanwhile and saved: it stays`, async () => {
        const finish = await begins();
        await act(async () => story!.updateToolSettings({ bio: NEW }));
        await autosave();
        assert.deepEqual(cast().bio, NEW, 'saved');
        await finish();
        await assertStays({ bio: NEW });
      });

      it(`${page}: ${what}, a setting typed in Story just before it is sent: it stays`, async () => {
        const finish = await begins();
        saveFast = 1;
        await act(async () => story!.updateToolSettings({ setting: 'a mill', tone: 'noir' }));
        await finish();
        await until(() => cast().setting === 'a mill', "Story's save");
        saveFast = FAST;
        await assertStays({ setting: 'a mill', tone: 'noir' });
      });

      for (const [began, now] of [
        ['pg13', 'suggestive'],
        ['suggestive', 'pg13'],
      ] as const)
        it(`${page}: ${what} as ${began}, now it is ${now}: sent as it began`, async () => {
          /** What was sent, and the face and LoRAs it goes with. */
          async function sentWith(change?: () => void) {
            const finish = await begins(began);
            if (change) await act(async () => change());
            const [prompt, { lookId: _look, ...options }] = await finish();
            const { ipAdapterImageFilename, sessionActiveLoraIds, sessionActiveLoraIdsByModel } =
              loadSettingsCache().shared;
            const { ipAdapter, reference, loraLibraryIds } = getCharacter(CAST)!;
            const shared = { ipAdapterImageFilename, sessionActiveLoraIds, sessionActiveLoraIdsByModel };
            await leave();
            return { prompt, options, shared, cast: { ipAdapter, reference, loraLibraryIds } };
          }
          const usual = await sentWith();
          assert.equal(usual.options.characterId, CAST);
          assert.equal(usual.cast.ipAdapter?.imageFilename, 'face.png');
          assert.deepEqual(usual.options.sessionActiveLoraIds, ['lora-1']);
          if (what !== 'a clip is written') {
            assert.equal(Boolean(usual.options.adultGate), began === 'suggestive');
          }
          const onCast = await sentWith(
            () => void upsertCharacter({ ...getCharacter(CAST)!, content: now })
          );
          assert.deepEqual(onCast, usual, 'changed on the Cast page');
          const inStory = await sentWith(() => story!.updateToolSettings({ content: now }));
          assert.deepEqual(inStory, usual, 'changed in Story');
        });
    }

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
      assert.deepEqual(told(), []);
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

    const inGallery = (promptId: string, filename: string) => ({
      id: promptId,
      promptId,
      tool: 'roleplay',
      model: 'flux',
      prompt: 'a pier',
      status: 'completed' as const,
      comfyUrl: 'http://comfy',
      createdAt: 1,
      queuedAt: 1,
      images: [{ filename, type: 'output', subfolder: '' }],
    });
    // The story was left and opened again, and changed there, while a job of the first page ran.
    {
      const of = (words: string) => (story_: RoleplayStoryBeat[] | undefined) =>
        story_?.find(beat => beat.blurb === words);
      const second = of(TOLD[1]!);
      const stills = (beat: RoleplayStoryBeat | undefined) =>
        roleplayStillTakes(beat!).map(take => take.promptId ?? take.imageUrl);
      const edit = (words: string, patch: Partial<RoleplayStoryBeat>) =>
        act(async () =>
          story!.updateToolSettings({
            story: story!.story.map(beat => (beat.blurb === words ? { ...beat, ...patch } : beat)),
          })
        );
      /** On the page, in the draft, in the list, on the server, and all that after a reload. */
      async function everywhere(check: (story_: RoleplayStoryBeat[], where: string) => void) {
        await autosave();
        for (const when of ['', ', after a reload']) {
          await push();
          check(story!.story, `on the page${when}`);
          check(draft().story!, `the draft${when}`);
          check(listed()!.snapshot.story!, `the list${when}`);
          check((await onServer())!.snapshot.story!, `the server${when}`);
          if (when) break;
          await reload();
          await openLink(element);
          await autosave();
        }
      }
      type Meanwhile = {
        job: string;
        change: () => Promise<unknown>;
        check: (story_: RoleplayStoryBeat[], where: string) => void;
        said?: string[];
      };
      const told919 = () =>
        [...notices.values()].filter(text => /was not (updated)|were not used/.test(text));
      const MEANWHILE: Record<string, Meanwhile> = {
        "another scene's text is changed": {
          job: 'a still is sent',
          change: () => edit(TOLD[2]!, { blurb: 'the last bus' }),
          check: (now, where) => {
            assert.deepEqual(wordsIn(now), [TOLD[0], TOLD[1], 'the last bus'], where);
            assert.deepEqual(stills(second(now)), ['/view/still.png', 'job-still'], where);
          },
        },
        'a scene is taken out and one is added': {
          job: 'a still is sent',
          change: () =>
            act(async () =>
              story!.updateToolSettings({
                story: [
                  ...story!.story.filter(beat => beat.blurb !== TOLD[0]),
                  { ...scene('a new pier', 50), prompt: 'a pier' },
                ],
              })
            ),
          check: (now, where) => {
            assert.deepEqual(wordsIn(now), [TOLD[1], TOLD[2], 'a new pier'], where);
            assert.deepEqual(stills(second(now)), ['/view/still.png', 'job-still'], where);
          },
        },
        'its own scene is taken out': {
          job: 'a still is sent',
          change: () =>
            act(async () =>
              story!.updateToolSettings({
                story: story!.story.filter(beat => beat.blurb !== TOLD[1]),
              })
            ),
          check: (now, where) => assert.deepEqual(wordsIn(now), [TOLD[0], TOLD[2]], where),
          said: [`“${TOLD[1]}” is no longer in the story, so it was not updated.`],
        },
        'its line is emptied and its narration typed': {
          job: 'a still is sent',
          change: () => edit(TOLD[1]!, { line: '', narration: 'so it began' }),
          check: (now, where) => {
            assert.equal(second(now)?.line || '', '', where);
            assert.equal(second(now)?.narration, 'so it began', where);
            assert.deepEqual(stills(second(now)), ['/view/still.png', 'job-still'], where);
          },
        },
        'its earlier still is taken away': {
          job: 'a still is sent',
          change: () =>
            edit(TOLD[1]!, {
              stillTakes: [{ stillStatus: 'writing' }],
              stillTakeIndex: 0,
              imageUrl: undefined,
              promptId: undefined,
              stillStatus: 'writing',
            }),
          check: (now, where) => assert.deepEqual(stills(second(now)), ['job-still'], where),
        },
        'its earlier still is picked': {
          job: 'a still is sent',
          change: () => edit(TOLD[1]!, pinRoleplayStillTakePatch(second(story!.story)!, 0)),
          check: (now, where) => {
            assert.deepEqual(stills(second(now)), ['/view/still.png', 'job-still'], where);
            assert.equal(second(now)?.imageUrl, '/view/still.png', where);
            assert.equal(second(now)?.stillTakePinned, true, where);
          },
        },
        'nothing is changed': {
          job: 'a scene is written',
          change: async () => undefined,
          check: (now, where) => {
            const added = now.at(-1)!;
            assert.ok(added.prompt?.includes('a pier'), where);
            assert.equal(added.textEdited || false, false, where);
            assert.equal(added.stillWriteInterrupted || false, false, where);
            assert.notEqual(added.stillStatus, 'error', where);
          },
        },
        'its text is changed': {
          job: 'a scene is written',
          change: () => edit('She opens it.', { blurb: 'She leaves.', textEdited: true }),
          check: (now, where) => {
            const added = now.at(-1)!;
            assert.equal(added.blurb, 'She leaves.', where);
            assert.equal(added.prompt || '', '', where);
            assert.equal(added.textEdited, true, where);
          },
          said: ['“A door” was changed meanwhile, so the words written for it were not used.'],
        },
        "it couldn't be written, its text changed": {
          job: "a scene can't be written",
          change: () => edit('She opens it.', { blurb: 'She leaves.', textEdited: true }),
          check: (now, where) => assert.equal(now.at(-1)?.blurb, 'She leaves.', where),
        },
      };
      for (const [what, { job, change, check, said: say = [] }] of Object.entries(MEANWHILE))
        for (const soon of [false, true])
          it(`${page}: ${job}, its story left and opened again, ${what}${soon ? ', at that moment' : ''}`, async () => {
            await begun();
            const finish = await starts(JOBS[job]!);
            await autosave();
            await openLink(element);
            await autosave();
            await change();
            if (!soon) await autosave();
            await finish();
            await everywhere(check);
            assert.deepEqual(told919(), say);
          });

      for (const clipFirst of [false, true])
        it(`${page}: a still and a clip of one scene, its story left and opened again, the ${clipFirst ? 'clip' : 'still'} first`, async () => {
          await begun();
          const jobs = [JOBS['a still is sent']!, JOBS['a clip is sent']!];
          const still = await starts(jobs[0]!);
          const clip = await starts(jobs[1]!);
          await autosave();
          await openLink(element);
          await autosave();
          await edit(TOLD[2]!, { blurb: 'the last bus' });
          for (const finish of clipFirst ? [clip, still] : [still, clip]) await finish();
          await everywhere((now, where) => {
            assert.deepEqual(wordsIn(now), [TOLD[0], TOLD[1], 'the last bus'], where);
            assert.ok(stills(second(now)).includes('job-still'), where);
            const clips = roleplayClipTakes(second(now)!).map(take => take.clipPromptId);
            assert.ok(clips.includes('job-clip'), where);
          });
        });

      it(`${page}: Start over, its story left and opened again, a scene added, then Undo`, async () => {
        await begun();
        await act(async () => story!.restartStory());
        await autosave();
        await openLink(element);
        await autosave();
        const added = { ...scene('a new pier', 50), prompt: 'a pier' };
        await act(async () => story!.updateToolSettings({ story: [added] }));
        await act(async () => undo!());
        await everywhere((now, where) =>
          assert.deepEqual(wordsIn(now), [...TOLD, 'a new pier'], where)
        );
      });

      const body = Array.from({ length: 18 }, (_, at) => ({ x: 0.4 + (at % 3) / 10, y: 0.1 + at / 25 }));
      /** The first answer of `path` is `value`, once `end` is called; no later one comes. */
      const answered = (path: string, value: unknown) => {
        const job = held(() => Response.json(value));
        answers.set(path, () => {
          answers.set(path, () => new Promise(() => {}));
          return job.answer();
        });
        return job.end;
      };
      const kept = () =>
        answers.set('/api/gallery/media/persist', () =>
          Response.json({ url: '/t', path: 't', originalUrl: '/kept', originalPath: 'o' })
        );
      const own = () => story!.story[1]!;
      type Tool = {
        start: () => Promise<() => void>;
        check: (beat: RoleplayStoryBeat) => unknown;
      };
      const begins = (path: string, value: unknown, run: () => Promise<unknown>) => async () => {
        kept();
        const end = answered(path, value);
        await act(async () => void run());
        return end;
      };
      const keptStill = (kind: string) => (beat: RoleplayStoryBeat) =>
        roleplayStillTakes(beat).some(take => take.promptId?.startsWith(`${kind}-`)) &&
        beat.promptId?.startsWith(`${kind}-`);
      const FINISHING: Record<string, Tool> = {
        Upscale: {
          start: async () => {
            const job = { id: 'up-1', tool: 'upscale', done: 0, total: 1, note: '', startedAt: 1 };
            answers.set('/api/still/upscale', () =>
              Response.json({ job: { ...job, status: 'running' } })
            );
            return begins(
              '/api/clip/jobs',
              { job: { ...job, status: 'completed', url: '/made-big.png' } },
              () => story!.tools.media.upscale(own())
            )();
          },
          check: keptStill('upscale'),
        },
        Relight: {
          start: begins('/api/still/relight', { url: '/made-lit.png' }, () =>
            story!.tools.media.relight(own(), 'dusk')
          ),
          check: keptStill('relight'),
        },
        Sketch: {
          start: begins(
            '/api/gallery/media/persist',
            { url: '/t', path: 't', originalUrl: '/kept', originalPath: 'o' },
            () => story!.tools.media.applySketch(own(), '/made-sketch.png')
          ),
          check: keptStill('sketch'),
        },
        'Add voice': {
          start: begins('/api/clip-voice', { url: '/made-voice.mp4' }, () =>
            story!.tools.voiceBeatClip(own())
          ),
          check: beat => beat.clipPromptId?.startsWith('voice-'),
        },
        'Add close-ups': {
          start: async () => {
            answers.set('/api/comfyui/upload', () => Response.json({ name: 'in.png', filename: 'in.png' }));
            const job = held(() => Response.json({}));
            let sends = 0;
            sender = async () => {
              await job.answer();
              const id = `job-near-${(sends += 1)}`;
              saveComfyGallery([inGallery(id, `${id}.png`), ...loadComfyGallery()]);
              return id;
            };
            await act(async () => void story!.closeUps(own()));
            return job.end;
          },
          check: beat => beat.angles?.length === 2,
        },
        'the pose check': {
          start: async () => {
            const end = answered('/api/pose-detect', {
              available: true,
              pose: { canvas: { width: 600, height: 900 }, people: [body] },
            });
            await edit(TOLD[1]!, {
              promptId: 'still-1',
              poseGuideExpect: {
                promptId: 'still-1',
                poseKey: 'stand:1',
                style: 'stand',
                aspect: 2 / 3,
                keypoints: [body],
              } as never,
            });
            return end;
          },
          check: beat => beat.poseMatch?.imageUrl === beat.imageUrl,
        },
        'the cut to the picked shot': {
          start: async () => {
            const end = answered('/api/shot-reframe', {
              available: true,
              image: { filename: 'cut.png' },
              shot: 'waist',
            });
            saveComfyGallery([
              { ...inGallery('still-1', 'still.png'), prompt: 'a pier. Camera: waist-up shot, legs out of frame.' },
              ...loadComfyGallery(),
            ]);
            await edit(TOLD[1]!, { promptId: 'still-1' });
            return end;
          },
          check: beat => beat.imageUrl?.includes('cut.png') && Boolean(beat.shotCut),
        },
      };
      for (const [what, { start, check }] of Object.entries(FINISHING))
        it(`${page}: ${what}, its story left and opened again, another scene's text is changed`, async () => {
          await begun();
          const end = await start();
          await settled();
          assert.ok(!check(own()), 'not yet');
          await autosave();
          await openLink(element);
          await autosave();
          await edit(TOLD[2]!, { blurb: 'the last bus' });
          await autosave();
          assert.ok(!check(own()), 'still not');
          await act(async () => end());
          await until(() => Boolean(check(second(draft().story)!)), `the end of ${what}`);
          await everywhere((now, where) => {
            assert.deepEqual(wordsIn(now), [TOLD[0], TOLD[1], 'the last bus'], where);
            assert.ok(check(second(now)!), where);
          });
          assert.deepEqual(told919(), []);
        });

      it(`${page}: a still is sent, its story left: it goes by the Gallery of that moment`, async () => {
        await begun();
        const finish = await starts(JOBS['a still is sent']!);
        await autosave();
        await leave();
        saveComfyGallery([
          inGallery('job-still', 'new.png'),
          ...loadComfyGallery(),
        ]);
        await finish();
        const now = second(draft().story)!;
        assert.ok(now.imageUrl?.includes('new.png'));
        assert.equal(now.stillStatus, 'completed');
      });

      for (const [state, status] of [
        ['pending', 'running'],
        ['withheld', 'error'],
      ] as const)
        it(`${page}: a story that isn't open notes a clip by its job (${status})`, async () => {
          await begun();
          const clips = ['one', 'two'].map(name => ({
            clipPromptId: `clip-${name}`,
            clipUrl: `/view/${name}.mp4`,
            clipStatus: 'completed' as const,
          }));
          await edit(TOLD[1]!, { ...clips[0]!, clipTakes: clips, clipTakeIndex: 0 });
          const finish = await starts(JOBS['a still is sent']!);
          await autosave();
          await leave();
          saveComfyGallery(
            clips.map(clip => ({
              ...inGallery(clip.clipPromptId, `${clip.clipPromptId}.mp4`),
              adultCheck: { state, at: 1 },
            }))
          );
          await finish();
          const now = second(draft().story)!;
          assert.equal(now.clipPromptId, 'clip-one');
          for (const clip of [now, ...now.clipTakes!]) {
            assert.equal(clip.clipUrl, undefined);
            assert.equal(clip.clipStatus, status);
          }
          assert.deepEqual(
            now.clipTakes!.map(take => take.clipPromptId),
            ['clip-one', 'clip-two']
          );
          if (state === 'withheld') return;
          await openLink(element);
          await settled();
          assert.equal(second(story!.story)!.clipPromptId, 'clip-one', 'its card finds it');
          assert.ok(second(story!.story)!.clipUrl?.includes('clip-one.mp4'), 'its card fills in');
        });

      it(`${page}: a still is sent in a story without an id, another one without an id opened`, async () => {
        await begun();
        await act(async () => story!.updateToolSettings({ activeSessionId: undefined }));
        const finish = await starts(JOBS['a still is sent']!);
        await leave();
        const other = [scene('another way', 60)];
        saveToolSettings('roleplay', { ...draft(), activeSessionId: undefined, story: other });
        await finish();
        assert.deepEqual(wordsIn(draft().story!), ['another way']);
      });

      it(`${page}: a still is sent, its story left, a branch of it without an id opened`, async () => {
        await begun();
        const finish = await starts(JOBS['a still is sent']!);
        await autosave();
        await leave();
        const branch = [...draft().story!.slice(0, 2), scene('another way', 60)];
        saveToolSettings('roleplay', { ...draft(), activeSessionId: undefined, story: branch });
        await finish();
        assert.deepEqual(wordsIn(draft().story!), [TOLD[0], TOLD[1], 'another way']);
        assert.equal(stills(second(draft().story)).includes('job-still'), false, 'the branch');
        assert.ok(stills(second(listed()!.snapshot.story)).includes('job-still'), 'its own story');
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
      // Leaving saves the story, and that gives it its id.
      const own = () => loadRoleplayLibrary().filter(entry => !entry.id.startsWith('cast-'));
      assert.equal(own().length, 1, 'one story is listed');
      assert.equal(draft().activeSessionId, own()[0]!.id, 'the open one is that one');
      assert.deepEqual(told(), [], 'on leaving');
      await finish();
      assert.ok(draft().story?.at(-1)?.prompt?.includes('a pier'), 'written');
      assert.deepEqual(told(), []);
      await visit(createElement(element));
      await autosave();
      assert.equal(own().length, 1, 'still one story');
    });

    for (const [whose, personality, gets] of [
      ['the same bible', 'sings', true],
      ['another bible', 'hums', false],
    ] as const)
      it(`${page}: a story without a scene or an id is left, the stored one has ${whose}`, async () => {
        openBrowser(await begin());
        await load();
        await openLink(element, 'lead-5');
        await autosave();
        const bio = (words: string) => ({ ...lead(5).bio!, personality: words });
        saveFast = 1;
        await act(async () =>
          story!.updateToolSettings({ activeSessionId: undefined, bio: bio('sings') })
        );
        // Another tab's, stored just before this page is left.
        saveToolSettings('roleplay', { ...draft(), bio: bio(personality) }, { notify: false });
        await leave();
        await autosave();
        const own = loadRoleplayLibrary().filter(entry => !entry.id.startsWith('cast-'));
        assert.equal(own.length, 1, 'the one left is listed');
        assert.equal(draft().activeSessionId, gets ? own[0]!.id : undefined);
        assert.equal(draft().bio?.personality, personality);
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

    // A still or clip whose Cast is no longer the active one when it would be sent.
    {
      const ADA_OWN = 'the letter';
      let sends = 0;
      const now = () => [...notices.values()].filter(text => /^Another (Cast|story) is open now/.test(text));
      const active = () => loadSettingsCache().shared.activeCharacterId;
      const notSent = (title: string, what: 'still' | 'clip') =>
        `Another Cast is open now, so the ${what} for “${title}” was not sent. The scene is kept: open its story and press Play another ${what}.`;
      const notStarted = (...titles: string[]) =>
        titles.length === 1
          ? `Another Cast is open now, so the clip for “${titles[0]}” was not started. Open its story to make it.`
          : `Another Cast is open now, so ${titles.length} clips were not started. Open their story to make them.`;
      const second = () => story!.story[1]!;
      const wait_ = () => {
        let end = () => {};
        const over = new Promise<void>(done => (end = done));
        return { over, end: () => end() };
      };
      type Late = {
        title: string;
        what: 'still' | 'clip';
        scene: string;
        start: Job['start'];
      };
      const LATE: Record<string, Late> = {
        'a new scene': {
          title: 'A door',
          what: 'still',
          scene: 'She opens it.',
          start: wrote(written, () => story!.playScene(door)),
        },
        'a scene written again': {
          title: ADA_OWN,
          what: 'still',
          scene: ADA_OWN,
          start: wrote(
            () => Response.json({ prompt: 'a pier in the rain' }),
            () => story!.rewrite(second())
          ),
        },
        'a still made again': {
          title: ADA_OWN,
          what: 'still',
          scene: ADA_OWN,
          start: () => {
            const ready = wait_();
            pictures = ready.over;
            return { done: story!.still(second()), end: ready.end };
          },
        },
        'a clip': {
          title: ADA_OWN,
          what: 'clip',
          scene: ADA_OWN,
          start: () => {
            const ready = wait_();
            clipWriter = () => ready.over.then(() => Response.json({ prompt: 'she turns' }));
            const before = story!.story.length;
            assert.ok(before > 1);
            // The phone's button starts it and returns: wait for the scene to say how it ended.
            const done = story!.clip(second()).then(() => ready.over);
            return { done, end: ready.end };
          },
        },
      };
      async function open() {
        sends = 0;
        await begun();
        const bio = { ...lead(0).bio!, catchphrase: 'Twice is safer.' };
        for (const field of Object.keys(herBible) as (keyof typeof herBible)[]) {
          assert.notEqual(bio[field], herBible[field], `the bibles differ: ${field}`);
        }
        await act(async () =>
          story!.updateToolSettings({ bio, autoQueue: true, beatOutput: 'still' })
        );
        await autosave();
        assert.equal(draft().autoQueue, true, 'stills are sent by themselves');
        assert.deepEqual(listed()!.snapshot.bio, bio);
        sender = async () => `job-${(sends += 1)}`;
      }
      const listedScene = (words: string) =>
        listed()?.snapshot.story?.find(beat => beat.blurb === words);
      const isWaiting = (beat: RoleplayStoryBeat | undefined) =>
        beat?.stillStatus === 'writing' ||
        beat?.clipStatus === 'writing' ||
        Boolean(beat?.stillTakes?.some(take => take.stillStatus === 'writing')) ||
        Boolean(beat?.clipTakes?.some(take => take.clipStatus === 'writing'));
      /** Nothing went out, and what is open is still the other Cast's. */
      function assertStays(expected: string[], cast: string | null = 'lead-1') {
        assert.equal(active() ?? null, cast, 'the active Cast');
        assert.equal(sends, 0, 'sent');
        assert.deepEqual([...now(), ...told()], expected, 'the notices');
      }

      for (const [what, job] of Object.entries(LATE)) {
        it(`${page}: ${what} isn't sent once another Cast is active`, async () => {
          await open();
          const finish = await starts(job);
          await autosave();
          await leave();
          activate('lead-1');
          saveSharedSettings({ ...loadSettingsCache().shared, lockedWardrobeId: 'coat' });
          const before = JSON.stringify([loadSettingsCache().shared, loadSettingsCache().tools.day]);
          const hers = JSON.stringify(getRoleplayLibrarySession(OTHER));
          await finish();
          await settled();
          assertStays([notSent(job.title, job.what)]);
          assert.equal(
            JSON.stringify([loadSettingsCache().shared, loadSettingsCache().tools.day]),
            before,
            'what the other Cast has open'
          );
          assert.equal(JSON.stringify(getRoleplayLibrarySession(OTHER)), hers, 'her saved story');
          // Back in the story: the scene is there, with its words, and can be sent.
          await openLink(element);
          await autosave();
          await wait(100);
          assert.equal(sends, 0, 'nothing is sent by opening it');
          const scene_ = story!.story.find(beat => beat.blurb === job.scene)!;
          assert.ok(scene_, 'the scene');
          assert.equal(isWaiting(scene_), false, 'not waiting');
          assert.equal(storyBeatTextLocked(scene_), false, 'its text can be changed');
          assert.equal(job.what === 'clip' ? scene_.clipStatus : scene_.stillStatus, 'error');
          assert.ok(scene_.prompt?.includes('a pier'), 'its words');
          if (what === 'a scene written again') {
            assert.ok(scene_.prompt?.includes('in the rain'), 'its new words');
          }
          if (scene_.blurb === ADA_OWN) {
            const stills = [scene_.imageUrl, ...(scene_.stillTakes ?? []).map(take => take.imageUrl)];
            assert.ok(stills.includes('/view/still.png'), 'its earlier still');
          }
        });

        it(`${page}: ${what} isn't sent once another Cast's story is open`, async () => {
          await open();
          const finish = await starts(job);
          await autosave();
          await openLink(element, 'lead-1');
          await readAgain();
          const saved = JSON.stringify(getRoleplayLibrarySession(OTHER));
          await finish();
          await readAgain();
          assertStays([notSent(job.title, job.what)]);
          assert.equal(JSON.stringify(getRoleplayLibrarySession(OTHER)), saved, 'her saved story');
          await assertHers(hers, 'once it ended');
          const scene_ = listedScene(job.scene);
          assert.ok(scene_, 'the scene is still in its story');
          const words = what === 'a scene written again' ? 'a pier in the rain' : 'a pier';
          assert.ok(scene_.prompt?.includes(words), 'its words');
          assert.equal(isWaiting(scene_), false, 'and not waiting');
          await assertCardAdded();
          assert.equal(isWaiting(listedScene(job.scene)), false, 'nor after a reload');
        });

        it(`${page}: ${what} is sent when its Cast is active again`, async () => {
          await open();
          const finish = await starts(job);
          await leave();
          activate('lead-1');
          activate(CAST);
          await finish();
          await settled();
          assert.equal(sends, 1);
          assert.equal(active(), CAST);
          assert.deepEqual([...now(), ...told()], []);
        });
      }

      it(`${page}: a new scene isn't sent once no Cast is active`, async () => {
        await open();
        const finish = await starts(LATE['a new scene']!);
        await leave();
        const { shared } = loadSettingsCache();
        saveSharedSettings({ ...shared, activeCharacterId: undefined, activeLookId: undefined });
        await finish();
        await settled();
        assertStays([notSent('A door', 'still')], null);
      });

      it(`${page}: Retry flagged stops once another Cast is active`, async () => {
        await open();
        await act(async () =>
          story!.updateToolSettings({
            story: story!.story.map(beat => ({ ...beat, stillStatus: 'error' as const })),
          })
        );
        await autosave();
        const first = wait_();
        sender = async () => {
          sends += 1;
          await first.over;
          return `job-${sends}`;
        };
        await act(async () => story!.retryFlagged!());
        await until(() => sends === 1, 'the first still');
        await leave();
        const before = draft().story!;
        activate('lead-1');
        await act(async () => first.end());
        await settled();
        await wait(50);
        assert.equal(sends, 1, 'only the first one');
        assert.equal(active(), 'lead-1');
        assert.equal(draft().story![0]!.promptId, 'job-1');
        assert.deepEqual(draft().story!.slice(1), before.slice(1), 'the others are as they were');
        assert.deepEqual(now(), ['Another Cast is open now, so 2 scenes were not tried again.']);
      });

      it(`${page}: a still that the page makes again by itself, another Cast active`, async () => {
        await open();
        const taken = { promptId: 'job-first', imageUrl: undefined, stillStatus: 'completed' as const };
        saveComfyGallery([
          {
            id: 'entry-first',
            promptId: 'job-first',
            prompt: 'A photo.',
            tool: 'roleplay',
            comfyUrl: 'http://127.0.0.1:8188',
            queuedAt: 1,
            status: 'completed',
            images: [{ filename: 'first.png', subfolder: '', type: 'output' }],
            adultCheck: { state: 'pending', at: 1 },
          },
        ]);
        const asked = wait_();
        let checks = 0;
        checked = async () => {
          checks += 1;
          await asked.over;
          // Answered with a no: without an answer the still waits and isn't made again.
          const reply = { answer: 'no', confidence: 90, people: 1 } as const;
          return { verdict: 'requeue', reason: 'again', cause: 'age', reply };
        };
        await act(async () =>
          story!.updateToolSettings({
            story: story!.story.map((beat, at) =>
              at === 1
                ? {
                    ...beat,
                    ...taken,
                    adultHold: 'checking' as const,
                    stillTakes: [{ ...taken, adultHold: 'checking' as const }],
                    stillTakeIndex: 0,
                  }
                : beat
            ),
          })
        );
        await until(() => checks === 1, 'the check');
        await autosave();
        await leave();
        const before = draft().story;
        activate('lead-1');
        await act(async () => asked.end());
        await settled();
        await wait(50);
        assertStays([notSent(ADA_OWN, 'still')]);
        assert.deepEqual(draft().story, before, 'the scene is as it was');
        assert.equal(loadComfyGallery()[0]!.adultCheck?.state, 'withheld');
      });

      it(`${page}: a clip that starts by itself as another Cast becomes active`, async () => {
        await open();
        const all = story!.story.map(beat => ({ ...beat, clipStatus: undefined, clipUrl: undefined }));
        await act(async () =>
          story!.updateToolSettings({ autoQueue: false, beatOutput: 'clip', story: all })
        );
        await autosave();
        const before = listed()!.snapshot.story;
        await act(async () => {
          story!.updateToolSettings({ autoQueue: true });
          activate('lead-1');
        });
        await readAgain();
        assert.equal(active(), 'lead-1');
        assert.equal(sends, 0);
        assert.deepEqual(listed()!.snapshot.story, before, 'its scenes are as they were');
        await assertHers(hers, 'the story that is open');
      });

      it(`${page}: with clips on, a new scene that isn't sent starts no clip later`, async () => {
        await open();
        await act(async () => story!.updateToolSettings({ beatOutput: 'clip' }));
        const finish = await starts(LATE['a new scene']!);
        await leave();
        activate('lead-1');
        await finish();
        await settled();
        assertStays([notSent('A door', 'still')]);
        await openLink(element);
        await wait(1500);
        const added = story!.story.find(beat => beat.blurb === 'She opens it.')!;
        assert.deepEqual([added.stillStatus, added.clipStatus], ['error', undefined]);
      });

      it(`${page}: the saved scene is left alone when it changed meanwhile`, async () => {
        await open();
        const finish = await starts(LATE['a still made again']!);
        await autosave();
        await openLink(element, 'lead-1');
        await readAgain();
        const entry = listed()!;
        saveRoleplayLibrary(
          loadRoleplayLibrary().map(item =>
            item.id === entry.id
              ? {
                  ...item,
                  snapshot: {
                    ...item.snapshot,
                    story: item.snapshot.story!.map(beat =>
                      beat.blurb === ADA_OWN
                        ? {
                            ...beat,
                            promptId: 'job-elsewhere',
                            stillStatus: 'running' as const,
                            stillTakes: [{ promptId: 'job-elsewhere', stillStatus: 'running' as const }],
                            stillTakeIndex: 0,
                          }
                        : beat
                    ),
                  },
                }
              : item
          )
        );
        const before = JSON.stringify(listed());
        await finish();
        await settled();
        assert.equal(JSON.stringify(listed()), before);
        assertStays([said(ADA_OWN)]);
      });

      it(`${page}: a still under way still waits when its story is opened again`, async () => {
        await open();
        const finish = await starts(LATE['a still made again']!);
        await openLink(element);
        await autosave();
        assert.equal(second().stillStatus, 'writing');
        await finish();
        await settled();
        assert.equal(sends, 1);
        assert.deepEqual([...now(), ...told()], []);
      });

      it(`${page}: a Cast that Story made: scenes and a clip by itself are sent`, async () => {
        await open();
        await leave();
        const id = 'a1b2c3d4-0000-4000-8000-000000000001';
        saveCharacters([
          ...NAMES.slice(0, 2).map((_, index) => lead(index)),
          { ...lead(2), id: `char-rp-${id}` },
        ]);
        saveRoleplayLibrary([
          ...loadRoleplayLibrary(),
          { ...savedStory(2), id, snapshot: { ...savedStory(2).snapshot, ...photo, activeSessionId: id } },
        ]);
        await openLink(element, `char-rp-${id}`);
        await autosave();
        assert.equal(draft().activeSessionId, id);
        writer = async () => written();
        for (const title of ['one', 'two']) {
          await act(async () => story!.playScene({ id: title, title, blurb: title }));
          await settled();
        }
        assert.equal(sends, 2);
        await act(async () =>
          story!.updateToolSettings({
            beatOutput: 'clip',
            story: story!.story.slice(0, 1).map(beat => ({
              ...beat,
              prompt: 'a pier',
              stillStatus: 'completed' as const,
              imageUrl: '/view/still.png',
            })),
          })
        );
        await until(() => sends === 3, 'the clip');
        await settled();
        assert.equal(active(), `char-rp-${id}`);
        assert.deepEqual([...now(), ...told()], []);
      });

      // A job of the first Cast's story ends while the other one's is open: its result goes on its
      // own scene in its own saved story.
      const savedOnServer = async (id: string) => {
        const extras = await pullNamespaceFromServer<{ roleplayLibrary?: RoleplayLibrarySession[] }>(
          'studio-extras'
        );
        return extras?.roleplayLibrary?.find(entry => entry.id === id);
      };
      const without_ = (entry: RoleplayLibrarySession | null | undefined, words: string) =>
        JSON.stringify({
          ...entry,
          updatedAt: 0,
          snapshot: {
            ...entry?.snapshot,
            story: entry?.snapshot.story?.filter(beat => beat.blurb !== words),
          },
        });
      const SENT: Record<string, { scene: string; start: Job['start'] }> = {
        'a new scene': { scene: 'She opens it.', start: JOBS['a scene is written']!.start },
        'a still': { scene: ADA_OWN, start: JOBS['a still is sent']!.start },
        'a clip': { scene: ADA_OWN, start: JOBS['a clip is sent']!.start },
      };

      for (const [what, job] of Object.entries(SENT)) {
        it(`${page}: ${what} done while another story is open is on its scene, here and on the server`, async () => {
          await open();
          await act(async () => story!.updateToolSettings({ autoQueue: false }));
          const finish = await starts({ title: '', start: job.start });
          await autosave();
          await openLink(element, 'lead-1');
          await readAgain();
          const before = without_(listed(), job.scene);
          const time = listed()!.updatedAt;
          const other = JSON.stringify(getRoleplayLibrarySession(OTHER));
          await finish();
          await readAgain();
          const landed = (beat: RoleplayStoryBeat | undefined, where: string) => {
            assert.ok(beat, `the scene, ${where}`);
            assert.equal(isWaiting(beat), false, `not waiting, ${where}`);
            assert.ok(beat.prompt?.includes('a pier'), `its words, ${where}`);
            if (what === 'a still') assert.equal(beat.promptId, 'job-still', where);
            if (what === 'a clip') assert.equal(beat.clipPromptId, 'job-clip', where);
          };
          landed(listedScene(job.scene), 'here');
          assert.equal(without_(listed(), job.scene), before, 'nothing else in its story');
          assert.equal(listed()!.updatedAt, time + 1);
          assert.equal(JSON.stringify(getRoleplayLibrarySession(OTHER)), other, 'the other story');
          assert.equal(active(), 'lead-1');
          assert.deepEqual([...now(), ...told()], []);
          await push();
          const there = (await savedOnServer(SESSION))?.snapshot.story;
          landed(there?.find(beat => beat.blurb === job.scene), 'on the server');
          await reload();
          landed(listedScene(job.scene), 'after a reload');
        });
      }

      it(`${page}: another browser's scene and bible stay when a result lands here`, async () => {
        await open();
        const finish = await starts(LATE['a new scene']!);
        await autosave();
        await openLink(element, 'lead-1');
        await readAgain();
        await push();
        const extras = (await pullNamespaceFromServer<Record<string, unknown>>('studio-extras'))!;
        const theirBible = { ...lead(0).bio!, personality: 'sings elsewhere' };
        const theirs = (extras.roleplayLibrary as RoleplayLibrarySession[]).map(entry =>
          entry.id === SESSION
            ? {
                ...entry,
                updatedAt: Date.now() + 5,
                snapshot: {
                  ...entry.snapshot,
                  bio: theirBible,
                  story: [...entry.snapshot.story!, scene('from the other browser', 50)],
                },
              }
            : entry
        );
        await syncNamespaceToServer('studio-extras', { ...extras, roleplayLibrary: theirs });
        const castBible = getCharacter(CAST)?.bio;
        await finish();
        await readAgain();
        assert.deepEqual(getCharacter(CAST)?.bio, castBible, "the Cast's own bible");
        await push();
        const check = (entry: RoleplayLibrarySession | null | undefined, where: string) => {
          assert.ok(wordsOf(entry).includes('from the other browser'), `the scene, ${where}`);
          assert.deepEqual(entry?.snapshot.bio, theirBible, `the bible, ${where}`);
        };
        check(await savedOnServer(SESSION), 'on the server');
        await reload();
        check(listed(), 'after a reload');
        check(await savedOnServer(SESSION), 'on the server after a reload');
      });

      for (const [what, meanwhile] of [
        ['opened as it lands', async (finish: () => Promise<void>) => {
          const ended = finish();
          await openLink(element);
          await ended;
        }],
        ['opened and left again before it lands', async (finish: () => Promise<void>) => {
          await openLink(element);
          await autosave();
          await openLink(element, 'lead-1');
          await readAgain();
          await finish();
          await readAgain();
          await openLink(element);
        }],
      ] as const) {
        it(`${page}: a new scene's words are kept, its story ${what}`, async () => {
          await open();
          await act(async () => story!.updateToolSettings({ autoQueue: false }));
          const finish = await starts(LATE['a new scene']!);
          await autosave();
          await openLink(element, 'lead-1');
          await readAgain();
          await meanwhile(finish);
          await autosave();
          await readAgain();
          for (const beat of [story!.story.at(-1), listedScene('She opens it.')]) {
            assert.equal(beat?.blurb, 'She opens it.');
            assert.ok(beat.prompt?.includes('a pier'), 'its words');
            assert.equal(isWaiting(beat), false);
            assert.notEqual(beat.stillWriteInterrupted, true);
          }
          assert.deepEqual([...now(), ...told()], []);
        });
      }

      /** What the other Casts have: their records, and their saved stories. */
      async function othersHave() {
        await push();
        const server = (await pullNamespaceFromServer<{
          characters?: CharacterRecord[];
          roleplayLibrary?: RoleplayLibrarySession[];
        }>('studio-extras'))!;
        const of = (
          cast: CharacterRecord | null | undefined,
          entry: RoleplayLibrarySession | null | undefined
        ) => ({
          cast: cast && [cast.name, cast.characterName, cast.descriptor, cast.bio, cast.reference],
          story: entry && [
            entry.title,
            entry.snapshot.bio,
            entry.snapshot.characterName,
            entry.snapshot.setting,
            wordsOf(entry),
          ],
        });
        return ['lead-1', 'lead-2', 'lead-3'].map(id => ({
          here: of(getCharacter(id), getRoleplayLibrarySession(`cast-${id}`)),
          server: of(
            server.characters?.find(entry => entry.id === id),
            server.roleplayLibrary?.find(entry => entry.id === `cast-${id}`)
          ),
        }));
      }

      for (const [what, job] of Object.entries(LATE)) {
        it(`${page}: ${what} that ends late leaves the open Cast's record and story, with a reload`, async () => {
          await open();
          const finish = await starts(job);
          await autosave();
          await openLink(element, 'lead-1');
          await readAgain();
          const before = await othersHave();
          assert.ok(before[0]!.server.cast, 'her record is on the server');
          await finish();
          await readAgain();
          assert.deepEqual(await othersHave(), before, 'once it ended');
          // The page loaded again, its address still hers.
          await reload();
          await visit(createElement(element), '?character=lead-1');
          await readAgain();
          assert.deepEqual(await othersHave(), before, 'after a reload');
          assert.equal(active(), 'lead-1');
        });
      }

      for (const [what, other] of [
        ['its own story open', false],
        ["another Cast's story open", true],
      ] as const) {
        it(`${page}: closed while a new scene is written, ${what}: the scene can be written again`, async () => {
          await open();
          await starts(LATE['a new scene']!);
          await autosave();
          if (other) {
            await openLink(element, 'lead-1');
            await readAgain();
          }
          // The words never come.
          await reload();
          await openLink(element, 'lead-1');
          await readAgain();
          await openLink(element);
          await readAgain();
          for (const beat of [story!.story.at(-1), listedScene('She opens it.')]) {
            assert.equal(beat?.blurb, 'She opens it.');
            assert.equal(beat.stillStatus, 'error');
            assert.equal(beat.stillWriteInterrupted, true, 'the card says so');
            assert.equal(storyBeatAwaitsRewrite(beat), true, 'and offers to write it again');
          }
          writer = async () => written();
          await act(async () => story!.updateToolSettings({ ...photo }));
          await act(async () => story!.rewrite(story!.story.at(-1)!));
          assert.ok(story!.story.at(-1)?.prompt?.includes('a pier'), 'its words');
          assert.equal(sends, 1);
        });
      }

      it(`${page}: closed while a new scene is written, its story opened on another one's page: it can be written again`, async () => {
        await open();
        await starts(LATE['a new scene']!);
        await autosave();
        await openLink(element, 'lead-1');
        await readAgain();
        // The words never come.
        await reload();
        await openLink(element, 'lead-1');
        await readAgain();
        // Her Cast is picked there: the page stays, the story changes.
        activate(CAST);
        await readAgain();
        await until(() => shown().includes('She opens it.'), 'her story');
        await autosave();
        for (const beat of [story!.story.at(-1), listedScene('She opens it.')]) {
          assert.equal(beat?.stillStatus, 'error');
          assert.equal(storyBeatAwaitsRewrite(beat!), true, 'the card offers to write it again');
        }
      });

      it(`${page}: closed right after a new scene's words came, another story open: they are kept`, async () => {
        await open();
        const finish = await starts(LATE['a new scene']!);
        await autosave();
        await openLink(element, 'lead-1');
        await readAgain();
        await finish();
        await reload();
        await openLink(element);
        await readAgain();
        for (const beat of [story!.story.at(-1), listedScene('She opens it.')]) {
          assert.equal(beat?.blurb, 'She opens it.');
          assert.ok(beat.prompt?.includes('a pier'), 'its words');
          assert.equal(isWaiting(beat), false);
        }
      });

      const listOnly = (change: (story: RoleplayStoryBeat[]) => RoleplayStoryBeat[]) =>
        saveRoleplayLibrary(
          loadRoleplayLibrary().map(entry =>
            entry.id === SESSION
              ? { ...entry, snapshot: { ...entry.snapshot, story: change(entry.snapshot.story!) } }
              : entry
          )
        );
      for (const [what, change] of Object.entries<() => void>({
        'its text was edited': () =>
          listOnly(all =>
            all.map(beat => (beat.blurb === ADA_OWN ? { ...beat, blurb: 'another letter' } : beat))
          ),
        'it was taken back': () => listOnly(all => all.filter(beat => beat.blurb !== ADA_OWN)),
        'its story was started over': () => listOnly(() => []),
        'its story was deleted': () =>
          saveRoleplayLibrary(loadRoleplayLibrary().filter(entry => entry.id !== SESSION)),
        'its Cast was deleted': () => {
          saveCharacters(NAMES.slice(1, 3).map((_, index) => lead(index + 1)));
          saveRoleplayLibrary(loadRoleplayLibrary().filter(entry => entry.id !== SESSION));
        },
      })) {
        it(`${page}: a still that ends after ${what} elsewhere changes nothing`, async () => {
          await open();
          const finish = await starts(JOBS['a still is sent']!);
          await autosave();
          await openLink(element, 'lead-1');
          await readAgain();
          await act(async () => change());
          const before = JSON.stringify([listed(), getCharacter(CAST)]);
          await finish();
          await readAgain();
          assert.equal(JSON.stringify([listed(), getCharacter(CAST)]), before);
          assert.equal(active(), 'lead-1');
          assert.deepEqual([...now(), ...told()], [said(ADA_OWN)]);
        });
      }

      // Another browser made more for the scene while this page's send was under way.
      const more = (what: 'still' | 'clip', count: number): Partial<RoleplayStoryBeat> => {
        const last = `${what}-${count - 1}`;
        const all = Array.from({ length: count }, (_, at) => `${what}-${at}`);
        return what === 'still'
          ? {
              stillTakes: all.map(id => ({
                promptId: id,
                imageUrl: `/view/${id}.png`,
                stillStatus: 'completed' as const,
              })),
              stillTakeIndex: count - 1,
              promptId: last,
              imageUrl: `/view/${last}.png`,
              stillStatus: 'completed',
            }
          : {
              clipTakes: all.map(id => ({
                clipPromptId: id,
                clipUrl: `/view/${id}.mp4`,
                clipStatus: 'completed' as const,
              })),
              clipTakeIndex: count - 1,
              clipPromptId: last,
              clipUrl: `/view/${last}.mp4`,
              clipStatus: 'completed',
            };
      };
      const idsOf = (what: 'still' | 'clip', beat: RoleplayStoryBeat | undefined) =>
        what === 'still'
          ? beat?.stillTakes?.map(take => take.promptId)
          : beat?.clipTakes?.map(take => take.clipPromptId);
      const notAdded = () => [...notices.values()].filter(text => text.includes('was not added'));
      const fill = (what: 'still' | 'clip', count: number) =>
        listOnly(all =>
          all.map(beat => (beat.blurb === ADA_OWN ? { ...beat, ...more(what, count) } : beat))
        );
      for (const what of ['still', 'clip'] as const)
        for (const count of [8, 3])
          it(`${page}: a ${what} sent, its story left, the scene has ${count} ${what}s since`, async () => {
            await open();
            const finish = await starts(JOBS[`a ${what} is sent`]!);
            await autosave();
            await openLink(element, 'lead-1');
            await readAgain();
            await act(async () => fill(what, count));
            const send = sender!;
            sender = async () => {
              sends += 1;
              return send();
            };
            const before = JSON.stringify(listed());
            const there = idsOf(what, listedScene(ADA_OWN))!;
            assert.equal(there.length, count);
            await finish();
            await readAgain();
            const title = listedScene(ADA_OWN)!.title;
            if (count === 8) assert.equal(JSON.stringify(listed()), before);
            const expected = count === 8 ? there : [...there, `job-${what}`];
            assert.deepEqual(
              notAdded(),
              count === 8
                ? [
                    `“${title}” already has 8 ${what}s, so the new one was not added to the scene. It will be in the Gallery when it's finished.`,
                  ]
                : []
            );
            assert.deepEqual([...now(), ...told()], []);
            await push();
            const check = (beat: RoleplayStoryBeat | undefined, where: string) => {
              assert.deepEqual(idsOf(what, beat), expected, where);
              const shownOne = what === 'still' ? beat?.promptId : beat?.clipPromptId;
              assert.equal(shownOne, there.at(-1), `the shown one stays, ${where}`);
            };
            check(listedScene(ADA_OWN), 'here');
            const server = (await savedOnServer(SESSION))?.snapshot.story;
            check(server?.find(beat => beat.blurb === ADA_OWN), 'on the server');
            await openLink(element);
            await wait(1500);
            assert.equal(sends, 0, 'not sent again');
            check(second(), 'its story opened again');
          });

      it(`${page}: Continue on one of eight clips, its story left: it takes that clip's place`, async () => {
        await open();
        await act(async () =>
          story!.updateToolSettings({
            story: story!.story.map(beat =>
              beat.blurb === ADA_OWN ? { ...beat, ...more('clip', 8) } : beat
            ),
          })
        );
        await autosave();
        const all = idsOf('clip', second())!;
        const job = held(written);
        let asked = false;
        sender = () => {
          asked = true;
          return job.answer().then(() => 'job-clip');
        };
        await act(async () => story!.extendClip(second()));
        await until(() => asked, 'the send');
        await autosave();
        await openLink(element, 'lead-1');
        await readAgain();
        await act(async () => fill('clip', 8));
        await act(async () => job.end());
        await readAgain();
        assert.deepEqual(idsOf('clip', listedScene(ADA_OWN)), [...all.slice(0, 7), 'job-clip']);
        assert.deepEqual([...notAdded(), ...now(), ...told()], []);
      });

      it(`${page}: a still and a clip that finish meanwhile are on their scenes`, async () => {
        await open();
        const finish = await starts(JOBS['a still is sent']!);
        await autosave();
        await openLink(element, 'lead-1');
        await readAgain();
        await finish();
        saveComfyGallery([
          {
            id: 'entry-still',
            promptId: 'job-still',
            prompt: 'A photo.',
            tool: 'roleplay',
            comfyUrl: 'http://127.0.0.1:8188',
            queuedAt: 1,
            status: 'completed',
            images: [{ filename: 'second.png', subfolder: '', type: 'output' }],
          },
        ]);
        await openLink(element);
        await readAgain();
        assert.equal(second().stillStatus, 'completed');
        assert.ok(second().imageUrl?.includes('second.png'));
      });

      /** `count` scenes with a finished still wait for their clip. */
      async function waiting(count: number, autoQueue = true) {
        await open();
        await act(async () => story!.updateToolSettings({ autoQueue: false }));
        const story_ = Array.from({ length: count }, (_, at) => ({
          ...scene(`wait ${at}`, at + 1),
          title: `Wait ${at}`,
          prompt: 'a pier',
          stillStatus: 'completed' as const,
          imageUrl: '/view/still.png',
        }));
        await act(async () => story!.updateToolSettings({ story: story_, beatOutput: 'clip' }));
        await autosave();
        await leave();
        // Not from a page: that one would start them.
        saveToolSettings('roleplay', { ...draft(), autoQueue });
        saveRoleplayLibrary(
          loadRoleplayLibrary().map(entry =>
            entry.id === SESSION
              ? { ...entry, snapshot: { ...entry.snapshot, autoQueue } }
              : { ...entry, snapshot: { ...entry.snapshot, autoQueue: true, beatOutput: 'clip' } }
          )
        );
        sends = 0;
      }
      const clips = () => listed()!.snapshot.story!.map(beat => beat.clipStatus);

      for (const [writing, answer] of Object.entries({
        'a quick writer': () => new Promise(done => setTimeout(done, 20)),
        'a slow writer': () => new Promise(done => setTimeout(done, 400)),
        'no words asked for': null,
      })) {
        for (const comfy of ['on', 'away'] as const) {
          it(`${page}: five clips wait, ${writing}, ComfyUI ${comfy}: three links in a row stay`, async () => {
            await waiting(5);
            if (!answer) {
              // Words made in the page: a spoken line.
              saveToolSettings('roleplay', {
                ...draft(),
                story: draft().story!.map(beat => ({ ...beat, line: 'Hello.' })),
              });
              listOnly(all => all.map(beat => ({ ...beat, line: 'Hello.' })));
            }
            clipWriter = async () => {
              await answer?.();
              return Response.json({ prompt: 'she turns' });
            };
            if (comfy === 'away') sender = async () => undefined as unknown as string;
            // The first Cast is the active one, its story the draft, as the first link opens.
            activate(CAST);
            const records = (await othersHave()).map(entry => [entry.here.cast, entry.server.cast]);
            const bibles = ['lead-1', 'lead-2', 'lead-3'].map(id => getCharacter(id)?.bio);
            for (const id of ['lead-1', 'lead-2', 'lead-3']) {
              if (id === 'lead-1') {
                await leave();
                activate(id);
                await visit(createElement(element), `?character=${id}`);
              } else await openLink(element, id);
              await wait(500);
              await readAgain();
              assert.equal(active(), id, 'the active Cast');
              assert.equal(draft().activeSessionId, `cast-${id}`, 'the draft');
              await push();
              const server = await pullNamespaceFromServer<{ shared?: { activeCharacterId?: string } }>(
                'settings-cache'
              );
              assert.equal(server?.shared?.activeCharacterId, id, 'the active Cast on the server');
              assert.equal(getRoleplayLibrarySession(`cast-${id}`)?.snapshot.story?.some(beat => beat.blurb.startsWith('wait')) ?? false, false);
            }
            const have = await othersHave();
            assert.deepEqual(
              have.map(entry => [entry.here.cast, entry.server.cast]),
              records,
              "the Casts' records"
            );
            for (const [at, entry] of have.entries()) {
              for (const saved of [entry.here.story, entry.server.story]) {
                if (saved) assert.deepEqual(saved[1], bibles[at], "a saved story's bible");
              }
            }
            assert.equal(sends, 0);
            assert.deepEqual(clips(), Array(5).fill(undefined), 'they still wait');
            assert.deepEqual([...now(), ...told()], [notStarted('1', '2', '3', '4', '5')]);
            sender = async () => `job-${(sends += 1)}`;
            await openLink(element);
            await until(() => sends >= 5, 'the five clips');
            await wait(100);
            await autosave();
            assert.equal(sends, 5, 'once each');
            assert.ok(story!.story.every(beat => beat.clipPromptId), 'each has its clip');
          });
        }
      }

      it(`${page}: a clip under way as its story is left starts once when it is opened again`, async () => {
        await waiting(1);
        const words = wait_();
        let asked = 0;
        clipWriter = async () => {
          asked += 1;
          await words.over;
          return Response.json({ prompt: 'she turns' });
        };
        await openLink(element);
        await until(() => asked === 1, 'the clip writer');
        await autosave();
        assert.deepEqual(clips(), ['writing']);
        await openLink(element, 'lead-1');
        await readAgain();
        await act(async () => words.end());
        await readAgain();
        assertStays([notStarted('Wait 0')]);
        assert.deepEqual(clips(), [undefined], 'as before it was started');
        assert.equal(listed()!.snapshot.story![0]!.clipTakes, undefined);
        await openLink(element);
        await until(() => sends === 1, 'the clip');
        await autosave();
        assert.equal(sends, 1);
        assert.equal(story!.story[0]!.clipPromptId, 'job-1');
      });

      it(`${page}: a clip not started stays so when clips aren't sent by themselves any more`, async () => {
        await waiting(1);
        const words = wait_();
        let asked = 0;
        clipWriter = async () => {
          asked += 1;
          await words.over;
          return Response.json({ prompt: 'she turns' });
        };
        await openLink(element);
        await until(() => asked === 1, 'the clip writer');
        await act(async () => story!.updateToolSettings({ autoQueue: false }));
        await autosave();
        // Another Cast is picked elsewhere; opening a story turns sending by itself on.
        await leave();
        activate('lead-1');
        await act(async () => words.end());
        await settled(1000);
        assertStays([notStarted('Wait 0')]);
        activate(CAST);
        await visit(createElement(element));
        await wait(500);
        assert.equal(sends, 0);
        assert.equal(story!.story[0]!.clipStatus, undefined, 'its card offers the clip');
        await act(async () => story!.clip(story!.story[0]!));
        await until(() => sends === 1, 'the clip');
      });
    }
  }
});

describe('a photo cut out while another story is opened (#741)', () => {
  const draft = () => loadToolSettings('roleplay', DEFAULT_ROLEPLAY_TOOL_CACHE);
  const photoOf = (tool: Partial<RoleplayToolCache>) => [tool.referenceImageFilename, tool.referenceIsolated];
  const [OWN, OTHERS] = ['own.png', 'others.png'];
  /** The stories with a photo each: the first one's still to be cut out. */
  const withPhotos = (entry: RoleplayLibrarySession): RoleplayLibrarySession => {
    const own = entry.id === SESSION;
    const name = own ? OWN : OTHERS;
    return {
      ...entry,
      snapshot: {
        ...entry.snapshot,
        playAs: 'photo',
        isolateSubject: true,
        referenceIsolated: !own,
        referenceImageFilename: name,
        referenceImageUrl: `/made-${name}`,
        referenceOriginalFilename: name,
        referenceOriginalUrl: `/made-${name}`,
        referenceCharacterId: own ? CAST : 'lead-2',
      },
    };
  };
  let cuts: (() => Promise<void>)[] = [];
  const said = () => [...notices.values()].filter(text => text.includes('photo'));
  async function begun() {
    openBrowser(await begin());
    await load();
    saveRoleplayLibrary(loadRoleplayLibrary().map(withPhotos));
    cuts = [];
    let uploads = 0;
    answers.set('/api/comfyui/upload', async () =>
      Response.json({ filename: `on-comfy-${(uploads += 1)}.png`, name: `on-comfy-${uploads}.png` })
    );
    answers.set('/api/isolate-subject', () => {
      let answer = () => {};
      const cut = new Promise<Response>(done => {
        answer = () => done(new Response(new Blob(['cut'], { type: 'image/png' })));
      });
      cuts.push(() =>
        act(async () => {
          answer();
          await new Promise(done => setTimeout(done, 30));
        })
      );
      return cut;
    });
    notices.clear();
  }
  const opened = (id: string) =>
    act(async () => {
      activate(id);
      story!.updateToolSettings({ ...getRoleplayLibrarySession(`cast-${id}`)!.snapshot });
    });

  for (const [page, element] of [
    ['desk', DeskStory],
    ['phone', PhoneStory],
  ] as const) {
    it(`${page}: control, the story stays open: its photo is cut out`, async () => {
      await begun();
      await openLink(element);
      await until(() => cuts.length === 1, 'the cut-out is asked for');
      await cuts[0]!();
      await until(() => draft().referenceIsolated === true, 'the photo is cut out');
      assert.match(draft().referenceImageFilename ?? '', /^on-comfy-/);
      assert.deepEqual(said(), []);
    });

    for (const [how, change] of [
      ['picked in the open Story', () => opened('lead-2')],
      ['opened by a link', () => openLink(element, 'lead-2')],
    ] as const)
      it(`${page}: another Cast is ${how}: that story keeps its own photo`, async () => {
        await begun();
        await openLink(element);
        await until(() => cuts.length === 1, 'the cut-out is asked for');
        await change();
        await settled();
        assert.deepEqual(photoOf(draft()), [OTHERS, true]);
        await cuts[0]!();
        await autosave();
        assert.equal(draft().activeSessionId, 'cast-lead-2');
        assert.deepEqual(photoOf(draft()), [OTHERS, true], 'the open story');
        assert.deepEqual(photoOf(getRoleplayLibrarySession('cast-lead-2')!.snapshot), [OTHERS, true]);
        // A link leaves the first story without its photo (#933, not this): then it says so.
        const kept = photoOf(listed()!.snapshot)[0] === OWN;
        assert.deepEqual(said(), [
          `Another story was opened, so the photo in the story of ${NAMES[0]} was not cut out. ${
            kept ? 'It is when you open that story again.' : 'Open that story and pick it again.'
          }`,
        ]);
        if (how === 'opened by a link') return;
        assert.ok(kept, 'its own story has its photo');
        await opened(CAST);
        await until(() => cuts.length === 2, 'it is cut out again');
        await cuts[1]!();
        await until(() => draft().referenceIsolated === true, 'the photo is cut out');
        assert.equal(draft().activeSessionId, SESSION);
      });
  }

  for (const [page, element] of [
    ['desk', DeskStory],
    ['phone', PhoneStory],
  ] as const)
    for (const when of ['under way', 'not begun yet'] as const)
      it(`${page}: its cut-out ${when}, another story is opened from another page: it isn't sent for that one`, async () => {
        await begun();
        const sent: string[] = [];
        const answer = answers.get('/api/comfyui/upload')!;
        answers.set('/api/comfyui/upload', () => (sent.push('upload'), answer()));
        if (when === 'under way') {
          await openLink(element);
          await until(() => cuts.length === 1, 'the cut-out is asked for');
        } else {
          activate(CAST);
          saveToolSettings('roleplay', { ...listed()!.snapshot, activeSessionId: SESSION });
        }
        const before = [cuts.length, sent.length];
        await leave();
        // As a link does: the page itself moves to its Cast.
        await visit(createElement(element), '?character=lead-2');
        await settled();
        await wait(300);
        assert.deepEqual([cuts.length, sent.length], before, 'nothing more is sent');
        for (const cut of cuts) await cut();
        await autosave();
        assert.equal(draft().activeSessionId, 'cast-lead-2');
        assert.deepEqual(photoOf(draft()), [OTHERS, true], 'the open story');
        assert.deepEqual(photoOf(getRoleplayLibrarySession('cast-lead-2')!.snapshot), [OTHERS, true]);
      });

  it('desk: a photo picked by hand, another Cast picked meanwhile: it is named', async () => {
    await begun();
    await openLink(DeskStory);
    await until(() => cuts.length === 1, 'the cut-out is asked for');
    const file = new File(['mine'], 'my-photo.png', { type: 'image/png' });
    await act(async () => void story!.pickPhoto!({ file }));
    await until(() => cuts.length === 2, 'the picked one is cut out');
    await opened('lead-2');
    await cuts[1]!();
    await autosave();
    assert.deepEqual(photoOf(draft()), [OTHERS, true]);
    assert.deepEqual(said(), [
      `Another story was opened, so the photo “my-photo.png” was not used. Open the story of ${NAMES[0]} and pick it again.`,
    ]);
  });

  it('desk: a photo picked as Story goes to the active Cast’s story lands there', async () => {
    await begun();
    await openLink(DeskStory);
    await until(() => cuts.length === 1, 'the cut-out is asked for');
    activate('lead-2');
    const file = new File(['mine'], 'my-photo.png', { type: 'image/png' });
    await act(async () => void story!.pickPhoto!({ file }));
    await opened('lead-2');
    await until(() => cuts.length === 2, 'the picked one is cut out');
    await cuts[1]!();
    await until(() => draft().referenceImageFilename !== OTHERS, 'the picked one is used');
    assert.equal(draft().activeSessionId, 'cast-lead-2');
    assert.deepEqual(said(), []);
  });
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
      // On a slow computer half a second of Story's clock passes in between.
      const told = lines.filter(entry => entry !== LOOKING);
      assert.deepEqual(told, [null, NO_ANSWER]);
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

    for (const [what, clothes] of [
      ['a clothing photo', { customGarmentImageUrl: '/view/red.png', customGarmentImageFilename: 'red.png', customGarmentDescription: 'a red coat' }],
      ['words for the clothes', { customGarmentDescription: 'a red coat' }],
      ['a kit', { wardrobeId: 'kit-p' }],
    ] as [string, Partial<RoleplayToolCache>][])
      it(`${page}: the oldest of 25 is shown, then ${what} picked: saved with the story`, async () => {
        openBrowser(await begin25());
        await load();
        await openLink(element);
        await autosave();
        assert.equal(listed(), null);
        await act(async () => story!.updateToolSettings(clothes));
        await autosave();
        await push();
        const { snapshot } = (await onServer())!;
        for (const [field, value] of Object.entries(clothes)) {
          assert.equal(snapshot[field as keyof typeof snapshot], value, field);
        }
        assert.deepEqual(wordsOf(await onServer()), TOLD);
        assert.equal(listed()?.createdAt, 5000, 'still begun when it was');
      });

    it(`${page}: a story only the server has, with settings of its own, is shown: the Cast stays as it was`, async () => {
      openBrowser(await begin());
      await load();
      saveRoleplayLibrary(
        loadRoleplayLibrary().map(entry =>
          entry.id === SESSION
            ? { ...entry, updatedAt: Date.now(), snapshot: { ...entry.snapshot, setting: 'an old harbour', tone: 'noir' } }
            : entry
        )
      );
      await push();
      openBrowser(await without(await closed()));
      const cast = JSON.stringify(getCharacter(CAST));
      const reads = heldReads();
      await openLink(element);
      onRead = null;
      await act(async () => reads.forEach(read => read.answer()));
      await settled();
      assert.deepEqual(shown(), TOLD);
      await autosave();
      assert.equal(JSON.stringify(getCharacter(CAST)), cast);
    });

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

    /** From here on as in use: Story's timers at their own speed, every request `ms` late. */
    const atRealSpeed = (t: TestContext, ms: number) => {
      fast = saveFast = 1;
      lateBy = ms;
      t.after(async () => {
        fast = saveFast = FAST;
        lateBy = 0;
        // The app's own send may be under way: it must not reach into the next row.
        await leave();
        sync.cancelScheduledAutoPush();
        for (let quiet = 0; quiet < 20; quiet += 1) {
          await wait(10);
          if (lateOut || requests) quiet = 0;
        }
      });
    };
    /** Until the app has sent the story by itself, and the server has these words. */
    async function sentByItself(words: string[]) {
      const end = Date.now() + 40_000;
      let now: string[] = [];
      while (Date.now() < end) {
        await wait(500);
        now = wordsOf(await onServer());
        if (JSON.stringify(now) === JSON.stringify(words)) return;
      }
      assert.deepEqual(now, words, 'on the server');
    }

    for (const late of [600, 1500])
      it(`${page}: at real speed, every request ${late} ms late: a scene added elsewhere stays through a reload`, async t => {
        await reloaded(addedElsewhere);
        atRealSpeed(t, late);
        const loading = sync.autoPullStorageIfEmpty();
        await visit(createElement(element));
        await wait(4000);
        await act(async () => void (await loading));
        const [first, ...rest] = story!.story;
        await act(async () =>
          story!.updateToolSettings({ story: [{ ...first!, blurb: 'edited' }, ...rest] })
        );
        const words = ['edited', ...TOLD.slice(1), 'from the other browser'];
        await sentByItself(words);
        assert.deepEqual(shown(), words, 'in Story');
        assert.deepEqual(wordsOf(listed()), words, 'in the list');
      });

    if (page === 'desk')
      it('desk: at real speed, every request 2 s late: Start over pressed twice right after a reload clears once', async t => {
        await reloaded();
        atRealSpeed(t, 2000);
        const loading = sync.autoPullStorageIfEmpty();
        await visit(createElement(element));
        notices.clear();
        await act(async () => story!.restartStory());
        await wait(200);
        await act(async () => story!.restartStory());
        await until(() => storyClearLine() === LOOKING, LOOKING);
        assert.deepEqual(shown(), TOLD, 'not before the answer');
        await until(() => shown().length === 0, 'the scenes are gone');
        assert.equal(storyClearLine(), null);
        await act(async () => void (await loading));
        await sentByItself([]);
        assert.ok(![...notices.values()].some(text => text.includes('nothing was cleared')));
        openBrowser(await closed());
        const again = sync.autoPullStorageIfEmpty();
        await visit(createElement(element));
        await wait(5000);
        await act(async () => void (await again));
        assert.deepEqual(shown(), [], 'after another reload');
        assert.deepEqual(wordsOf(await onServer()), []);
      });

    it(`${page}: the oldest of 25, a scene added elsewhere comes only after the answer: it stays`, { todo: '#883' }, async () => {
      await reloaded();
      await visit(createElement(element));
      await settled();
      const extras = (await pullNamespaceFromServer<{ roleplayLibrary?: RoleplayLibrarySession[] }>(
        'studio-extras'
      ))!;
      const story_ = [...savedStory(0).snapshot.story!, scene('from the other browser', 50)];
      await syncNamespaceToServer('studio-extras', {
        ...extras,
        roleplayLibrary: extras.roleplayLibrary!.map(entry =>
          entry.id === SESSION
            ? { ...entry, updatedAt: Date.now(), snapshot: { ...entry.snapshot, story: story_ } }
            : entry
        ),
        updatedAt: Date.now(),
      });
      const [first, ...rest] = story!.story;
      await act(async () =>
        story!.updateToolSettings({ story: [{ ...first!, blurb: 'edited' }, ...rest] })
      );
      await autosave();
      await load();
      await push();
      const words = ['edited', ...TOLD.slice(1), 'from the other browser'];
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

    const EDITED = ['edited', ...TOLD.slice(1)];
    const editFirst = () => {
      const [first, ...rest] = story!.story;
      return act(async () =>
        story!.updateToolSettings({ story: [{ ...first!, blurb: 'edited' }, ...rest] })
      );
    };
    /** "Continue" on a Cast page; Story opens on that Cast. */
    async function continueOn(castPage: () => null) {
      await visit(createElement(castPage));
      await act(async () => castHome!.continueRoleplay());
    }

    for (const [whose, castPage, id] of [
      ["another Cast's", OtherCastPage, 'lead-3'],
      ["the same Cast's", CastPage, CAST],
    ] as const) {
      for (const when of ['slow', 'away', 'away, and the page reloaded'] as const)
        it(`${page}: a scene edited while the server is ${when}, then Continue on ${whose} page: the edit stays`, async () => {
          await reloaded();
          const reads = when === 'slow' ? heldReads() : [];
          serverAway = when !== 'slow';
          await visit(createElement(element));
          await editFirst();
          if (when === 'slow') await storySeconds(1.5);
          else await autosave();
          assert.equal(listed(), null, 'the save waits');
          if (when.endsWith('reloaded')) openBrowser(await closed());
          await continueOn(castPage);
          onRead = null;
          await act(async () => reads.forEach(read => read.answer()));
          await openLink(element, id);
          await autosave();
          serverAway = false;
          await load();
          await autosave();
          await openLink(element);
          await autosave();
          assert.deepEqual(shown(), EDITED, 'in Story');
          await push();
          assert.deepEqual(wordsOf(await onServer()), EDITED, 'on the server');
        });

      it(`${page}: an old draft, a newer scene in the list, then Continue on ${whose} page: the scene stays`, async () => {
        openBrowser(await begin());
        await load();
        await openLink(element);
        await autosave();
        await leave();
        const { snapshot, ...entry } = listed()!;
        const newer = [...snapshot.story!, scene('from the other browser', 50)];
        saveRoleplayLibrary([
          { ...entry, updatedAt: Date.now(), snapshot: { ...snapshot, story: newer } },
          ...loadRoleplayLibrary().filter(({ id: other }) => other !== SESSION),
        ]);
        await continueOn(castPage);
        assert.deepEqual(wordsOf(listed()), [...TOLD, 'from the other browser']);
      });
    }

    it(`${page}: a scene edited with the server away, a reload, the start lists the story, then Continue on its Cast's page`, { todo: '#921' }, async () => {
      openBrowser(await without(await begin()));
      // In the draft only, as left while the save waited.
      saveToolSettings('roleplay', {
        ...savedStory(0).snapshot,
        story: savedStory(0).snapshot.story!.map((entry, at) => (at ? entry : { ...entry, blurb: 'edited' })),
      });
      await load();
      assert.deepEqual(wordsOf(listed()), TOLD);
      await continueOn(CastPage);
      await openLink(element);
      assert.deepEqual(shown(), EDITED);
    });

    it(`${page}: a scene edited with the server away, the tab closed, another browser opens another story: the edit stays`, async () => {
      await reloaded();
      serverAway = true;
      await visit(createElement(element));
      await editFirst();
      await autosave();
      const mine = await closed();
      serverAway = false;
      openBrowser();
      await load();
      await openLink(element, 'lead-3');
      await act(async () => story!.updateToolSettings({ setting: 'a lighthouse' }));
      await autosave();
      await push();
      await closed();
      openBrowser(mine);
      await load();
      await openLink(element);
      await autosave();
      assert.deepEqual(shown(), EDITED);
    });

    async function playFirst() {
      await ready();
      writer = async () => Response.json({ prompt: 'a pier', scenes: [] });
      await act(async () => void (await story!.playScene(CARD)));
      await autosave();
    }
    it(`${page}: an account that may not use storage (403): a first scene, and Start over, without waiting`, async () => {
      openBrowser(await without(await begin()));
      refusedWith = 403;
      await load();
      await openLink(element);
      assert.ok(!waiting());
      assert.equal(line(), null);
      await playFirst();
      assert.deepEqual(shown(), [CARD.blurb]);
      assert.deepEqual(wordsOf(listed()), [CARD.blurb], 'saved in this browser');
      await act(async () => story!.restartStory());
      await settled();
      assert.deepEqual(shown(), []);
    });
    for (const status of [401, 500])
      it(`${page}: storage answers ${status}: that is no answer, a first scene waits`, async () => {
        openBrowser(await without(await begin()));
        refusedWith = status;
        await load();
        await openLink(element);
        await playFirst();
        assert.deepEqual(shown(), []);
        assert.ok(waiting());
        assert.equal(line(), NO_ANSWER);
      });
  }
});

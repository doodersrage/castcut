/**
 * Two stills of one scene made at the same time: both stay on the scene. And its limit of eight
 * stills and clips: nothing drops out, and one can be removed, with an Undo. The real desk and phone
 * Story hooks with their autosaves, this browser's storage read back as after a reload, and the
 * server's own save and read; the writer and the renderer are stand-ins. All names are made up.
 */
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, afterEach, before, beforeEach, describe, it, mock } from 'node:test';
import { act, createElement, useEffect, useMemo, type ReactElement } from 'react';
import type { Root } from 'react-dom/client';
import {
  applyCharacterRecordFresh,
  createBlankCharacter,
  getCharacter,
  saveCharacters,
  type CharacterRecord,
} from '../character/os';
import {
  clearSystemTrayMessages,
  getSystemTrayMessages,
  rememberToastPreference,
} from '../app/system-tray-messages';
import { roleplayWatchPlaylist } from '../film/character-film';
import { DEFAULT_ROLEPLAY_TOOL_CACHE, type RoleplayToolCache } from '../play/settings';
import { storyBeatKey as sceneKey } from '../play/pose-targets';
import { savePromptHistoryStore } from '../prompt/history';
import { loadComfyGallery, saveComfyGallery } from '../gallery/comfyui-gallery';
import {
  forgetStillsWrittenHereForTest,
  storyBeatAwaitsRewrite,
  storyBeatTextLocked,
} from '../../hooks/roleplay/story-beat-edit';
import type { ComfyGalleryEntry } from '../gallery/comfyui-gallery-entry';
import {
  invalidateSettingsCache,
  loadSettingsCache,
  loadToolSettings,
  saveSharedSettings,
} from '../settings/cache';
import { markSettingsNotSyncedWithServer } from '../settings/push-flush';
import { flushBrowserStorageNow, resetBrowserStorageCache, writeBrowserValue } from '../storage/browser-storage';
import { pullNamespaceFromServer, resetServerStorageFingerprints } from '../storage/sync';
import {
  patchRoleplayStoryBeat,
  roleplayClipTakes,
  roleplayStillTakes,
  withRoleplayTakeChecks,
  type RoleplayStoryBeat,
} from './roleplay';
import {
  getRoleplayLibrarySession,
  saveRoleplayLibrary,
  type RoleplayLibrarySession,
} from './roleplay-library';

const router = { push() {}, replace() {}, prefetch() {} };
// There is no video element here to read a frame from.
const aFrame = async () => new Blob(['frame'], { type: 'image/jpeg' });
let lastFrame: () => Promise<Blob> = aFrame;
mock.module('../video/last-frame', {
  namedExports: {
    extractVideoLastFrame: () => lastFrame(),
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
const CAST = 'lead-0';
const SESSION = `cast-${CAST}`;
const NAMES = ['Lead 0', 'Lead 1'];

type Desk = typeof import('../../hooks/useRoleplayToolOrchestration').useRoleplayToolOrchestration;
type Phone = typeof import('../../hooks/useMobilePlayToolOrchestration').useMobilePlayToolOrchestration;
type Story = {
  story: RoleplayStoryBeat[];
  updateToolSettings: (patch: Partial<RoleplayToolCache>) => void;
  beatEdit: ReturnType<Desk>['beatEdit'];
  queueBeat: ReturnType<Desk>['beatQueue']['queueBeat'];
  pickStill: (beat: RoleplayStoryBeat, index: number) => void;
  pickClip: (beat: RoleplayStoryBeat, index: number) => void;
  retryClip: (beat: RoleplayStoryBeat) => void;
  extendClip: (beat: RoleplayStoryBeat) => void;
  fixArea: ReturnType<Desk>['session']['fixAreaTargetForBeat'];
  error: string | null;
};
let useDesk: Desk, usePhone: Phone;
let createRoot: typeof import('react-dom/client').createRoot;
let route: typeof import('../../app/api/storage/route');
let sync: typeof import('../storage/auto-storage-sync');
let root: Root | null = null;
let story: Story | null = null;
/** The scene writer's answer. */
let writer: (body: Record<string, unknown>) => Promise<Response> = async () =>
  Response.json({ ok: true });
/** Answers of the row's own, by path. */
const answers = new Map<string, (body: Record<string, unknown>) => Promise<Response>>();
/** The job number of the next send, once it is given. */
let sender: () => Promise<string | undefined> = async () => 'job-1';
/** The answer to a question on the page. */
let ask: (question: Record<string, unknown>) => boolean = () => assert.fail('nothing is asked');
let dataDir = '';
let keeps = 0;
const previousDataDir = process.env.PROMPT_DATA_DIR;

function DeskStory() {
  const vm = useDesk();
  useEffect(() => {
    story = {
      story: vm.story,
      updateToolSettings: vm.updateToolSettings,
      beatEdit: vm.beatEdit,
      queueBeat: vm.beatQueue.queueBeat,
      pickStill: vm.session.selectStillTake,
      pickClip: vm.session.selectClipTake,
      retryClip: beat => void vm.beatQueue.queueBeatMotion(beat, { retry: true }),
      extendClip: vm.extendBeat,
      fixArea: vm.session.fixAreaTargetForBeat,
      error: vm.error,
    };
  });
  return null;
}

/** The phone page's hooks, joined as MobilePlayToolSections joins them. */
function PhoneStory() {
  const { story: reel, ...vm } = usePhone();
  useEffect(() => {
    story = {
      story: reel,
      updateToolSettings: vm.updateToolSettings,
      beatEdit: vm.beatEdit,
      queueBeat: vm.queueBeat,
      pickStill: vm.selectStillTake,
      pickClip: vm.selectClipTake,
      retryClip: vm.retryClip,
      extendClip: vm.extendBeat,
      fixArea: vm.fixAreaTargetForBeat,
      error: vm.error,
    };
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
const autosave = async () => {
  // Timed, not until quiet: an open Story may save again and again.
  await wait(Math.max(100, 1500 / FAST));
  await settled();
};

async function leave() {
  const open = root;
  root = null;
  story = null;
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
      timers.set(timer, ms);
      return timer;
    },
    setInterval: (run: () => void, ms?: number) => setInterval(run, (ms ?? 0) / FAST).unref(),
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
    querySelector: () => null,
    querySelectorAll: () => [],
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
async function onServer() {
  const extras = await pullNamespaceFromServer<{ roleplayLibrary?: RoleplayLibrarySession[] }>(
    'studio-extras'
  );
  return extras?.roleplayLibrary?.find(entry => entry.id === SESSION);
}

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
  beatCount: OLD.length,
  snapshot: {
    ...DEFAULT_ROLEPLAY_TOOL_CACHE,
    activeSessionId: `cast-lead-${index}`,
    characterName: NAMES[index]!,
    bio: lead(index).bio,
  },
});
const activate = (id: string) =>
  saveSharedSettings({
    ...loadSettingsCache().shared,
    ...applyCharacterRecordFresh(getCharacter(id)!),
  });

/**
 * A link to a Cast's story, that Cast active. With another one active Story goes back to it (#643);
 * what a link does to the saved story then has its own test.
 */
const openLink = (page: () => null, id = CAST) => {
  activate(id);
  return visit(createElement(page), `?character=${id}`);
};

// The page's timers are unref'd; a save that waits on one must not end the run.
let awake: ReturnType<typeof setInterval>;

before(async () => {
  awake = setInterval(() => undefined, 1000);
  dataDir = mkdtempSync(join(tmpdir(), 'castcut-story-stills-'));
  process.env.PROMPT_DATA_DIR = dataDir;
  sync = await import('../storage/auto-storage-sync');
  openBrowser();
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true, BroadcastChannel: undefined });
  const { default: _dialog, ...dialog } = (await import(
    '../../components/ui/ConfirmDialog'
  )) as Record<string, unknown>;
  mock.module('../../components/ui/ConfirmDialog', {
    namedExports: { ...dialog, confirmAction: async (question: never) => ask(question) },
  });
  const { usePromptResultActions: useActions } = await import('../../hooks/usePromptResultActions');
  mock.module('../../hooks/usePromptResultActions', {
    namedExports: {
      usePromptResultActions: (config: never) => {
        const real = useActions(config);
        return useMemo(
          () => ({
            ...real,
            finalizePrompt: async (words: string) => words,
            sendComfyUi: async () => {
              const id = await sender();
              if (id && !loadComfyGallery().some(entry => entry.promptId === id)) addMade(id, 'pending');
              return id;
            },
          }),
          [real]
        );
      },
    },
  });
  route = await import('../../app/api/storage/route');
  globalThis.fetch = (async (input: string | URL, init?: RequestInit) => {
    const url = new URL(String(input), 'http://localhost');
    const method = init?.method?.toUpperCase() ?? 'GET';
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
    const body = typeof init?.body === 'string' ? JSON.parse(init.body) : {};
    if (url.pathname === '/api/roleplay') return writer(body);
    const answer = answers.get(url.pathname);
    if (answer) return answer(body);
    if (url.pathname === '/api/gallery/media/persist')
      return Response.json({ url: '/t', path: 't', originalUrl: `/kept-${(keeps += 1)}`, originalPath: 'o' });
    if (/^\/(made|raw)/.test(url.pathname)) return new Response(new Blob(['x']));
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

beforeEach(() => {
  process.env.PROMPT_DATA_DIR = mkdtempSync(join(dataDir, 'server-'));
  writer = async () => Response.json({ ok: true });
  sender = async () => 'job-1';
  answers.clear();
});
afterEach(async () => {
  await leave();
  sync.cancelScheduledAutoPush();
});

const OLD = ['the pier at dawn', 'the letter'];
const NEW = 'the pier at night, typed after coming back';
const PAGES = [['desk', DeskStory], ['phone', PhoneStory]] as const;
/** A file the renderer made, in the Gallery. */
function addMade(id: string, status: 'pending' | 'completed', more: Partial<ComfyGalleryEntry> = {}) {
  const video = id.includes('clip');
  saveComfyGallery([
    {
      id: `entry-${id}`,
      promptId: id,
      prompt: 'A photo.',
      tool: 'roleplay',
      comfyUrl: 'http://127.0.0.1:8188',
      queuedAt: Date.now(),
      status,
      images:
        status === 'completed'
          ? [{ filename: `${id}.${video ? 'mp4' : 'png'}`, subfolder: '', type: 'output', ...(video ? { format: 'video/mp4' } : {}) }]
          : [],
      ...more,
    } as ComfyGalleryEntry,
    ...loadComfyGallery().filter(entry => entry.promptId !== id),
  ]);
}
/** Its address, as the Gallery gives it. */
const viewOf = (id: string) =>
  `/api/comfyui/view?filename=${id}.${id.includes('clip') ? 'mp4' : 'png'}&subfolder=&type=output&comfyUrl=http%3A%2F%2F127.0.0.1%3A8188`;
type More = Partial<RoleplayStoryBeat>;
const told = (words: string[], of: string, more: More[] = []) =>
  words.map((text, at) => ({
    ...scene(text, at + 1),
    id: `${of}-${at}`,
    castId: of,
    prompt: `A photo of ${text}.`,
    stillStatus: 'completed',
    promptId: `${of}-still-${at}`,
    imageUrl: viewOf(`${of}-still-${at}`),
    ...(at === 1
      ? { clipPromptId: `${of}-clip-1`, clipUrl: viewOf(`${of}-clip-1`), clipStatus: 'completed' }
      : {}),
    ...more[at],
  })) as RoleplayStoryBeat[];

/** Ada's story open on `page`, saved everywhere; Bea has `beas`. */
async function begun(page: () => null, options: { beas?: string[]; more?: More[]; settings?: Partial<RoleplayToolCache> } = {}) {
  openBrowser();
  savePromptHistoryStore([
    { id: 'p', tool: 'flux', prompt: 'a pier', model: 'flux', timestamp: 1 } as never,
  ]);
  saveCharacters([lead(0), lead(1)]);
  const saved = (index: number, words: string[], more?: More[]) => {
    const entry = savedStory(index);
    const of = `lead-${index}`;
    const story = told(words, of, more);
    for (const beat of story) {
      for (const take of roleplayStillTakes(beat)) if (take.promptId && take.stillStatus === 'completed') addMade(take.promptId, 'completed');
      for (const take of roleplayClipTakes(beat)) if (take.clipPromptId && take.clipStatus === 'completed') addMade(take.clipPromptId, 'completed');
    }
    return {
      ...entry,
      snapshot: {
        ...entry.snapshot,
        autoQueue: false,
        ...(page === PhoneStory
          ? { playAs: 'photo', isolateSubject: false, referenceIsolated: true, referenceImageUrl: '/plate.png', referenceImageFilename: 'plate.png', referenceCharacterId: of }
          : {}),
        beatOutput: 'still',
        story,
        ...options.settings,
      },
    } as RoleplayLibrarySession;
  };
  saveRoleplayLibrary([
    saved(0, OLD, options.more),
    ...(options.beas?.length ? [saved(1, options.beas)] : []),
  ]);
  activate(CAST);
  await load();
  await push();
  await openLink(page);
  await autosave();
  await act(async () => story!.updateToolSettings({ autoQueue: false }));
  await autosave();
  await push();
  assert.deepEqual(wordsOf(await onServer()), OLD);
}
const draftNow = () => loadToolSettings('roleplay', DEFAULT_ROLEPLAY_TOOL_CACHE);
type Places = { shown: RoleplayStoryBeat[] | null; draft: RoleplayStoryBeat[]; list: RoleplayStoryBeat[]; server: RoleplayStoryBeat[] };
const brief = (beat: RoleplayStoryBeat) =>
  `${beat.blurb} [${beat.stillStatus ?? '-'}: ${roleplayStillTakes(beat).map(t => (t.promptId ?? t.stillStatus) + (t.promptId === beat.promptId ? '*' : ''))} | ${beat.clipStatus ?? '-'}: ${roleplayClipTakes(beat).map(t => (t.clipPromptId ?? t.clipStatus) + (t.clipPromptId === beat.clipPromptId ? '*' : ''))}]`;
async function look(): Promise<Places> {
  await flushBrowserStorageNow();
  const draft = draftNow();
  const places = {
    shown: story ? structuredClone(story.story) : null,
    draft: draft.activeSessionId === SESSION || !draft.activeSessionId ? (draft.story ?? []) : [],
    list: listed()?.snapshot.story ?? [],
    server: (await onServer())?.snapshot.story ?? [],
  };
  return places;
}
/** Long enough for what an open page looks at every second, and for its save. */
async function fiveSeconds() {
  await wait(5000 / FAST);
  await autosave();
  await push();
}
/** Right after, once Story has saved, and after a reload. */
async function looks(page: () => null, check: (places: Places, when: string) => void, options: { reopen?: boolean } = {}) {
  const wrong: string[] = [];
  const note = (places: Places, when: string) => {
    try {
      check(places, when);
    } catch (error) {
      wrong.push(`${when}: ${(error as Error).message.split('\n').slice(0, 14).join('\n')}`);
    }
  };
  await push();
  const now = await look();
  // An open Story saves to the list 0.9 s later.
  note(story ? ({ shown: now.shown, draft: now.draft, list: null, server: null } as never) : now, 'right after');
  await fiveSeconds();
  note(await look(), '5 s later');
  await reload();
  if (options.reopen !== false) {
    await openLink(page);
    await autosave();
    await push();
  }
  note(await look(), 'after a reload');
  assert.equal(wrong.length, 0, wrong.join('\n'));
}
function held<T>() {
  let open!: (value: T) => void;
  const answer = new Promise<T>(done => (open = done));
  return { answer, open };
}
const second = () => story!.story.find(beat => beat.id === `${CAST}-1`)!;

const stills = (beat: RoleplayStoryBeat) =>
  roleplayStillTakes(beat).map(take => take.promptId ?? '');
const inAll = (places: Places) =>
  Object.entries(places).filter(([, beats]) => beats !== null) as [string, RoleplayStoryBeat[]][];
const OWN = `${CAST}-still-1`;

/** What makes a still from the scene's still. Started, and ended by `end()`. */
const TOOLS: Record<string, () => { done: Promise<unknown>; end: () => void }> = {
  upscale: () => {
    const big = held<Response>();
    const job = { id: 'up-1', tool: 'upscale', status: 'running', done: 0, total: 1, note: '', startedAt: 1 };
    answers.set('/api/still/upscale', async () => Response.json({ job }));
    answers.set('/api/clip/jobs', () => big.answer.then(answer => answer.clone()));
    return {
      done: story!.beatEdit.media.upscale(second()),
      end: () =>
        big.open(Response.json({ job: { ...job, status: 'completed', url: '/made-big.png' } })),
    };
  },
  relight: () => {
    const lit = held<Response>();
    answers.set('/api/still/relight', () => lit.answer);
    return {
      done: story!.beatEdit.media.relight(second(), 'dusk'),
      end: () => lit.open(Response.json({ url: '/made-lit.png' })),
    };
  },
  sketch: () => {
    const file = held<void>();
    answers.set('/api/gallery/media/persist', async () => {
      await file.answer;
      keeps += 1;
      return Response.json({ url: '/t', path: 't', originalUrl: `/kept-${keeps}`, originalPath: 'o' });
    });
    return {
      done: story!.beatEdit.media.applySketch(second(), '/made-sketch.png'),
      end: () => file.open(),
    };
  },
};
/** Its still on the scene, known by its job's name. */
const made = (tool: string, beat: RoleplayStoryBeat) =>
  stills(beat).find(id => id.startsWith(`${tool}-`));

async function startTool(tool: string) {
  let run!: ReturnType<(typeof TOOLS)[string]>;
  let over = false;
  let said: unknown;
  await act(async () => {
    run = TOOLS[tool]!();
    void run.done.then(note => (said = note)).finally(() => (over = true));
  });
  await settled();
  /** What the scene's card says once it ends: null when the still is on the scene. */
  return async (fits = true) => {
    await act(async () => run.end());
    await until(() => over, `the end of ${tool}`);
    await settled();
    // The Gallery is done with the picture it was given.
    await act(async () =>
      saveComfyGallery(
        loadComfyGallery().map(({ adultCheck: _done, ...entry }) => entry as ComfyGalleryEntry)
      )
    );
    await settled();
    assert.equal(Boolean(made(tool, second())), fits, `${tool} on the scene as it ends`);
    return said;
  };
}
/** The scene's words are changed and "Write and queue again" is pressed; the writer is asked. */
async function rewrite() {
  await act(async () =>
    assert.ok(story!.beatEdit.saveBeatText(second(), { title: second().title, blurb: NEW }))
  );
  assert.ok(storyBeatAwaitsRewrite(second()), 'the button is there');
  const words = held<Response>();
  writer = () => words.answer;
  sender = async () => 'job-new';
  let over = false;
  await act(async () => void story!.beatEdit.rewriteBeat(second()).finally(() => (over = true)));
  await settled();
  assert.equal(second().stillStatus, 'writing');
  return async (works: boolean) => {
    await act(async () =>
      words.open(
        works
          ? Response.json({ prompt: 'She reads, soft light.' })
          : Response.json({ error: 'No writer.' }, { status: 500 })
      )
    );
    await until(() => over, 'the end of the writing');
    await settled();
  };
}
/** "Play another still", until its job number is there. */
async function another() {
  const job = held<string>();
  sender = () => job.answer;
  let over = false;
  await act(async () => void story!.queueBeat(second(), { retry: true }).finally(() => (over = true)));
  await settled();
  assert.equal(second().stillStatus, 'writing');
  return async () => {
    await act(async () => job.open('job-new'));
    await until(() => over, 'the job number');
    await settled();
  };
}
const finished = async () => {
  await act(async () => addMade('job-new', 'completed'));
  await settled();
};
const MADE: Record<string, string> = {
  upscale: 'the upscaled one',
  relight: 'the relit one',
  sketch: 'the sketch',
};
const eight = Array.from({ length: 8 }, (_, at) => ({
  promptId: `old-${at}`,
  imageUrl: viewOf(`old-${at}`),
  stillStatus: 'completed' as const,
}));
const withStills = (count: number): More[] => [
  {},
  {
    stillTakes: eight.slice(0, count),
    stillTakeIndex: count - 1,
    promptId: `old-${count - 1}`,
    imageUrl: viewOf(`old-${count - 1}`),
  },
];
/** On the page, in the draft, in the list and on the server; later; and after a reload. */
const everywhere = (page: () => null, check: (beat: RoleplayStoryBeat, where: string) => void) =>
  looks(page, places => {
    for (const [where, beats] of inAll(places))
      check(beats[1]!, `${where}: ${brief(beats[1]!)}`);
  });

for (const [name, page] of PAGES)
  describe(`${name} Story: two stills of one scene at the same time`, () => {
    for (const tool of Object.keys(TOOLS)) {
      for (const works of [true, false])
        it(`${tool} ends while the scene is written again; the writing ${works ? 'works' : 'fails'}`, async () => {
          await begun(page);
          const end = await startTool(tool);
          const written = await rewrite();
          await end();
          assert.ok(storyBeatTextLocked(second()), 'still being written');
          await written(works);
          if (works) await finished();
          await everywhere(page, (beat, where) => {
            assert.deepEqual(
              stills(beat).map(id => (id === made(tool, beat) ? tool : id)).sort(),
              [OWN, ...(works ? ['job-new'] : []), tool].sort(),
              where
            );
            assert.equal(beat.promptId, made(tool, beat), `the last one made is shown, ${where}`);
            assert.equal(beat.stillStatus, 'completed', where);
            assert.equal(storyBeatAwaitsRewrite(beat), !works, where);
            assert.equal(storyBeatTextLocked(beat), false, where);
          });
        });
      for (const how of ['written again', 'another still'])
        it(`${tool} ends after a new still is there: ${how}`, async () => {
          await begun(page);
          const end = await startTool(tool);
          if (how === 'another still') await (await another())();
          else await (await rewrite())(true);
          await finished();
          assert.deepEqual(stills(second()), [OWN, 'job-new']);
          await end();
          await everywhere(page, (beat, where) =>
            assert.deepEqual(stills(beat), [OWN, 'job-new', made(tool, beat)], where)
          );
        });
      it(`${tool} ends while another still is sent`, async () => {
        await begun(page);
        const end = await startTool(tool);
        const send = await another();
        await end();
        await send();
        await finished();
        await everywhere(page, (beat, where) =>
          assert.deepEqual(stills(beat), [OWN, 'job-new', made(tool, beat)], where)
        );
      });
    }

    for (const works of [true, false])
      it(`a still picked while the scene is written; the writing ${works ? 'works' : 'fails'}`, async () => {
        await begun(page, { more: withStills(2) });
        const written = await rewrite();
        await act(async () => story!.pickStill(second(), 0));
        assert.equal(second().promptId, 'old-0');
        await written(works);
        if (works) await finished();
        await everywhere(page, (beat, where) => {
          assert.equal(beat.promptId, 'old-0', where);
          assert.equal(beat.stillTakePinned, true, where);
          assert.deepEqual(stills(beat), ['old-0', 'old-1', ...(works ? ['job-new'] : [])], where);
        });
      });

    it('a face score that comes while the scene is written; the writing fails', async () => {
      await begun(page, { more: withStills(2) });
      const written = await rewrite();
      const faceMatch = { imageUrl: viewOf('old-0'), similarity: 0.61 } as never;
      await act(async () =>
        story!.updateToolSettings({
          story: patchRoleplayStoryBeat(story!.story, second(), {
            stillTakes: withRoleplayTakeChecks(second(), viewOf('old-0'), { faceMatch }),
          }),
        })
      );
      await written(false);
      await everywhere(page, (beat, where) => {
        assert.equal(beat.promptId, 'old-1', where);
        const [first, last] = roleplayStillTakes(beat);
        assert.equal(first?.faceMatch?.similarity, 0.61, where);
        assert.equal(last?.promptId, 'old-1', where);
      });
    });

    it('six stills: the upscaled and the new one both fit', async () => {
      await begun(page, { more: withStills(6) });
      const end = await startTool('upscale');
      const written = await rewrite();
      assert.equal(await end(), null);
      await written(true);
      await finished();
      await everywhere(page, (beat, where) =>
        assert.deepEqual(
          stills(beat),
          [...eight.slice(0, 6).map(take => take.promptId), 'job-new', made('upscale', beat)],
          where
        )
      );
    });

    for (const tool of Object.keys(TOOLS))
      it(`seven stills: the new one has the last place, and ${tool} is only in the Gallery`, async () => {
        await begun(page, { more: withStills(7) });
        const end = await startTool(tool);
        const written = await rewrite();
        const known = new Set(loadComfyGallery().map(entry => entry.promptId));
        assert.equal(
          await end(false),
          `“Scene 2” already has 8 stills, so ${MADE[tool]} was not added to the scene. It's in the Gallery.`
        );
        const kept = loadComfyGallery().filter(entry => !known.has(entry.promptId));
        assert.deepEqual(kept.map(entry => entry.derivedKind), [tool], 'the Gallery has it');
        await written(true);
        await finished();
        await everywhere(page, (beat, where) =>
          assert.deepEqual(
            stills(beat),
            [...eight.slice(0, 7).map(take => take.promptId), 'job-new'],
            where
          )
        );
      });

    for (const count of [1, 7])
      it(`an upscale kept while its page was gone, ${count} stills, the scene being written again`, async () => {
        await begun(page, { more: withStills(count) });
        const source = second().imageUrl!;
        const written = await rewrite();
        await act(async () => addMade('upscale-9', 'completed'));
        await act(async () => {
          writeBrowserValue('castcut-clip-jobs-v1', [
            {
              jobId: 'up-9',
              tool: 'upscale',
              label: 'Upscale to 4K',
              body: null,
              keep: { media: 'still', kind: 'upscale', prompt: 'Upscale to 4K', tool: 'roleplay' },
              owner: { feature: 'story', ref: sceneKey(second()) },
              source,
              state: 'kept',
              kept: { url: '/kept-up.png', promptId: 'upscale-9' },
              at: Date.now(),
            },
          ]);
          window.dispatchEvent(new Event('castcut-clip-jobs-updated'));
        });
        await settled();
        const old = eight.slice(0, count).map(take => take.promptId);
        const said = getSystemTrayMessages().filter(entry => /already has 8 stills/.test(entry.text));
        assert.equal(said.length, count === 7 ? 1 : 0, 'said once, only when it has no room');
        await written(false);
        await everywhere(page, (beat, where) =>
          assert.deepEqual(stills(beat), count === 7 ? old : [...old, 'upscale-9'], where)
        );
      });

    it('Story left and opened again while the scene is written, after an upscale ended', async () => {
      await begun(page);
      const end = await startTool('upscale');
      await rewrite();
      await end();
      await fiveSeconds();
      await leave();
      await openLink(page);
      await autosave();
      assert.ok(storyBeatTextLocked(second()), 'this tab still writes it');
    });

    for (const works of [true, false])
      it(`another Cast's story opened while the scene is written, after an upscale ended; the writing ${works ? 'works' : 'fails'}`, async () => {
        await begun(page, { beas: ['the lamp'] });
        const end = await startTool('upscale');
        const written = await rewrite();
        await end();
        await fiveSeconds();
        await openLink(page, 'lead-1');
        await written(works);
        await autosave();
        await openLink(page);
        await autosave();
        assert.equal(storyBeatTextLocked(second()), false, brief(second()));
        // Its words are kept when they came; the still isn't sent for a Cast that isn't active.
        assert.equal(storyBeatAwaitsRewrite(second()), !works, 'it can be written again');
        assert.equal(Boolean(second().prompt?.includes('She reads, soft light.')), works);
        assert.equal(texts().filter(text => text.includes('was not sent')).length, works ? 1 : 0);
        assert.deepEqual(stills(second()), [OWN, made('upscale', second())]);
      });

    for (const left of [false, true])
      it(`a clip that continues another scene's can't read its last frame${left ? ", another Cast's story opened meanwhile" : ''}: it isn't left waiting`, async () => {
        await begun(page, { beas: ['the lamp', 'the stairs'] });
        // A scene with a still only: it goes on from the clip there is.
        const first = () => story!.story.find(beat => beat.id === `${CAST}-0`)!;
        // The first page of a run may have begun its clip by itself, before the set-up turned that off.
        await act(async () =>
          story!.updateToolSettings({
            story: story!.story.map(beat =>
              beat.id === first().id
                ? { ...beat, clipStatus: undefined, clipPromptId: undefined, clipUrl: undefined, clipTakes: undefined, clipTakeIndex: undefined }
                : beat
            ),
          })
        );
        let fail: ((reason: Error) => void) | null = null;
        lastFrame = () => new Promise((_, no) => (fail = no));
        try {
          await act(async () => story!.extendClip(first()));
          await until(() => fail !== null, "the clip's frame is read");
          assert.equal(first().clipStatus, 'writing');
          await autosave();
          if (left) await openLink(page, 'lead-1');
          const beas = left ? structuredClone(story!.story) : null;
          await act(async () => fail!(new Error('The clip has no last frame.')));
          await autosave();
          if (beas) assert.deepEqual(story!.story.map(brief), beas.map(brief), 'the open story');
          const there = listed()!.snapshot.story!.find(beat => beat.id === `${CAST}-0`)!;
          assert.equal(there.clipStatus, 'error', brief(there));
          if (left) await openLink(page);
          await autosave();
          assert.equal(first().clipStatus, 'error', brief(first()));
          assert.equal(second().clipStatus, 'completed', brief(second()));
        } finally {
          lastFrame = aFrame;
        }
      });

    it('a job under way behind another still stays after a reload', async () => {
      const slow = `job-slow-${name}`;
      await begun(page, { more: withStills(2) });
      const written = await rewrite();
      sender = async () => slow;
      await written(true);
      await act(async () => story!.pickStill(second(), 0));
      assert.ok(storyBeatTextLocked(second()), 'its job is under way');
      await fiveSeconds();
      forgetStillsWrittenHereForTest();
      await reload();
      await openLink(page);
      await autosave();
      assert.deepEqual(stills(second()), ['old-0', 'old-1', slow]);
      assert.ok(storyBeatTextLocked(second()), 'still under way');
      await act(async () => addMade(slow, 'completed'));
      await settled();
      assert.deepEqual(stills(second()), ['old-0', 'old-1', slow]);
      assert.equal(second().promptId, 'old-0', 'the one picked stays shown');
      assert.equal(storyBeatTextLocked(second()), false);
    });

    it('the page is closed while the scene is written, after an upscale ended', async () => {
      await begun(page);
      const end = await startTool('upscale');
      await rewrite();
      await end();
      await fiveSeconds();
      forgetStillsWrittenHereForTest();
      await reload();
      await openLink(page);
      await autosave();
      assert.equal(storyBeatTextLocked(second()), false, brief(second()));
      assert.ok(storyBeatAwaitsRewrite(second()), 'it can be written again');
      assert.deepEqual(stills(second()), [OWN, made('upscale', second())]);
    });
  });

const clips = (beat: RoleplayStoryBeat) =>
  roleplayClipTakes(beat).map(take => take.clipPromptId ?? '');
const eightClips = Array.from({ length: 8 }, (_, at) => ({
  clipPromptId: `clip-${at}`,
  clipUrl: viewOf(`clip-${at}`),
  clipStatus: 'completed' as const,
}));
const withClips = (count: number): More[] => [
  {},
  { clipTakes: eightClips.slice(0, count), clipTakeIndex: count - 1, ...eightClips[count - 1] },
];
const ALL = eight.map(take => take.promptId);
const without = (list: string[], at: number) => list.filter((_, index) => index !== at);
const texts = () => getSystemTrayMessages().map(message => message.text);
/** What is removed, and its Undo. */
async function remove(kind: 'still' | 'clip', seen = second()) {
  clearSystemTrayMessages();
  await act(async () => void (await story!.beatEdit.removeTake(seen, kind)));
  const said = texts();
  const undo = getSystemTrayMessages().find(message => message.actionLabel === 'Undo')?.onAction;
  return { said, undo: undo && (() => act(async () => undo())) };
}
const pick = (index: number) => act(async () => story!.pickStill(second(), index));
const CLIP_TOOLS: Record<string, () => Promise<unknown>> = {
  finish: () => story!.beatEdit.media.finish(second()),
  realism: () => story!.beatEdit.media.realism(second()),
  restyle: () => story!.beatEdit.media.restyle(second(), {} as never),
  moves: () => story!.beatEdit.media.moves(second(), new Blob(['v']), {}),
  dance: () => story!.beatEdit.media.dance(second(), new Blob(['m']), { style: 'a', amplitude: 'b' }),
  'lip-sync': () => story!.beatEdit.media.lipSync(second(), new Blob(['a'])),
  'add sound': () => story!.beatEdit.voiceBeatClip(second()),
  'make it 30 s': () => story!.beatEdit.extendBeatClip(second()),
};
/** Every request that would start work, by its path. */
function watchWork() {
  const asked: string[] = [];
  const real = globalThis.fetch;
  globalThis.fetch = (async (input: string | URL, init?: RequestInit) => {
    const { pathname } = new URL(String(input), 'http://localhost');
    if (/^\/api\/(clip|still|roleplay|clip-voice)/.test(pathname)) asked.push(pathname);
    return real(input as never, init);
  }) as typeof fetch;
  let sent = 0;
  sender = async () => `job-${(sent += 1)}`;
  return () => {
    globalThis.fetch = real;
    return [...asked, ...(sent ? ['a job was sent'] : [])];
  };
}
/** The clip as it comes from the server, ended by `end()`. */
function slowClip(tool: 'finish' | 'sound' | 'longer') {
  const file = held<Response>();
  let done: Promise<string | null>;
  if (tool === 'finish') {
    const job = { id: 'fin-1', tool, status: 'running', done: 0, total: 1, note: '', startedAt: 1 };
    answers.set('/api/clip/finish', async () => Response.json({ job }));
    answers.set('/api/clip/jobs', () => file.answer.then(answer => answer.clone()));
    done = story!.beatEdit.media.finish(second());
    return { done, end: () => file.open(Response.json({ job: { ...job, status: 'completed', url: '/made-fin-clip.mp4' } })) };
  }
  if (tool === 'sound') {
    answers.set('/api/clip-voice', () => file.answer);
    done = story!.beatEdit.voiceBeatClip(second());
    return { done, end: () => file.open(Response.json({ url: '/made-voice-clip.mp4' })) };
  }
  const job = { id: 'long-1', status: 'running', done: 0, total: 2 };
  let polled = false;
  answers.set('/api/clip/extend', async () => {
    if (!polled) {
      polled = true;
      return Response.json({ job });
    }
    return (await file.answer).clone();
  });
  done = story!.beatEdit.extendBeatClip(second());
  return { done, end: () => file.open(Response.json({ job: { ...job, status: 'completed', url: '/made-long-clip.mp4' } })) };
}
const CLIP_SAID = { finish: 'the new one', sound: 'the one with sound', longer: 'the longer one' };

for (const [name, page] of PAGES)
  describe(`${name} Story: a scene has eight stills and eight clips`, () => {
    afterEach(() => {
      rememberToastPreference(true);
      clearSystemTrayMessages();
    });

    for (const ends of [true, false])
      it(`eight stills, the oldest chosen: another one is refused, and none goes; the job ${ends ? 'would work' : 'would fail'}`, async () => {
        await begun(page, { more: withStills(8) });
        await pick(0);
        const work = watchWork();
        if (!ends) sender = async () => undefined;
        await act(async () => void (await story!.queueBeat(second(), { retry: true })));
        await settled();
        assert.equal(story!.error, 'This scene has 8 stills. Remove one first.');
        assert.deepEqual(work(), []);
        await everywhere(page, (beat, where) => {
          assert.deepEqual(stills(beat), ALL, where);
          assert.equal(beat.promptId, 'old-0', where);
        });
      });

    for (const ends of [true, false])
      it(`eight clips, the oldest chosen: "Play another clip" is refused, and none goes; the job ${ends ? 'would work' : 'would fail'}`, async () => {
        await begun(page, { more: withClips(8) });
        await act(async () => story!.pickClip(second(), 0));
        const work = watchWork();
        if (!ends) sender = async () => undefined;
        await act(async () => story!.retryClip(second()));
        await settled();
        const all = eightClips.map(take => take.clipPromptId);
        assert.deepEqual(clips(second()), all, 'nothing dropped out');
        assert.equal(second().clipPromptId, 'clip-0');
        assert.equal(story!.error, 'This scene has 8 clips. Remove one first.');
        assert.deepEqual(work(), [], 'nothing was sent');
        await everywhere(page, (beat, where) => {
          assert.deepEqual(clips(beat), all, where);
          assert.equal(beat.clipPromptId, 'clip-0', where);
        });
      });

    it('eight stills: nothing that would add one starts', async () => {
      await begun(page, { more: withStills(8) });
      const work = watchWork();
      const FULL = 'This scene has 8 stills. Remove one first.';
      await act(async () => {
        assert.equal(await story!.beatEdit.media.upscale(second()), FULL);
        assert.equal(await story!.beatEdit.media.relight(second(), 'dusk'), FULL);
      });
      assert.equal(story!.fixArea(second()), null);
      await act(async () =>
        assert.ok(story!.beatEdit.saveBeatText(second(), { title: second().title, blurb: NEW }))
      );
      await act(async () => void (await story!.beatEdit.rewriteBeat(second())));
      assert.equal(story!.error, FULL);
      assert.ok(storyBeatAwaitsRewrite(second()), 'it can still be written again');
      assert.deepEqual(work(), []);
      await everywhere(page, (beat, where) => assert.deepEqual(stills(beat), ALL, where));
    });

    it('eight clips: nothing that would add one starts', async () => {
      await begun(page, { more: withClips(8) });
      const work = watchWork();
      const FULL = 'This scene has 8 clips. Remove one first.';
      for (const [tool, start] of Object.entries(CLIP_TOOLS))
        await act(async () => assert.equal(await start(), FULL, tool));
      await act(async () => story!.retryClip(second()));
      await settled();
      assert.equal(story!.error, FULL);
      assert.deepEqual(work(), []);
      await everywhere(page, (beat, where) =>
        assert.deepEqual(clips(beat), eightClips.map(take => take.clipPromptId), where)
      );
    });

    for (const [at, next] of [[7, 6], [3, 3], [0, 0]] as const)
      it(`still ${at + 1} of eight is removed: it stays gone, and a new one can be made`, async () => {
        await begun(page, { more: withStills(8) });
        await pick(at);
        const { said } = await remove('still');
        assert.deepEqual(said, [`Removed still ${at + 1} from “Scene 2”. It stays in the Gallery.`]);
        const left = without(ALL, at);
        await everywhere(page, (beat, where) => {
          assert.deepEqual(stills(beat), left, where);
          assert.equal(beat.promptId, left[next], where);
          assert.equal(beat.imageUrl, viewOf(left[next]!), where);
          assert.equal(beat.stillTakePinned, true, where);
        });
        await (await another())();
        await finished();
        assert.deepEqual(stills(second()), [...left, 'job-new']);
      });

    it('a clip is removed: the next one shows, with nothing of the one that went', async () => {
      await begun(page, { more: withClips(8) });
      await act(async () => story!.pickClip(second(), 2));
      const first = second().at;
      await act(async () =>
        story!.updateToolSettings({
          story: patchRoleplayStoryBeat(story!.story, second(), { clipRenderPromptId: 'render-2' }),
        })
      );
      const { said, undo } = await remove('clip');
      assert.deepEqual(said, ['Removed clip 3 from “Scene 2”. It stays in the Gallery.']);
      assert.equal(second().clipPromptId, 'clip-3');
      assert.equal(second().clipRenderPromptId, undefined);
      await undo!();
      assert.deepEqual(clips(second()), eightClips.map(take => take.clipPromptId));
      assert.equal(second().clipPromptId, 'clip-2');
      assert.equal(second().clipRenderPromptId, 'render-2');
      assert.equal(second().at, first);
      await remove('clip');
      await everywhere(page, (beat, where) => {
        assert.equal(beat.clipPromptId, 'clip-3', where);
        assert.deepEqual(clips(beat), without(eightClips.map(take => take.clipPromptId), 2), where);
      });
    });

    it('a finished still is shown next, not a failed one', async () => {
      const [a, b, c] = eight;
      const failed = { promptId: 'failed-1', stillStatus: 'error' as const };
      await begun(page, {
        more: [{}, { stillTakes: [a!, b!, failed, c!], stillTakeIndex: 1, ...b! }],
      });
      await remove('still');
      assert.deepEqual(stills(second()), ['old-0', 'failed-1', 'old-2']);
      assert.equal(second().promptId, 'old-0');
      await pick(1);
      const { said } = await remove('still');
      assert.deepEqual(said, ['Removed still 2 from “Scene 2”.'], 'it has no picture to stay');
      assert.deepEqual(stills(second()), ['old-0', 'old-2']);
    });

    it('Undo at once: it is back in its place, and shown', async () => {
      await begun(page, { more: withStills(4) });
      await pick(1);
      const { undo } = await remove('still');
      await undo!();
      await undo!();
      await everywhere(page, (beat, where) => {
        assert.deepEqual(stills(beat), ALL.slice(0, 4), where);
        assert.equal(beat.promptId, 'old-1', where);
      });
    });

    it('Undo after another still was made: both are there', async () => {
      await begun(page, { more: withStills(4) });
      await pick(1);
      const { undo } = await remove('still');
      await (await another())();
      await finished();
      await undo!();
      await everywhere(page, (beat, where) => {
        assert.deepEqual(stills(beat), [...ALL.slice(0, 4), 'job-new'], where);
        assert.equal(beat.promptId, 'old-1', where);
      });
    });

    it('Undo while another clip is sent: both are there', async () => {
      await begun(page, { more: withClips(3) });
      const { undo } = await remove('clip');
      const job = held<string>();
      sender = () => job.answer;
      await act(async () => story!.retryClip(second()));
      await settled();
      assert.equal(second().clipStatus, 'writing');
      await undo!();
      await act(async () => job.open('clip-new'));
      await until(() => second().clipStatus === 'queued', 'the new clip in the queue');
      assert.deepEqual(clips(second()), ['clip-0', 'clip-1', 'clip-2', 'clip-new']);
      assert.equal(second().clipPromptId, 'clip-new');
    });

    it('Undo when the scene is full again: nothing drops out', async () => {
      await begun(page, { more: withStills(8) });
      const { undo } = await remove('still');
      await (await another())();
      await finished();
      clearSystemTrayMessages();
      await undo!();
      assert.deepEqual(texts(), [
        "“Scene 2” already has 8 stills, so this one was not put back. It's in the Gallery.",
      ]);
      await everywhere(page, (beat, where) =>
        assert.deepEqual(stills(beat), [...ALL.slice(0, 7), 'job-new'], where)
      );
    });

    it('Undo when the scene is gone', async () => {
      await begun(page, { more: withStills(3) });
      const { undo } = await remove('still');
      const first = story!.story.slice(0, 1);
      await act(async () => story!.updateToolSettings({ story: first }));
      clearSystemTrayMessages();
      await undo!();
      assert.deepEqual(texts(), [
        "Couldn't put the still back: its scene is gone. It's in the Gallery.",
      ]);
      assert.equal(story!.story.length, 1);
    });

    it("Undo with another Cast's story open: that story stays as it is", async () => {
      await begun(page, { beas: ['the lamp'], more: withStills(3) });
      const { undo } = await remove('still');
      await autosave();
      await openLink(page, 'lead-1');
      const beas = structuredClone(story!.story);
      clearSystemTrayMessages();
      await undo!();
      await autosave();
      assert.ok(
        texts().includes("Couldn't put the still back: another story is open. It's in the Gallery."),
        texts().join('\n')
      );
      assert.deepEqual(story!.story, beas);
      assert.deepEqual(stills(listed()!.snapshot.story![1]!), ALL.slice(0, 2));
    });

    it('Undo after Story was left, and after it was opened again', async () => {
      await begun(page, { more: withStills(3) });
      const { undo } = await remove('still');
      await autosave();
      await leave();
      await undo!();
      await openLink(page);
      await autosave();
      assert.deepEqual(stills(second()), ALL.slice(0, 3));
      const again = await remove('still');
      await autosave();
      await openLink(page);
      await again.undo!();
      await everywhere(page, (beat, where) => assert.deepEqual(stills(beat), ALL.slice(0, 3), where));
    });

    it('the only still and the only clip stay, and nothing starts', async () => {
      await begun(page, { settings: { beatOutput: 'still-and-clip' } as never });
      await act(async () => story!.updateToolSettings({ autoQueue: true }));
      await settled();
      const work = watchWork();
      assert.deepEqual((await remove('still')).said, [
        "This is the scene's only still. Play another one first.",
      ]);
      assert.deepEqual((await remove('clip')).said, [
        "This is the scene's only clip. Play another one first.",
      ]);
      await autosave();
      assert.deepEqual(stills(second()), [OWN]);
      assert.deepEqual(clips(second()), [`${CAST}-clip-1`]);
      assert.deepEqual(work(), []);
    });

    for (const what of ['a still is sent', 'a clip is sent', 'an upscale runs'])
      it(`nothing is removed while ${what}`, async () => {
        await begun(page, {
          more: [{}, { ...withStills(3)[1], ...withClips(3)[1] }],
        });
        const seen = second();
        if (what === 'an upscale runs') await startTool('upscale');
        else {
          sender = () => new Promise(() => undefined);
          await act(async () => {
            if (what === 'a still is sent') void story!.queueBeat(second(), { retry: true });
            else story!.retryClip(second());
          });
          await settled();
        }
        assert.equal(story!.beatEdit.atWork(second()), true);
        assert.equal(story!.beatEdit.atWork(story!.story[0]!), false, 'only that scene waits');
        for (const kind of ['still', 'clip'] as const)
          assert.deepEqual((await remove(kind, seen)).said, [
            "Wait until this scene's still or clip is done.",
          ]);
        assert.deepEqual(stills(second()).slice(0, 3), ALL.slice(0, 3));
        assert.deepEqual(clips(second()).slice(0, 3), ['clip-0', 'clip-1', 'clip-2']);
      });

    it("a removed still's Gallery entry is the same before and after", async () => {
      const held = { state: 'withheld', at: 1, reason: 'made up' } as const;
      const [a, b] = eight;
      await begun(page, {
        more: [{}, { stillTakes: [a!, { promptId: 'kept-back', stillStatus: 'error' }, b!], stillTakeIndex: 2, ...b! }],
      });
      await act(async () => addMade('kept-back', 'completed', { adultCheck: held }));
      await settled();
      const entries = () => structuredClone(loadComfyGallery());
      const before = entries();
      await pick(1);
      const { said, undo } = await remove('still');
      assert.deepEqual(said, ['Removed still 2 from “Scene 2”.']);
      await autosave();
      assert.deepEqual(entries(), before);
      await undo!();
      await settled();
      assert.deepEqual(entries(), before);
      assert.equal(second().imageUrl, undefined, 'back as it was, without its picture');
      await pick(0);
      await remove('still');
      assert.deepEqual(entries(), before);
    });

    it('with notices off it asks first, and Cancel changes nothing', async () => {
      await begun(page, { more: withStills(3) });
      rememberToastPreference(false);
      const asked: Array<Record<string, unknown>> = [];
      let answer = false;
      ask = question => {
        asked.push(question);
        return answer;
      };
      await remove('still');
      assert.equal(asked[0]?.title, 'Remove still 3 from “Scene 2”?');
      assert.equal(asked[0]?.body, "It stays in the Gallery. It can't be put back on the scene.");
      assert.deepEqual(stills(second()), ALL.slice(0, 3));
      answer = true;
      await remove('still');
      assert.deepEqual(stills(second()), ALL.slice(0, 2));
    });

    it('a film of this story keeps the scene', async () => {
      await begun(page, { more: [{}, { ...withStills(3)[1], ...withClips(3)[1] }] });
      const shots = () => roleplayWatchPlaylist(story!.story);
      const before = shots();
      await remove('still');
      await remove('clip');
      const after = shots();
      assert.deepEqual(after.map(shot => shot.key), before.map(shot => shot.key));
      assert.equal(after[1]!.url, viewOf('clip-1'), 'it plays the clip shown now');
      await remove('clip');
      await remove('still');
      await remove('clip');
      assert.deepEqual(shots().map(shot => shot.key), before.map(shot => shot.key));
      assert.equal(shots()[1]!.url, viewOf('clip-0'));
    });

    for (const tool of ['finish', 'sound', 'longer'] as const)
      for (const saved of [true, false])
        it(`${tool} ends when the scene has eight clips; the Gallery ${saved ? 'has it' : 'could not save it'}`, async () => {
          await begun(page, { more: withClips(7) });
          let saves = saved;
          const persist = '/api/gallery/media/persist';
          answers.set(persist, async () =>
            saves
              ? Response.json({ url: '/t', path: 't', originalUrl: `/kept-${(keeps += 1)}.mp4`, originalPath: 'o' })
              : Response.json({ error: 'No room.' }, { status: 500 })
          );
          let run!: ReturnType<typeof slowClip>;
          await act(async () => void (run = slowClip(tool)));
          await settled();
          // Another clip of the scene comes meanwhile; the one shown stays shown.
          await act(async () =>
            story!.updateToolSettings({
              story: patchRoleplayStoryBeat(story!.story, second(), { clipTakes: eightClips }),
            })
          );
          const known = new Set(loadComfyGallery().map(entry => entry.promptId));
          const newInGallery = () =>
            loadComfyGallery().filter(entry => !known.has(entry.promptId));
          clearSystemTrayMessages();
          let said: string | null = null;
          await act(async () => {
            run.end();
            said = await run.done;
          });
          const start = `“Scene 2” already has 8 clips, so ${CLIP_SAID[tool]} was not added to the scene`;
          if (saved) {
            assert.equal(said, `${start}. It's in the Gallery.`);
            assert.equal(newInGallery().length, 1);
          } else {
            assert.equal(said, `${start}, and it couldn't be saved to the Gallery either.`);
            assert.equal(newInGallery().length, 0);
            const notice = getSystemTrayMessages().find(message => message.text === said)!;
            assert.equal(notice.sticky, true, 'it stays');
            const press = () => act(async () => {
              notice.buttons![0]!.onClick();
              await new Promise(done => setTimeout(done, 50));
            });
            await press();
            assert.ok(texts().includes(said!), 'not saved yet: the button stays');
            saves = true;
            await press();
            assert.equal(newInGallery().length, 1);
            assert.ok(!texts().includes(said!));
            assert.ok(texts().includes("Saved. It's in the Gallery."));
          }
          await everywhere(page, (beat, where) =>
            assert.deepEqual(clips(beat), eightClips.map(take => take.clipPromptId), where)
          );
        });

    for (const saved of [true, false])
      it(`a fixed area on a scene that got full; the Gallery ${saved ? 'has it' : 'has nothing to file it under'}`, async () => {
        await begun(page, { more: withStills(7) });
        if (!saved) {
          const alone = { promptId: 'not-kept', imageUrl: '/api/comfyui/view?filename=not-kept.png&type=output' };
          const stillTakes = [...eight.slice(0, 6), { ...alone, stillStatus: 'completed' as const }];
          await act(async () =>
            story!.updateToolSettings({
              story: patchRoleplayStoryBeat(story!.story, second(), { stillTakes, ...alone }),
            })
          );
        }
        const target = story!.fixArea(second())!;
        const full = [...roleplayStillTakes(second()), eight[7]!];
        await act(async () =>
          story!.updateToolSettings({
            story: patchRoleplayStoryBeat(story!.story, second(), { stillTakes: full }),
          })
        );
        const image = { filename: 'fixed.png', subfolder: '', type: 'output' };
        const id = `fixed-${name}-${saved}`;
        const use = async () =>
          target.onUse({ promptId: id, imageUrl: viewOf('fixed'), image, seed: 1, originalUrl: '', text: '' });
        const start = '“Scene 2” already has 8 stills, so the fixed one was not added to the scene';
        const message = saved
          ? `${start}. It's in the Gallery.`
          : `${start}, and it couldn't be saved to the Gallery either.`;
        await assert.rejects(use, { message });
        await assert.rejects(use, { message });
        assert.equal(
          loadComfyGallery().filter(entry => entry.promptId === id).length,
          saved ? 1 : 0
        );
        assert.deepEqual(stills(second()), full.map(take => take.promptId));
      });
  });

it('desk Story: a silent clip with a line on a full scene gets no sound by itself, and it says so once', async () => {
  const file = 'quiet-7.webp';
  const silent = {
    ...eightClips[7]!,
    clipPromptId: 'quiet-7',
    clipUrl: `/api/comfyui/view?filename=${file}&subfolder=&type=output`,
  };
  await begun(DeskStory, { more: withClips(8) });
  const work = watchWork();
  clearSystemTrayMessages();
  await act(async () => {
    addMade('quiet-7', 'completed', { images: [{ filename: file, subfolder: '', type: 'output' }] });
    story!.updateToolSettings({
      story: patchRoleplayStoryBeat(story!.story, second(), {
        line: 'Close the door.',
        clipTakes: [...eightClips.slice(0, 7), silent],
        ...silent,
      }),
    });
  });
  await settled();
  const said = texts().filter(text => /the sound was not added/.test(text));
  assert.deepEqual(said, [
    '“Scene 2” already has 8 clips, so the sound was not added. Remove one, then press Add sound.',
  ]);
  assert.deepEqual(work(), []);
  assert.equal(clips(second()).length, 8);
});

/** The scene as another tab saved it, while this page's send is under way. */
const otherTab = (more: More) =>
  act(async () =>
    story!.updateToolSettings({
      story: story!.story.map((beat, at) =>
        at === 1
          ? {
              ...beat,
              stillStatus: 'completed' as const,
              clipPromptId: undefined,
              clipUrl: undefined,
              clipStatus: undefined,
              ...more,
            }
          : beat
      ),
    })
  );

for (const [name, page] of PAGES)
  describe(`${name} Story: another tab changes the scene while one is sent`, () => {
    const SENDS = {
      'another still': { kind: 'still', send: () => void story!.queueBeat(second(), { retry: true }) },
      'written again': {
        kind: 'still',
        send: () => void story!.beatEdit.rewriteBeat(second()),
      },
      'a clip': { kind: 'clip', send: () => story!.retryClip(second()) },
    } as const;
    const listOf = (kind: 'still' | 'clip', beat: RoleplayStoryBeat) =>
      kind === 'still' ? stills(beat) : clips(beat);
    const shownOf = (kind: 'still' | 'clip', beat: RoleplayStoryBeat) =>
      kind === 'still' ? beat.promptId : beat.clipPromptId;
    for (const [what, { kind, send }] of Object.entries(SENDS))
      for (const count of [8, 3])
        for (const works of [true, false])
          it(`${what}, ${count} ${kind}s there now, ${works ? 'sent' : 'not sent'}`, async () => {
            const prefix = kind === 'still' ? 'old' : 'clip';
            const there = Array.from({ length: count }, (_, at) => `${prefix}-${at}`);
            await begun(page);
            if (what === 'written again') {
              await act(async () =>
                assert.ok(story!.beatEdit.saveBeatText(second(), { title: second().title, blurb: NEW }))
              );
              writer = async () => Response.json({ prompt: 'She reads, soft light.' });
            }
            const job = held<string | undefined>();
            let asked = false;
            sender = () => {
              asked = true;
              return job.answer;
            };
            await act(async () => send());
            await until(() => asked, 'the send');
            await settled();
            clearSystemTrayMessages();
            await otherTab((kind === 'still' ? withStills(count) : withClips(count))[1]!);
            await settled();
            assert.deepEqual(listOf(kind, second()), there);
            await act(async () => job.open(works ? 'job-new' : undefined));
            await settled();
            const { title } = second();
            assert.deepEqual(
              texts().filter(text => text.includes('was not added')),
              works && count === 8
                ? [
                    `“${title}” already has 8 ${kind}s, so the new one was not added to the scene. It will be in the Gallery when it's finished.`,
                  ]
                : []
            );
            await everywhere(page, (beat, where) => {
              assert.deepEqual(
                listOf(kind, beat),
                works && count === 3 ? [...there, 'job-new'] : there,
                where
              );
              assert.equal(shownOf(kind, beat), there.at(-1), `the shown one stays, ${where}`);
            });
          });

    for (const works of [true, false])
      it(`Continue ${works ? "takes the shown clip's place" : 'is not sent'}, on a full scene`, async () => {
        const all = eightClips.map(take => take.clipPromptId);
        await begun(page, { more: withClips(8) });
        const job = held<string | undefined>();
        let asked = false;
        sender = () => {
          asked = true;
          return job.answer;
        };
        await act(async () => story!.extendClip(second()));
        await until(() => asked, 'the send');
        await otherTab(withClips(8)[1]!);
        await act(async () => job.open(works ? 'job-new' : undefined));
        await settled();
        await everywhere(page, (beat, where) =>
          assert.deepEqual(clips(beat), works ? [...all.slice(0, 7), 'job-new'] : all, where)
        );
      });
  });

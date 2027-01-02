/**
 * A link to a Cast's story opens that Cast's story, whoever was active (#686). The real desk and
 * phone Story hooks, this browser's storage, the startup load and the server's own save and read.
 * All names are made up.
 */
import assert from 'node:assert/strict';
import type { StoryFirstScene } from '../../hooks/roleplay/useStoryFirstScene';
import StoryOwnScene from '../../components/roleplay/StoryOwnScene';
import { noteStoryListPartial } from '../storage/story-list-complete';
import { resetServerStoriesForTests, storyWaitsForServer } from './roleplay-library';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, afterEach, before, beforeEach, describe, it, mock } from 'node:test';
import { act, createElement, useEffect, type ReactElement } from 'react';
import type { Root } from 'react-dom/client';
import {
  applyCharacterRecord,
  applyCharacterRecordFresh,
  createBlankCharacter,
  getCharacter,
  loadCharacters,
  saveCharacters,
  type CharacterRecord,
} from '../character/os';
import { withCharacterQuery } from '../app/mobile-studio';
import { forgetCastWithStorySession } from '../character/cast-remove';
import { followCastOutfitInSessions } from '../cast/plate-switch';
import { handOffOutfitPicks } from '../fitting/outfit-handoff';
import {
  clearSystemTrayMessages,
  getSystemTrayMessages,
  subscribeSystemTrayMessages,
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
import {
  pullNamespaceFromServer,
  resetServerStorageFingerprints,
  syncNamespaceToServer,
} from '../storage/sync';
import type { RoleplayStoryBeat } from './roleplay';
import {
  deleteRoleplayLibrarySession,
  getRoleplayLibrarySession,
  saveRoleplayLibrary,
  type RoleplayLibrarySession,
} from './roleplay-library';

mock.module('next/navigation', {
  namedExports: {
    useRouter: () => ({ push() {}, replace() {}, prefetch() {} }),
    usePathname: () => '/story',
    useSearchParams: () => new URLSearchParams(),
  },
});

/** Story's timers run this many times faster. */
const FAST = 20;
const NAMES = ['Lead 0', 'Lead 1', 'Lead 2'];

type Desk = typeof import('../../hooks/useRoleplayToolOrchestration').useRoleplayToolOrchestration;
type Phone = typeof import('../../hooks/useMobilePlayToolOrchestration').useMobilePlayToolOrchestration;
type Story = {
  /** The Cast button's. */
  active?: string;
  draft: RoleplayToolCache;
  edit: (patch: Partial<RoleplayToolCache>) => void;
  /** Another Cast becomes the active one: picked on the desk page, elsewhere for the phone's. */
  pick: (id: string) => void | Promise<void>;
  wardrobe: ReturnType<Desk>['wardrobe'];
  /** "Or write what happens next": its text, and its button. */
  box: { value: string; onChange: (event: { target: { value: string } }) => void };
  playBox: { disabled: boolean; onClick: () => void };
};
let useDesk: Desk, usePhone: Phone;
let createRoot: typeof import('react-dom/client').createRoot;
let route: typeof import('../../app/api/storage/route');
let sync: typeof import('../storage/auto-storage-sync');
let root: Root | null = null;
let story: Story | null = null;
/** The server can't be reached. */
let serverDown = false;
/** Every request takes this long, in real ms. */
let lateBy = 0;
/** The server answers a read once this is done. */
let serverSlow: Promise<void> | null = null;
/** Every message about a scene not kept, by its id: they go again after a while. */
const notices = new Map<string, string>();
subscribeSystemTrayMessages(() => {
  for (const { id, text } of getSystemTrayMessages()) notices.set(id, text);
});
/** The app's own addresses a test answers itself. */
const answers = new Map<string, () => Response | Promise<Response>>();
const said = () => [...notices.values()].filter(text => text.includes("wasn't written yet"));
let dataDir = '';
const previousDataDir = process.env.PROMPT_DATA_DIR;

/** What is given to the part of a drawn component with this test id. */
function part(node: unknown, testId: string): Record<string, unknown> | undefined {
  if (Array.isArray(node)) return node.map(entry => part(entry, testId)).find(Boolean);
  const props = (node as ReactElement<Record<string, unknown>> | null)?.props;
  if (!props) return undefined;
  return props['data-testid'] === testId ? props : part(props.children, testId);
}

function DeskStory() {
  const vm = useDesk();
  // As the page joins them.
  const first = (vm as { firstScene?: StoryFirstScene }).firstScene;
  const box = StoryOwnScene({
    storyId: first?.storyId,
    waiting: first?.waiting,
    onPlay: scene => (first?.waits() ? false : void vm.sceneFlow.playScene(scene)),
  });
  useEffect(() => {
    story = {
      active: vm.shared.activeCharacterId,
      draft: vm.toolSettings,
      edit: vm.updateToolSettings,
      wardrobe: vm.wardrobe,
      box: part(box, 'story-own-scene-text') as Story['box'],
      playBox: part(box, 'story-own-scene-play') as Story['playBox'],
      pick: id => vm.updateShared(applyCharacterRecord(getCharacter(id)!)),
    };
  });
  return null;
}
function PhoneStory() {
  const vm = usePhone();
  // As the page joins them.
  const first = (vm as { firstScene?: StoryFirstScene }).firstScene;
  const box = StoryOwnScene({
    storyId: first?.storyId,
    waiting: first?.waiting,
    onPlay: scene => (first?.waits() ? false : void vm.playScene(scene)),
  });
  useEffect(() => {
    story = {
      active: vm.shared.activeCharacterId,
      draft: vm.toolSettings,
      edit: vm.updateToolSettings,
      wardrobe: vm.wardrobe,
      box: part(box, 'story-own-scene-text') as Story['box'],
      playBox: part(box, 'story-own-scene-play') as Story['playBox'],
      pick: async id => {
        // The phone's Story has no Cast picker. A page that has just opened takes in what changed
        // elsewhere once 2 s are over (useCachedSettings).
        await new Promise(done => setTimeout(done, 550));
        activate(id);
        await new Promise(done => setTimeout(done, 1600));
      },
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
const autosave = () => settled(1000);

async function leave() {
  const open = root;
  root = null;
  story = null;
  if (open) await act(async () => open.unmount());
}

async function visit(page: ReactElement, search: string, held = false) {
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
  // With the server's answers held its requests never end: only the page's own part is waited for.
  await (held ? until(() => story?.draft.activeSessionId !== undefined, 'the link') : settled());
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
  noteStoryListPartial();
  resetServerStoriesForTests();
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

const lead = (index: number): CharacterRecord => ({
  ...createBlankCharacter(NAMES[index]!),
  id: `lead-${index}`,
  characterName: NAMES[index]!,
  descriptor: 'a tall person in a grey coat',
  bio: { name: NAMES[index]!, look: 'a tall person in a grey coat', personality: 'counts twice' },
  updatedAt: 1000 + index,
});
const activate = (id: string) =>
  saveSharedSettings({
    ...loadSettingsCache().shared,
    ...applyCharacterRecordFresh(getCharacter(id)!),
  });

const TOLD = ['the pier at noon', 'the letter'];
const savedStory = (index: number): RoleplayLibrarySession => ({
  id: `cast-lead-${index}`,
  createdAt: 5000,
  updatedAt: 100_000,
  title: NAMES[index]!,
  beatCount: TOLD.length,
  snapshot: {
    ...DEFAULT_ROLEPLAY_TOOL_CACHE,
    activeSessionId: `cast-lead-${index}`,
    characterName: NAMES[index]!,
    bio: lead(index).bio,
    story: TOLD.map((blurb, at) => ({ id: `s${at}`, title: `Scene ${at}`, blurb, at: at + 1 })),
  },
});

/**
 * A browser used once with Lead 0 open and Story never opened, on the server too. `pictures`: it
 * has made something; without that a start takes it for a new device. `told`: the Casts with a
 * saved story. `lost`: this browser lacks that Cast's.
 */
async function used({
  pictures = false,
  told = [],
  lost,
}: { pictures?: boolean; told?: number[]; lost?: number } = {}): Promise<Browser> {
  openBrowser();
  if (pictures) {
    savePromptHistoryStore([
      { id: 'p', tool: 'flux', prompt: 'a pier', model: 'flux', timestamp: 1 } as never,
    ]);
  }
  saveCharacters(NAMES.map((_, index) => lead(index)));
  saveRoleplayLibrary(told.map(savedStory));
  activate('lead-0');
  await load();
  await push();
  const server = await pullNamespaceFromServer<{ shared?: { activeCharacterId?: string } }>(
    'settings-cache'
  );
  assert.equal(server?.shared?.activeCharacterId, 'lead-0');
  if (lost !== undefined) {
    saveRoleplayLibrary(told.filter(index => index !== lost).map(savedStory));
  }
  return closed();
}

const LINK = '?character=lead-2';
/** The start waits for the server while the link opens Story, and `meanwhile` happens there. */
async function linkFirst(page: () => null, meanwhile = async () => {}) {
  let answer = () => {};
  serverSlow = new Promise(done => (answer = done));
  const started = sync.autoPullStorageIfEmpty();
  await visit(createElement(page), LINK, true);
  try {
    await meanwhile();
  } finally {
    // Else a step that fails leaves the next test waiting for the server for good.
    answer();
    serverSlow = null;
  }
  await act(async () => void (await started));
  await settled();
}
/** The server's Cast and stories, last saved an hour ago; `change` is what another tab did to them. */
async function anHourOld(change = (list: RoleplayLibrarySession[]) => list) {
  type Extras = { roleplayLibrary?: RoleplayLibrarySession[]; updatedAt?: number };
  const extras = (await pullNamespaceFromServer<Extras>('studio-extras'))!;
  const old = {
    ...extras,
    roleplayLibrary: change(extras.roleplayLibrary ?? []),
    updatedAt: Date.now() - 3_600_000,
  };
  // A push that differs in its time alone is skipped otherwise.
  resetServerStorageFingerprints();
  assert.ok(await syncNamespaceToServer('studio-extras', old));
  const now = await pullNamespaceFromServer<Extras>('studio-extras');
  assert.equal(now?.updatedAt, old.updatedAt, 'an hour old');
}
/** The ways the link's page comes up. */
const WAYS: Record<string, (page: () => null) => Promise<void>> = {
  'the server first, or pressed in the app': async page => {
    await load();
    await visit(createElement(page), LINK);
  },
  'loaded, the link first': page => linkFirst(page),
};

async function stories() {
  const extras = await pullNamespaceFromServer<{ roleplayLibrary?: RoleplayLibrarySession[] }>(
    'studio-extras'
  );
  return Object.fromEntries(
    (extras?.roleplayLibrary ?? []).map(entry => [
      entry.id,
      {
        words: (entry.snapshot?.story ?? []).map((beat: RoleplayStoryBeat) => beat.blurb),
        bible: entry.snapshot?.bio?.name,
      },
    ])
  );
}
/** A written scene, saved and on the server. */
async function write(blurb: string) {
  await act(async () => story!.edit({ story: [{ id: 's', title: 'The pier', blurb, at: 7 }] }));
  await autosave();
  await push();
}
const bibles = () => NAMES.map((_, index) => getCharacter(`lead-${index}`)?.bio);
/** The Cast button, the stored Cast, the draft and the bible, all as one line. */
const open = () => {
  const stored = loadToolSettings('roleplay', DEFAULT_ROLEPLAY_TOOL_CACHE);
  return {
    button: story!.active,
    storedCast: loadSettingsCache().shared.activeCharacterId,
    draft: story!.draft.activeSessionId,
    storedDraft: stored.activeSessionId,
    bible: story!.draft.bio?.name,
  };
};
const on = (index: number) => ({
  button: `lead-${index}`,
  storedCast: `lead-${index}`,
  draft: `cast-lead-${index}`,
  storedDraft: `cast-lead-${index}`,
  bible: `Lead ${index}`,
});
const shown = () => (story!.draft.story ?? []).map(beat => beat.blurb);

// The page's timers are unref'd; a save that waits on one must not end the run.
let awake: ReturnType<typeof setInterval>;

before(async () => {
  awake = setInterval(() => undefined, 1000);
  dataDir = mkdtempSync(join(tmpdir(), 'castcut-story-link-'));
  process.env.PROMPT_DATA_DIR = dataDir;
  sync = await import('../storage/auto-storage-sync');
  openBrowser();
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true, BroadcastChannel: undefined });
  const scan = await import('../vision/still-scan-client');
  mock.module('../vision/still-scan-client', {
    namedExports: { ...scan, scanStillWithVision: () => readPhoto() },
  });
  route = await import('../../app/api/storage/route');
  globalThis.fetch = (async (input: string | URL, init?: RequestInit) => {
    const url = new URL(String(input), 'http://localhost');
    const method = init?.method?.toUpperCase() ?? 'GET';
    if (lateBy) await new Promise(done => setTimeout(done, lateBy));
    if (serverSlow && url.pathname === '/api/storage' && method === 'PUT') await serverSlow;
    if (serverDown && url.pathname.startsWith('/api/storage'))
      return Response.json({ error: 'down' }, { status: 503 });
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
    const answer = answers.get(url.pathname);
    if (answer) return answer();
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
  clearSystemTrayMessages();
  notices.clear();
  answers.clear();
});
afterEach(async () => {
  serverDown = false;
  serverSlow = null;
  lateBy = 0;
  await closed();
});

/** The browser's Back and Forward, or another link: the page comes up for `index` again. */
const linkTo = (page: () => null, index: number) =>
  visit(createElement(page), `?character=lead-${index}`);

for (const [name, page] of [
  ['desk', DeskStory],
  ['phone', PhoneStory],
] as const) {
  describe(`${name}: a link to Lead 2's story with Lead 0 active (#643, #686)`, () => {
    for (const pictures of [true, false]) {
      for (const [way, go] of Object.entries(WAYS)) {
        const browser = pictures ? 'a used browser' : 'a browser with no pictures';
        it(`${browser}, ${way}: Lead 2's story opens, and stays`, async () => {
          openBrowser(await used({ pictures }));
          await go(page);
          assert.deepEqual(open(), on(2));
          await autosave();
          assert.deepEqual(open(), on(2), 'after the autosave');
        });
      }
    }

    it('a scene written there goes into Lead 2’s story, and Lead 0’s stays as it was', async () => {
      openBrowser(await used({ told: [0] }));
      await linkFirst(page);
      await write('the pier at dawn');
      assert.deepEqual(await stories(), {
        'cast-lead-0': { words: TOLD, bible: 'Lead 0' },
        'cast-lead-2': { words: ['the pier at dawn'], bible: 'Lead 2' },
      });
    });

    it('the link opened a second time: one Cast everywhere, and no Cast changed', async () => {
      openBrowser(await used());
      const casts = bibles();
      await linkFirst(page);
      await autosave();
      await push();
      openBrowser(await closed());
      await linkFirst(page);
      await autosave();
      assert.deepEqual(open(), on(2));
      await write('the pier at dawn');
      assert.deepEqual(bibles(), casts);
      assert.deepEqual(await stories(), {
        'cast-lead-2': { words: ['the pier at dawn'], bible: 'Lead 2' },
      });
    });

    for (const index of [0, 1]) {
      it(`Lead ${index} picked right after the link opened: Story goes there, and stays`, async () => {
        openBrowser(await used({ pictures: true }));
        await load();
        await visit(createElement(page), LINK, true);
        assert.equal(story!.active, 'lead-2');
        await act(async () => await story!.pick(`lead-${index}`));
        await settled();
        await autosave();
        assert.deepEqual(open(), on(index));
      });
    }

    it('Back and Forward between two such links: each opens its own Cast', async () => {
      openBrowser(await used({ pictures: true }));
      await load();
      for (const index of [2, 1, 2, 1]) {
        await linkTo(page, index);
        await autosave();
        assert.deepEqual(open(), on(index));
      }
    });

    it('many Casts, one link after another: each opens its own, and keeps the scene written there', async () => {
      // With a saved story, with a bible only, and with neither, by turns.
      const casts = [0, 1, 2, 3, 4, 5, 6];
      const told = casts.filter(index => index % 3 === 1);
      openBrowser();
      savePromptHistoryStore([
        { id: 'p', tool: 'flux', prompt: 'a pier', model: 'flux', timestamp: 1 } as never,
      ]);
      const made = (index: number): CharacterRecord => ({
        ...createBlankCharacter(`Lead ${index}`),
        id: `lead-${index}`,
        characterName: `Lead ${index}`,
        updatedAt: 1000 + index,
        ...(index % 3 === 0
          ? {}
          : { bio: { name: `Lead ${index}`, look: 'a grey coat', personality: 'counts twice' } }),
      });
      saveCharacters(casts.map(made));
      saveRoleplayLibrary(
        told.map(index => {
          const saved = savedStory(1);
          return {
            ...saved,
            id: `cast-lead-${index}`,
            title: `Lead ${index}`,
            snapshot: {
              ...saved.snapshot,
              activeSessionId: `cast-lead-${index}`,
              characterName: `Lead ${index}`,
              bio: made(index).bio!,
            },
          };
        })
      );
      activate('lead-0');
      await load();
      const seen: string[] = [];
      for (const index of casts.slice(1)) {
        await linkTo(page, index);
        await autosave();
        const { button, storedCast, draft, storedDraft } = open();
        seen.push(`${index}: ${button} ${storedCast} ${draft} ${storedDraft}`);
        await write(`written for ${index}`);
      }
      assert.deepEqual(
        seen,
        casts
          .slice(1)
          .map(i => `${i}: lead-${i} lead-${i} cast-lead-${i} cast-lead-${i}`)
      );
      const saved = await stories();
      assert.deepEqual(
        Object.fromEntries(Object.entries(saved).map(([id, { words }]) => [id, words])),
        Object.fromEntries(casts.slice(1).map(i => [`cast-lead-${i}`, [`written for ${i}`]]))
      );
    });

    it('the Cast in the link is the active one: Story opens it, and still follows a pick', async () => {
      openBrowser(await used({ pictures: true }));
      await load();
      await linkTo(page, 0);
      assert.deepEqual(open(), on(0));
      await act(async () => await story!.pick('lead-2'));
      await settled();
      assert.deepEqual(open(), on(2));
    });

    it('a removed Cast in the link: Story stays with the active one, and still follows a pick', async () => {
      openBrowser(await used({ pictures: true }));
      await load();
      saveCharacters(loadCharacters().filter(entry => entry.id !== 'lead-2'));
      await visit(createElement(page), LINK);
      await autosave();
      assert.deepEqual(open(), on(0));
      assert.equal(getCharacter('lead-2'), undefined, 'not made again');
      await act(async () => await story!.pick('lead-1'));
      await settled();
      assert.deepEqual(open(), on(1));
    });

    it('Lead 2’s saved story comes in after the link opened: it is shown, with no message', async () => {
      openBrowser(await used({ told: [0, 2], lost: 2 }));
      await linkFirst(page);
      await autosave();
      assert.deepEqual(open(), on(2));
      assert.deepEqual(shown(), TOLD);
      assert.deepEqual(said(), []);
    });

    it('… while a scene is being written there: it is Lead 2’s story that is said to be open again', async () => {
      openBrowser(await used({ told: [0, 2], lost: 2 }));
      await linkFirst(page, async () => {
        await act(async () =>
          story!.edit({
            story: [{ id: 'own-1', title: 'A door', blurb: 'She opens it.', at: 9, stillStatus: 'writing' }],
          })
        );
      });
      await autosave();
      assert.deepEqual(open(), on(2));
      assert.deepEqual(shown(), TOLD);
      assert.deepEqual(said(), [
        "Lead 2's saved story is open again. The scene that wasn't written yet was not kept. Your words: “She opens it.”",
      ]);
      await push();
      const saved = await stories();
      assert.deepEqual(saved['cast-lead-0']?.words, TOLD);
      assert.deepEqual(saved['cast-lead-2']?.words, TOLD);
    });
  });
}

/** Reads a photo, in place of the vision model. */
let readPhoto = async (): Promise<string> => 'nothing';

/** What a story wears: its clothing photo with its words, or its kit. */
type Clothes = Pick<
  RoleplayToolCache,
  'customGarmentImageUrl' | 'customGarmentImageFilename' | 'customGarmentDescription' | 'wardrobeId'
>;
const photo = (what: string): Clothes => ({
  customGarmentImageUrl: `/made-up/${what}.png`,
  customGarmentImageFilename: `${what}.png`,
  customGarmentDescription: `a ${what} coat`,
});
const clothesOf = (from: Clothes | undefined) => ({
  url: from?.customGarmentImageUrl,
  file: from?.customGarmentImageFilename,
  words: from?.customGarmentDescription,
  kit: from?.wardrobeId,
});
const savedClothes = (index: number) =>
  clothesOf(getRoleplayLibrarySession(`cast-lead-${index}`)?.snapshot);

for (const [name, page] of [
  ['desk', DeskStory],
  ['phone', PhoneStory],
] as const) {
  describe(`${name}: a story keeps its own clothes when another Cast is picked elsewhere (#1123)`, () => {
    /** Casts whose look keeps `looks`, each with a saved story that wears `worn`. Lead 2's is open. */
    async function dressed(looks: Clothes[], worn: Clothes[]) {
      openBrowser();
      saveCharacters(
        NAMES.map((_, index) => {
          const keptOutfit = looks[index];
          const look = { id: `look-${index}`, name: 'Look', createdAt: 1, ...(keptOutfit ? { keptOutfit, lockedWardrobeId: keptOutfit.wardrobeId } : {}) };
          return { ...lead(index), looks: [look], activeLookId: look.id };
        })
      );
      saveRoleplayLibrary(
        NAMES.map((_, index) => {
          const saved = savedStory(index);
          return { ...saved, snapshot: { ...saved.snapshot, ...worn[index] } };
        })
      );
      activate('lead-2');
      await load();
      await linkTo(page, 2);
      await autosave();
      assert.deepEqual(clothesOf(story!.draft), clothesOf(worn[2]), 'open as saved');
      await leave();
    }
    /** As the Cast picker on Short, Outfit and Film does (CharacterOsPicker). */
    function pickElsewhere(index: number) {
      const active = getCharacter(loadSettingsCache().shared.activeCharacterId!);
      followCastOutfitInSessions(active, getCharacter(`lead-${index}`));
      activate(`lead-${index}`);
    }
    async function openLink(index: number) {
      await linkTo(page, index);
      await autosave();
    }

    for (const then of [2, 1]) {
      it(`a Cast without a photo, then the link to Lead ${then}: Lead 2's story keeps its photo and words`, async () => {
        await dressed([{}, {}, photo('red')], [{}, {}, photo('red')]);
        pickElsewhere(0);
        await openLink(then);
        assert.deepEqual(savedClothes(2), clothesOf(photo('red')));
        await openLink(2);
        assert.deepEqual(clothesOf(story!.draft), clothesOf(photo('red')));
      });

      it(`a Cast with another photo, then the link to Lead ${then}: Lead 2's story keeps its own`, async () => {
        await dressed([photo('blue'), {}, photo('red')], [{}, {}, photo('red')]);
        pickElsewhere(0);
        await openLink(then);
        assert.deepEqual(savedClothes(2), clothesOf(photo('red')));
        await openLink(2);
        assert.deepEqual(clothesOf(story!.draft), clothesOf(photo('red')));
      });

      it(`a story without a photo gets none from a Cast that has one (link to Lead ${then})`, async () => {
        await dressed([photo('blue'), {}, {}], [{}, {}, {}]);
        pickElsewhere(0);
        await openLink(then);
        assert.deepEqual(savedClothes(2), clothesOf({}));
        await openLink(2);
        assert.deepEqual(clothesOf(story!.draft), clothesOf({}));
      });
    }

    it('a story’s kit stays when a Cast with another kit is picked', async () => {
      await dressed([{ wardrobeId: 'kit-b' }, {}, {}], [{}, {}, { wardrobeId: 'kit-a' }]);
      pickElsewhere(0);
      assert.equal(loadSettingsCache().shared.lockedWardrobeId, 'kit-b', 'worn by that Cast');
      await openLink(1);
      assert.deepEqual(savedClothes(2), clothesOf({ wardrobeId: 'kit-a' }));
      await openLink(2);
      assert.deepEqual(savedClothes(2), clothesOf({ wardrobeId: 'kit-a' }));
    });

    it('a story without a kit gets none from a Cast that has one', async () => {
      await dressed([{ wardrobeId: 'kit-b' }, {}, {}], [{}, {}, {}]);
      pickElsewhere(0);
      await openLink(2);
      assert.deepEqual(clothesOf(story!.draft), clothesOf({}));
      assert.deepEqual(savedClothes(2), clothesOf({}));
    });

    it('a Cast with a kit, then the link to a story with a photo: it gets no kit over its photo', async () => {
      await dressed([{ wardrobeId: 'kit-b' }, {}, {}], [{}, photo('red'), {}]);
      pickElsewhere(0);
      await openLink(1);
      assert.deepEqual(savedClothes(1), clothesOf(photo('red')));
    });

    it('a Cast picked while Story is open: their story gets no kit over its photo', async () => {
      await dressed([{}, { wardrobeId: 'kit-b' }, {}], [{}, photo('red'), {}]);
      await openLink(2);
      await act(async () => await story!.pick('lead-1'));
      await settled();
      await autosave();
      assert.deepEqual(clothesOf(story!.draft), clothesOf(photo('red')));
      assert.deepEqual(savedClothes(1), clothesOf(photo('red')));
    });

    it('a story without clothes still starts in its own Cast’s kit', async () => {
      await dressed([{ wardrobeId: 'kit-b' }, {}, {}], [{}, {}, {}]);
      await openLink(0);
      assert.deepEqual(clothesOf(story!.draft), clothesOf({ wardrobeId: 'kit-b' }));
    });

    it('away and back: a photo picked in Story is not replaced by the look’s own', async () => {
      await dressed([{}, {}, photo('red')], [{}, {}, photo('green')]);
      pickElsewhere(0);
      pickElsewhere(2);
      await openLink(2);
      assert.deepEqual(clothesOf(story!.draft), clothesOf(photo('green')));
      assert.deepEqual(savedClothes(2), clothesOf(photo('green')));
    });

    it('clothes picked in Outfit for another Cast don’t go into the story still open', async () => {
      await dressed([{}, {}, {}], [{}, {}, photo('red')]);
      pickElsewhere(0);
      await handOffOutfitPicks(photo('blue'), { characterId: 'lead-0' });
      await openLink(1);
      assert.deepEqual(savedClothes(2), clothesOf(photo('red')));
    });

    it('clothes picked in Outfit for the story’s own Cast still go into it', async () => {
      await dressed([{}, {}, {}], [{}, {}, photo('red')]);
      await handOffOutfitPicks(photo('blue'), { characterId: 'lead-2' });
      await openLink(2);
      assert.deepEqual(savedClothes(2), clothesOf(photo('blue')));
    });

    it('a photo changed or taken out in Story is saved, and stays so', async () => {
      await dressed([{}, {}, photo('red')], [{}, {}, photo('red')]);
      for (const edit of [photo('green'), {}]) {
        await openLink(2);
        await act(async () =>
          story!.edit({
            customGarmentImageUrl: undefined,
            customGarmentImageFilename: undefined,
            customGarmentDescription: undefined,
            ...edit,
          })
        );
        await autosave();
        assert.deepEqual(savedClothes(2), clothesOf(edit));
        await leave();
        pickElsewhere(0);
        await openLink(1);
        assert.deepEqual(savedClothes(2), clothesOf(edit), 'after another Cast');
      }
    });
  });
}

for (const [name, page] of [
  ['desk', DeskStory],
  ['phone', PhoneStory],
] as const) {
  describe(`${name}: clothes picked before a story has a scene (#1126)`, () => {
    /** Lead 1 has a saved story, Lead 2 none. Lead 2's look wears `kit`. Story is open on Lead 2. */
    async function unsaved(kit?: string) {
      openBrowser();
      saveCharacters(
        NAMES.map((_, index) => ({
          ...lead(index),
          ...(kit && index === 2
            ? {
                looks: [{ id: 'look', name: 'Look', createdAt: 1, lockedWardrobeId: kit }],
                activeLookId: 'look',
              }
            : {}),
        }))
      );
      saveRoleplayLibrary([savedStory(1)]);
      activate('lead-2');
      await load();
      await openLink(2);
      assert.equal(getRoleplayLibrarySession('cast-lead-2'), null, 'opening saves nothing');
    }
    async function openLink(index: number) {
      await linkTo(page, index);
      await autosave();
    }

    const LOST =
      "Lead 2's saved story is open again. The clothes you picked meanwhile were not kept. Your words: “a red coat”";
    const saidOfClothes = () => [...notices.values()].filter(text => text.includes('clothes'));
    const PICKED: [string, Clothes, () => void][] = [
      [
        'a photo with its words',
        photo('red'),
        () => story!.edit({ ...photo('red'), wardrobeId: undefined }),
      ],
      [
        'words alone',
        { customGarmentDescription: 'a red coat' },
        () => story!.edit({ customGarmentDescription: 'a red coat' }),
      ],
      ['a kit', { wardrobeId: 'kit-p' }, () => story!.wardrobe.selectWardrobe('kit-p')],
    ];
    for (const [what, clothes, choose] of PICKED) {
      for (const soon of [false, true]) {
        it(`${what}, another story by its link${soon ? ' at once' : ''} and back: still there`, async () => {
          await unsaved('kit-own');
          await act(async () => choose());
          if (!soon) await autosave();
          await openLink(1);
          assert.deepEqual(savedClothes(1), clothesOf({}), 'the other story');
          await openLink(2);
          assert.deepEqual(clothesOf(story!.draft), clothesOf({ ...clothes, wardrobeId: clothes.wardrobeId ?? (clothes.customGarmentImageUrl ? undefined : 'kit-own') }));
          assert.deepEqual(saidOfClothes(), []);
        });
      }
      it(`${what}, another Cast picked and back: still there`, async () => {
        await unsaved();
        await act(async () => choose());
        await act(async () => await story!.pick('lead-1'));
        await settled();
        await autosave();
        await openLink(2);
        assert.deepEqual(clothesOf(story!.draft), clothesOf(clothes));
        assert.deepEqual(saidOfClothes(), []);
      });
    }

    it('a photo added on the page, another story by its link and back: still there', async () => {
      await unsaved('kit-own');
      answers.set('/api/comfyui/upload', () => Response.json({ filename: 'new.png', name: 'new.png' }));
      answers.set('/api/comfyui/view', () => new Response(new Blob(['x'], { type: 'image/png' })));
      readPhoto = async () => 'a green coat';
      await act(async () => {
        await story!.wardrobe.applyCustomGarment({
          file: new File(['mine'], 'my-coat.png', { type: 'image/png' }),
          asPackshot: true,
        });
      });
      const added = clothesOf(story!.draft);
      assert.deepEqual([added.file, added.words, added.kit], ['new.png', 'a green coat', undefined]);
      await openLink(1);
      await openLink(2);
      assert.deepEqual(clothesOf(story!.draft), added);
      assert.deepEqual(saidOfClothes(), []);
    });

    it('clothes changed in a story with scenes, another by its link and back: nothing is said', async () => {
      await unsaved();
      await openLink(1);
      await act(async () => story!.edit(photo('red')));
      await openLink(2);
      await openLink(1);
      assert.deepEqual(clothesOf(story!.draft), clothesOf(photo('red')));
      assert.deepEqual(saidOfClothes(), []);
    });

    it('the kit Story fills in by itself is nothing to save', async () => {
      await unsaved('kit-own');
      assert.equal(story!.draft.wardrobeId, 'kit-own');
      for (const index of [2, 1, 2, 1]) {
        await openLink(index);
        assert.equal(getRoleplayLibrarySession('cast-lead-2'), null, `link to Lead ${index}`);
      }
    });

    for (const pictures of [true, false])
    it(`a photo picked before the Cast’s real story came to ${pictures ? 'a used' : 'a new'} browser: its scenes stay, and it is said`, async () => {
      openBrowser(await used({ pictures, told: [0, 2], lost: 2 }));
      await linkFirst(page, async () => {
        await act(async () => story!.edit(photo('red')));
        await until(() => getRoleplayLibrarySession('cast-lead-2') !== null, 'it is saved');
        assert.deepEqual(getRoleplayLibrarySession('cast-lead-2')!.snapshot.story, []);
      });
      await autosave();
      await push();
      assert.deepEqual((await stories())['cast-lead-2']?.words, TOLD);
      assert.deepEqual(
        getRoleplayLibrarySession('cast-lead-2')!.snapshot.story?.map(beat => beat.blurb),
        TOLD
      );
      assert.deepEqual(shown(), TOLD);
      assert.deepEqual(clothesOf(story!.draft), clothesOf({}));
      assert.deepEqual(
        saidOfClothes(),
        [LOST]
      );
    });

    /** Clothes are picked while the start still loads; this browser hasn't got Lead 2's story. */
    const pickedMeanwhile = (also = async () => {}, clothes = photo('red')) =>
      linkFirst(page, async () => {
        await act(async () => story!.edit(clothes));
        await until(() => getRoleplayLibrarySession('cast-lead-2') !== null, 'it is saved');
        await also();
      });
    async function addScene() {
      await act(async () =>
        story!.edit({
          story: [
            ...(story!.draft.story ?? []),
            { id: 'n', title: 'New', blurb: 'the last ferry', at: 9 },
          ],
        })
      );
      await autosave();
      await push();
    }

    for (const pictures of [true, false])
      it(`the server's copy an hour old, ${pictures ? 'a used' : 'a new'} browser, then a scene added: the saved scenes stay on the server`, async () => {
        const browser = await used({ pictures, told: [0, 2], lost: 2 });
        await anHourOld();
        openBrowser(browser);
        await pickedMeanwhile();
        await addScene();
        assert.deepEqual((await stories())['cast-lead-2']?.words, [...TOLD, 'the last ferry']);
        assert.deepEqual(shown(), [...TOLD, 'the last ferry']);
        assert.deepEqual(saidOfClothes(), [LOST]);
      });

    for (const [what, clothes, text, buttons, stays] of [
      [
        'words typed for the clothes: the message keeps them, to copy',
        { customGarmentDescription: 'my own words' },
        ' Your words: “my own words”',
        ['Copy text'],
        true,
      ],
      ['a photo with no words: the message goes by itself', { customGarmentImageFilename: 'red.png' }, '', [], false],
    ] as [string, Clothes, string, string[], boolean][])
      it(what, async () => {
        openBrowser(await used({ pictures: true, told: [0, 2], lost: 2 }));
        await pickedMeanwhile(undefined, clothes);
        const message = getSystemTrayMessages().find(entry => entry.text.includes('clothes'));
        assert.equal(
          message?.text,
          `Lead 2's saved story is open again. The clothes you picked meanwhile were not kept.${text}`
        );
        assert.deepEqual((message?.buttons ?? []).map(button => button.label), buttons);
        assert.equal(message?.sticky === true, stays);
      });

    it('the same after a start that failed first and is tried again', async () => {
      const browser = await used({ pictures: true, told: [0, 2], lost: 2 });
      await anHourOld();
      openBrowser(browser);
      serverDown = true;
      await pickedMeanwhile();
      assert.deepEqual(shown(), [], 'not loaded yet');
      serverDown = false;
      await load();
      await addScene();
      assert.deepEqual((await stories())['cast-lead-2']?.words, [...TOLD, 'the last ferry']);
      assert.deepEqual(saidOfClothes(), [LOST]);
    });

    it('another tab wrote in Lead 1’s story meanwhile, this one in Lead 0’s: both stay', async () => {
      const browser = await used({ pictures: true, told: [0, 1, 2], lost: 2 });
      const withScene = (entry: RoleplayLibrarySession, blurb: string, updatedAt: number) => ({
        ...entry,
        updatedAt,
        snapshot: {
          ...entry.snapshot,
          story: [...entry.snapshot.story!, { id: blurb, title: blurb, blurb, at: 9 }],
        },
      });
      await anHourOld(list =>
        list.map(entry =>
          entry.id === 'cast-lead-1' ? withScene(entry, 'from the other tab', 200_000) : entry
        )
      );
      openBrowser(browser);
      await pickedMeanwhile(async () => {
        saveRoleplayLibrary([
          withScene(savedStory(0), 'from this tab', 200_000),
          savedStory(1),
          getRoleplayLibrarySession('cast-lead-2')!,
        ]);
      });
      await autosave();
      await push();
      const now = await stories();
      assert.deepEqual(now['cast-lead-0']?.words, [...TOLD, 'from this tab']);
      assert.deepEqual(now['cast-lead-1']?.words, [...TOLD, 'from the other tab']);
      assert.deepEqual(now['cast-lead-2']?.words, TOLD);
      assert.equal(
        getRoleplayLibrarySession('cast-lead-1')!.snapshot.story!.at(-1)!.blurb,
        'from the other tab'
      );
    });

    it('a Cast removed with its story meanwhile: the Cast stays removed, and it is said of none', async () => {
      const browser = await used({ pictures: true, told: [0, 1, 2], lost: 2 });
      await anHourOld();
      openBrowser(browser);
      await pickedMeanwhile(async () => {
        await act(async () => {
          forgetCastWithStorySession('lead-1');
          deleteRoleplayLibrarySession('cast-lead-1');
        });
        assert.equal(getRoleplayLibrarySession('cast-lead-1'), null);
      });
      await autosave();
      await push();
      assert.equal(getCharacter('lead-1') ?? null, null);
      assert.deepEqual(open(), on(2));
      assert.deepEqual(shown(), TOLD);
    });

    it('clothes picked in Outfit for the Cast are kept with the story too', async () => {
      await unsaved();
      await leave();
      await handOffOutfitPicks(photo('red'), { characterId: 'lead-2' });
      await openLink(2);
      await openLink(1);
      await openLink(2);
      assert.deepEqual(clothesOf(story!.draft), clothesOf(photo('red')));
    });
  });

  describe(`${name}: a clothing photo that is ready late (#1127)`, () => {
    /** Lead 1's and Lead 2's stories are saved, in blue and in red. Lead 2's is open. */
    async function begun() {
      openBrowser();
      saveCharacters(NAMES.map((_, index) => lead(index)));
      const inClothes = (index: number, clothes: Clothes) => {
        const saved = savedStory(index);
        return { ...saved, snapshot: { ...saved.snapshot, ...clothes } };
      };
      saveRoleplayLibrary([inClothes(1, photo('blue')), inClothes(2, photo('red'))]);
      activate('lead-2');
      await load();
      answers.set('/api/comfyui/upload', () => Response.json({ filename: 'new.png', name: 'new.png' }));
      for (const address of ['/made-up/red.png', '/api/comfyui/view'])
        answers.set(address, () => new Response(new Blob(['x'], { type: 'image/png' })));
      let read = () => {};
      let asked = 0;
      readPhoto = () => {
        asked += 1;
        return new Promise(done => (read = () => done('a green coat')));
      };
      await linkTo(page, 2);
      await autosave();
      notices.clear();
      return {
        asked: () => until(() => asked === 1, 'the photo is read'),
        ready: async () => {
          await act(async () => {
            read();
            await new Promise(done => setTimeout(done, 30));
          });
          await autosave();
        },
      };
    }
    const file = () => new File(['mine'], 'my-coat.png', { type: 'image/png' });
    const JOBS: Record<string, () => Promise<void>> = {
      'a new photo': () => story!.wardrobe.applyCustomGarment({ file: file(), asPackshot: true }),
      Rescan: () => story!.wardrobe.rescanCustomGarment(),
    };
    const WORDS: Record<string, [landed: Partial<ReturnType<typeof clothesOf>>, other: string, same: string]> = {
      'a new photo': [
        { file: 'new.png', words: 'a green coat' },
        'Another story was opened, so the photo “my-coat.png” was not used. Open the story of Lead 2 and pick it again.',
        'The clothes were changed meanwhile, so the photo “my-coat.png” was not used.',
      ],
      Rescan: [
        { file: 'red.png', words: 'a green coat' },
        'Another story was opened, so the new words for the clothing photo were not used. Open the story of Lead 2 and press Rescan again.',
        'The clothes were changed meanwhile, so the new words for the clothing photo were not used.',
      ],
    };
    const told = () => [...notices.values()].filter(text => text.includes('not used'));
    const draft = () => clothesOf(loadToolSettings('roleplay', DEFAULT_ROLEPLAY_TOOL_CACHE));

    for (const [job, run] of Object.entries(JOBS)) {
      const [landed, other, same] = WORDS[job]!;
      const start = () => act(async () => void run().catch(error => assert.fail(String(error))));

      for (const left of [false, true]) {
        it(`${job}: ${left ? 'Story left meanwhile, no other opened' : 'the story stays open'}: it is used`, async () => {
          const late = await begun();
          await start();
          await late.asked();
          if (left) await leave();
          await late.ready();
          const { file: name, words } = draft();
          assert.deepEqual({ file: name, words }, landed);
          assert.deepEqual(told(), []);
        });
      }

      for (const [how, go] of [
        ['opened by its link', () => linkTo(page, 1)],
        [
          'opened by a Cast pick',
          async () => {
            await act(async () => await story!.pick('lead-1'));
            await settled();
          },
        ],
      ] as const) {
        it(`${job}: another story ${how} meanwhile: both keep their clothes, and it is said once`, async () => {
          const late = await begun();
          await start();
          await late.asked();
          await go();
          saveSharedSettings({ ...loadSettingsCache().shared, lockedWardrobeId: 'kit-b' });
          await late.ready();
          assert.deepEqual(draft(), clothesOf(photo('blue')));
          assert.deepEqual(savedClothes(1), clothesOf(photo('blue')));
          assert.deepEqual(savedClothes(2), clothesOf(photo('red')));
          assert.equal(loadSettingsCache().shared.lockedWardrobeId, 'kit-b');
          assert.deepEqual(told(), [other]);
        });
      }

      it(`${job}: another story opened and left again before it is ready: it is used`, async () => {
        const late = await begun();
        await start();
        await late.asked();
        await linkTo(page, 1);
        await linkTo(page, 2);
        await late.ready();
        const { file: name, words } = draft();
        assert.deepEqual({ file: name, words }, landed);
        assert.deepEqual(told(), []);
      });

      it(`${job}: other clothes picked in the story meanwhile: they stay, and it is said once`, async () => {
        const late = await begun();
        await start();
        await late.asked();
        await act(async () => story!.edit(photo('violet')));
        await late.ready();
        assert.deepEqual(draft(), clothesOf(photo('violet')));
        assert.deepEqual(savedClothes(2), clothesOf(photo('violet')));
        assert.deepEqual(told(), [same]);
      });
    }
  });
}

it('phone: "Open Story" in a Gallery showing Lead 2 opens Lead 2’s story, not the active Lead 0’s', async () => {
  openBrowser(await used({ pictures: true }));
  await load();
  const href = withCharacterQuery('/m/story', 'lead-2');
  await visit(createElement(PhoneStory), href.slice(href.indexOf('?')));
  await autosave();
  assert.deepEqual(open(), on(2));
});

for (const [name, page] of [
  ['desk', DeskStory],
  ['phone', PhoneStory],
] as const) {
  describe(`${name}: a first scene before the saved story is here (#1129)`, () => {
    const WORDS = 'the last ferry leaves without them';
    const LOST =
      "Lead 2's saved story is open again. The clothes you picked meanwhile were not kept. Your words: “a red coat”";
    const saidOfClothes = () => [...notices.values()].filter(text => text.includes('clothes'));
    function writerAnswers() {
      answers.set('/api/roleplay', () => Response.json({ prompt: 'a pier', scenes: [] }));
      answers.set('/api/lint', () => Response.json({ issues: [] }));
    }
    /** A browser that lacks Lead 2's story; the server's copy is an hour old. */
    async function lacking(pictures: boolean) {
      const browser = await used({ pictures, told: [0, 2], lost: 2 });
      await anHourOld();
      writerAnswers();
      openBrowser(browser);
    }
    const typeWords = () => act(async () => story!.box.onChange({ target: { value: WORDS } }));
    /** "Play this scene", also where the button is off: as the click that came just before. */
    async function play() {
      await act(async () => story!.playBox.onClick());
      await autosave();
    }
    /** From photo, as the phone starts: a scene needs one. */
    const withPlate = () =>
      act(async () =>
        story!.edit({
          referenceImageFilename: 'plate.png',
          referenceImageUrl: '/view/plate.png',
          autoQueue: false,
        })
      );
    async function writeTooSoon() {
      await withPlate();
      await typeWords();
      await play();
    }
    /** The words are in the box still; played now they follow the saved scenes, here and there. */
    async function playedAfter() {
      if (!shown().includes(WORDS)) {
        await withPlate();
        await play();
      }
      await push();
      assert.deepEqual((await stories())['cast-lead-2']?.words, [...TOLD, WORDS], 'the server');
      assert.deepEqual(shown(), [...TOLD, WORDS]);
      assert.equal(story!.box.value, '', 'the box is empty again');
    }

    for (const pictures of [true, false])
      it(`${pictures ? 'a used' : 'an empty'} browser, a scene written while the start loads: the saved scenes stay, the new one follows`, async () => {
        await lacking(pictures);
        await linkFirst(page, writeTooSoon);
        await playedAfter();
      });

    it('the same after a start that failed first and is tried again', async () => {
      await lacking(true);
      serverDown = true;
      await linkFirst(page, writeTooSoon);
      serverDown = false;
      await load();
      await autosave();
      await playedAfter();
    });

    it('clothes picked, then a scene, both before the answer: the scenes stay, the clothes are said once', async () => {
      await lacking(true);
      await linkFirst(page, async () => {
        await act(async () => story!.edit(photo('red')));
        await until(() => getRoleplayLibrarySession('cast-lead-2') !== null, 'it is saved');
        await writeTooSoon();
      });
      await autosave();
      assert.deepEqual(saidOfClothes(), [LOST]);
      await playedAfter();
      assert.deepEqual(saidOfClothes(), [LOST]);
      assert.deepEqual(clothesOf(story!.draft), clothesOf({}));
    });

    it('a story listed with clothes alone is not the saved one: a draft with scenes still waits', async () => {
      openBrowser();
      const { snapshot, ...entry } = savedStory(2);
      const draft = { activeSessionId: entry.id, story: snapshot.story };
      saveRoleplayLibrary([{ ...entry, snapshot: { ...snapshot, ...photo('red'), story: [] } }]);
      assert.equal(storyWaitsForServer(draft), true);
      saveRoleplayLibrary([savedStory(2)]);
      assert.equal(storyWaitsForServer(draft), false);
    });

    it('words typed in the box meanwhile, and "Play this scene": they are still in it once the saved story is shown', async () => {
      await lacking(true);
      await linkFirst(page, async () => {
        await writeTooSoon();
        assert.equal(story!.box.value, WORDS);
        assert.equal(story!.playBox.disabled, true);
      });
      await autosave();
      assert.deepEqual(shown(), TOLD);
      assert.equal(story!.box.value, WORDS);
      assert.equal(story!.playBox.disabled, false);
    });

    it('every request 40 ms late: the saved scenes stay, the new one follows', async () => {
      await lacking(true);
      lateBy = 40;
      const started = sync.autoPullStorageIfEmpty();
      await visit(createElement(page), LINK, true);
      await writeTooSoon();
      await act(async () => void (await started));
      await until(() => shown().length > 0, 'the saved story, or the new scene');
      await autosave();
      await playedAfter();
    });

    it('two browsers, both with a first scene the server has never seen: both stay', { todo: '#883' }, async () => {
      const browser = await used({ pictures: true, told: [0] });
      writerAnswers();
      const other = { ...savedStory(2), createdAt: 6000, updatedAt: Date.now() };
      openBrowser(browser);
      await load();
      await linkTo(page, 2);
      // The other browser's story arrives after this one has asked.
      const extras = (await pullNamespaceFromServer<{ roleplayLibrary?: RoleplayLibrarySession[] }>(
        'studio-extras'
      ))!;
      await syncNamespaceToServer('studio-extras', {
        ...extras,
        roleplayLibrary: [...(extras.roleplayLibrary ?? []), other],
        updatedAt: Date.now(),
      });
      await writeTooSoon();
      await push();
      assert.deepEqual((await stories())['cast-lead-2']?.words, [...TOLD, WORDS]);
    });
  });
}

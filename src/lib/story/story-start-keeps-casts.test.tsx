/**
 * Opening Story never writes one Cast's bible onto another (#643). The address names one Cast while
 * the active Cast, the open draft or both are another's: after a reload, another tab's pick, Back and
 * Forward. The real desk and phone Story hooks, this browser's storage, the startup load and the
 * server's own save and read. All names are made up.
 */
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, afterEach, before, beforeEach, describe, it, mock } from 'node:test';
import { act, createElement, useEffect, type ReactElement } from 'react';
import type { Root } from 'react-dom/client';
import {
  applyCharacterRecordFresh,
  createBlankCharacter,
  getCharacter,
  loadCharacters,
  saveCharacters,
  type CharacterRecord,
} from '../character/os';
import { DEFAULT_ROLEPLAY_TOOL_CACHE, type RoleplayToolCache } from '../play/settings';
import { savePromptHistoryStore } from '../prompt/history';
import {
  invalidateSettingsCache,
  notifySettingsCacheUpdated,
  SESSION_LORA_PREFS_KEY,
  SETTINGS_CACHE_KEY,
  SETTINGS_MAPS_SIDECAR_KEY,
  SETTINGS_PLUGINS_SIDECAR_KEY,
  SETTINGS_TOOLS_SIDECAR_KEY,
  SYSTEM_WORKFLOWS_PREF_KEY,
  loadSettingsCache,
  loadToolSettings,
  saveSharedSettings,
  saveToolSettings,
} from '../settings/cache';
import { markSettingsNotSyncedWithServer } from '../settings/push-flush';
import {
  flushBrowserStorageNow,
  reloadBrowserStorageKeys,
  resetBrowserStorageCache,
} from '../storage/browser-storage';
import { pullNamespaceFromServer, resetServerStorageFingerprints } from '../storage/sync';
import {
  loadRoleplayLibrary,
  resolveRoleplayContinueFromCharacter,
  saveRoleplayLibrary,
  withRoleplayCacheFromCastCharacter,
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
const NAMES = ['Lead 0', 'Lead 1', 'Lead 2', 'Lead 3'];
/** Lead 3 was made by Story: its story isn't named after the Cast, the Cast is after the story. */
const castId = (index: number) => (index === 3 ? 'char-rp-roleplay-3' : `lead-${index}`);
const storyId = (index: number) => (index === 3 ? 'roleplay-3' : `cast-lead-${index}`);
const TOLD_LEADS = [0, 2, 3] as const;

type Desk = typeof import('../../hooks/useRoleplayToolOrchestration').useRoleplayToolOrchestration;
type Phone = typeof import('../../hooks/useMobilePlayToolOrchestration').useMobilePlayToolOrchestration;
type Story = {
  /** The Cast button's. */
  active?: string;
  draft: RoleplayToolCache;
  edit: (patch: Partial<RoleplayToolCache>) => void;
};
let useDesk: Desk, usePhone: Phone;
let useSettings: typeof import('../../hooks/useCachedSettings').useCachedSettings;
let useAutosave: typeof import('../../hooks/useRoleplayLibraryPersist').useRoleplayLibraryPersist;
let useLink: typeof import('../../hooks/useRoleplayLookPackDeepLink').useRoleplayLookPackDeepLink;
let createRoot: typeof import('react-dom/client').createRoot;
let route: typeof import('../../app/api/storage/route');
let sync: typeof import('../storage/auto-storage-sync');
let root: Root | null = null;
let story: Story | null = null;
/** The server answers a read once this is done. */
let serverSlow: Promise<void> | null = null;
let dataDir = '';
const previousDataDir = process.env.PROMPT_DATA_DIR;

function DeskStory() {
  const vm = useDesk();
  useEffect(() => {
    story = {
      active: vm.shared.activeCharacterId,
      draft: vm.toolSettings,
      edit: vm.updateToolSettings,
    };
  });
  return null;
}
function PhoneStory() {
  const vm = usePhone();
  useEffect(() => {
    story = {
      active: vm.shared.activeCharacterId,
      draft: vm.toolSettings,
      edit: vm.updateToolSettings,
    };
  });
  return null;
}

/** The page's own state is still on Lead 0's story while the stored draft is another's. */
function OldPage() {
  const page = useSettings('roleplay', DEFAULT_ROLEPLAY_TOOL_CACHE);
  useAutosave(page);
  useLink({
    mounted: page.mounted,
    activeCharacterId: page.shared.activeCharacterId,
    updateShared: page.updateShared,
    updateToolSettings: page.updateToolSettings,
  });
  useEffect(() => {
    story = {
      active: page.shared.activeCharacterId,
      draft: page.toolSettings,
      edit: page.updateToolSettings,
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
/** Twelve seconds of the page's time, Story's autosave (900 ms) and what it sets off included. */
async function stay() {
  await wait(12_000 / FAST);
  await settled();
}
/** Longer than a page skips changes from elsewhere after its own (useCachedSettings): real time. */
const idle = () => wait(600);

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
    visibilityState: 'visible',
    documentElement: { style: {}, dataset: {}, classList: { add() {}, remove() {}, toggle() {} } },
    createElement: () => ({ style: {}, setAttribute() {}, appendChild() {} }),
    querySelector: () => null,
    querySelectorAll: () => [],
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

const lead = (index: number): CharacterRecord => ({
  ...createBlankCharacter(NAMES[index]!),
  id: castId(index),
  characterName: NAMES[index]!,
  descriptor: 'a tall person in a grey coat',
  bio: {
    name: NAMES[index]!,
    look: `the look of ${index}`,
    personality: `the own sentence of ${index}`,
    catchphrase: `the phrase of ${index}`,
  },
  setting: `the setting of ${index}`,
  updatedAt: 1000 + index,
});
const activate = (id: string) =>
  saveSharedSettings({
    ...loadSettingsCache().shared,
    ...applyCharacterRecordFresh(getCharacter(id)!),
  });

const TOLD = ['the pier at noon', 'the letter'];
const savedStory = (index: number): RoleplayLibrarySession => ({
  id: storyId(index),
  createdAt: 5000,
  updatedAt: 100_000,
  title: NAMES[index]!,
  beatCount: TOLD.length,
  snapshot: {
    ...DEFAULT_ROLEPLAY_TOOL_CACHE,
    activeSessionId: storyId(index),
    characterName: NAMES[index]!,
    bio: lead(index).bio,
    story: TOLD.map((blurb, at) => ({ id: `s${at}`, title: `Scene ${at}`, blurb, at: at + 1 })),
  },
});

/** A Cast's record and saved story, times left out. */
function parts(casts: CharacterRecord[] = [], list: RoleplayLibrarySession[] = [], index: number) {
  const cast = casts.find(entry => entry.id === castId(index));
  const saved = list.find(entry => entry.id === storyId(index));
  return JSON.parse(
    JSON.stringify({
      cast: {
        name: cast?.name,
        characterName: cast?.characterName,
        bio: cast?.bio,
        setting: cast?.setting,
      },
      story: {
        title: saved?.title,
        name: saved?.snapshot.characterName,
        bio: saved?.snapshot.bio,
        scenes: saved?.snapshot.story?.map(beat => beat.blurb),
      },
    })
  );
}
type Kept = Record<0 | 2 | 3, ReturnType<typeof parts>>;
const here = (index: number) => parts(loadCharacters(), loadRoleplayLibrary(), index);
async function onServer(index: number) {
  const extras = await pullNamespaceFromServer<{
    characters?: CharacterRecord[];
    roleplayLibrary?: RoleplayLibrarySession[];
  }>('studio-extras');
  return parts(extras?.characters, extras?.roleplayLibrary, index);
}
/** The Casts and their stories are as in `was`, here and on the server. */
async function same(was: Kept, when: string) {
  await push();
  await settled();
  for (const index of TOLD_LEADS) {
    assert.deepEqual(here(index), was[index], `Lead ${index} here, ${when}`);
    assert.deepEqual(await onServer(index), was[index], `Lead ${index} on the server, ${when}`);
  }
}
function openDraft(index: number, options?: { notify?: boolean }) {
  const opened = resolveRoleplayContinueFromCharacter(castId(index));
  assert.ok(opened.ok);
  saveToolSettings('roleplay', opened.cache, options);
}

/**
 * A browser, and the server, with the active Cast and Story's open draft as given. All but Lead 1
 * have a saved story. `pictures`: it has made something; without that a start takes it for a new device.
 */
async function used(active: number, draft: number, pictures = true): Promise<Kept> {
  openBrowser();
  if (pictures) {
    savePromptHistoryStore([
      { id: 'p', tool: 'flux', prompt: 'a pier', model: 'flux', timestamp: 1 } as never,
    ]);
  }
  saveCharacters(NAMES.map((_, index) => lead(index)));
  saveRoleplayLibrary(TOLD_LEADS.map(savedStory));
  activate('lead-0');
  await load();
  await push();
  activate(castId(active));
  openDraft(draft);
  await settled();
  await push();
  const server = await pullNamespaceFromServer<{
    shared?: { activeCharacterId?: string };
    tools?: { roleplay?: { activeSessionId?: string } };
  }>('settings-cache');
  assert.equal(server?.shared?.activeCharacterId, castId(active));
  assert.equal(server?.tools?.roleplay?.activeSessionId, storyId(draft));
  const was = { 0: here(0), 2: here(2), 3: here(3) };
  for (const index of TOLD_LEADS) {
    assert.equal(was[index].cast.bio.personality, `the own sentence of ${index}`);
    assert.equal(was[index].story.bio.personality, `the own sentence of ${index}`);
    assert.equal(was[index].story.scenes.length, TOLD.length);
    assert.deepEqual(await onServer(index), was[index]);
  }
  return was;
}

const linkOf = (index: number) => `?character=lead-${index}`;
/** The start waits for the server while the link opens Story. */
async function linkFirst(page: () => null) {
  let answer = () => {};
  serverSlow = new Promise(done => (answer = done));
  const started = sync.autoPullStorageIfEmpty();
  await visit(createElement(page), linkOf(2), true);
  answer();
  serverSlow = null;
  await act(async () => void (await started));
  await settled();
}
/** The ways the link's page comes up. */
const WAYS: Record<string, (page: () => null) => Promise<void>> = {
  'the server first, or pressed in the app': async page => {
    await load();
    await visit(createElement(page), linkOf(2));
  },
  'loaded, the link first': page => linkFirst(page),
  'loaded, the link before the start': async page => {
    await visit(createElement(page), linkOf(2));
    await load();
  },
};

/** Another device, with the same data, picks Lead 0: the server has it, `mine` does not. */
async function otherDevice(mine: Browser) {
  openBrowser(mine);
  await load();
  activate('lead-0');
  await push();
  await settled();
  const server = await pullNamespaceFromServer<{ shared?: { activeCharacterId?: string } }>(
    'settings-cache'
  );
  assert.equal(server?.shared?.activeCharacterId, 'lead-0');
  await closed();
}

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
  button: castId(index),
  storedCast: castId(index),
  draft: storyId(index),
  storedDraft: storyId(index),
  bible: `Lead ${index}`,
});

// The page's timers are unref'd; a save that waits on one must not end the run.
let awake: ReturnType<typeof setInterval>;

before(async () => {
  awake = setInterval(() => undefined, 1000);
  dataDir = mkdtempSync(join(tmpdir(), 'castcut-story-link-'));
  process.env.PROMPT_DATA_DIR = dataDir;
  sync = await import('../storage/auto-storage-sync');
  openBrowser();
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true, BroadcastChannel: undefined });
  route = await import('../../app/api/storage/route');
  globalThis.fetch = (async (input: string | URL, init?: RequestInit) => {
    const url = new URL(String(input), 'http://localhost');
    const method = init?.method?.toUpperCase() ?? 'GET';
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
    return Response.json({ ok: true });
  }) as typeof fetch;
  await import('../play/features');
  ({ createRoot } = await import('react-dom/client'));
  useDesk = (await import('../../hooks/useRoleplayToolOrchestration')).useRoleplayToolOrchestration;
  useSettings = (await import('../../hooks/useCachedSettings')).useCachedSettings;
  useAutosave = (await import('../../hooks/useRoleplayLibraryPersist')).useRoleplayLibraryPersist;
  useLink = (await import('../../hooks/useRoleplayLookPackDeepLink')).useRoleplayLookPackDeepLink;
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
});
afterEach(async () => {
  serverSlow = null;
  await closed();
});

/** Story opened anew in the same page: Back, Forward, or another link. */
const go = (page: () => null, index: number) => visit(createElement(page), linkOf(index));
async function reload(page: () => null) {
  openBrowser(await closed());
  await load();
  await go(page, 2);
  await stay();
}
/**
 * Another tab picks Lead 0, or opens Lead 0's Story too. It saves without this page knowing; then
 * its message comes, and the page does what TabSyncInit does with it.
 */
const otherTab = (how: 'picked' | 'opened in Story') =>
  act(async () => {
    saveSharedSettings(
      { ...loadSettingsCache().shared, ...applyCharacterRecordFresh(getCharacter('lead-0')!) },
      { notify: false }
    );
    if (how === 'opened in Story') openDraft(0, { notify: false });
    await flushBrowserStorageNow();
    await reloadBrowserStorageKeys([
      SETTINGS_CACHE_KEY,
      SETTINGS_TOOLS_SIDECAR_KEY,
      SETTINGS_PLUGINS_SIDECAR_KEY,
      SETTINGS_MAPS_SIDECAR_KEY,
      SYSTEM_WORKFLOWS_PREF_KEY,
      SESSION_LORA_PREFS_KEY,
    ]);
    invalidateSettingsCache();
    notifySettingsCacheUpdated();
  });

describe("a Cast's bible is laid over a story's draft", () => {
  const draft = (activeSessionId?: string): RoleplayToolCache => ({
    ...savedStory(2).snapshot,
    activeSessionId,
  });

  it("not over another Cast's: the draft stays as it is", () => {
    const theirs = draft('cast-lead-2');
    assert.deepEqual(withRoleplayCacheFromCastCharacter(theirs, lead(0)), theirs);
  });

  for (const [what, id, cast] of [
    ["the Cast's own", 'cast-lead-0', lead(0)],
    ['one with no id yet', undefined, lead(0)],
    ['one of no Cast', 'roleplay-1', lead(0)],
    ["the own story of a Cast's old copy", 'cast-lead-0', { ...lead(0), id: 'char-rp-cast-lead-0' }],
    ['the own story of a Cast made by Story', 'roleplay-1', { ...lead(0), id: 'char-rp-roleplay-1' }],
  ] as const) {
    it(`over ${what}`, () => {
      const next = withRoleplayCacheFromCastCharacter(draft(id), cast);
      assert.deepEqual([next.bio, next.setting], [lead(0).bio, lead(0).setting]);
      assert.equal(next.activeSessionId, id);
      assert.deepEqual(next.story, savedStory(2).snapshot.story);
    });
  }
});

describe("The page is on Lead 0's story, the stored draft is another's", () => {
  for (const [whose, index] of [
    ["Lead 2's", 2],
    ["Lead 3's, a Cast made by Story", 3],
  ] as const) {
    it(`${whose}: Lead 0's story opens, and no Cast changes`, async () => {
      const was = await used(0, index);
      openBrowser(await closed());
      await load();
      await visit(createElement(OldPage), '');
      await stay();
      assert.deepEqual(open(), on(0));
      await same(was, 'after the start');
    });
  }
});

const STATES = [
  [0, 0],
  [0, 2],
  [2, 0],
  [2, 2],
] as const;

for (const [name, page] of [
  ['desk', DeskStory],
  ['phone', PhoneStory],
] as const) {
  describe(`${name}: Story opens by Lead 2's link`, () => {
    for (const pictures of [true, false]) {
      for (const [way, start] of Object.entries(WAYS)) {
        for (const [active, draft] of STATES) {
          const browser = pictures ? 'a used browser' : 'a browser with no pictures';
          it(`${browser}, ${way}, Lead ${active} active, Lead ${draft}'s draft`, async () => {
            const was = await used(active, draft, pictures);
            openBrowser(await closed());
            await start(page);
            await stay();
            assert.deepEqual(open(), on(2));
            await same(was, 'after the start');
          });
        }
      }
    }
  });

  describe(`${name}: Lead 2 is active here, Lead 0 was picked on another device since`, () => {
    for (const [way, start] of Object.entries(WAYS)) {
      it(`a browser with no pictures, ${way}: Lead 2's link opens Lead 2`, async () => {
        const was = await used(2, 2, false);
        const mine = await closed();
        await otherDevice(mine);
        openBrowser(mine);
        await start(page);
        await stay();
        assert.deepEqual(open(), on(2));
        await same(was, 'after the start');
      });
    }

    it('a browser with no pictures, no Cast in the address: Lead 0 opens', async () => {
      await used(2, 2, false);
      const mine = await closed();
      await otherDevice(mine);
      openBrowser(mine);
      await load();
      await visit(createElement(page), '');
      await stay();
      assert.equal(open().button, 'lead-0');
    });
  });

  describe(`${name}: Story opens with no Cast in the address`, () => {
    for (const [active, draft] of STATES) {
      it(`Lead ${active} active, Lead ${draft}'s draft: the active one's story opens`, async () => {
        const was = await used(active, draft);
        openBrowser(await closed());
        await load();
        await visit(createElement(page), '');
        await stay();
        assert.deepEqual(open(), on(active));
        await same(was, 'after the start');
      });
    }
  });

  describe(`${name}: Story stands on Lead 2, another tab has Lead 0`, () => {
    for (const how of ['picked', 'opened in Story'] as const) {
      it(`${how}: nothing changes on the page's next seconds, nor after a reload`, async () => {
        const was = await used(2, 2);
        await go(page, 2);
        await idle();
        await otherTab(how);
        await stay();
        await same(was, 'no reload');
        await reload(page);
        assert.deepEqual(open(), on(2));
        await same(was, 'after a reload');
      });

      it(`${how}: a reload at once`, async () => {
        const was = await used(2, 2);
        await go(page, 2);
        await idle();
        await otherTab(how);
        await reload(page);
        assert.deepEqual(open(), on(2));
        await same(was, 'after a reload');
      });

      it(`${how}: another page and Back, then Back and Forward between both`, async () => {
        const was = await used(2, 2);
        await go(page, 2);
        await idle();
        await otherTab(how);
        await stay();
        await leave();
        for (const index of [2, 0, 2, 0, 2]) {
          await go(page, index);
          await stay();
          assert.deepEqual(open(), on(index));
          await same(was, `Lead ${index}'s address`);
        }
      });
    }

    /**
     * The page has just changed something, so it skips the other tab's message (#803), and `edit`
     * comes right after. On the page's clock the message comes 150 ms after its own change.
     */
    async function missed(edit: () => void): Promise<Kept> {
      const was = await used(2, 2);
      await go(page, 2);
      await idle();
      let time = Date.now();
      const clock = mock.method(Date, 'now', () => time);
      await act(async () => story!.edit({ extraHints: 'rain' }));
      time += 150;
      await otherTab('opened in Story');
      assert.deepEqual([story!.active, story!.draft.activeSessionId], [castId(2), storyId(2)]);
      await act(async () => edit());
      clock.mock.restore();
      await idle();
      await stay();
      await reload(page);
      return was;
    }

    it('the message is missed, a scene is edited, a reload: the words are on Lead 2 only', async () => {
      const words = ['the new words', TOLD[1]!];
      const was = await missed(() =>
        story!.edit({
          story: story!.draft.story!.map((beat, at) => ({ ...beat, blurb: words[at]! })),
        })
      );
      was[2].story.scenes = words;
      await same(was, 'after a reload');
    });

    it('the message is missed, the bible is edited, a reload: the bible is on Lead 2 only', async () => {
      const was = await missed(() =>
        story!.edit({ bio: { ...story!.draft.bio!, personality: 'a new sentence' } })
      );
      was[2].cast.bio.personality = 'a new sentence';
      was[2].story.bio.personality = 'a new sentence';
      await same(was, 'after a reload');
    });
  });
}

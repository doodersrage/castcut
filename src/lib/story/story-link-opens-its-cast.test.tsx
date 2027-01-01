/**
 * A link to a Cast's story opens that Cast's story, whoever was active (#686). The real desk and
 * phone Story hooks, this browser's storage, the startup load and the server's own save and read.
 * All names are made up.
 */
import assert from 'node:assert/strict';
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
import { pullNamespaceFromServer, resetServerStorageFingerprints } from '../storage/sync';
import type { RoleplayStoryBeat } from './roleplay';
import {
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
};
let useDesk: Desk, usePhone: Phone;
let createRoot: typeof import('react-dom/client').createRoot;
let route: typeof import('../../app/api/storage/route');
let sync: typeof import('../storage/auto-storage-sync');
let root: Root | null = null;
let story: Story | null = null;
/** The server answers a read once this is done. */
let serverSlow: Promise<void> | null = null;
/** Every message about a scene not kept, by its id: they go again after a while. */
const notices = new Map<string, string>();
subscribeSystemTrayMessages(() => {
  for (const { id, text } of getSystemTrayMessages()) notices.set(id, text);
});
const said = () => [...notices.values()].filter(text => text.includes("wasn't written yet"));
let dataDir = '';
const previousDataDir = process.env.PROMPT_DATA_DIR;

function DeskStory() {
  const vm = useDesk();
  useEffect(() => {
    story = {
      active: vm.shared.activeCharacterId,
      draft: vm.toolSettings,
      edit: vm.updateToolSettings,
      pick: id => vm.updateShared(applyCharacterRecord(getCharacter(id)!)),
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
  await meanwhile();
  answer();
  serverSlow = null;
  await act(async () => void (await started));
  await settled();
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
});
afterEach(async () => {
  serverSlow = null;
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

it('phone: "Open Story" in a Gallery showing Lead 2 opens Lead 2’s story, not the active Lead 0’s', async () => {
  openBrowser(await used({ pictures: true }));
  await load();
  const href = withCharacterQuery('/m/story', 'lead-2');
  await visit(createElement(PhoneStory), href.slice(href.indexOf('?')));
  await autosave();
  assert.deepEqual(open(), on(2));
});

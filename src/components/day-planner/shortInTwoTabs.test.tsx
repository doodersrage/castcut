/**
 * Short open in two tabs of one browser: what one changes on its board is on the other's as it
 * is there, once, and the other saves nothing of its own over it. A Short's script and its Shots
 * are told in two messages; taken in one without the other, a scene looks added or removed on
 * Script and Short makes or empties a card for it.
 *
 * Real: Short's own saving, its settings and the app-wide writer, TabSyncInit, the messages with
 * their order and times, and what the first tab saved. Stand-ins: the two tabs are one page
 * opened twice, one after the other, so the first doesn't hear the second; the database is a map
 * that answers in a millisecond, a read after the saves before it; the server says yes.
 */
import assert from 'node:assert/strict';
import { after, afterEach, before, beforeEach, describe, it, mock } from 'node:test';
import { act, createElement, useEffect } from 'react';
import type { Root } from 'react-dom/client';
import { sceneListGroups } from '@/lib/day/scene-list';
import { parseScript } from '@/lib/script/parse';
import type { TabSyncMessage } from '@/lib/storage/tab-sync';
import { scriptsNotOnServer } from '@/lib/day/__tests__/scripts-not-on-server';

const router = { push() {}, replace() {}, prefetch() {} };
mock.module('next/navigation', {
  namedExports: {
    useRouter: () => router,
    usePathname: () => '/day',
    useSearchParams: () => new URLSearchParams(),
  },
});

/** The browser's database, one for both tabs: saves one after another, a read after those before it. */
let kv = new Map<string, unknown>();
let saving: Promise<unknown> = Promise.resolve();
const answers = () => new Promise(done => setTimeout(done, 1));
const saveInTurn = (run: () => void) => (saving = saving.then(answers).then(run));
const read = <T,>(run: () => T) => saving.then(answers).then(run);
/** Rows whose next read goes wrong, once (or from then on). */
const nextRead = new Map<string, 'never ends' | 'fails' | 'always fails'>();
type Row = { key: string; value: unknown };
/** What the tab that is open does that the other can see, in order: saves and messages. */
type Seen = { at: number; row?: Row; said?: TabSyncMessage };
let seen: Seen[] = [];
const store = (row: Row) => saveInTurn(() => void kv.set(row.key, row.value));
mock.module('@/lib/app/db', {
  namedExports: {
    appDb: {
      kv: {
        get: (key: string) => {
          const wrong = nextRead.get(key);
          if (wrong !== 'always fails') nextRead.delete(key);
          if (wrong === 'never ends') return new Promise(() => {});
          if (wrong) return Promise.reject(new Error('no read'));
          return read(() => (kv.has(key) ? { key, value: structuredClone(kv.get(key)) } : undefined));
        },
        put: (row: Row) => {
          const copy = structuredClone(row);
          seen.push({ at: Date.now(), row: copy });
          return store(copy);
        },
        delete: (key: string) => saveInTurn(() => void kv.delete(key)),
        toArray: () =>
          read(() => [...kv].map(([key, value]) => ({ key, value: structuredClone(value) }))),
        clear: () => saveInTurn(() => kv.clear()),
      },
    },
  },
});

let play: typeof import('@/lib/play/settings');
let cache: typeof import('@/lib/settings/cache');
let scripts: typeof import('@/lib/day/scene-script-store-client');
let links: typeof import('@/lib/day/scene-links');
let os: typeof import('@/lib/character/os');
let storage: typeof import('@/lib/storage/browser-storage');
let sync: typeof import('@/lib/storage/auto-storage-sync');
let useSync: typeof import('./useDayShortSync').useDayShortSync;
let useMoments: typeof import('./ShortMomentScene').useShortMoments;
let Watcher: typeof import('@/components/play/ShortScriptWatcher').default;
let TabSync: typeof import('@/components/TabSyncInit').default;
type ShortHook =
  typeof import('@/hooks/useDayPlannerToolOrchestration').useDayPlannerToolOrchestration;
let useShort: ShortHook;
let createRoot: typeof import('react-dom/client').createRoot;
let roots: Root[] = [];
let short: ReturnType<ShortHook>;
let channel: BroadcastChannel;
/** The app's own too: an open one keeps this process going. */
const channels: BroadcastChannel[] = [];
let sent: string[] = [];

function ShortPage() {
  const vm = useShort('day');
  const link = links.normalizeDayShortLink(vm.toolSettings.shortLink);
  useSync({
    character: vm.character,
    toolSettings: vm.toolSettings,
    slots: vm.slots,
    stills: vm.stills,
    link,
    updateDay: vm.updateToolSettings,
  } as never);
  // As the page has it: draws again when the scripts change.
  useMoments(link, MARA, JSON.stringify(vm.slots));
  useEffect(() => {
    short = vm;
  });
  return null;
}

const MARA = 'mara';
const SCRIPTS = 'castcut-scene-scripts-v1';
const TOOLS = 'comfy-prompt-tool-settings-tools-v1';
const LORAS = 'comfy-session-lora-prefs-v1';
const settingsOf = (tool: 'scene' | 'day') =>
  tool === 'scene'
    ? cache.loadToolSettings('scene', play.DEFAULT_SCENE_TOOL_CACHE)
    : cache.loadToolSettings('day', play.DEFAULT_DAY_TOOL_CACHE);

/** Real time, in small steps: one long act would hold the page's renders back. */
async function pass(ms: number, look: () => void = () => {}) {
  const until = performance.now() + ms;
  do {
    await act(async () => {
      await new Promise(done =>
        setTimeout(done, Math.min(5, Math.max(1, until - performance.now())))
      );
    });
    look();
  } while (performance.now() < until);
}

function installBrowser() {
  const kept = new Map<string, string>();
  const local = {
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
    localStorage: local,
    sessionStorage: { ...local, getItem: () => null, setItem: () => undefined },
    location: { pathname: '/day', search: '', href: 'http://localhost/day' },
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
    visibilityState: 'visible',
    documentElement: { style: {}, dataset: {}, classList: { add() {}, remove() {}, toggle() {} } },
    createElement: () => ({ style: {}, setAttribute() {}, appendChild() {} }),
    querySelector: () => null,
  });
  Object.assign(view, { window: view, document: doc });
  Object.defineProperty(globalThis, 'window', { configurable: true, value: view });
  Object.defineProperty(globalThis, 'document', { configurable: true, value: doc });
}

/** A tab opened on Short: nothing in memory but what the database holds. */
async function openTab(parts = [TabSync, Watcher, ShortPage]) {
  installBrowser();
  storage.resetBrowserStorageCache();
  cache.invalidateSettingsCache();
  await storage.initBrowserStorage();
  for (const part of parts) {
    const root = createRoot(
      Object.assign(new EventTarget(), {
        nodeType: 1,
        nodeName: 'DIV',
        tagName: 'DIV',
        namespaceURI: 'http://www.w3.org/1999/xhtml',
        ownerDocument: document,
      }) as unknown as Element
    );
    roots.push(root);
    await act(async () => root.render(createElement(part)));
  }
  await pass(1800);
}

async function closeTab() {
  for (const root of roots) await act(async () => root.unmount());
  roots = [];
  await storage.flushBrowserStorageNow();
  await saving;
  sync.cancelScheduledAutoPush();
}

const script = () => scripts.loadSceneScriptStore().scripts.find(entry => entry.castId === MARA)!;
const headings = () => script().source.match(/^(INT|EXT)\b.*$/gm) ?? [];
type Shot = import('@/lib/day/scenes').SavedScene;
const shots = () =>
  ((settingsOf('scene') as { scenes?: Shot[] }).scenes ?? []).filter(
    shot => shot.castId === MARA
  );

const cards = () =>
  short.slots.map(({ id, location, sceneHints, line }) => [id, location, sceneHints, line]);
const shotStates = () =>
  shots()
    .map(({ id, fromDaySlot, slot, updatedAt }) => [id, fromDaySlot, slot.location, updatedAt])
    .sort((one, other) => String(one[0]).localeCompare(String(other[0])));
const inStore = () => ({
  shots: shotStates(),
  script: [script().source, script().updatedAt],
});

const patchCard = (index: number, patch: Record<string, unknown>) =>
  short.updateSlot(short.slots[index]!.id, patch as never);

const CHANGES: Record<string, () => Promise<void>> = {
  'adds a moment': async () => {
    await act(async () => short.setDayLength(4));
    await pass(30);
    await act(async () =>
      patchCard(short.slots.findIndex(slot => !slot.location), { location: 'lighthouse', sceneHints: 'She climbs the stairs.', line: 'At last.' })
    );
  },
  'removes a moment': async () => {
    await act(async () =>
      patchCard(1, { location: '', sceneHints: '', line: undefined, label: undefined })
    );
  },
  'changes a heading': async () => {
    await act(async () => patchCard(1, { location: 'fish market' }));
  },
};

const saveSource = (source: string) =>
  act(async () =>
    scripts.applySceneScriptsPatch({ scripts: [{ ...script(), source, updatedAt: Date.now() }] })
  );
/** The same on Script, which Short's board and Shots follow at once. */
const ON_SCRIPT: typeof CHANGES = {
  'adds a scene': () =>
    saveSource(`${script().source}\nINT. LIGHTHOUSE - NIGHT\n\nShe climbs the stairs.\n`),
  'removes a scene': () =>
    saveSource(script().source.replace(/^EXT\. HARBOUR AFTERNOON[^]*?(?=^EXT\.)/m, '')),
};

describe('Short open in two tabs', () => {
  const realNow = Date.now;
  before(async () => {
    installBrowser();
    const Channel = globalThis.BroadcastChannel;
    globalThis.BroadcastChannel = class extends Channel {
      constructor(name: string) {
        super(name);
        channels.push(this);
      }
    };
    Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
    globalThis.fetch = (async (input: string | URL, init?: RequestInit) => {
      const { pathname } = new URL(String(input), 'http://localhost');
      if (init?.method && init.method !== 'GET') sent.push(`${init.method} ${pathname}`);
      return scriptsNotOnServer(input, init) ?? Response.json({ ok: true });
    }) as typeof fetch;
    await import('@/lib/play/features');
    play = await import('@/lib/play/settings');
    cache = await import('@/lib/settings/cache');
    scripts = await import('@/lib/day/scene-script-store-client');
    links = await import('@/lib/day/scene-links');
    os = await import('@/lib/character/os');
    storage = await import('@/lib/storage/browser-storage');
    sync = await import('@/lib/storage/auto-storage-sync');
    useSync = (await import('./useDayShortSync')).useDayShortSync;
    useMoments = (await import('./ShortMomentScene')).useShortMoments;
    Watcher = (await import('@/components/play/ShortScriptWatcher')).default;
    TabSync = (await import('@/components/TabSyncInit')).default;
    ({ createRoot } = await import('react-dom/client'));
    useShort = (await import('@/hooks/useDayPlannerToolOrchestration'))
      .useDayPlannerToolOrchestration;
    channel = new BroadcastChannel('comfy-prompt-studio-sync-v1');
    channel.onmessage = event => void seen.push({ at: Date.now(), said: event.data });
  });
  after(() => {
    for (const open of channels) open.close();
  });
  beforeEach(async () => {
    installBrowser();
    kv = new Map();
    nextRead.clear();
    storage.resetBrowserStorageCache();
    cache.invalidateSettingsCache();
    await storage.initBrowserStorage();
    os.saveCharacters([{ ...os.createBlankCharacter('Mara'), id: MARA }]);
    cache.saveSharedSettings({
      ...cache.loadSettingsCache().shared,
      ...os.applyCharacterRecord(os.getCharacter(MARA)!),
    });
    const slots = ['morning', 'afternoon', 'night'].map(id => ({
      id,
      label: id,
      location: `harbour ${id}`,
      sceneHints: `Waits in the ${id}.`,
      line: `It is ${id}.`,
    })) as never;
    cache.saveToolSettings('day', { slots, dayLength: 3, stills: [] } as never);
    const made = links.saveDayAsShort({
      day: settingsOf('day') as never,
      castId: MARA,
      leadName: 'Mara',
    });
    assert.ok('link' in made);
    cache.saveToolSettings('day', { ...settingsOf('day'), shortLink: made.link } as never);
    await storage.flushBrowserStorageNow();
    await saving;
  });
  afterEach(async () => {
    await closeTab();
    Date.now = realNow;
  });

  /** One tab makes the change and is closed; what it saved and said, and what was there before. */
  async function firstTab(change: () => Promise<void>, parts?: Parameters<typeof openTab>[0]) {
    await openTab(parts);
    await pass(100);
    const start = structuredClone(kv);
    seen = [];
    const from = Date.now();
    await change();
    await pass(2500);
    const did = seen;
    const after = { cards: short?.slots && cards(), ...inStore() };
    seen = [];
    await closeTab();
    return { start, from, did, after };
  }

  /** The other tab, open since before the change, while the first one's saves and messages come. */
  async function secondTab(
    { start, from, did }: Awaited<ReturnType<typeof firstTab>>,
    justBefore?: () => void,
    longer = 0
  ) {
    kv = structuredClone(start);
    await openTab();
    await pass(100);
    seen = [];
    sent = [];
    const before = inStore();
    // Its clock as it was then.
    const back = Date.now() - from;
    Date.now = () => realNow() - back;
    const held: Array<ReturnType<typeof inStore>> = [before];
    const look = () => {
      const now = inStore();
      if (JSON.stringify(now) !== JSON.stringify(held.at(-1))) held.push(now);
    };
    window.addEventListener('castcut-scene-scripts-changed', look);
    for (const { at, row, said } of did)
      setTimeout(() => {
        if (row) return void store(structuredClone(row));
        if (said!.type === 'scripts-updated') justBefore?.();
        channel.postMessage(said);
      }, at - Date.now());
    await pass(4300 + longer, look);
    const scriptAt = did.find(entry => entry.row?.key === SCRIPTS)!.at;
    return {
      held,
      after: { cards: cards(), ...inStore() },
      // From when the first tab saved the script: before that, both write the board's edit.
      saved: seen.filter(({ at, row }) => row && row.key !== SCRIPTS && at >= scriptAt).length,
    };
  }

  function sameInBoth(
    first: Awaited<ReturnType<typeof firstTab>>,
    second: Awaited<ReturnType<typeof secondTab>>
  ) {
    // Never the new script with the Shots from before.
    const { shots: newShots, script: newScript } = first.after;
    const [oldScript] = second.held.map(state => state.script);
    for (const state of second.held) {
      if (JSON.stringify(state.script) === JSON.stringify(newScript))
        assert.deepEqual(state.shots, newShots, 'the new script came with its Shots');
      else assert.deepEqual(state.script, oldScript);
    }
    assert.deepEqual(second.after, first.after);
    assert.equal(second.saved, 0, 'saved over the first tab’s');
    assert.deepEqual(sent, []);
  }

  for (const [name, change] of Object.entries(CHANGES))
    it(`one ${name}: the other has the same, and saves nothing over it`, async () => {
      const first = await firstTab(change);
      sameInBoth(first, await secondTab(first));

      // Told the other way round, a moment removed here came back there.
      const at = (type: string, after = 0) =>
        first.did.findIndex((entry, index) => index > after && entry.said?.type === type);
      const saved = first.did.findIndex(entry => entry.row?.key === SCRIPTS);
      assert.ok(at('scripts-updated') < at('settings-updated', saved), 'the script is told first');
    });

  // The settings' message right after the script's is read as always: with those and the old
  // script, or with the script alone, the other tab made or emptied a card of its own.
  for (const [wrong, changes] of [
    ['never ends', ON_SCRIPT],
    ['fails', { 'adds a moment': CHANGES['adds a moment']!, 'removes a moment': CHANGES['removes a moment']! }],
  ] as const)
    for (const [name, change] of Object.entries(changes))
      it(`one ${name}, the other’s read for the script ${wrong}: still the same in both`, async () => {
        const first = await firstTab(change);
        assert.equal(headings().length, name.startsWith('adds') ? 4 : 2);
        sameInBoth(first, await secondTab(first, () => nextRead.set(TOOLS, wrong), 5000));
      });

  for (const [name, change] of Object.entries(ON_SCRIPT))
    it(`one ${name}, only the other’s LoRA choice can’t be read: still the same in both`, async () => {
      const first = await firstTab(change);
      sameInBoth(first, await secondTab(first, () => nextRead.set(LORAS, 'always fails')));
    });

  /** Each scene of the script has one card, and one Shot tied to it. */
  const oneOfEach = (scenes: number) => {
    const filled = short.slots.filter(slot => slot.location).map(slot => slot.id);
    assert.equal(headings().length, scenes);
    assert.equal(filled.length, scenes);
    const tied = shots().map(shot => shot.fromDaySlot);
    assert.deepEqual([...tied].sort(), [...filled].sort());
  };

  it('words typed just before the other tab’s moment comes stay, and it has one card', async () => {
    const words = 'She counts the lanterns twice.';
    const first = await firstTab(CHANGES['adds a moment']!);
    await secondTab(first, () => patchCard(0, { sceneHints: words }));
    assert.equal(short.slots[0]!.sceneHints, words);
    assert.ok(script().source.includes(words));
    assert.equal(shots().find(shot => shot.fromDaySlot === 'morning')!.slot.sceneHints, words);
    oneOfEach(4);
  });

  it('a scene added on Script in the other tab gets one card and one Shot', async () => {
    const first = await firstTab(async () => {
      const source = `${script().source}\nINT. LIGHTHOUSE - NIGHT\n\nShe climbs the stairs.\n`;
      scripts.applySceneScriptsPatch({
        scripts: [{ ...script(), source, updatedAt: Date.now() }],
      });
    }, [TabSync, Watcher]);
    await secondTab(first);
    oneOfEach(4);
  });

  it('one removes a moment whose Shot has a kept take: that stays on the Shot, under no scene, its picture leaves the board', async () => {
    const take = { id: 'take-1', promptId: 'take-1', imageUrl: '/view/1.png', createdAt: 1 };
    const tool = settingsOf('scene') as { scenes: Shot[] };
    cache.saveToolSettings('scene', {
      ...tool,
      scenes: tool.scenes.map(shot =>
        shot.fromDaySlot === 'afternoon' ? { ...shot, takes: [take], keptTakeId: take.id } : shot
      ),
    } as never);
    const still = { ...take, slotId: 'afternoon', status: 'completed' };
    const board = settingsOf('day');
    cache.saveToolSettings('day', {
      ...board,
      stills: [still, { ...still, slotId: 'night', promptId: 'take-2' }],
      stillsCharacterId: MARA,
    } as never);
    await storage.flushBrowserStorageNow();
    await saving;

    const state = () => {
      const { id, name, source } = script();
      const rows = sceneListGroups({
        scenes: shots(),
        scripts: [{ id, name, scenes: parseScript(source).scenes }],
        source: id,
        filter: 'all',
        flagged: new Set(),
      });
      const loose = rows.filter(row => row.label === 'No longer in the script');
      const { stills } = settingsOf('day') as {
        stills?: Array<{ slotId: string; promptId?: string }>;
      };
      return [
        loose.flatMap(row => row.scenes.map(shot => [shot.keptTakeId, shot.fromDaySlot])),
        stills?.filter(({ promptId }) => promptId).map(({ slotId }) => slotId),
      ];
    };
    const first = await firstTab(CHANGES['removes a moment']!);
    assert.deepEqual(state(), [[['take-1', undefined]], ['night']]);
    const second = await secondTab(first);
    assert.deepEqual(state(), [[['take-1', undefined]], ['night']]);
    assert.deepEqual(second.after, first.after);
  });

  // Its Shot was let go in a save of its own, a moment after the script: the other tab did the same
  // from what it had read, and its whole list of Shots went over what came in between.
  for (const later of [3, 8])
    it(`one removes a moment and a take comes for another Shot ${later} ms later: it stays`, async () => {
      const take = { id: 'take-9', promptId: 'take-9', imageUrl: '/view/9.png', createdAt: 9 };
      const takes = () =>
        shots()
          .find(shot => shot.fromDaySlot === 'night')!
          .takes?.map(({ id }) => id);
      const first = await firstTab(async () => {
        const comes = () =>
          void setTimeout(() => {
            const tool = settingsOf('scene') as { scenes: Shot[] };
            cache.saveToolSettings('scene', {
              ...tool,
              scenes: tool.scenes.map(shot =>
                shot.fromDaySlot === 'night'
                  ? { ...shot, takes: [take], updatedAt: Math.max(Date.now(), shot.updatedAt + 1) }
                  : shot
              ),
            } as never);
          }, later);
        window.addEventListener('castcut-scene-scripts-changed', comes, { once: true });
        await CHANGES['removes a moment']!();
      });
      assert.deepEqual(takes(), ['take-9'], 'the first tab has it');
      const second = await secondTab(first);
      assert.deepEqual(takes(), ['take-9']);
      assert.equal(second.saved, 0, 'saved over the first tab’s');
    });
});

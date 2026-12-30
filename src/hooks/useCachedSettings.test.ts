/**
 * A change made in another tab while this tab's guard is on (half a second after an edit, so
 * typing isn't overwritten) used to be dropped for good: the page kept the old state, and Cut's
 * next saved version wrote a deleted one back. The real hook, settings and storage run here on
 * stand-ins for React's four hooks (effects never run in a server render) and for IndexedDB; the
 * other tab writes to the stand-in database, then this tab does what TabSyncInit does.
 */
import assert from 'node:assert/strict';
import { afterEach, before, beforeEach, describe, it, mock } from 'node:test';

type Rec = Record<string, unknown>;
const TOOLS = 'comfy-prompt-tool-settings-tools-v1';
const MAIN = 'comfy-prompt-tool-settings-v1';

const db = new Map<string, unknown>();
/** Set by a test to hold a read open. */
let beforeRead: () => Promise<void> = async () => undefined;
mock.module('../lib/app/db', {
  namedExports: {
    appDb: {
      kv: {
        async get(key: string) {
          const record = db.has(key) ? { key, value: structuredClone(db.get(key)) } : undefined;
          await beforeRead();
          return record;
        },
        put: async (record: { key: string; value: unknown }) =>
          void db.set(record.key, structuredClone(record.value)),
        delete: async (key: string) => void db.delete(key),
        toArray: async () => [...db].map(([key, value]) => ({ key, value: structuredClone(value) })),
        clear: async () => db.clear(),
      },
    },
  },
});

/** The page being rendered: its hooks' slots and its effects. */
class Page {
  slots: unknown[] = [];
  effects: Array<{ deps: unknown[]; cleanup?: () => void }> = [];
  at = 0;
  effectAt = 0;
  queued: Array<() => void> = [];
}
let page: Page;
const same = (a: unknown[], b: unknown[]) => a.every((value, index) => Object.is(value, b[index]));
mock.module('react', {
  namedExports: {
    useState(initial: unknown) {
      const own = page;
      const index = own.at++;
      if (!(index in own.slots))
        own.slots[index] = typeof initial === 'function' ? initial() : initial;
      return [
        own.slots[index],
        (next: unknown) => {
          own.slots[index] = typeof next === 'function' ? next(own.slots[index]) : next;
        },
      ];
    },
    useRef: (initial: unknown) => (page.slots[page.at++] ??= { current: initial }),
    useCallback(fn: unknown, deps: unknown[]) {
      const index = page.at++;
      const kept = page.slots[index] as { fn: unknown; deps: unknown[] } | undefined;
      if (kept && same(kept.deps, deps)) return kept.fn;
      page.slots[index] = { fn, deps };
      return fn;
    },
    useEffect(run: () => (() => void) | void, deps: unknown[]) {
      const own = page;
      const index = own.effectAt++;
      const kept = own.effects[index];
      if (kept && same(kept.deps, deps)) return;
      own.queued.push(() => {
        kept?.cleanup?.();
        own.effects[index] = { deps, cleanup: run() || undefined };
      });
    },
  },
});

let useCachedSettings: typeof import('./useCachedSettings').useCachedSettings;
let settings: typeof import('../lib/settings/cache');
let storage: typeof import('../lib/storage/browser-storage');
let cutRoom: typeof import('../lib/film/cut-room');

function render(tool = 'cut') {
  page.at = 0;
  page.effectAt = 0;
  // eslint-disable-next-line react-hooks/rules-of-hooks -- rendered by hand (see the top)
  const out = useCachedSettings(tool as 'cut', {});
  for (const effect of page.queued.splice(0)) effect();
  return out as unknown as {
    mounted: boolean;
    toolSettings: Rec;
    updateToolSettings: (patch: Rec) => void;
  };
}
/** Promises and dynamic imports settle; the clock stands still. */
const settle = async () => {
  for (let turn = 0; turn < 10; turn += 1) await new Promise(done => setImmediate(done));
};
/**
 * The clock, by hand: node's mock.timers dropped a waiting timer when storage cleared its own.
 * Each timer due runs at its own time, and what it starts is done before the next.
 */
let now = 0;
let timers: Array<{ at: number; run: () => void }> = [];
const real = { setTimeout: globalThis.setTimeout, clearTimeout: globalThis.clearTimeout, now: Date.now };
function handClock() {
  now = 1_800_000_000_000;
  timers = [];
  Date.now = () => now;
  globalThis.setTimeout = ((run: () => void, ms = 0) => {
    const timer = { at: now + ms, run };
    timers.push(timer);
    return timer;
  }) as never;
  globalThis.clearTimeout = ((timer: unknown) => {
    timers = timers.filter(entry => entry !== timer);
  }) as never;
}
const pass = async (ms: number) => {
  const end = now + ms;
  for (;;) {
    const next = timers.filter(timer => timer.at <= end).sort((a, b) => a.at - b.at)[0];
    if (!next) break;
    timers = timers.filter(timer => timer !== next);
    now = Math.max(now, next.at);
    next.run();
    await settle();
  }
  now = end;
  await settle();
};
const stored = (tool: string) => (db.get(TOOLS) as { tools: Record<string, Rec> }).tools[tool]!;

async function open(tools: Record<string, Rec>, tool = 'cut') {
  const updatedAt = Date.now();
  db.clear();
  db.set(TOOLS, { tools, updatedAt });
  db.set(MAIN, { shared: { qwen2512LightningFp8Migrated: true }, tools: {}, updatedAt });
  // Its other parts, or the first load writes them.
  db.set('comfy-prompt-tool-settings-maps-v1', { updatedAt });
  db.set('comfy-prompt-tool-settings-plugins-v1', { installedPlugins: [], updatedAt });
  storage.resetBrowserStorageCache();
  settings.invalidateSettingsCache();
  page = new Page();
  render(tool);
  await settle();
  assert.equal(render(tool).mounted, true);
}
const tabMessage = async () => {
  await storage.reloadBrowserStorageKeys([MAIN, TOOLS]);
  settings.invalidateSettingsCache();
  settings.notifySettingsCacheUpdated();
};
async function otherTab(tool: string, change: (now: Rec) => Rec) {
  const all = structuredClone(db.get(TOOLS)) as { tools: Record<string, Rec>; updatedAt: number };
  all.tools[tool] = { ...all.tools[tool], ...change(all.tools[tool]!) };
  all.updatedAt = Date.now();
  db.set(TOOLS, all);
  db.set(MAIN, { ...(db.get(MAIN) as Rec), updatedAt: Date.now() });
  await tabMessage();
  await settle();
}

const version = (name: string) => ({ id: name, name, savedAt: Date.now() });
const names = (cut: Rec) => (cut.versions as Array<{ name: string }>).map(entry => entry.name);
const save = (name: string) => {
  const cut = render();
  cut.updateToolSettings(cutRoom.saveCutVersionsPatch(cut.toolSettings, [version(name)]));
};
const twoVersions = () => ({ cut: { versions: [version('two'), version('one')] } });
const deleteOne = (cut: Rec) => cutRoom.deleteCutVersionPatch(cut, 'one') as Rec;

describe('useCachedSettings: a change from another tab', () => {
  before(async () => {
    // No real channel to other tabs (tab-sync.ts): it would keep the test process running.
    Object.defineProperty(globalThis, 'BroadcastChannel', { configurable: true, value: undefined });
    const target = new EventTarget();
    const values = new Map<string, string>();
    const localStorage = {
      get length() {
        return values.size;
      },
      key: (index: number) => [...values.keys()][index] ?? null,
      getItem: (key: string) => values.get(key) ?? null,
      setItem: (key: string, value: string) => void values.set(key, value),
      removeItem: (key: string) => void values.delete(key),
    };
    Object.defineProperty(globalThis, 'window', {
      configurable: true,
      value: Object.assign(target, { localStorage, sessionStorage: localStorage }),
    });
    settings = await import('../lib/settings/cache');
    storage = await import('../lib/storage/browser-storage');
    cutRoom = await import('../lib/film/cut-room');
    ({ useCachedSettings } = await import('./useCachedSettings'));
  });
  beforeEach(() => {
    beforeRead = async () => undefined;
    handClock();
  });
  afterEach(async () => {
    for (const effect of page.effects) effect.cleanup?.();
    await settle();
    delete (globalThis as { document?: unknown }).document;
    globalThis.setTimeout = real.setTimeout;
    globalThis.clearTimeout = real.clearTimeout;
    Date.now = real.now;
  });

  it('Cut: a delete arriving inside the guard shows when it ends, and the next save keeps it', async () => {
    await open(twoVersions());
    save('long');
    await pass(150);
    await otherTab('cut', deleteOne);
    assert.deepEqual(names(render().toolSettings), ['long', 'two', 'one'], 'held by the guard');
    await pass(349);
    assert.deepEqual(names(render().toolSettings), ['long', 'two', 'one'], 'still held');
    await pass(1);
    assert.deepEqual(names(render().toolSettings), ['long', 'two']);
    save('next');
    await settle();
    assert.deepEqual(names(stored('cut')), ['next', 'long', 'two']);
  });

  it('Cut: a delete arriving after the guard shows at once', async () => {
    await open(twoVersions());
    save('long');
    await pass(500);
    await otherTab('cut', deleteOne);
    assert.deepEqual(names(render().toolSettings), ['long', 'two']);
  });

  it('Scene: the same, and what this tab typed stays', async () => {
    await open({ scene: { notes: '', partner: 'old' } }, 'scene');
    render('scene').updateToolSettings({ notes: 'rain ' });
    await pass(100);
    await otherTab('scene', () => ({ partner: 'new' }));
    assert.equal(render('scene').toolSettings.partner, 'old');
    await pass(400);
    assert.equal(render('scene').toolSettings.partner, 'new');
    assert.equal(render('scene').toolSettings.notes, 'rain ', 'as typed, its last space too');
    await pass(100);
    await otherTab('scene', () => ({ partner: 'newer' }));
    assert.equal(render('scene').toolSettings.partner, 'newer');
  });

  it('typing on renews the wait: nothing is replaced until half a second after the last key', async () => {
    await open({ scene: { notes: '', partner: 'old' } }, 'scene');
    const type = (notes: string) => render('scene').updateToolSettings({ notes });
    type('r');
    await pass(100);
    await otherTab('scene', () => ({ partner: 'new' }));
    for (const notes of ['ra', 'rai', 'rain']) {
      await pass(300);
      type(notes);
      await settle();
      assert.equal(render('scene').toolSettings.notes, notes);
      assert.equal(render('scene').toolSettings.partner, 'old');
    }
    await pass(499);
    assert.equal(render('scene').toolSettings.partner, 'old');
    await pass(1);
    assert.equal(render('scene').toolSettings.partner, 'new');
    assert.equal(render('scene').toolSettings.notes, 'rain');
  });

  it('several events inside the guard: one refresh', async () => {
    await open(twoVersions());
    save('long');
    await pass(100);
    const before = render().toolSettings;
    for (let n = 0; n < 5; n += 1) await tabMessage();
    await settle();
    assert.equal(render().toolSettings, before);
    assert.equal(timers.filter(timer => timer.at === now + 400).length, 1, 'one timer waits');
    await pass(400);
    const after = render().toolSettings;
    assert.notEqual(after, before, 'refreshed');
    await pass(3000);
    assert.equal(render().toolSettings, after, 'and only once');
  });

  it('after a mood chip the wait is still two seconds', async () => {
    await open({ day: { dayMood: 'everyday', note: 'old' } }, 'day');
    render('day').updateToolSettings({ dayMood: 'cozy' });
    await pass(100);
    await otherTab('day', () => ({ note: 'new' }));
    await pass(1899);
    assert.equal(render('day').toolSettings.note, 'old');
    await pass(1);
    assert.equal(render('day').toolSettings.note, 'new');
    assert.equal(render('day').toolSettings.dayMood, 'cozy');
  });

  it('a save by another part of this page: the held refresh keeps this tab’s newest words', async () => {
    await open({ scene: { notes: '', partner: 'old' } }, 'scene');
    render('scene').updateToolSettings({ notes: 'first' });
    await settle();
    settings.saveToolSettings('scene', { partner: 'new' } as never);
    await settle();
    await pass(200);
    render('scene').updateToolSettings({ notes: 'second' });
    await settle();
    await pass(500);
    assert.equal(render('scene').toolSettings.notes, 'second');
    assert.equal(render('scene').toolSettings.partner, 'new');
  });

  it('an edit made while the other tab’s change is being read is not taken back', async () => {
    await open({ scene: { notes: 'before' }, cut: { versions: [version('kept')] } }, 'scene');
    const gates: Array<() => void> = [];
    beforeRead = () => new Promise<void>(done => gates.push(done));
    const message = tabMessage();
    await settle();
    render('scene').updateToolSettings({ notes: 'typed' });
    await settle();
    gates.forEach(open => open());
    await message;
    await settle();
    await pass(500);
    assert.equal(render('scene').toolSettings.notes, 'typed', 'on screen');
    assert.deepEqual(names(stored('cut')), ['kept'], 'the other tools are still stored');
  });

  /** A field that saves when left: `value` typed over `defaultValue`. */
  let unsavedForm = false;
  const focus = (field: Rec | null) =>
    Object.defineProperty(globalThis, 'document', {
      configurable: true,
      value: {
        activeElement: field,
        querySelector: (selector: string) =>
          unsavedForm && selector === 'form[data-unsaved-text]' ? {} : null,
      },
    });
  /** Two versions, one saved here, one deleted in the other tab inside the guard. */
  async function heldDelete(field: Rec) {
    await open(twoVersions());
    save('long');
    await pass(100);
    focus(field);
    await otherTab('cut', deleteOne);
  }
  const typed = { type: 'text', value: 'Hello th', defaultValue: 'Hello' };

  it('text not saved yet in the focused field holds the refresh, look after look', async () => {
    await heldDelete(typed);
    const shown = render().toolSettings;
    await pass(400);
    assert.equal(render().toolSettings, shown, 'the first look');
    await pass(5000);
    assert.equal(render().toolSettings, shown, 'and the ones after');
    assert.equal(timers.filter(timer => timer.at <= now + 500).length, 1, 'one timer waits');
  });

  it('left without a save: the change shows at the next look', async () => {
    await heldDelete(typed);
    await pass(1000);
    assert.deepEqual(names(render().toolSettings), ['long', 'two', 'one']);
    focus(null);
    await pass(500);
    assert.deepEqual(names(render().toolSettings), ['long', 'two']);
  });

  it('left with a save: the change shows, and the save stays', async () => {
    await heldDelete(typed);
    await pass(1000);
    focus(null);
    render().updateToolSettings({ subtitle: 'Hello there' });
    await pass(499);
    assert.deepEqual(names(render().toolSettings), ['long', 'two', 'one']);
    await pass(500);
    assert.deepEqual(names(render().toolSettings), ['long', 'two']);
    assert.equal(render().toolSettings.subtitle, 'Hello there');
    assert.equal(stored('cut').subtitle, 'Hello there');
  });

  for (const [what, field] of Object.entries({
    'text as saved': { type: 'text', value: 'Hello', defaultValue: 'Hello' },
    'a checkbox': { type: 'checkbox', value: 'on', defaultValue: '' },
    'a button': { type: 'button', value: '' },
    'the page itself': {},
  }))
    it(`the focus on ${what} doesn’t hold it`, async () => {
      await heldDelete(field);
      await pass(400);
      assert.deepEqual(names(render().toolSettings), ['long', 'two']);
    });

  it('a field React controls holds it while it says its text is unsaved', async () => {
    let unsaved: string | null = 'true';
    await heldDelete({
      type: 'text',
      value: 'Hello th',
      defaultValue: 'Hello th',
      getAttribute: (name: string) => (name === 'data-unsaved-text' ? unsaved : null),
    });
    await pass(3000);
    assert.deepEqual(names(render().toolSettings), ['long', 'two', 'one']);
    unsaved = null;
    await pass(500);
    assert.deepEqual(names(render().toolSettings), ['long', 'two']);
  });

  it('a form with unsaved text holds it with the focus on its Save button', async t => {
    t.after(() => void (unsavedForm = false));
    unsavedForm = true;
    await heldDelete({ type: 'submit', value: '' });
    await pass(3000);
    assert.deepEqual(names(render().toolSettings), ['long', 'two', 'one']);
    unsavedForm = false;
    await pass(500);
    assert.deepEqual(names(render().toolSettings), ['long', 'two']);
  });

  it('a half-typed number holds it', async () => {
    const number = { type: 'number', value: '', defaultValue: '', validity: { badInput: true } };
    await heldDelete(number);
    await pass(3000);
    assert.deepEqual(names(render().toolSettings), ['long', 'two', 'one']);
  });

  it('a message after the guard refreshes at once, as before, and ends the wait', async () => {
    await heldDelete(typed);
    await pass(1000);
    await otherTab('cut', () => ({ reelNote: 'new' }));
    const shown = render().toolSettings;
    assert.equal(shown.reelNote, 'new');
    focus(null);
    await pass(3000);
    assert.equal(render().toolSettings, shown, 'not read again');
  });

  it('a page left before the guard ends: no refresh', async () => {
    await open(twoVersions());
    save('long');
    await pass(100);
    await otherTab('cut', deleteOne);
    const shown = render().toolSettings;
    for (const effect of page.effects) effect.cleanup?.();
    await pass(3000);
    assert.equal(render().toolSettings, shown);
  });

  it('a tool changed before the guard ends: read once, by the new tool', async () => {
    await open({ ...twoVersions(), scene: { notes: 'rain' } });
    save('long');
    await pass(100);
    await otherTab('cut', deleteOne);
    render('scene');
    await settle();
    const shown = render('scene').toolSettings;
    assert.equal(shown.notes, 'rain');
    await pass(3000);
    assert.equal(render('scene').toolSettings, shown);
  });

  for (const tool of ['roleplay', 'fitting', 'scene', 'cut', 'day'])
    it(`${tool}: a save changes its own field only, what another tab stored stays`, async () => {
      await open({ [tool]: { notes: 'old', tone: 'calm' } }, tool);
      await pass(500);
      render(tool).updateToolSettings({ notes: 'ty' });
      await pass(150);
      await otherTab(tool, () => ({ tone: 'elsewhere' }));
      assert.equal(render(tool).toolSettings.tone, 'calm', 'not drawn yet');
      render(tool).updateToolSettings({ notes: 'typed' });
      await pass(500);
      const { notes, tone } = stored(tool);
      assert.deepEqual([notes, tone], ['typed', 'elsewhere']);
      const drawn = render(tool).toolSettings;
      assert.deepEqual([drawn.notes, drawn.tone], ['typed', 'elsewhere']);
    });

  for (const tool of ['roleplay', 'fitting', 'scene', 'cut'])
    it(`${tool}: the same after a start’s answer the page hasn’t drawn`, async () => {
      const { mergeStartupServerSettings, startsJoined } = await import('../lib/storage/merge');
      await import('../lib/day/short-start');
      await open({ [tool]: { notes: 'old', tone: 'calm' } }, tool);
      await pass(500);
      const joined = startsJoined();
      mergeStartupServerSettings({}, {}, {});
      assert.equal(startsJoined(), joined + 1);
      db.set(TOOLS, { tools: { [tool]: { notes: 'old', tone: 'server' } }, updatedAt: Date.now() });
      await storage.reloadBrowserStorageKeys([TOOLS]);
      settings.invalidateSettingsCache();
      render(tool).updateToolSettings({ notes: 'typed' });
      await settle();
      const { notes, tone } = stored(tool);
      assert.deepEqual([notes, tone], ['typed', 'server']);
      const drawn = render(tool).toolSettings;
      assert.deepEqual([drawn.notes, drawn.tone], ['typed', 'server']);
    });
});

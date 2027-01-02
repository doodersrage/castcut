/**
 * "Write it" lands one moment's scene after another while the cards can be typed on: what is typed
 * on any card stays on it and reaches its Shot and the script (#911). The real Short page, its own
 * saving and the app-wide writer, at real speed; only the writer's answers are made up.
 */
import assert from 'node:assert/strict';
import { afterEach, before, beforeEach, describe, it, mock } from 'node:test';
import { act, createElement, useEffect } from 'react';
import type { Root } from 'react-dom/client';
import {
  applyCharacterRecord,
  applyCharacterRecordFresh,
  createBlankCharacter,
  getCharacter,
  saveCharacters,
} from '@/lib/character/os';
import { DEFAULT_DAY_TOOL_CACHE, DEFAULT_SCENE_TOOL_CACHE } from '@/lib/play/settings';
import type { DaySlotId } from '@/lib/day/planner';
import { normalizeDayShortLink, saveDayAsShort } from '@/lib/day/scene-links';
import { applySceneScriptsPatch, loadSceneScriptStore } from '@/lib/day/scene-script-store-client';
import {
  invalidateSettingsCache,
  loadSettingsCache,
  loadToolSettings,
  saveSharedSettings,
  saveToolSettings,
} from '@/lib/settings/cache';
import { flushBrowserStorageNow, resetBrowserStorageCache } from '@/lib/storage/browser-storage';
import ShortScriptWatcher from '@/components/play/ShortScriptWatcher';
import { useDayShortSync } from './useDayShortSync';
import { useShortDialogue } from './useShortDialogue';
import { scriptsNotOnServer } from '@/lib/day/__tests__/scripts-not-on-server';

const router = { push() {}, replace() {}, prefetch() {} };
mock.module('next/navigation', {
  namedExports: {
    useRouter: () => router,
    usePathname: () => '/day',
    useSearchParams: () => new URLSearchParams(),
  },
});

type ShortHook =
  typeof import('@/hooks/useDayPlannerToolOrchestration').useDayPlannerToolOrchestration;
let useShort: ShortHook;
let createRoot: typeof import('react-dom/client').createRoot;
let cancelScheduledAutoPush: () => void;
let page: Root | null = null;
let app: Root | null = null;
let short: ReturnType<ShortHook>;
let writer: ReturnType<typeof useShortDialogue>;

/** The writer's scenes, each held until a row lets it go. */
const asked: Array<{ index: number; land: (text: string) => void }> = [];
let written: number[] = [];

function ShortPage() {
  const vm = useShort('day');
  const day = vm.toolSettings;
  useDayShortSync({
    character: vm.character,
    toolSettings: day,
    slots: vm.slots,
    stills: vm.stills,
    link: normalizeDayShortLink(day.shortLink),
    updateDay: vm.updateToolSettings,
  } as never);
  const dialogue = useShortDialogue({ character: vm.character });
  useEffect(() => {
    short = vm;
    writer = dialogue;
  });
  return null;
}

/** Real time, in small steps: one long act would hold the page's renders back. */
async function pass(ms: number) {
  const until = Date.now() + ms;
  do {
    await act(async () => {
      await new Promise(done => setTimeout(done, Math.min(20, Math.max(1, until - Date.now()))));
    });
  } while (Date.now() < until);
}

function newRoot() {
  const element = Object.assign(new EventTarget(), {
    nodeType: 1,
    nodeName: 'DIV',
    tagName: 'DIV',
    namespaceURI: 'http://www.w3.org/1999/xhtml',
    ownerDocument: document,
  });
  return createRoot(element as unknown as Element);
}

async function openApp() {
  app = newRoot();
  page = newRoot();
  await act(async () => app!.render(createElement(ShortScriptWatcher)));
  await act(async () => page!.render(createElement(ShortPage)));
  await pass(50);
}

async function closeApp() {
  await act(async () => page?.unmount());
  await act(async () => app?.unmount());
  page = app = null;
}

async function reload() {
  await closeApp();
  await flushBrowserStorageNow();
  resetBrowserStorageCache();
  invalidateSettingsCache();
  await openApp();
  await pass(1800);
}

function installBrowser() {
  const kept = new Map<string, string>();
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
  resetBrowserStorageCache();
  invalidateSettingsCache();
}

const MARA = 'mara';
const INES = 'ines';
const LINES = ['The first boat is late.', 'The last boat is gone.'];
const WORDS = 'She counts the lanterns twice.';

const script = () => loadSceneScriptStore().scripts.find(entry => entry.castId === MARA)!;
const shots = () =>
  (loadToolSettings('scene', DEFAULT_SCENE_TOOL_CACHE).scenes ?? []).filter(
    scene => scene.castId === MARA && scene.fromDaySlot
  );
const board = () => loadToolSettings('day', DEFAULT_DAY_TOOL_CACHE);

const type = (index: number, words: string) =>
  short.updateSlot(short.slots[index]!.id, { sceneHints: words });

const says = (line: string, cue = 'MARA') => `\n${cue}\n${line}\n`;

/** The writer's answer for a moment: under its heading, with its line. */
async function land(
  index: number,
  justBefore?: () => void,
  spoken = says(LINES[index]!),
  beforeRedraw?: () => void
) {
  const at = asked.findIndex(waiting => waiting.index === index);
  assert.ok(at >= 0, `the writer was asked for scene ${index}`);
  const [entry] = asked.splice(at, 1);
  const heading = script().source.split('\n').filter(line => /^(INT|EXT)\b/.test(line))[index]!;
  await act(async () => {
    justBefore?.();
    entry!.land(`${heading}\n\nShe waits by the boats.\n${spoken}`);
    if (!beforeRedraw) return;
    // Until it is in the script, not a moment longer: the page hasn't drawn it yet.
    for (let turn = 0; turn < 200 && !script().source.includes(LINES[index]!); turn += 1)
      await new Promise(done => setImmediate(done));
    assert.equal(short.slots[index]!.line, undefined, 'not drawn yet');
    beforeRedraw();
  });
  await act(async () => {
    await new Promise(done => setTimeout(done, 20));
  });
  assert.ok(script().source.includes(LINES[index]!), `scene ${index} is in the script`);
}

/** Where a card's beat, and every line written so far, can be found. */
function found(slotId: DaySlotId, words: string) {
  const { source } = script();
  return {
    card: short.slots.find(slot => slot.id === slotId)?.sceneHints,
    shot: shots().find(scene => scene.fromDaySlot === slotId)?.slot.sceneHints,
    inScript: source.includes(words),
    lines: LINES.map(line => source.split(line).length - 1),
    cardLines: short.slots.map(slot => slot.line),
    shotLines: ['morning', 'night'].map(
      id => shots().find(scene => scene.fromDaySlot === id)?.slot.line
    ),
    waiting: shots().filter(scene => scene.pendingEdit).length,
    shots: shots().length,
  };
}
const everywhere = (words: string) => ({
  card: words,
  shot: words,
  // A written scene stands in place of its card's first beat.
  inScript: words === WORDS,
  lines: [1, 1],
  cardLines: LINES,
  shotLines: LINES,
  waiting: 0,
  shots: 2,
});

describe('"Write it" while the cards are typed on', () => {
  before(async () => {
    installBrowser();
    Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true, BroadcastChannel: undefined });
    globalThis.fetch = (async (input: string | URL, init?: RequestInit) => {
      const { pathname } = new URL(String(input), 'http://localhost');
      if (pathname !== '/api/script-episode')
        return scriptsNotOnServer(input, init) ?? Response.json({ ok: true });
      const body = JSON.parse(String(init?.body)) as { step?: string; index?: number };
      if (body.step !== 'scene') return Response.json({ error: 'not now' }, { status: 500 });
      written.push(body.index!);
      return new Promise<Response>(done =>
        asked.push({ index: body.index!, land: text => done(Response.json({ text })) })
      );
    }) as typeof fetch;
    await import('@/lib/play/features');
    // No server to start from: the start is over.
    (await import('@/lib/storage/sync-status')).noteStartupPull(true);
    ({ createRoot } = await import('react-dom/client'));
    useShort = (await import('@/hooks/useDayPlannerToolOrchestration'))
      .useDayPlannerToolOrchestration;
    ({ cancelScheduledAutoPush } = await import('@/lib/storage/auto-storage-sync'));
  });

  /** Opens a Cast member with a written Short of two moments, in step. */
  const makeShort = (
    castId: string,
    name: string,
    lines: string[] = [],
    ids: string[] = ['morning', 'night']
  ) => {
    saveSharedSettings({
      ...loadSettingsCache().shared,
      ...applyCharacterRecord(getCharacter(castId)!),
    });
    const slots = ids.map((id, at) => ({
      id,
      label: id,
      location: 'harbour',
      sceneHints: castId === MARA ? `Waits in the ${id}.` : `${name} sails in the ${id}.`,
      line: lines[at],
    })) as never;
    saveToolSettings('day', { ...board(), slots, dayLength: ids.length, stills: [], shortLink: undefined });
    const made = saveDayAsShort({ day: board(), castId, leadName: name });
    assert.ok('link' in made);
    saveToolSettings('day', { ...board(), shortLink: made.link });
  };
  /** Mara's Short on the page, its first scene landed and its second asked for. */
  const begin = async (lines?: string[]) => {
    makeShort(MARA, 'Mara', lines);
    await openApp();
    await pass(1700);
    await writeAgain();
  };
  const writeAgain = async () => {
    await act(async () => void writer.write('A harbour town.'));
    await pass(50);
    await land(0);
    await pass(1700);
  };
  beforeEach(() => {
    installBrowser();
    asked.length = 0;
    written = [];
    saveCharacters([
      { ...createBlankCharacter('Mara'), id: MARA },
      { ...createBlankCharacter('Ines'), id: INES },
    ]);
  });
  afterEach(async () => {
    await closeApp();
    cancelScheduledAutoPush();
  });

  const stays = async (slotId: DaySlotId, words: string) => {
    await pass(3500);
    assert.deepEqual(found(slotId, words), everywhere(words));
    assert.equal(writer.writing, null);
    await reload();
    assert.deepEqual(found(slotId, words), everywhere(words), 'after a reload');
    assert.deepEqual(written, [0, 1], 'each scene written once');
  };

  // Typed on one card while others land: a key on its way before the page has drawn the landing.
  for (const turns of [0, 3, 20])
    it(`keeps every written line while another card is typed on (${turns})`, async () => {
      const ids = ['morning', 'afternoon', 'evening', 'night'];
      const lines = [...LINES, 'Bring the red lamp.', 'We sleep on deck.'];
      const typed = 'She counts the lanterns twice, then the ropes.';
      let length = 0;
      const key = () => type(0, typed.slice(0, (length += 1)));
      const keys = async (count: number) => {
        for (let at = 0; at < count; at += 1) {
          await act(async () => key());
          await pass(110);
        }
      };
      const turn = async (count: number) => {
        for (let at = 0; at < count; at += 1) await new Promise(done => setImmediate(done));
      };
      const answer = async (index: number) => {
        for (let wait = 0; wait < 100 && asked[0]?.index !== index; wait += 1) await pass(10);
        const entry = asked.shift();
        assert.equal(entry?.index, index);
        const heading = script().source.match(/^(INT|EXT)\b.*$/gm)![index]!;
        entry!.land(`${heading}\n\nShe waits by the boats.\n${says(lines[index]!)}`);
      };
      makeShort(MARA, 'Mara', [], ids);
      await openApp();
      await pass(1700);
      await act(async () => void writer.write('A harbour town.'));
      await act(async () => answer(0));
      await keys(5);
      for (const index of [1, 2]) {
        await act(async () => {
          await answer(index);
          await turn(turns);
          key();
          await turn(40);
          key();
        });
        await keys(5);
      }
      await act(async () => type(0, typed));
      await act(async () => answer(3));
      const all = () => ({
        lines: lines.map(line => script().source.split(line).length - 1),
        cards: short.slots.map(slot => slot.line),
        shots: ids.map(id => shots().find(scene => scene.fromDaySlot === id)?.slot.line),
        typed: [short.slots[0]!.sceneHints, script().source.includes(typed)],
      });
      const kept = { lines: [1, 1, 1, 1], cards: lines, shots: lines, typed: [typed, true] };
      await pass(3500);
      assert.deepEqual(all(), kept);
      await reload();
      assert.deepEqual(all(), kept, 'after a reload');
    });

  for (const before of [100, 600]) {
    it(`keeps words typed on another card ${before} ms before a scene lands`, async () => {
      await begin();
      await act(async () => type(0, WORDS));
      await pass(before);
      await land(1);
      await stays('morning', WORDS);
    });
    it(`keeps the beat typed on the landing card ${before} ms before`, async () => {
      await begin();
      await act(async () => type(1, WORDS));
      await pass(before);
      await land(1);
      await stays('night', WORDS);
    });
  }

  it('keeps words typed just as a scene lands', async () => {
    await begin();
    await land(1, () => type(0, WORDS));
    await stays('morning', WORDS);
  });

  for (const [at, slotId, card] of [
    [0, 'morning', 'another card'],
    [1, 'night', 'the landed card'],
  ] as const)
    it(`keeps a key pressed on ${card} before the page shows the landed scene`, async () => {
      await begin();
      await land(1, undefined, undefined, () => type(at, WORDS));
      await stays(slotId, WORDS);
    });

  it('keeps two quick edits on two cards', async () => {
    await begin();
    await land(1);
    await pass(1700);
    const second = 'She rows home alone.';
    await act(async () => {
      type(0, WORDS);
      type(1, second);
    });
    await stays('morning', WORDS);
    assert.equal(short.slots[1]!.sceneHints, second);
    assert.ok(script().source.includes(second));
  });

  it('asks nothing and writes nothing again when nothing was typed', async () => {
    await begin();
    await land(1);
    await pass(50);
    const landed = { ...script() };
    await pass(3500);
    assert.deepEqual(script(), landed);
    await stays('morning', 'Waits in the morning.');
  });

  // A card with a line from an earlier "Write it": only the landing changed it, not the player.
  const OLD = ['Is it morning?', 'Wait for me.'];
  /** The night scene has these lines, once each; its card has this one, and the typed beat. */
  const keepsLines = async (lines: string[], cardLine: string | undefined) => {
    const at = () => {
      const { source } = script();
      const shot = shots().find(scene => scene.fromDaySlot === 'night')!;
      return {
        words: source.includes(WORDS),
        lines: lines.map(line => source.split(line).length - 1),
        card: short.slots[1]!.line,
        shot: shot.slot.line,
        beat: [short.slots[1]!.sceneHints, shot.slot.sceneHints],
        waiting: shots().filter(scene => scene.pendingEdit).length,
      };
    };
    const all = {
      words: true,
      lines: lines.map(() => 1),
      card: cardLine,
      shot: cardLine,
      beat: [WORDS, WORDS],
      waiting: 0,
    };
    await pass(3500);
    assert.deepEqual(at(), all);
    await reload();
    assert.deepEqual(at(), all, 'after a reload');
  };

  it('keeps the written lines of a card that had a line and now gets none', async () => {
    await begin(OLD);
    await act(async () => type(1, WORDS));
    await pass(600);
    await land(1, undefined, says(LINES[1]!, 'MARA (V.O.)'));
    await keepsLines([LINES[1]!], undefined);
  });

  it('keeps the written lines of a card whose new line isn’t the first', async () => {
    await begin(OLD);
    await land(1, undefined, `${says(LINES[1]!)}\nShe turns.\n${says(OLD[1]!)}`);
    await pass(1700);
    // The first line's shot has a Shot of its own, as Render the short makes it.
    const first = script().shots!.find(shot => shot.line === LINES[1])!;
    const tool = loadToolSettings('scene', DEFAULT_SCENE_TOOL_CACHE);
    const { fromDaySlot: _slot, ...card } = shots().find(scene => scene.fromDaySlot === 'night')!;
    const own = {
      ...card,
      id: 'first-line',
      slot: { ...card.slot, line: LINES[1] },
      fromScript: { ...card.fromScript!, shotId: first.id },
    };
    await act(async () => {
      saveToolSettings('scene', { ...tool, scenes: [...(tool.scenes ?? []), own] });
      const shots = script().shots!.map(shot =>
        shot.id === first.id ? { ...shot, madeSceneId: own.id } : shot
      );
      applySceneScriptsPatch({
        scripts: loadSceneScriptStore().scripts.map(entry =>
          entry.castId === MARA ? { ...entry, shots } : entry
        ),
      });
    });
    await pass(1700);
    await writeAgain();
    await act(async () => type(1, WORDS));
    await pass(600);
    const now = 'Now we can go.';
    await land(1, undefined, `${says(LINES[1]!)}\nShe turns.\n${says(now)}`);
    await keepsLines([LINES[1]!, now], now);
  });

  it('leaves the board alone once another Cast’s Short is on it', async () => {
    makeShort(INES, 'Ines');
    await begin();
    await act(async () => short.updateShared(applyCharacterRecordFresh(getCharacter(INES)!)));
    await pass(3500);
    const theirs = () => {
      const { slots, shortLink } = board();
      return {
        cards: slots?.map(({ id, sceneHints, line }) => [id, sceneHints, line]),
        link: [shortLink?.castId, shortLink?.scriptId],
        script: loadSceneScriptStore().scripts.find(entry => entry.castId === INES)?.source,
      };
    };
    const before = structuredClone(theirs());
    assert.equal(before.link[0], INES);
    assert.match(String(before.cards?.[0]?.[1]), /Ines sails/);
    await land(1);
    await pass(1700);
    await act(async () => page?.unmount());
    page = null;
    await pass(3500);
    assert.deepEqual(theirs(), before);
    assert.equal(script().source.split(LINES[1]!).length, 2);
    assert.doesNotMatch(script().source, /Ines/);
    assert.equal(shots().find(scene => scene.fromDaySlot === 'night')?.slot.line, LINES[1]);
  });
});

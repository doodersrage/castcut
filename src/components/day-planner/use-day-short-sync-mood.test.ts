/**
 * The open Short page writing its mood into its script: a mood picked by hand goes in, one the
 * board only had stays out. The real hook and stores on a small stand-in for React's hooks.
 *
 * Needs --experimental-test-module-mocks (scripts/run-unit-tests.mjs passes it).
 */
import assert from 'node:assert/strict';
import { after, beforeEach, describe, it, mock } from 'node:test';
import * as realReact from 'react';
import type { DayToolCache } from '@/lib/play/settings';
import { installSyncTestBrowser } from '@/lib/storage/sync-test-browser';

/* eslint-disable @typescript-eslint/no-explicit-any -- the cells of the stand-in hooks */
let cells: any[] = [];
let at = 0;
let effects: Array<() => void> = [];
let dirty = false;
const same = (a?: unknown[], b?: unknown[]) =>
  Boolean(a && b && a.length === b.length && a.every((value, i) => Object.is(value, b[i])));
const hooks = {
  useState(initial: any) {
    const cell = (cells[at++] ??= { value: typeof initial === 'function' ? initial() : initial });
    const set = (next: any) => {
      const value = typeof next === 'function' ? next(cell.value) : next;
      if (Object.is(value, cell.value)) return;
      cell.value = value;
      dirty = true;
    };
    return [cell.value, set];
  },
  useRef: (current: any) => (cells[at++] ??= { current }),
  useMemo(make: () => any, deps: unknown[]) {
    const cell = (cells[at++] ??= {});
    if (!same(cell.deps, deps)) Object.assign(cell, { deps, value: make() });
    return cell.value;
  },
  useEffect(run: () => any, deps?: unknown[]) {
    const cell = (cells[at++] ??= {});
    if (deps && same(cell.deps, deps)) return;
    cell.deps = deps;
    effects.push(() => {
      cell.off?.();
      cell.off = run();
    });
  },
  useSyncExternalStore(subscribe: any, read: () => any) {
    hooks.useEffect(() => subscribe(() => (dirty = true)), [subscribe]);
    return read();
  },
};
/* eslint-enable @typescript-eslint/no-explicit-any */
mock.module('react', {
  defaultExport: { ...realReact, ...hooks },
  namedExports: { ...realReact, ...hooks },
});
mock.timers.enable({ apis: ['setTimeout', 'Date'], now: 1_800_000_000_000 });
const browser = installSyncTestBrowser();
after(() => {
  browser.restore();
  mock.timers.reset();
});

const plain = globalThis.fetch;
globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
  if (!String(input).includes('/api/scene-scripts')) return plain(input, init);
  if (!init?.method) return Response.json({ scripts: [], removedAt: {} });
  return Response.json({ script: JSON.parse(String(init.body ?? '{}')).script });
}) as typeof fetch;

const load = async () => ({
  ...(await import('./useDayShortSync')),
  ...(await import('@/lib/day/scene-links')),
  ...(await import('@/lib/day/scene-script-store-client')),
  ...(await import('@/lib/day/short-mood-pick')),
  ...(await import('@/lib/settings/cache')),
  ...(await import('@/lib/storage/sync-status')),
});
const board = (dayMood: string, beat = 'pours coffee') =>
  ({
    stillsCharacterId: 'mara',
    dayLength: 2,
    dayMood,
    slots: [{ id: 'morning', label: 'Morning', location: 'kitchen', sceneHints: beat }],
    stills: [],
  }) as unknown as DayToolCache;

/** Mara's Short open, `before` its board; its script's mood is changed elsewhere to Vacation. */
async function open(before: DayToolCache, linkSays: boolean) {
  const m = await load();
  m.noteStartupPull(true);
  const made = m.saveDayAsShort({ day: before, castId: 'mara', leadName: 'Mara', fresh: true });
  assert.ok('link' in made);
  const script = () => m.loadSceneScriptStore().scripts.find(s => s.id === made.scriptId)!;
  m.applySceneScriptsPatch({
    scripts: [{ ...script(), mood: 'vacation', updatedAt: script().updatedAt + 1 }],
  });
  let day: DayToolCache = {
    ...before,
    shortLink: linkSays ? made.link : { ...made.link, fingerprint: '' },
  };
  m.saveToolSettings('day', day);
  const update = (patch: Partial<DayToolCache>) => {
    day = { ...day, ...patch };
    m.saveToolSettings('day', patch);
    dirty = true;
  };
  const wait = async () => {
    for (let i = 0; i < 12; i += 1) {
      do {
        dirty = false;
        at = 0;
        effects = [];
        m.useDayShortSync({
          character: { id: 'mara', name: 'Mara' } as never,
          toolSettings: day,
          slots: day.slots ?? [],
          stills: day.stills ?? [],
          link: day.shortLink as never,
          updateDay: update,
        });
        for (const effect of effects) effect();
      } while (dirty);
      for (let turn = 0; turn < 40; turn += 1) await Promise.resolve();
      await new Promise(resolve => setImmediate(resolve));
      mock.timers.tick(500);
    }
  };
  /** The mood bar: noted, then stored (useDayPlannerToolOrchestrationCore updateMoodByHand). */
  const pick = (dayMood: string) => {
    const patch = { dayMood } as Partial<DayToolCache>;
    m.noteShortMoodPicked('mara', day, patch as never);
    update(patch);
  };
  await wait();
  return { script, update, wait, pick };
}

describe('the open Short page’s mood', () => {
  beforeEach(() => {
    for (const cell of cells) cell.off?.();
    cells = [];
    window.localStorage.clear();
  });

  for (const linkSays of [true, false])
    it(`${linkSays ? 'an older board' : 'a link that doesn’t say the mood'}: opened and edited, the script’s stays; picked, it goes in`, async () => {
      const { script, update, wait, pick } = await open(board('sport'), linkSays);
      assert.equal(script().mood, 'vacation');
      update({ slots: board('sport', 'burns the toast').slots });
      await wait();
      assert.match(script().source, /burns the toast/i);
      assert.equal(script().mood, 'vacation');
      pick('suggestive');
      await wait();
      assert.equal(script().mood, 'suggestive');
    });

  it('the mood the board shows already, picked again: the script takes it', async () => {
    const { script, wait, pick } = await open(board('sport'), true);
    pick('suggestive');
    pick('sport');
    await wait();
    assert.equal(script().mood, 'sport');
  });

  it('a link that doesn’t say the mood, one picked before the first write', async () => {
    const m = await load();
    const { script, wait, pick, update } = await open(board('sport'), true);
    update({ shortLink: { ...m.loadToolSettings('day', {} as never).shortLink!, fingerprint: '' } });
    pick('everyday');
    await wait();
    assert.equal(script().mood, 'everyday');
  });
});

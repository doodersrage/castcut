/**
 * Random orders of what browsers, tabs, people and the server do, one check: nothing a person made
 * is gone without a question. The same orders every time; RUNS and FIRST take more, or others.
 */
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  randomNumbers,
  World,
  type Browser,
  type Page,
  type WorldOptions,
} from './shorts-agreed-test-world';

const RUNS = Number(process.env.RUNS ?? 500);
const FIRST = Number(process.env.FIRST ?? 1);
const LENGTH = 45;

type Mix = {
  browsers: number;
  tabs: number;
  oldTabs?: boolean;
  restore?: boolean;
  join?: boolean;
  /** People answer the question, put an older content back, or empty the Short. */
  choose?: boolean;
  undo?: boolean;
  empties?: boolean;
  localStorageOnly?: boolean;
  keptFull?: boolean;
  /** An edit is a row of keys, up to 30, each a change of its own (as the app saves typing). */
  keys?: boolean;
  memoryFails?: number;
};
const everything = { choose: true, join: true, restore: true, oldTabs: true };
const MIXES: Record<string, Mix> = {
  'one browser, one tab': { browsers: 1, tabs: 1 },
  'one browser, one tab, by keys': { browsers: 1, tabs: 1, keys: true },
  'one browser, one tab, localStorage, at times full': {
    browsers: 1,
    tabs: 1,
    localStorageOnly: true,
  },
  'one browser, one tab, older contents put back': { browsers: 1, tabs: 1, undo: true },
  'one browser, two tabs': { browsers: 1, tabs: 2 },
  'one browser, two tabs, by keys': { browsers: 1, tabs: 2, keys: true },
  'two browsers': { browsers: 2, tabs: 1, choose: true },
  'two browsers, by keys': { browsers: 2, tabs: 1, choose: true, keys: true },
  'two browsers, old tabs': { browsers: 2, tabs: 1, choose: true, oldTabs: true },
  'two browsers, server restored': { browsers: 2, tabs: 1, choose: true, restore: true },
  'two browsers, server joins': { browsers: 2, tabs: 1, choose: true, join: true },
  'three browsers, two tabs, everything': { browsers: 3, tabs: 2, ...everything },
  'the same, older contents put back': { browsers: 3, tabs: 2, ...everything, undo: true },
  'two browsers, no room for a second copy': { browsers: 2, tabs: 1, keptFull: true },
  'two browsers, emptied at times': { browsers: 2, tabs: 1, choose: true, empties: true },
  'three browsers, two tabs, everything, a memory not written at times': {
    browsers: 3,
    tabs: 2,
    ...everything,
    memoryFails: 0.05,
  },
};

type Step = [name: string, pick: number];

const of = <T>(all: readonly T[], pick: number): T | undefined =>
  all[Math.floor(pick * all.length)];

/** Each step says nothing (false) when there is nothing for it to do. */
const STEPS: Record<string, (w: World, pick: number, mix: Mix, made: { count: number }) => unknown> = {
  open: (w, pick, { tabs }) => {
    const browser = of(w.browsers, pick)!;
    if (w.pages.filter(page => page.open && page.browser === browser).length >= tabs) return;
    w.pull(w.open(browser));
  },
  openOld: (w, pick) => void w.open(of(w.browsers, pick)!, { old: true }),
  edit: (w, pick, { keys }, made) => {
    const page = of(open(w), pick);
    if (!page) return;
    const part = pick * 7 - Math.floor(pick * 7) < 0.2 ? 'scene' : 'short';
    const count = keys ? 1 + Math.floor((pick * 101 - Math.floor(pick * 101)) * 30) : 1;
    for (let key = 0; key < count; key += 1) w.edit(page, part, `F${(made.count += 1)}`);
  },
  undo: (w, pick) => {
    const page = of(open(w), pick);
    const sent = page?.memory?.short?.base;
    if (page && sent) w.edit(page, 'short', sent);
  },
  empty: (w, pick) => with_(of(open(w), pick), page => w.edit(page, 'short', '')),
  setting: (w, pick) => with_(of(open(w), pick), page => w.otherSetting(page)),
  persist: (w, pick) => with_(of(open(w), pick), page => w.persist(page)),
  sync: (w, pick) => with_(of(open(w), pick), page => w.tabSync(page)),
  save: (w, pick) => with_(of(open(w), pick), page => w.save(page)),
  arrive: (w, pick) =>
    with_(
      of(
        w.messages.filter(entry => !entry.answers),
        pick
      ),
      entry => w.deliver(entry)
    ),
  read: (w, pick) =>
    with_(
      of(
        w.messages.filter(entry => entry.answers),
        pick
      ),
      entry => w.read(entry)
    ),
  drop: (w, pick) => with_(of(w.messages, pick), entry => w.drop(entry)),
  close: (w, pick) => with_(of(open(w), pick), page => w.close(page)),
  crash: (w, pick) => with_(of(open(w), pick), page => w.crash(page)),
  backup: w => w.takeBackup(),
  restore: (w, pick) => w.restore(pick < 0.3 ? 'content' : undefined),
  join: w => void (w.joinNext = 'short'),
  choose: (w, pick) =>
    with_(of(w.server.kept, pick), row =>
      w.choose(row, pick * 13 - Math.floor(pick * 13) < 0.5 ? 'live' : 'kept')
    ),
};
const open = (w: World): Page[] => w.pages.filter(page => page.open);
const with_ = <T>(value: T | undefined, act: (value: T) => unknown) => value && act(value);

const COMMON =
  'open edit edit edit persist persist save save arrive arrive read read drop close crash setting';
function stepsOf(mix: Mix): string[] {
  return [
    ...COMMON.split(' '),
    ...(mix.tabs > 1 ? ['sync', 'open'] : []),
    ...(mix.oldTabs ? ['openOld'] : []),
    ...(mix.restore ? ['backup', 'restore'] : []),
    ...(mix.join ? ['join'] : []),
    ...(mix.choose ? ['choose', 'choose'] : []),
    ...(mix.undo ? ['undo'] : []),
    ...(mix.empties ? ['empty'] : []),
  ];
}

function play(
  mix: Mix,
  options: WorldOptions,
  steps: readonly Step[]): World {
  const w = new World({ ...options, memoryFails: mix.memoryFails });
  w.keptFull = mix.keptFull ?? false;
  const made = { count: 0 };
  const browsers: Browser[] = [];
  for (let index = 0; index < mix.browsers; index += 1)
    browsers.push(w.browser('ABC'[index]!, { localStorageOnly: mix.localStorageOnly ?? false }));
  // Everyone starts agreed on F0.
  const first = w.start(browsers[0]!);
  w.edit(first, 'short', 'F0');
  w.persist(first);
  w.answer(w.save(first));
  w.crash(first);
  for (const browser of browsers.slice(1)) w.crash(w.start(browser));
  for (const [name, pick] of steps) {
    if (mix.localStorageOnly) for (const browser of browsers) browser.full = pick > 0.7;
    STEPS[name]!(w, pick, mix, made);
  }
  for (const browser of browsers) browser.full = false;
  w.settle();
  return w;
}

function randomSteps(mix: Mix, seed: number, length: number): Step[] {
  const next = randomNumbers(seed);
  const names = stepsOf(mix);
  return Array.from({ length }, () => [of(names, next())!, next()] as Step);
}


function count(mix: Mix, options: WorldOptions = {}) {
  const found = { lost: [] as string[], asked: 0, needless: 0, again: 0 };
  for (let seed = FIRST; seed < FIRST + RUNS; seed += 1) {
    const w = play(mix, { ...options, seed }, randomSteps(mix, seed, LENGTH));
    if (w.lost.length) found.lost.push(`seed ${seed}: ${w.lost[0]}`);
    if (w.asks.length) found.asked += 1;
    if (w.asks.some(ask => ask.needless)) found.needless += 1;
    if (w.asks.length > w.askedBeforeLastRound) found.again += 1;
  }
  if (process.env.RUNS)
    console.log(`MIX|${found.lost.length}|${found.asked}|${found.needless}|${found.again}`);
  return found;
}

const SMALL = { sentPerPart: 3, sentInAll: 4, heldPerKind: 4 };

describe(`${RUNS} random orders of ${LENGTH} steps`, () => {
  for (const [name, mix] of Object.entries(MIXES)) {
    it(name, () => {
      const found = count(mix);
      assert.deepEqual(found.lost, []);
      assert.equal(found.again, 0, 'asked again with nothing new');
      // (Put back to the last agreed content between two sends, one browser can be asked once.)
      if (mix.browsers === 1 && mix.tabs === 1 && !mix.undo) assert.equal(found.needless, 0);
    });
    it(`${name}, with room for a few fingerprints only`, () =>
      assert.deepEqual(count(mix, { limits: SMALL }).lost, []));
  }
  it('finds what is lost without a guard', () => {
    const mix = MIXES['three browsers, two tabs, everything']!;
    assert.ok(count(mix, { guards: { boundMemory: memory => memory } }).lost.length > 0);
  });
});

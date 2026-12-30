/**
 * Three browsers changing one Cast at random (#644): text, looks, marks and outfits, with edits
 * while a push is on its way, pushes that arrive late or out of order, lost pushes and lost
 * answers, reloads and clocks that are minutes apart. The real server merge and the real rules.
 *
 * Every text written is unique, and remembers what its writer could see when they wrote it. At
 * the end, each text ever written must have been seen by whoever replaced it, or asked about.
 */
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { CAST_MERGE_RULES as RULES } from '../character/cast-merge-fields';
import { mergeStudioExtrasPushWithEdits, type CastPushReply } from './record-list-sync';
import {
  basesAfterReply,
  basesWithSent,
  getPart,
  pullThreeWay,
  putPart,
  sameContent,
  samePart,
  type MergeClash,
  type MergeRecord,
} from './record-three-way';

/** Small and seeded, so a failing run can be run again. */
function random(seed: number) {
  let a = seed + 0x6d2b79f5;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

type Entry = Record<string, unknown>;
const listOf = (record: MergeRecord, field: string) => (record[field] as Entry[] | undefined) ?? [];

/** Every text in the record, by where it is. */
function texts(record: MergeRecord): Map<string, string> {
  const out = new Map<string, string>();
  const add = (key: string, value: unknown) => {
    if (typeof value === 'string' && value) out.set(key, value);
  };
  add('tone', record.tone);
  for (const field of ['bio', 'speech', 'characterProfile'])
    for (const [key, value] of Object.entries((record[field] as Entry) ?? {}))
      add(`${field}/${key}`, value);
  for (const look of listOf(record, 'looks')) {
    add(`looks/${look.id}/descriptor`, look.descriptor);
    add(`looks/${look.id}/lookNotes`, look.lookNotes);
    add(`looks/${look.id}/plate`, (look.reference as Entry | undefined)?.originalUrl);
  }
  for (const mark of listOf(record, 'marks')) add(`marks/${mark.id}`, mark.what);
  for (const outfit of listOf(record, 'wardrobe')) add(`wardrobe/${outfit.key}`, outfit.label);
  return out;
}

type Browser = {
  record: MergeRecord;
  bases: MergeRecord[];
  clashes: MergeClash[];
  skew: number;
  /** Counts loads: an answer to a page that is gone goes nowhere. */
  load: number;
};

function simulate(seed: number, options: { bases: boolean }) {
  const rnd = random(seed);
  const pick = <T>(list: readonly T[]) => list[Math.floor(rnd() * list.length)]!;
  let clock = 1_000_000;
  let count = 0;
  let asked = 0;
  const token = () => `t${(count += 1)}`;
  const start: MergeRecord = {
    id: 'c',
    name: 'Wren',
    updatedAt: clock,
    activeLookId: 'l0',
    descriptor: 'd0',
    looks: [{ id: 'l0', name: 'Day', createdAt: 1, descriptor: 'd0' }],
    bio: { look: 'b0', personality: 'p0', catchphrase: 'c0' },
    marks: [
      { id: 'm0', what: 'w0' },
      { id: 'm00', what: 'w00' },
    ],
  };
  let stored: Entry = { characters: [start] };
  const server = () => (stored.characters as MergeRecord[])[0]!;
  const browsers: Browser[] = [0, 1, 2].map(() => ({
    record: start,
    bases: [],
    clashes: [],
    skew: Math.floor(rnd() * 600_000) - 300_000,
    load: 0,
  }));

  /** text → the texts it replaced knowingly; '-<where>' stands for "nothing there". */
  const over = new Map<string, Set<string>>();
  const written = new Map<string, string>([...texts(start)].map(([where, text]) => [text, where]));
  const replaced = (winner: string, loser: string) =>
    over.set(winner, (over.get(winner) ?? new Set()).add(loser));
  /** `after` was made by someone looking at `before`. */
  const seen = (before: MergeRecord, after: MergeRecord, within = '') => {
    const now = texts(after);
    for (const [where, text] of texts(before)) {
      if (!`${where}/`.startsWith(within) || now.get(where) === text) continue;
      replaced(now.get(where) ?? `-${where}`, text);
    }
    for (const [where, text] of now) {
      if (`${where}/`.startsWith(within)) written.set(text, where);
      if (`${where}/`.startsWith(within) && !texts(before).has(where)) replaced(text, `-${where}`);
    }
  };

  const change = (record: MergeRecord): MergeRecord => {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const next = structuredClone(record) as Record<string, any>;
    const kind = rnd();
    if (kind < 0.4) {
      const [field, key] = pick([
        ['bio', 'look'],
        ['bio', 'personality'],
        ['bio', 'catchphrase'],
        ['speech', 'manner'],
        ['characterProfile', 'wants'],
      ]);
      next[field] = { ...next[field], [key]: rnd() < 0.15 ? '' : token() };
    } else if (kind < 0.45) {
      next.tone = token();
    } else if (kind < 0.47) {
      delete next.bio;
    } else if (kind < 0.7) {
      const looks = next.looks as Entry[];
      const roll = rnd();
      if (roll < 0.2 && looks.length < 24) {
        const id = `l-${token()}`;
        looks.unshift({ id, name: id, createdAt: count, descriptor: token() });
      } else if (roll < 0.3 && looks.length > 1) {
        looks.splice(Math.floor(rnd() * looks.length), 1);
      } else {
        const look = pick(looks);
        const part = pick(['descriptor', 'lookNotes', 'reference']);
        look[part] = part === 'reference' ? { originalUrl: token() } : token();
      }
      next.activeLookId = (looks.find(look => look.id === next.activeLookId) ?? looks[0]!).id;
      next.descriptor = looks.find(look => look.id === next.activeLookId)!.descriptor;
    } else {
      const [field, key, name, max] = pick([
        ['marks', 'id', 'what', 6],
        ['wardrobe', 'key', 'label', 24],
      ] as const);
      const list: Entry[] = (next[field] ??= []);
      const roll = rnd();
      if (roll < 0.5 && list.length < max) list.push({ [key]: `e-${token()}`, [name]: token() });
      else if (roll < 0.65 && list.length > 0) list.splice(Math.floor(rnd() * list.length), 1);
      else if (roll < 0.75) list.reverse();
      else if (list.length > 0) pick(list)[name] = token();
    }
    return next as MergeRecord;
  };

  const edit = (browser: Browser) => {
    const before = browser.record;
    const next = { ...change(before), updatedAt: (clock += 1000) + browser.skew };
    if (sameContent(before, next, RULES)) return;
    seen(before, next);
    if (browser.bases.length === 0) browser.bases = [before];
    browser.record = next;
  };

  type Push = { browser: Browser; load: number; sent: MergeRecord; body: string };
  const requests: Push[] = [];
  const replies: Array<Push & { cast: CastPushReply }> = [];
  const send = (browser: Browser) => {
    const body = JSON.stringify({
      data: { characters: [browser.record] },
      ...(options.bases && browser.bases.length ? { castBases: { c: browser.bases } } : {}),
    });
    requests.push({ browser, load: browser.load, sent: browser.record, body });
    browser.bases = basesWithSent(browser.bases, browser.record);
  };
  const arrive = (push: Push) => {
    const body = JSON.parse(push.body) as { data: Entry; castBases?: unknown };
    const { data, cast } = mergeStudioExtrasPushWithEdits(body.data, stored, body.castBases);
    stored = JSON.parse(JSON.stringify(data)) as Entry;
    replies.push({ ...push, cast });
  };
  const answer = ({ browser, load, sent, cast }: Push & { cast: CastPushReply }) => {
    if (browser.load !== load) return;
    const clashes = cast.clashes.c ?? [];
    const next = basesAfterReply({
      bases: browser.bases,
      sent,
      now: browser.record,
      clashes,
      rules: RULES,
    });
    if (!next) return;
    browser.bases = next;
    browser.clashes = clashes;
  };
  const reload = (browser: Browser) => {
    browser.load += 1;
    browser.clashes = [];
    if (!options.bases || browser.bases.length === 0) {
      if ((server().updatedAt as number) > (browser.record.updatedAt as number))
        browser.record = server();
      return;
    }
    const pulled = pullThreeWay(browser.bases, browser.record, server(), RULES);
    browser.record = pulled.record;
    browser.bases = pulled.bases;
    browser.clashes = pulled.clashes;
  };
  const choose = (browser: Browser, clash: MergeClash) => {
    browser.clashes = browser.clashes.filter(open => open !== clash);
    if (samePart(getPart(browser.record, clash.path, RULES), clash.value)) return;
    asked += 1;
    const theirs = putPart(browser.record, clash.path, clash.value, RULES);
    const within = `${clash.path.join('/')}/`;
    if (rnd() < 0.5) seen(theirs, browser.record, within);
    else {
      seen(browser.record, theirs, within);
      browser.record = { ...theirs, updatedAt: (clock += 1000) + browser.skew };
    }
    browser.bases = browser.bases.map(base => putPart(base, clash.path, clash.value, RULES));
  };

  const take = <T>(list: T[]) => list.splice(Math.floor(rnd() * list.length), 1)[0];
  for (let step = 0; step < 60; step += 1) {
    const browser = pick(browsers);
    const roll = rnd();
    if (roll < 0.35) edit(browser);
    else if (roll < 0.55) send(browser);
    else if (roll < 0.7) {
      if (requests.length) arrive(take(requests)!);
    }
    else if (roll < 0.73) take(requests);
    else if (roll < 0.86) {
      if (replies.length) answer(take(replies)!);
    }
    else if (roll < 0.89) take(replies);
    else if (roll < 0.95) reload(browser);
    else if (browser.clashes.length) choose(browser, pick(browser.clashes));
  }
  // Everything arrives, and everybody reloads, answers and saves until nothing is left.
  while (requests.length) arrive(take(requests)!);
  for (let round = 0; round < 6; round += 1) {
    for (const browser of browsers) {
      reload(browser);
      while (browser.clashes.length) choose(browser, browser.clashes[0]!);
      send(browser);
      arrive(requests.pop()!);
      answer(replies.pop()!);
    }
  }

  const final = texts(server());
  const known = (from: string) => {
    const out = new Set([from]);
    for (const text of out) for (const older of over.get(text) ?? []) out.add(older);
    return out;
  };
  const lost = [...written].filter(
    ([text, where]) => !known(final.get(where) ?? `-${where}`).has(text)
  );
  const settled = browsers.every(
    browser => browser.bases.length === 0 && sameContent(browser.record, server(), RULES)
  );
  return { lost, asked, settled, marks: listOf(server(), 'marks').length };
}

describe('three browsers changing one Cast at random', () => {
  const RUNS = 1500;

  it('no text is lost without a question, and all end up the same', () => {
    let asked = 0;
    for (let seed = 0; seed < RUNS; seed += 1) {
      const result = simulate(seed, { bases: true });
      assert.deepEqual(result.lost, [], `run ${seed} lost text`);
      assert.equal(result.settled, true, `run ${seed} did not settle`);
      assert.ok(result.marks <= 6, `run ${seed} went past the list's limit`);
      asked += result.asked;
    }
    assert.ok(asked > 0, 'both changed the same text in some runs');
  });

  it('without starting versions the same runs lose text (the check can fail)', () => {
    let runs = 0;
    for (let seed = 0; seed < 200; seed += 1)
      runs += simulate(seed, { bases: false }).lost.length > 0 ? 1 : 0;
    assert.ok(runs > 150, `${runs} of 200 runs lost text`);
  });
});

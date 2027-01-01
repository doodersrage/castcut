import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { describe, it } from 'node:test';
import { createContext, runInContext } from 'node:vm';
import { build } from 'esbuild';
import type { DayToolCache } from '../play/settings';
import type { ParkedDay } from './cast-park';
import { dayAsShort, dayShortFingerprint } from './day-as-short';
import { isSlimSlot, storedDayBoard, wholeDayBoard } from './day-board-whole';
import {
  dayStillFixAreaPatch,
  normalizeDaySlots,
  normalizeDaySlotStills,
  restorePreviousDayTake,
  type DaySlot,
  type DaySlotStill,
} from './planner';
import {
  normalizeSavedScenes,
  SCENE_OUTFIT_FIELDS,
  takeAsStill,
  type SavedScene,
  type SceneTake,
} from './scenes';
import {
  SHORT_AWAY_FIELDS,
  SHORT_BOARD_FIELDS,
  SHORT_CONTINUES_FIELDS,
  SHORT_END_POSE_FIELDS,
  SHORT_LINK_FIELDS,
  SHORT_MOMENT_FIELDS,
  SHORT_OUTFIT_FIELDS,
  SHORT_PENDING_FIELDS,
  SHORT_SCENE_FIELDS,
  SHORT_STILL_FIELDS,
  type ShortField,
} from './short-fields';
import { onlyLacksFiles, shortPrints } from './short-fingerprint';
import { AGREED_LIMITS, withPartMemory, type PartMemory } from './shorts-agreed';

const HERE = dirname(new URL(import.meta.url).pathname);
const json = <T>(value: T): T => JSON.parse(JSON.stringify(value));
/** Keys the other way round, at every level. */
const reversed = (value: unknown): unknown =>
  Array.isArray(value)
    ? value.map(reversed)
    : value && typeof value === 'object'
      ? Object.fromEntries(
          Object.entries(value)
            .reverse()
            .map(([key, entry]) => [key, reversed(entry)])
        )
      : value;

/** A Short with no script: three moments with words, one empty. */
const plain = {
  stillsCharacterId: 'ada',
  dayLength: 4,
  dayMood: 'sport',
  slots: [
    { id: 'morning', label: 'Morning', location: 'kitchen', sceneHints: 'pours coffee', line: 'Hi.' },
    { id: 'afternoon', label: 'Afternoon', location: 'beach', eventMove: 'puts down her cup' },
    { id: 'evening', label: 'Evening' },
    { id: 'night', label: 'Night', location: 'bedroom', sceneHints: 'reads', sceneHintsDay: 'sleeps' },
  ],
  stills: [{ slotId: 'morning', promptId: 'p-m', imageUrl: '/m.png', status: 'completed' }],
} as unknown as DayToolCache;
const made = dayAsShort({ day: plain, castId: 'ada', leadName: 'Ada', now: 1000 })!;
const scenes = made.scenes.map(
  (scene, at): SavedScene => ({
    ...scene,
    id: `scene-${at}`,
    fromScript: { ...scene.fromScript!, scriptId: 'script-1' },
  })
);
/** The same with its script: each moment with words has its Scene. */
const linked = {
  ...plain,
  shortLink: {
    castId: 'ada',
    scriptId: 'script-1',
    fingerprint: dayShortFingerprint(plain),
    syncedAt: 1000,
  },
} as DayToolCache;

const prints = (board: unknown, its: unknown = []) => {
  const read = shortPrints('ada', board as DayToolCache, its as SavedScene[]);
  return {
    board: read.board.print,
    scenes: Object.fromEntries([...read.scenes].map(([id, part]) => [id, part.print])),
  };
};
const slot = (id: string, patch: object) => ({
  slots: plain.slots!.map(entry => (entry.id === id ? { ...entry, ...patch } : entry)),
});
const sceneWith = (patch: object, at = 0) =>
  scenes.map((scene, n) => (n === at ? ({ ...scene, ...patch } as SavedScene) : scene));

describe('one Short, however it is stored', () => {
  for (const [name, board, its] of [
    ['with no script', plain, []],
    ['with a script', linked, scenes],
  ] as Array<[string, DayToolCache, SavedScene[]]>)
    it(name, () => {
      const base = prints(board, its);
      const away = Object.fromEntries(
        Object.entries(board).filter(([key]) => key !== 'stillsCharacterId')
      );
      const forms: Array<[string, unknown, unknown]> = [
        ['as stored', json(storedDayBoard(board, its)), json(its)],
        ['put away', { ...away, at: 5 } satisfies Partial<ParkedDay>, its],
        ['set aside', { ...away, at: 5, castId: 'ada', reason: 'x', ownLink: true }, its],
        ['keys the other way round', reversed(json(board)), reversed(json(its))],
        ['the Scenes in another order', board, [...its].reverse()],
        [
          'normalised',
          {
            ...board,
            slots: normalizeDaySlots(board.slots, board.dayLength),
            stills: normalizeDaySlotStills(board.stills),
          },
          normalizeSavedScenes(its),
        ],
        [
          'defaults written out',
          { intimateMix: 'mixed', intimatePlayful: false, allowCompanions: false, ...board },
          its.map(scene => ({ ...scene, intimateMix: 'mixed', dayWeather: undefined })),
        ],
        [
          'synced again',
          board.shortLink
            ? { ...board, shortLink: { ...board.shortLink, fingerprint: 'x', syncedAt: 9 } }
            : board,
          its.map(scene => ({ ...scene, rev: 9, updatedAt: 9 })),
        ],
      ];
      for (const [form, b, s] of forms) assert.deepEqual(prints(b, s), base, form);
    });

  it('slim, slim with an edit waiting, and with its stills left to the takes', () => {
    const take = { id: 'p-n', promptId: 'p-n', imageUrl: '/n.png', at: 5 } as SceneTake;
    const its = sceneWith({ takes: [take], keptTakeId: take.id }, 2);
    const whole = {
      ...linked,
      stills: [takeAsStill('morning', its[0]!.takes[0]!), takeAsStill('night', take)],
    } as DayToolCache;
    whole.shortLink = { ...linked.shortLink!, fingerprint: dayShortFingerprint(whole) };
    const slim = json(storedDayBoard(whole, its));
    assert.ok(slim.slots!.some(isSlimSlot));
    assert.deepEqual(slim.stills?.[1], { slotId: 'night', fromTake: 'p-n' });
    assert.deepEqual(prints(slim, its), prints(whole, its));

    const waiting = { ...whole, shortLink: { ...whole.shortLink, fingerprint: 'before' } };
    const slimWaiting = json(storedDayBoard(waiting, its));
    assert.ok(slimWaiting.slots!.some(isSlimSlot));
    assert.equal(slimWaiting.shortLink!.fingerprint, 'before');
    assert.deepEqual(prints(slimWaiting, its), prints(whole, its));
    assert.deepEqual(prints(wholeDayBoard(slimWaiting, its), its), prints(whole, its));
  });

  it('the old Raunchy mood is Intimate with Playful on', () =>
    assert.deepEqual(
      prints({ ...plain, dayMood: 'raunchy' }),
      prints({ ...plain, dayMood: 'intimate', intimatePlayful: true })
    ));

  it('a board with nothing on it has none, whatever its length and mood', () => {
    for (const board of [
      {},
      { slots: [], stills: [], dayLength: 6 },
      { slots: normalizeDaySlots([], 4), dayMood: 'sport' },
      { slots: [{ id: 'night', label: 'Late', timeOfDay: 'evening' }] },
      { stills: [{ slotId: 'night', promptId: 'p', status: 'running' }] },
    ])
      assert.equal(prints(board).board, '', JSON.stringify(board));
    assert.notEqual(prints(slot('night', {})).board, '');
    assert.notEqual(prints({ dayThread: { premise: 'a week in Rome' } }).board, '');
  });

  it('junk is read without a crash', () => {
    for (const bad of [null, 5, 'x', [], [null], [{}], [{ id: 4 }], {}]) {
      prints({ slots: bad, stills: bad, slotOrder: bad, dayLength: bad, dayMood: bad, dayThread: bad, dayEvent: bad, shortLink: bad });
      prints(linked, [bad, { ...scenes[0], slot: bad, takes: bad, outfit: bad, pendingEdit: bad, continuesFrom: bad }]);
    }
  });
});

describe('what follows the Shots', () => {
  const base = prints(linked, scenes);
  const boardOf = (patch: object) => prints({ ...linked, ...patch }, scenes).board;

  it('a word changed on a Shot is that Shot’s change, not the board’s', () => {
    const next = prints(linked, sceneWith({ slot: { ...scenes[0]!.slot, line: 'New.' } }));
    assert.equal(next.board, base.board);
    assert.notEqual(next.scenes['scene-0'], base.scenes['scene-0']);
    assert.equal(next.scenes['scene-1'], base.scenes['scene-1']);
  });
  it('a word on the board that its Shot doesn’t have is the board’s', () =>
    assert.notEqual(boardOf(slot('morning', { line: 'Not on the Shot.' })), base.board));
  it('the order and length are its script’s; with no script they are its own', () => {
    for (const patch of [{ slotOrder: ['night', 'morning'] }, { dayLength: 6 }]) {
      assert.equal(boardOf(patch), base.board);
      assert.notEqual(prints({ ...plain, ...patch }).board, prints(plain).board);
    }
  });
  it('a moment with no Shot is the board’s, once it says something', () => {
    assert.notEqual(boardOf(slot('evening', { location: 'bar' })), base.board);
    assert.equal(boardOf(slot('evening', { timeOfDay: 'night' })), base.board);
  });
  it('another script is another Short', () => {
    const other = { ...linked.shortLink, scriptId: 'script-2' };
    assert.notEqual(boardOf({ shortLink: other }), base.board);
  });
  it('another Cast’s link, Scenes and pictures aren’t this one’s', () => {
    const read = shortPrints('cy', linked, scenes);
    assert.equal(read.scenes.size, 0);
    assert.deepEqual(read.board.files, []);
  });
});

describe('pictures, clips, narration and end poses', () => {
  const files = (still: object, its: SavedScene[] = []) =>
    shortPrints(
      'ada',
      { ...(its.length ? linked : plain), stills: [{ slotId: 'night', ...still } as DaySlotStill] },
      its
    ).board.files;
  const done = { promptId: 'p-n', imageUrl: '/n.png', status: 'completed' };

  it('finished ones only, by their job; by their file when no job is known', () => {
    assert.deepEqual(files({ ...done, status: 'running' }), []);
    assert.deepEqual(files(done), ['night/still:p-n']);
    const file = { status: 'completed', clipStatus: 'running', clipUrl: '/c.mp4' };
    assert.deepEqual(
      files({ ...file, imageUrl: 'http://one:1/view?filename=a.png&subfolder=s&type=output' }),
      files({ ...file, imageUrl: 'https://two/view?type=output&subfolder=s&filename=a.png' })
    );
    assert.deepEqual(files({ clipUrl: '/c.mp4', narrationUrl: '/n.wav', narrationFor: 'x' }), [
      'night/clip:/c.mp4',
      'night/narration:/n.wav',
    ]);
  });
  it('the same picture with its face finished in two browsers is the same', () =>
    assert.deepEqual(files({ ...done, finishedUrl: '/f1.png', finishedFor: 'p-n' }), files(done)));
  for (const [name, take] of [
    ['with no script', undefined],
    ['its take on the Shot', { id: 'p-n', promptId: 'p-n', imageUrl: '/n.png', at: 1 } as SceneTake],
  ] as const)
    describe(`an area fixed, ${name}`, () => {
      const its = take ? sceneWith({ takes: [take], keptTakeId: take.id }, 2) : [];
      const still = { slotId: 'night', ...done } as DaySlotStill;
      const fixed = (on: DaySlotStill, number: number): DaySlotStill => ({
        ...on,
        ...dayStillFixAreaPatch(on, `/api/comfyui/view?filename=Castcut-fix_0000${number}_.png&subfolder=&type=output`),
      });
      const boardOf = (entry: DaySlotStill) =>
        ({ ...(take ? linked : plain), stills: [entry] }) as DayToolCache;
      const of = (entry: DaySlotStill) => prints(boardOf(entry), its).board;

      it('in one browser only: another picture', () => assert.notEqual(of(fixed(still, 1)), of(still)));
      it('differently in two browsers: two pictures', () =>
        assert.notEqual(of(fixed(still, 1)), of(fixed(still, 2))));
      it('and undone: the picture as it was', () => {
        const undo = (entry: DaySlotStill) =>
          restorePreviousDayTake([entry], 'night').find(each => each.slotId === 'night')!;
        assert.equal(of(undo(fixed(still, 1))), of(still));
        assert.equal(of(undo(fixed(fixed(still, 1), 2))), of(fixed(still, 1)));
      });
      it('slim and whole are the same', () => {
        const whole = boardOf(fixed(still, 1));
        if (take) whole.shortLink = { ...linked.shortLink!, fingerprint: dayShortFingerprint(whole) };
        const slim = json(storedDayBoard(whole, its));
        assert.equal(slim.slots!.some(isSlimSlot), Boolean(take));
        assert.deepEqual(prints(slim, its), prints(whole, its));
        assert.deepEqual(shortPrints('ada', slim, its).board.files, [
          'night/fix:output:/Castcut-fix_00001_.png',
          ...(take ? [] : ['night/still:p-n']),
        ]);
      });
    });
  it('what the moment’s Scene holds as a take isn’t the board’s own', () => {
    const take = { id: 'p-n', promptId: 'p-n', imageUrl: '/x.png', clipUrl: '/c.mp4', clipPromptId: 'c', at: 1 };
    const its = sceneWith({ takes: [take] }, 2);
    assert.deepEqual(files({ ...done, clipUrl: '/c.mp4', clipPromptId: 'c' }, its), []);
    assert.deepEqual(files({ ...done, clipUrl: '/d.mp4', clipPromptId: 'd' }, its), ['night/clip:d']);
    assert.deepEqual(files(done, scenes), ['night/still:p-n']);
  });
  it('a copy that only lacks a file has nothing to lose; one with a file or a word more has', () => {
    const part = (board: object) => shortPrints('ada', { ...plain, ...board }).board;
    const [less, more] = [part({ stills: [] }), part({})];
    assert.deepEqual(
      [onlyLacksFiles(less, more), onlyLacksFiles(more, less), onlyLacksFiles(part({ stills: [], dayMood: 'everyday' }), more)],
      [true, false, false]
    );
  });
});

/** The fields of `type <name> = { … }` in a source file, as written there. */
function fieldsOf(file: string, name: string): string[] {
  const source = readFileSync(join(HERE, file), 'utf8');
  const start = source.search(new RegExp(`export type ${name} = (?:[^{;]*)\\{`));
  assert.ok(start >= 0, name);
  const body = source
    .slice(source.indexOf('{', start) + 1)
    .replace(/\/\*[\s\S]*?\*\/|\/\/[^\n]*/g, text => text.replace(/[^\n]/g, ' '));
  const names: string[] = [];
  let depth = 0;
  for (const line of body.split('\n')) {
    if (depth === 0) {
      if (/^\}/.test(line)) break;
      const field = /^ {2}(\w+)\??:/.exec(line);
      if (field) names.push(field[1]!);
    }
    for (const ch of line.replace(/=>/g, ''))
      depth += '{([<'.includes(ch) ? 1 : '})]>'.includes(ch) ? -1 : 0;
  }
  return names.sort();
}
const keysOf = (table: object) => Object.keys(table).sort();

describe('every stored field has a decision (short-fields.ts)', () => {
  const tables: Array<[string, string, object]> = [
    ['../play/settings.ts', 'DayToolCache', SHORT_BOARD_FIELDS],
    ['scene-links.ts', 'DayShortLink', SHORT_LINK_FIELDS],
    ['planner.ts', 'DaySlot', SHORT_MOMENT_FIELDS],
    ['planner.ts', 'DaySlotStill', SHORT_STILL_FIELDS],
    ['end-pose.ts', 'DayEndPose', SHORT_END_POSE_FIELDS],
    ['scenes.ts', 'SavedScene', SHORT_SCENE_FIELDS],
    ['scenes.ts', 'SceneContinuation', SHORT_CONTINUES_FIELDS],
  ];
  for (const [file, name, table] of tables)
    it(name, () => assert.deepEqual(keysOf(table), fieldsOf(file, name)));
  it('a Short put away or set aside, a waiting edit, the clothes', () => {
    assert.deepEqual(keysOf(SHORT_AWAY_FIELDS), ['at', ...fieldsOf('episode-snapshot.ts', 'SetAsideDay')].sort());
    assert.deepEqual(keysOf(SHORT_OUTFIT_FIELDS), [...SCENE_OUTFIT_FIELDS].sort());
    for (const field of fieldsOf('scenes.ts', 'ScenePendingEdit')) assert.ok(field in SHORT_PENDING_FIELDS, field);
  });
});

describe('each field does what its table says', () => {
  /** A value that differs from the sample's and survives the app's own readers. */
  const VALUES: Record<string, unknown> = {
    label: 'Brunch', timeOfDay: 'evening', wardrobeId: 'kit-1', poseLayout: 'cook', poseVariant: 2,
    posePhoto: { aspect: 1, people: [Array.from({ length: 18 }, (_, at) => ({ x: at, y: at }))] },
    poseCamera: { height: 'low' }, poseLead: 'left', poseLook: 'away', poseLookSide: 'left',
    lighting: 'candle', engine: 'qwen-edit-2511', state: { emotion: 'sad' }, lineLanguage: 'German',
    outfitByHand: true, lineFullFrame: true, lineTone: 'whisper', placeOnly: true,
    dayMood: 'everyday', intimatePlayful: true, intimateMix: 'solo', allowCompanions: true,
    dayWeather: 'rain', dayThread: { premise: 'a week in Rome' }, continuousTake: true,
    dayEvent: { text: 'a dinner', place: 'a trattoria', time: 'evening' },
  };
  const valueOf = (key: string) => (key in VALUES ? VALUES[key] : `other ${key}`);
  /** Needs more than one value to be stored at all: tried in their own rows below. */
  const check = (
    table: Record<string, ShortField>,
    skip: readonly string[],
    changes: (key: string) => boolean
  ) => {
    for (const [key, field] of Object.entries(table))
      if (!skip.includes(key)) assert.equal(changes(key), field !== 'out', key);
  };

  it('the board', () => {
    const base = prints(plain).board;
    check(SHORT_BOARD_FIELDS, ['slots', 'slotOrder', 'dayLength', 'stills', 'shortLink', 'stillsCharacterId'], key =>
      prints({ ...plain, [key]: valueOf(key) }).board !== base
    );
  });
  it('a moment', () => {
    const base = prints(plain).board;
    const skip = ['id', 'wardrobeAuto', 'fourthCastId', 'lineClearedByApp'];
    check(SHORT_MOMENT_FIELDS, skip, key => prints({ ...plain, ...slot('morning', { [key]: valueOf(key) }) }).board !== base);
    const with_ = (patch: object) => prints({ ...plain, ...slot('morning', patch) }).board;
    assert.notEqual(with_({ wardrobeId: 'kit-1', wardrobeAuto: true }), with_({ wardrobeId: 'kit-1' }));
    assert.notEqual(with_({ thirdCastId: 'b', fourthCastId: 'c' }), with_({ thirdCastId: 'b' }));
    assert.equal(with_({ lineClearedByApp: 'x' }), base);
  });
  it('a moment’s values kept by the app’s own readers all count', () => {
    // Whatever normalizeDaySlots keeps is compared, unless the table leaves it out.
    const kept = new Set(Object.keys(json(normalizeDaySlots(plain.slots, 4)[0]!)));
    for (const key of kept) assert.ok(key in SHORT_MOMENT_FIELDS, key);
  });
  it('a still', () => {
    const still = { slotId: 'night', narrationUrl: '/n.wav', narrationFor: 'x', clipUrl: '/c.mp4', clipStatus: 'completed', imageUrl: '/a.png', status: 'completed' };
    const of = (patch: object) => prints({ ...plain, stills: [{ ...still, ...patch }] }).board;
    const values: Record<string, unknown> = {
      slotId: 'morning', status: 'running', clipStatus: 'running',
      endPose: { imageUrl: '/e.png', source: 'edit' }, adultHold: 'checking', twoTakes: { promptId: 'x' },
      fixHistory: [{ imageUrl: '/h.png' }], previousTake: { imageUrl: '/h.png' },
      angles: [{ kind: 'face', imageUrl: '/h.png', for: '/a.png' }],
    };
    check(SHORT_STILL_FIELDS, [], key => of({ [key]: values[key] ?? `/other-${key}` }) !== of({}));
    const end = { imageUrl: '/e.png', source: 'edit' };
    const endValues: Record<string, unknown> = { source: 'still', fromSlotId: 'morning' };
    check(SHORT_END_POSE_FIELDS, ['fromSlotId', 'poseWords'], key =>
      of({ endPose: { ...end, [key]: endValues[key] ?? `/other-${key}` } }) !== of({ endPose: end })
    );
    assert.notEqual(of({ endPose: { ...end, poseWords: 'sits' } }), of({ endPose: end }));
  });
  it('a Scene, and its waiting edit', () => {
    const scene = { ...scenes[0]!, takes: [{ id: 't1', imageUrl: '/1.png', at: 1 }, { id: 't2', imageUrl: '/2.png', at: 2 }] };
    const edit = { slot: scene.slot, baseRev: 1, at: 5, from: 'shot' };
    const of = (patch: object) => prints(linked, sceneWith({ ...scene, ...patch })).scenes['scene-0'];
    const values: Record<string, unknown> = {
      ...VALUES, dayMood: 'vacation', slot: { ...scene.slot, line: 'New.' }, outfit: { footwear: 'boots' }, moodByHand: ['dayMood'],
      takes: [], continuesFrom: { sceneId: 's', takeId: 't' }, pendingEdit: edit, shortSynced: scene.slot,
      checkingTakeIds: ['c'], renderingTakeIds: ['r'], removedTakeIds: ['g'], rev: 9, createdAt: 9, updatedAt: 9, at: 9, baseRev: 9, from: 'card',
    };
    // Which Scene it is; a kept take needs who kept it.
    const which = ['id', 'castId', 'fromDaySlot', 'fromScript', 'keptTakeId', 'keptBy'];
    check(SHORT_SCENE_FIELDS, which, key => of({ [key]: values[key] ?? valueOf(key) }) !== of({}));
    check(SHORT_PENDING_FIELDS, [], key =>
      of({ pendingEdit: { ...edit, [key]: values[key] ?? valueOf(key) } }) !== of({ pendingEdit: edit })
    );
    check(SHORT_CONTINUES_FIELDS, [], key => {
      const from = { sceneId: 's', takeId: 't', clipUrl: '/c.mp4', frame: 3, fps: 24, startTakeId: 'u' };
      return of({ continuesFrom: { ...from, [key]: typeof from[key as 'frame'] === 'number' ? 30 : '/other' } }) !== of({ continuesFrom: from });
    });
    check(SHORT_OUTFIT_FIELDS, [], key => of({ outfit: { [key]: '/other' } }) !== of({}));
  });
  it('a take kept by hand counts, also when nobody knows who kept it; one a run kept doesn’t', () => {
    const takes = [{ id: 't1', imageUrl: '/1.png', at: 1 }, { id: 't2', imageUrl: '/2.png', at: 2 }];
    const of = (id?: string, by?: string) =>
      prints(linked, sceneWith({ takes, keptTakeId: id, ...(by ? { keptBy: { takeId: id, by } } : {}) })).scenes['scene-0'];
    assert.equal(of('t1', 'run'), of());
    assert.notEqual(of('t1'), of('t2'));
    assert.notEqual(of('t1'), of());
    assert.equal(of('t1'), of('t1', 'hand'));
    assert.notEqual(of('t1', 'hand'), of());
    assert.notEqual(of('t1', 'hand'), of('t2', 'hand'));
  });
  it('a moment’s own fields on a linked board are the ones a slim card keeps', () => {
    const own = Object.keys(SHORT_MOMENT_FIELDS).filter(key => SHORT_MOMENT_FIELDS[key as keyof DaySlot] === 'content');
    assert.ok(isSlimSlot(Object.fromEntries(own.map(key => [key, 'x']))));
    for (const key of ['location', 'line', 'label']) assert.ok(!isSlimSlot({ id: 'night', [key]: 'x' }));
  });
});

describe('page and server', () => {
  const entry = "export { shortPrints } from './short-fingerprint'; export * from './shorts-agreed';";
  const bundle = () =>
    build({
      stdin: { contents: entry, resolveDir: HERE, loader: 'ts' },
      bundle: true,
      write: false,
      metafile: true,
      platform: 'browser',
      format: 'iife',
      globalName: 'lib',
      tsconfig: join(HERE, '../../../tsconfig.json'),
      logLevel: 'silent',
      external: ['node:*'],
      define: { 'process.env': '{}' },
    });

  it('a page in another language and time zone reads the same, and nothing registers on the way', async () => {
    const out = await bundle();
    const files = Object.keys(out.metafile.inputs);
    for (const name of ['day-board-store.ts', 'day-board-merge.ts'])
      assert.ok(!files.some(file => file.endsWith(name)), name);
    const page = createContext({
      URL, URLSearchParams, console, setTimeout, queueMicrotask,
      window: { localStorage: { getItem: () => null, setItem() {}, removeItem() {} } },
      document: {},
      navigator: { language: 'tr-TR' },
    });
    runInContext(out.outputFiles[0]!.text, page);
    for (const [board, its] of [[json(storedDayBoard(linked, scenes)), scenes], [plain, []]] as const) {
      const call = `lib.shortPrints('ada', ${JSON.stringify(board)}, ${JSON.stringify(its)})`;
      const there = runInContext(`(() => { const r = ${call}; return JSON.stringify({ board: r.board.print, scenes: Object.fromEntries([...r.scenes].map(([id, p]) => [id, p.print])) }); })()`, page);
      assert.deepEqual(JSON.parse(there), prints(board, its));
    }
  });
  it('none of these files imports the settings, the browser’s store or the sync itself', () => {
    for (const file of ['short-fields', 'short-fingerprint', 'shorts-agreed', 'day-board-whole']) {
      const source = readFileSync(join(HERE, `${file}.ts`), 'utf8');
      assert.doesNotMatch(source, /from '[^']*(?:settings\/cache|storage\/|client|server)[^']*'/, file);
      assert.doesNotMatch(source, /\b(?:window|document|localStorage)\./, file);
    }
  });
  it('reads as it did when these were first stored', () => {
    // Red: what a fingerprint reads has changed. Raise SHORT_PRINT_FORMAT, then write the new ones.
    const now = prints(linked, scenes);
    assert.deepEqual([prints(plain).board, now.board, now.scenes['scene-0']], GOLDEN);
  });
});
const GOLDEN = ['k493ag3lu', 'nvu63gys0', 'kj1mfeb5h'];

describe('what a browser remembers of every Short, with the list full', () => {
  for (const [casts, most] of [
    [3, 30],
    [8, 40],
  ] as const)
    it(`${casts} Casts with 40 moments each: at most ${most} KB`, () => {
      const print = prints(plain).board;
      assert.equal(print.length, 9);
      let parts: Record<string, PartMemory> = {};
      const sent = Array.from({ length: AGREED_LIMITS.sentPerPart }, () => print);
      for (let cast = 0; cast < casts; cast += 1)
        for (const id of [
          `cast-1234567890abc${cast}`,
          ...Array.from({ length: 40 }, (_, at) => `scene-script-${cast}-bcfc513d-${at}`),
        ])
          parts = withPartMemory(parts, id, { here: print, base: print, sent });
      assert.equal(Object.keys(parts).length, casts * 41);
      const all = Object.values(parts).reduce((sum, part) => sum + part.sent.length, 0);
      assert.equal(all, AGREED_LIMITS.sentInAll);
      const size = JSON.stringify(parts).length / 1024;
      assert.ok(size <= most, `${size.toFixed(1)} KB`);
    });
});

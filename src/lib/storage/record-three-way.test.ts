/** Two browsers' edits to one Cast, combined part by part (#644): the rule itself. */
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { CAST_MERGE_RULES as RULES } from '../character/cast-merge-fields';
import {
  basesAfterReply,
  basesWithSent,
  getPart,
  isEmptyPart,
  MERGE_BASES_MAX,
  mergeThreeWay,
  pullThreeWay,
  putPart,
  readMergeBases,
  samePart,
  type MergeRecord,
} from './record-three-way';

const LOOK = { id: 'l1', name: 'Summer', createdAt: 1, descriptor: 'short hair' };
const BASE: MergeRecord = {
  id: 'c',
  name: 'Wren',
  characterName: 'Wren',
  version: 1,
  updatedAt: 1,
  activeLookId: 'l1',
  descriptor: 'short hair',
  looks: [LOOK],
  bio: { name: 'Wren', look: 'ink coat', personality: 'dry', catchphrase: 'notes first' },
  speech: { manner: 'says little' },
  tone: 'cozy',
};
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Loose = Record<string, any>;
const edit = (at: number, change: (record: Loose) => void, from = BASE) => {
  const next = structuredClone(from) as Loose;
  change(next);
  next.updatedAt = at;
  return next as MergeRecord;
};
const merge = (mine: MergeRecord, server: MergeRecord, bases = [BASE]) =>
  mergeThreeWay(bases, mine, server, RULES);
const paths = (result: { clashes: { path: string[] }[] }) =>
  result.clashes.map(clash => clash.path.join('.'));
const bio = (record: MergeRecord) => record.bio as Record<string, string>;
const list = (record: MergeRecord, field: string) => record[field] as MergeRecord[];

describe('two edits to one Cast', () => {
  it('keeps both when they changed different parts, inside the bible too', () => {
    const server = edit(10, r => {
      r.bio.personality = 'warm';
      r.speech.manner = 'talks fast';
      r.characterProfile = { wants: 'a boat' };
    });
    const mine = edit(20, r => (r.bio.catchphrase = 'tea first'));
    const { record, clashes, changed } = merge(mine, server);
    assert.deepEqual(clashes, []);
    assert.equal(changed, true);
    assert.deepEqual(bio(record), { ...bio(server), catchphrase: 'tea first' });
    assert.deepEqual(record.speech, server.speech);
    assert.deepEqual(record.characterProfile, { wants: 'a boat' });
    // Later than both: a stale copy with either time can't be "the newest" again.
    assert.equal(record.updatedAt, 21);
  });

  it('asks when both changed the same part, and keeps the server’s until then', () => {
    const server = edit(10, r => (r.bio.personality = 'warm'));
    const mine = edit(20, r => (r.bio.personality = 'shy'));
    const result = merge(mine, server);
    assert.deepEqual(result.clashes, [{ path: ['bio', 'personality'], value: 'warm' }]);
    assert.equal(bio(result.record).personality, 'warm');
    assert.equal(result.changed, false);
    // The same text on both sides is nothing to ask about.
    assert.deepEqual(merge(edit(30, r => (r.bio.personality = 'warm')), server).clashes, []);
  });

  it('tells cleared from never had', () => {
    const cleared = edit(20, r => delete r.speech);
    const other = edit(10, r => (r.tone = 'tense'));
    assert.equal(isEmptyPart(merge(cleared, other).record.speech), true);
    const has = edit(10, r => (r.speech.accent = 'Scottish'));
    const { record, clashes } = merge(edit(20, r => (r.tone = 'tense')), has);
    assert.deepEqual(record.speech, has.speech);
    assert.deepEqual(clashes, []);
    // Cleared here, rewritten there: asked, and the text is still on the server.
    const rewritten = edit(10, r => (r.speech.manner = 'talks fast'));
    const both = merge(cleared, rewritten);
    assert.deepEqual(paths(both), ['speech.manner']);
    assert.deepEqual(both.record.speech, rewritten.speech);
  });

  it('a whole bible cleared on one side and edited on the other is one question', () => {
    const cleared = edit(20, r => delete r.bio);
    const edited = edit(10, r => {
      r.bio.personality = 'warm';
      r.bio.look = 'red coat';
    });
    assert.deepEqual(paths(merge(cleared, edited)), ['bio']);
    assert.deepEqual(merge(cleared, edited).record.bio, edited.bio);
    assert.deepEqual(paths(merge(edited, cleared)), ['bio']);
    assert.equal(isEmptyPart(merge(edited, cleared).record.bio), true);
    // Not edited there: it stays cleared, its name with it.
    const other = edit(10, r => (r.tone = 'tense'));
    assert.equal(isEmptyPart(merge(cleared, other).record.bio), true);
    assert.equal(merge(cleared, other).record.name, 'Wren');
  });

  it('moves the three names together', () => {
    const renamed = edit(10, r => {
      r.name = 'Rook';
      r.characterName = 'Rook';
      r.bio.name = 'Rook';
    });
    const { record } = merge(edit(20, r => (r.tone = 'tense')), renamed);
    assert.deepEqual([record.name, record.characterName, bio(record).name], ['Rook', 'Rook', 'Rook']);
    const mine = edit(20, r => {
      r.name = 'Finch';
      r.characterName = 'Finch';
      r.bio.name = 'Finch';
    });
    const clash = merge(mine, renamed);
    assert.deepEqual(paths(clash), ['name']);
    assert.deepEqual([clash.record.name, bio(clash.record).name], ['Rook', 'Rook']);
    // Taking one side's takes all three.
    const taken = putPart(renamed, ['name'], getPart(mine, ['name'], RULES), RULES);
    assert.deepEqual([taken.name, taken.characterName, bio(taken).name], ['Finch', 'Finch', 'Finch']);
  });

  it('compares without key order, and nothing is the same as empty', () => {
    assert.equal(samePart({ a: 1, b: { c: '', d: [2] } }, { b: { d: [2] }, a: 1, e: {} }), true);
    assert.equal(samePart(undefined, []), true);
    assert.equal(samePart(false, undefined), false);
    assert.equal(samePart(['a', 'b'], ['b', 'a']), false);
  });
});

describe('the looks and lists of a Cast', () => {
  const second = { id: 'l2', name: 'Winter', createdAt: 2, descriptor: 'long hair' };

  it('merges looks by look and part, and copies the active look up again', () => {
    const server = edit(10, r => {
      r.looks[0].descriptor = 'red hair';
      r.descriptor = 'red hair';
      r.looks.unshift(second);
    });
    const mine = edit(20, r => (r.looks[0].lookNotes = 'soft light'));
    const { record, clashes } = merge(mine, server);
    assert.deepEqual(clashes, []);
    assert.deepEqual(list(record, 'looks').map(look => look.id), ['l2', 'l1']);
    assert.deepEqual(list(record, 'looks')[1], {
      ...LOOK,
      descriptor: 'red hair',
      lookNotes: 'soft light',
    });
    assert.equal(record.descriptor, 'red hair');
    // The other way round, the copied-up text follows my edit.
    const back = merge(server, edit(10, r => (r.tone = 'tense')));
    assert.equal(back.record.descriptor, 'red hair');
    assert.deepEqual(back.clashes, []);
  });

  it('takes the picture, its face and the pictures before it from one side', () => {
    const withPlate = edit(1, r => {
      r.looks[0].reference = { originalUrl: '/a.png' };
      r.looks[0].ipAdapter = { imageFilename: 'a.png' };
    });
    const server = edit(
      10,
      r => {
        r.looks[0].reference = { originalUrl: '/b.png' };
        r.looks[0].plateHistory = [{ reference: { originalUrl: '/a.png' }, replacedAt: 10 }];
      },
      withPlate
    );
    const mine = edit(20, r => (r.looks[0].ipAdapter = { imageFilename: 'c.png' }), withPlate);
    const result = merge(mine, server, [withPlate]);
    assert.deepEqual(paths(result), ['looks.l1.plate']);
    assert.deepEqual(list(result.record, 'looks')[0], list(server, 'looks')[0]);
    const taken = putPart(
      server,
      ['looks', 'l1', 'plate'],
      getPart(mine, ['looks', 'l1', 'plate'], RULES),
      RULES
    );
    const look = list(taken, 'looks')[0]!;
    assert.deepEqual(look.reference, { originalUrl: '/a.png' });
    assert.deepEqual(look.ipAdapter, { imageFilename: 'c.png' });
    assert.equal(isEmptyPart(look.plateHistory), true);
    assert.deepEqual(taken.ipAdapter, { imageFilename: 'c.png' });
  });

  it('keeps the newer of the app’s own checks without asking', () => {
    const check = (at: number) => ({ plate: 'a', face: at, against: 'l1', at });
    for (const [mineAt, serverAt] of [
      [5, 9],
      [9, 5],
    ] as const) {
      const server = edit(10, r => (r.looks[0].plateCheck = check(serverAt)));
      const mine = edit(20, r => (r.looks[0].plateCheck = check(mineAt)));
      const { record, clashes } = merge(mine, server);
      assert.deepEqual(clashes, []);
      assert.deepEqual(list(record, 'looks')[0]!.plateCheck, check(9));
    }
  });

  it('a look removed on one side: gone if the other left it, asked if the other changed it', () => {
    const two = edit(1, r => r.looks.unshift(second));
    const mine = edit(20, r => r.looks.shift(), two);
    const other = edit(10, r => (r.tone = 'tense'), two);
    assert.deepEqual(list(merge(mine, other, [two]).record, 'looks').map(l => l.id), ['l1']);
    // Read again by the app, not edited by anyone.
    const checked = edit(10, r => (r.looks[0].plateStance = { standing: true, checkedAt: 3 }), two);
    assert.deepEqual(merge(mine, checked, [two]).clashes, []);
    const edited = edit(10, r => (r.looks[0].descriptor = 'curls'), two);
    const asked = merge(mine, edited, [two]);
    assert.deepEqual(paths(asked), ['looks.l2']);
    assert.equal(list(asked.record, 'looks').length, 2);
  });

  it('merges marks by entry, in the order of the side that changed it', () => {
    const mark = (id: string, what = id) => ({ id, what, where: 'face' });
    const some = edit(1, r => (r.marks = [mark('a'), mark('b')]));
    const server = edit(10, r => r.marks.push(mark('c')), some);
    const mine = edit(
      20,
      r => (r.marks = [mark('b', 'a new scar'), mark('d'), mark('a')]),
      some
    );
    const { record, clashes } = merge(mine, server, [some]);
    assert.deepEqual(clashes, []);
    assert.deepEqual(list(record, 'marks').map(entry => entry.id), ['b', 'c', 'd', 'a']);
    assert.equal(list(record, 'marks')[0]!.what, 'a new scar');
  });

  it('asks about a list that would pass its limit, and cuts nothing', () => {
    const marks = (...ids: string[]) => ids.map(id => ({ id, what: id, where: 'face' }));
    const five = edit(1, r => (r.marks = marks('1', '2', '3', '4', '5')));
    const server = edit(10, r => (r.marks = marks('1', '2', '3', '4', '5', 's')), five);
    const mine = edit(20, r => (r.marks = marks('1', '2', '3', '4', '5', 'm')), five);
    const result = merge(mine, server, [five]);
    assert.deepEqual(result.clashes, [{ path: ['marks'], value: server.marks }]);
    assert.deepEqual(result.record.marks, server.marks);
    // At the limit, not past it: both stay.
    const roomFor = edit(20, r => (r.marks = marks('1', '2', '3', '4', 'm')), five);
    assert.equal(list(merge(roomFor, server, [five]).record, 'marks').length, 6);
    // "Keep this browser's": the starting list is now the server's.
    const kept = merge(mine, server, [putPart(five, ['marks'], server.marks, RULES)]);
    assert.deepEqual(kept.record.marks, mine.marks);
    assert.deepEqual(kept.clashes, []);
  });

  it('a list whose entries can’t be told apart is one part', () => {
    const bad = edit(10, r => (r.marks = [{ what: 'scar' }, { what: 'mole' }]));
    const mine = edit(20, r => (r.marks = [{ id: 'a', what: 'freckles' }]));
    assert.deepEqual(paths(merge(mine, bad)), ['marks']);
    assert.deepEqual(merge(mine, bad).record.marks, bad.marks);
  });

  it('a Cast from before looks has the same look in both browsers', () => {
    const old: MergeRecord = { id: 'c', name: 'Wren', updatedAt: 1, descriptor: 'short hair' };
    const mine = { ...old, tone: 'tense', updatedAt: 5 };
    const { record, clashes } = merge(mine, { ...old, notes: 'n', updatedAt: 4 }, [old]);
    assert.deepEqual(clashes, []);
    assert.deepEqual([record.tone, record.notes, record.descriptor], ['tense', 'n', 'short hair']);
    // Nothing to merge: the server's record is left exactly as it is.
    const server = { ...old, notes: 'n', updatedAt: 9 };
    assert.equal(merge({ ...old, updatedAt: 5 }, server, [old]).record, server);
  });
});

describe('replies, lost replies and the startup pull', () => {
  const mine = edit(20, r => (r.bio.personality = 'shy'));

  it('a lost reply, then a second edit: no question about my own first one', () => {
    const bases = basesWithSent([BASE], mine);
    const again = edit(30, r => (r.bio.personality = 'loud'), mine);
    const onServer = merge(mine, BASE).record;
    const { record, clashes } = merge(again, onServer, bases);
    assert.deepEqual(clashes, []);
    assert.equal(bio(record).personality, 'loud');
    // Without the sent copy it was asked about.
    assert.deepEqual(paths(merge(again, onServer)), ['bio.personality']);
  });

  it('a lost reply, then the first text put back: it is put back on the server', () => {
    const back = edit(30, r => (r.bio.personality = 'dry'), mine);
    const { record, clashes } = merge(back, merge(mine, BASE).record, basesWithSent([BASE], mine));
    assert.deepEqual(clashes, []);
    assert.equal(bio(record).personality, 'dry');
  });

  it(`keeps the first version and the last copies sent, ${MERGE_BASES_MAX} in all`, () => {
    let bases = [BASE];
    for (let at = 2; at < 9; at += 1) bases = basesWithSent(bases, edit(at, r => (r.tone = `t${at}`)));
    assert.deepEqual(bases.map(base => base.tone), ['cozy', 't7', 't8']);
    assert.equal(basesWithSent(bases, bases[2]!).length, MERGE_BASES_MAX);
    assert.deepEqual(basesWithSent([], mine), []);
  });

  it('after an answer: nothing left, the sent copy, or the old text where both changed', () => {
    const bases = basesWithSent([BASE], mine);
    const after = (now: MergeRecord, clashes: { path: string[]; value?: unknown }[] = []) =>
      basesAfterReply({ bases, sent: mine, now, clashes, rules: RULES });
    assert.deepEqual(after(mine), []);
    const during = edit(25, r => (r.tone = 'tense'), mine);
    assert.deepEqual(after(during), [mine]);
    const asked = after(mine, [{ path: ['bio', 'personality'], value: 'warm' }])!;
    assert.equal(bio(asked[0]!).personality, 'dry');
    // The answer to a copy no longer waited for changes nothing.
    assert.equal(
      basesAfterReply({ bases: [during], sent: mine, now: during, clashes: [], rules: RULES }),
      null
    );
  });

  it('a starting version after a question is asked again on the next push and the next load', () => {
    const server = edit(10, r => (r.bio.personality = 'warm'));
    const bases = basesAfterReply({
      bases: basesWithSent([BASE], mine),
      sent: mine,
      now: mine,
      clashes: merge(mine, server).clashes,
      rules: RULES,
    })!;
    assert.deepEqual(paths(merge(mine, server, bases)), ['bio.personality']);
    const pulled = pullThreeWay(bases, mine, server, RULES);
    assert.deepEqual(paths(pulled), ['bio.personality']);
    assert.equal(bio(pulled.record).personality, 'shy', 'this browser keeps its own text');
    assert.deepEqual(paths(merge(pulled.record, server, pulled.bases)), ['bio.personality']);
  });

  it('the startup pull and the push give the same Cast', () => {
    const server = edit(10, r => {
      r.speech.manner = 'talks fast';
      r.marks = [{ id: 'a', what: 'scar' }];
    });
    const pulled = pullThreeWay([BASE], mine, server, RULES);
    assert.deepEqual(pulled.record, merge(mine, server).record);
    // And pushing what was pulled changes nothing more on it.
    const pushed = merge(pulled.record, server, pulled.bases);
    assert.deepEqual({ ...pushed.record, updatedAt: 0 }, { ...pulled.record, updatedAt: 0 });
    // Nothing of mine: the server's own record, and nothing left to compare with.
    const nothing = pullThreeWay([BASE], edit(5, () => undefined), server, RULES);
    assert.equal(nothing.record, server);
    assert.deepEqual(nothing.bases, []);
  });

  it('leaves out starting versions that aren’t shaped like them', () => {
    assert.deepEqual(readMergeBases(null), {});
    assert.deepEqual(readMergeBases([BASE]), {});
    const raw = {
      c: [BASE],
      text: 'x',
      other: [BASE],
      none: [],
      nulls: [null],
      many: Array(MERGE_BASES_MAX + 1).fill({ id: 'many' }),
    };
    assert.deepEqual(readMergeBases(raw), { c: [BASE] });
    assert.deepEqual(readMergeBases(JSON.parse('{"__proto__":[{"id":"__proto__"}]}')), {});
  });
});

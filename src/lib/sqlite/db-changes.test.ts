/** What is kept in memory until the database changes (db-changes.ts) sees every change. */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { afterEach, beforeEach, describe, it } from 'node:test';
import {
  checkChangesSince,
  linksRevision,
  needsRevision,
  noteNotRead,
  rememberNeed,
} from './db-changes';
import { deleteKv, writeKv } from './kv';
import { closeStudioDb, getStudioDb, inStudioWrite, studioDbPath } from './studio-db';

let dir: string;
const before = process.env.PROMPT_DATA_DIR;
beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'castcut-db-changes-'));
  process.env.PROMPT_DATA_DIR = dir;
});
afterEach(() => {
  closeStudioDb();
  if (before === undefined) delete process.env.PROMPT_DATA_DIR;
  else process.env.PROMPT_DATA_DIR = before;
  fs.rmSync(dir, { recursive: true, force: true });
});

const run = (sql: string, ...values: (string | number | null)[]) =>
  getStudioDb().prepare(sql).run(...values);
const CHECK = `INSERT OR REPLACE INTO comfy_file_checks (file_key, sha256, state, reason, at)
  VALUES (?, ?, ?, NULL, 1)`;
const GRAPH = `INSERT OR REPLACE INTO submitted_graphs (prompt_id, graph, created_at) VALUES (?, '{}', 1)`;
const ROW = `INSERT INTO gallery_entries (owner, id, json, updated_at) VALUES (?, ?, '{}', 1)
  ON CONFLICT (owner, id) DO UPDATE SET json = '{"b":1}'`;

/** Did it change what was asked for? */
function changes(work: () => void, of: () => string = needsRevision): boolean {
  const was = of();
  work();
  return of() !== was;
}

describe('what changed in the database', () => {
  for (const [name, work, seen] of [
    ['a job’s graph, and one taken off', () => run(GRAPH, 'a'), true],
    ['a Gallery row, new and written over', () => run(ROW, 'bob', 'one'), true],
    [
      'whose a file is',
      () => run("INSERT OR REPLACE INTO comfy_owned_files VALUES ('f:1', 'bob', 'output', NULL, 1)"),
      true,
    ],
    ['the links', () => writeKv('user:bob', 'adult-derived-links', { v: 1, links: {} }), true],
    ['a full-check mark', () => writeKv('global', 'adult-full-check:f:1', { t: 1 }), true],
    ['a job’s rating', () => writeKv('global', 'adult-job-rating:a', { r: 'clean' }), true],
    ['when ratings began', () => writeKv('global', 'adult-job-rating-since', { at: 1 }), true],
    ['a tool’s job', () => writeKv('global', 'adult-job-tool:a', { v: 1 }), true],
    ['another job of a file', () => writeKv('global', 'comfy-file-job:f:1:a', 1), true],
    ['what was written to an input', () => writeKv('global', 'comfy-input-sha:f:1', 'a'), true],
    ['other settings', () => writeKv('global', 'tool-settings', {}), false],
    ['a check’s answer', () => run(CHECK, 'f:1', 'aa', 'clear'), false],
  ] as const)
    it(`${name}: ${seen ? 'seen' : 'none of what a need is worked out from'}`, () => {
      assert.equal(changes(work), seen);
      assert.equal(changes(work), seen, 'written over');
    });

  it('rows taken off are seen, one by one or all at once', () => {
    run(GRAPH, 'a');
    run(ROW, '', 'one');
    writeKv('global', 'adult-full-check:f:1', { t: 1 });
    assert.equal(changes(() => run('DELETE FROM submitted_graphs')), true);
    assert.equal(changes(() => run("DELETE FROM gallery_entries WHERE id = 'one'")), true);
    assert.equal(changes(() => deleteKv('global', 'adult-full-check:f:1')), true);
  });

  it('only a write of links changes the links', () => {
    assert.equal(changes(() => run(GRAPH, 'a'), linksRevision), false);
    const links = () => writeKv('global', 'adult-derived-links', { v: 1, links: {} });
    assert.equal(changes(links, linksRevision), true);
  });

  it('check rows are told one by one, and which are gone', () => {
    const { mark } = checkChangesSince(null);
    run(CHECK, 'f:1', 'aa', 'clear');
    run("DELETE FROM comfy_file_checks WHERE file_key = 'f:1'");
    const told = checkChangesSince(mark);
    assert.deepEqual(told.changed, [
      { key: 'f:1', sha256: 'aa', gone: false },
      { key: 'f:1', sha256: 'aa', gone: true },
    ]);
    assert.deepEqual(checkChangesSince(told.mark).changed, []);
  });

  it('more check rows than are kept: not known', () => {
    const { mark } = checkChangesSince(null);
    inStudioWrite(() => {
      for (let i = 0; i < 10_001; i += 1) run(CHECK, `f:${i}`, 'aa', 'clear');
    });
    const told = checkChangesSince(mark);
    assert.equal(told.changed, null);
    assert.deepEqual(checkChangesSince(told.mark).changed, []);
  });

  it('any write of another connection changes everything', () => {
    getStudioDb();
    needsRevision();
    const other = new DatabaseSync(studioDbPath());
    try {
      const write = () => void other.prepare(CHECK).run('f:1', 'aa', 'clear');
      assert.equal(changes(write), true);
      assert.equal(changes(write, linksRevision), true);
    } finally {
      other.close();
    }
  });

  it('a table made anew is watched too', () => {
    needsRevision();
    const { sql } = getStudioDb()
      .prepare("SELECT sql FROM sqlite_master WHERE name = 'submitted_graphs'")
      .get() as { sql: string };
    const anew = () => {
      getStudioDb().exec('DROP TABLE submitted_graphs');
      getStudioDb().exec(sql);
    };
    assert.equal(changes(anew), true);
    assert.equal(changes(() => run(GRAPH, 'a')), true);
  });

  it('a table that can’t be watched: every write is a change', () => {
    getStudioDb().exec('ALTER TABLE submitted_graphs RENAME TO elsewhere');
    assert.equal(changes(() => run(CHECK, 'f:1', 'aa', 'clear')), true);
    assert.equal(changes(() => undefined), false);
  });

  it('nothing of it is stored', () => {
    needsRevision();
    const rows = getStudioDb()
      .prepare("SELECT name FROM sqlite_master WHERE type = 'trigger'")
      .all();
    assert.equal(rows.length, 0);
  });

  it('another copy of the module has the same connection', async () => {
    const again = (await import(`./studio-db${'?again'}` as string)) as typeof import('./studio-db');
    assert.equal(again.getStudioDb === getStudioDb, false);
    assert.equal(again.getStudioDb() === getStudioDb(), true);
  });
});

describe('two copies of the database module in one process', () => {
  const copies = async () => ({
    other: (await import(`./studio-db${'?again'}` as string)) as typeof import('./studio-db'),
    ofIts: (await import(`./db-changes${'?again'}` as string)) as typeof import('./db-changes'),
  });
  const count = () =>
    (getStudioDb().prepare('SELECT COUNT(*) AS n FROM submitted_graphs').get() as { n: number }).n;

  it('a write by the other copy while a transaction is open is part of it, and undone with it', async () => {
    const { other, ofIts } = await copies();
    const both = () => [
      rememberNeed('jobs', () => count()),
      ofIts.rememberNeed('jobs', () => count()),
    ];
    assert.deepEqual(both(), [0, 0]);
    assert.throws(() =>
      inStudioWrite(() => {
        other.inStudioWrite(() => void other.getStudioDb().prepare(GRAPH).run('a'));
        assert.deepEqual(both(), [1, 1], 'seen inside');
        throw new Error('undone');
      })
    );
    assert.deepEqual(both(), [0, 0]);
    // Kept: the same writes, and right after it one of its own.
    inStudioWrite(() => {
      other.inStudioWrite(() => void other.getStudioDb().prepare(GRAPH).run('a'));
      assert.deepEqual(both(), [1, 1]);
    });
    assert.deepEqual(both(), [1, 1]);
    other.inStudioWrite(() => void other.getStudioDb().prepare(GRAPH).run('b'));
    assert.deepEqual(both(), [2, 2]);
  });

  it('only what the other copy wrote is undone when that alone fails', async () => {
    const { other } = await copies();
    inStudioWrite(() => {
      run(GRAPH, 'mine');
      assert.throws(() =>
        other.inStudioWrite(() => {
          other.getStudioDb().prepare(GRAPH).run('its');
          throw new Error('undone');
        })
      );
    });
    assert.equal(count(), 1);
  });

  it('a transaction of its own inside another is refused at once, and the open one goes on', async () => {
    const { other } = await copies();
    inStudioWrite(() => {
      run(GRAPH, 'mine');
      assert.throws(
        () => other.withStudioTransaction(() => undefined),
        /within a transaction/
      );
    });
    assert.equal(getStudioDb().isTransaction, false);
    assert.equal(count(), 1);
  });

  it('closed by one copy, both open the new one', async () => {
    const { other } = await copies();
    run(GRAPH, 'a');
    other.closeStudioDb();
    assert.equal(count(), 1);
    assert.equal(other.getStudioDb() === getStudioDb(), true);
  });
});

describe('what is kept until then', () => {
  let asked = 0;
  const graphs = () =>
    rememberNeed('graphs', () => {
      asked += 1;
      return (getStudioDb().prepare('SELECT COUNT(*) AS n FROM submitted_graphs').get() as { n: number }).n;
    });

  it('kept over a check’s answer, and not over what it is worked out from', () => {
    asked = 0;
    assert.deepEqual([graphs(), graphs()], [0, 0]);
    run(CHECK, 'f:1', 'aa', 'clear');
    assert.deepEqual([graphs(), asked], [0, 1]);
    run(GRAPH, 'a');
    assert.deepEqual([graphs(), asked], [1, 2]);
  });

  it('a write that is undone: what was read meanwhile is not kept', () => {
    assert.equal(graphs(), 0);
    assert.throws(() =>
      inStudioWrite(() => {
        run(GRAPH, 'a');
        assert.equal(graphs(), 1);
        throw new Error('undone');
      })
    );
    assert.equal(graphs(), 0);
    run(GRAPH, 'b');
    assert.equal(graphs(), 1);
  });

  it('written while it is worked out: worked out again at the next ask', () => {
    const count = () =>
      rememberNeed('while', () => {
        const found = getStudioDb().prepare('SELECT prompt_id FROM submitted_graphs').all().length;
        if (found === 0) run(GRAPH, 'meanwhile');
        return found;
      });
    assert.deepEqual([count(), count()], [0, 1]);
  });

  it('an answer given without what could not be read, or none, is not kept', () => {
    let broken = true;
    const answer = () =>
      rememberNeed('broken', () => {
        if (broken) noteNotRead();
        return broken ? 'no' : 'yes';
      });
    assert.equal(answer(), 'no');
    broken = false;
    assert.equal(answer(), 'yes');
    const thrown = (fails: boolean) =>
      rememberNeed('thrown', () => {
        if (fails) throw new Error('not read');
        return 'read';
      });
    assert.throws(() => thrown(true));
    assert.equal(thrown(false), 'read');
  });
});

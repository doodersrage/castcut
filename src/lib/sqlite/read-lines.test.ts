import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, it } from 'node:test';
import { DatabaseSync } from 'node:sqlite';
import { closeStudioDb, migrateSchema, STUDIO_DB_VERSION, studioDbVersion } from './studio-db';
import {
  keepServerLines,
  pruneServerLines,
  readServerLines,
  serverNoSpeechCount,
} from './read-lines';
import { POST, PUT } from '../../app/api/film/read-lines/route';

describe('lines read aloud, kept on the server (stage 1, narration lines)', () => {
  const previousDataDir = process.env.PROMPT_DATA_DIR;
  let tempDir = '';
  beforeEach(() => {
    closeStudioDb();
    tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cps-read-lines-'));
    process.env.PROMPT_DATA_DIR = tempDir;
  });
  afterEach(() => {
    closeStudioDb();
    if (previousDataDir === undefined) delete process.env.PROMPT_DATA_DIR;
    else process.env.PROMPT_DATA_DIR = previousDataDir;
    fs.rmSync(tempDir, { recursive: true, force: true });
  });

  it('keeps each key’s value as given and finds only the keys kept', () => {
    const span = JSON.stringify({ startSec: 0.4, endSec: 1.9 });
    assert.equal(
      keepServerLines(null, {
        'narration:woman:The sea was calm.': '/api/comfy/view?filename=a.wav',
        'line-span-v4:/clip.mp4': span,
        'line-span-v4:/quiet.mp4': 'none',
      }),
      3
    );
    assert.deepEqual(
      readServerLines(null, ['narration:woman:The sea was calm.', 'line-span-v4:/clip.mp4', 'nope']),
      {
        'narration:woman:The sea was calm.': '/api/comfy/view?filename=a.wav',
        'line-span-v4:/clip.mp4': span,
      }
    );
    keepServerLines(null, { 'narration:woman:The sea was calm.': '/b.wav' });
    assert.deepEqual(readServerLines(null, ['narration:woman:The sea was calm.']), {
      'narration:woman:The sea was calm.': '/b.wav',
    });
  });

  it('keeps each person’s apart; a signed-in person also gets the ones no one owns', () => {
    keepServerLines('ann', { a: '/ann.wav' });
    keepServerLines(null, { a: '/anyone.wav', b: '/b.wav' });
    keepServerLines('bob', { c: '/bob.wav' });
    assert.deepEqual(readServerLines('ann', ['a', 'b', 'c']), { a: '/ann.wav', b: '/b.wav' });
    assert.deepEqual(readServerLines(null, ['a', 'b', 'c']), { a: '/anyone.wav', b: '/b.wav' });
  });

  it('drops the oldest past the limit and skips empty or oversized entries', () => {
    keepServerLines(null, { old: '/1.wav' }, 1000);
    keepServerLines(null, { mid: '/2.wav' }, 2000);
    keepServerLines(null, { new: '/3.wav', '': '/x.wav', empty: '', huge: 'x'.repeat(9000) }, 3000);
    pruneServerLines(null, 2);
    assert.deepEqual(readServerLines(null, ['old', 'mid', 'new', 'empty', 'huge']), {
      mid: '/2.wav',
      new: '/3.wav',
    });
  });

  it('never drops a speech span for the lines read since, nor counts it (#511)', () => {
    keepServerLines('ann', { 'line-span-v4:/old.mp4': 'none' }, 1000);
    for (const [i, key] of ['a', 'b', 'c'].entries()) {
      keepServerLines('ann', { [key]: `/${key}.wav` }, 2000 + i);
    }
    keepServerLines('ann', { 'line-span-v4:/new.mp4': 'none' }, 3000);
    pruneServerLines('ann', 2);
    assert.deepEqual(
      readServerLines('ann', ['line-span-v4:/old.mp4', 'line-span-v4:/new.mp4', 'a', 'b', 'c']),
      {
        'line-span-v4:/old.mp4': 'none',
        'line-span-v4:/new.mp4': 'none',
        b: '/b.wav',
        c: '/c.wav',
      }
    );
    assert.deepEqual(serverNoSpeechCount('ann'), { available: true, noSpeech: 2, rows: 2 });
  });

  it('a database from before (schema 8) gets the table, its rows kept', () => {
    const db = new DatabaseSync(':memory:');
    migrateSchema(db);
    db.exec(`DROP TABLE read_lines; PRAGMA user_version = 8;
      INSERT INTO server_notices (key, owner, at, json) VALUES ('clip:a', '', 1, '{}');`);
    migrateSchema(db);
    assert.equal(studioDbVersion(db), STUDIO_DB_VERSION);
    assert.ok(
      db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'read_lines'").get()
    );
    assert.equal(
      (db.prepare('SELECT COUNT(*) AS n FROM server_notices').get() as { n: number }).n,
      1
    );
    db.close();
  });

  it('without server storage finds and keeps nothing', () => {
    delete process.env.PROMPT_DATA_DIR;
    closeStudioDb();
    assert.equal(keepServerLines(null, { a: '/a.wav' }), 0);
    assert.deepEqual(readServerLines(null, ['a']), {});
  });

  it('the route keeps and finds lines, and refuses a malformed body', async () => {
    const put = await PUT(
      new Request('http://x/api/film/read-lines', {
        method: 'PUT',
        body: JSON.stringify({ lines: { a: '/a.wav', b: 4 } }),
      })
    );
    assert.deepEqual(await put.json(), { kept: 1 });
    const found = await POST(
      new Request('http://x/api/film/read-lines', {
        method: 'POST',
        body: JSON.stringify({ keys: ['a', 'b', 7] }),
      })
    );
    assert.deepEqual(await found.json(), { lines: { a: '/a.wav' } });
    const bad = await POST(
      new Request('http://x/api/film/read-lines', { method: 'POST', body: '{"keys":"a"}' })
    );
    assert.equal(bad.status, 400);
  });
});

/**
 * GET /api/film/read-lines/no-speech (the read-only "no speech" count): the owner rule of POST
 * /api/film/read-lines — signed in when sign-in is on; the person's own rows, then the ones no one
 * owns — and never another owner's rows. Writes nothing.
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, it, mock } from 'node:test';

let signIn = false;
let user: { id: string; enabled: boolean } | null = null;
mock.module('../auth/store', { namedExports: { isAuthEnabled: () => signIn } });
mock.module('../auth/access', { namedExports: { resolveRequestUser: () => user } });

describe('the "no speech" count route', () => {
  const previousDataDir = process.env.PROMPT_DATA_DIR;
  let tempDir = '';
  beforeEach(async () => {
    const { closeStudioDb } = await import('./studio-db');
    closeStudioDb();
    tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cps-no-speech-'));
    process.env.PROMPT_DATA_DIR = tempDir;
    signIn = false;
    user = null;
  });
  afterEach(async () => {
    const { closeStudioDb } = await import('./studio-db');
    closeStudioDb();
    if (previousDataDir === undefined) delete process.env.PROMPT_DATA_DIR;
    else process.env.PROMPT_DATA_DIR = previousDataDir;
    fs.rmSync(tempDir, { recursive: true, force: true });
  });

  const get = async () => {
    const { GET } = await import('../../app/api/film/read-lines/no-speech/route');
    return GET(new Request('http://127.0.0.1/api/film/read-lines/no-speech'));
  };

  it('sign-in on and no one signed in: 401', async () => {
    signIn = true;
    const response = await get();
    assert.equal(response.status, 401);
  });

  it('counts only: own rows, then no one’s (own first), never another owner’s; no addresses', async () => {
    const { keepServerLines, readServerLines } = await import('./read-lines');
    keepServerLines('ann', {
      'line-span-v4:/a.mp4': 'none',
      'line-span-v4:/b.mp4': '{"startSec":0.1,"endSec":1}',
      'narration:woman:Hi': '/hi.wav',
    });
    keepServerLines(null, {
      'line-span-v4:/b.mp4': 'none', // Ann's own span stands
      'line-span-v4:/c.mp4': 'none',
    });
    keepServerLines('bob', { 'line-span-v4:/d.mp4': 'none', 'line-span-v4:/e.mp4': 'none' });
    const before = readServerLines('ann', ['line-span-v4:/a.mp4', 'line-span-v4:/b.mp4']);

    signIn = true;
    user = { id: 'ann', enabled: true };
    const ann = (await (await get()).json()) as Record<string, unknown>;
    // a (her own) and c (no one's); b is her span; Bob's two are never hers.
    assert.deepEqual(ann, { available: true, noSpeech: 2, rows: 1, cap: 20000 });
    assert.ok(!('urls' in ann));

    // Sign-in off: only the rows no one owns, as /api/film/read-lines reads them.
    signIn = false;
    user = null;
    const anyone = (await (await get()).json()) as Record<string, unknown>;
    assert.deepEqual(anyone, { available: true, noSpeech: 2, rows: 0, cap: 20000 });

    // Nothing was written.
    assert.deepEqual(readServerLines('ann', ['line-span-v4:/a.mp4', 'line-span-v4:/b.mp4']), before);
  });

  it('server storage off: available false, never a silent zero', async () => {
    delete process.env.PROMPT_DATA_DIR;
    const body = (await (await get()).json()) as Record<string, unknown>;
    assert.deepEqual(body, { available: false, noSpeech: 0, rows: 0, cap: 20000 });
    process.env.PROMPT_DATA_DIR = tempDir;
  });

  it('a database error: 500, never read as zero', async () => {
    const { getStudioDb } = await import('./studio-db');
    getStudioDb().exec('DROP TABLE read_lines');
    const response = await get();
    assert.equal(response.status, 500);
  });
});

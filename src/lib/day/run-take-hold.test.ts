/**
 * Two takes (the owner's rule, 2026-12-14): a pair's take is held in the adult register while the
 * run checks it (run-clip-adult-server.ts serverTakeHold). The shared check every file-read route
 * goes through (adult-seal-server.ts adultFileVerdict) then treats the second take of a pair as
 * pending before its adult check — its owner only, never another account — withheld for everyone
 * by its gate, and let go once it passed.
 */

import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, it, mock } from 'node:test';

mock.module('server-only', { defaultExport: {}, namedExports: {} });

import { closeStudioDb } from '../sqlite/studio-db';
import { adultHeldIndexForUser, resetAdultHeldRegisterCache } from '../sqlite/adult-held';

const file = { filename: 'job-2.png', subfolder: '', type: 'output' };
const view = `/api/comfyui/view?filename=${file.filename}&subfolder=&type=output`;
const take = { promptId: 'job-2', imageUrl: view };

describe('a pair’s second take before its adult check (the shared held check)', () => {
  const previousDataDir = process.env.PROMPT_DATA_DIR;
  let tempDir = '';
  beforeEach(() => {
    closeStudioDb();
    resetAdultHeldRegisterCache();
    tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cps-run-take-hold-'));
    process.env.PROMPT_DATA_DIR = tempDir;
  });
  afterEach(() => {
    closeStudioDb();
    resetAdultHeldRegisterCache();
    if (previousDataDir === undefined) delete process.env.PROMPT_DATA_DIR;
    else process.env.PROMPT_DATA_DIR = previousDataDir;
    fs.rmSync(tempDir, { recursive: true, force: true });
  });

  it('pending: its owner only; withheld: nobody; passed: let go', async () => {
    const { serverTakeHold } = await import('./run-clip-adult-server');
    const { adultFileChecksActive, adultFileVerdict } = await import(
      '../gallery/adult-seal-server'
    );
    const verdict = (userId: string) =>
      adultFileVerdict(userId, { file, ownedBy: 'owner-a' }).verdict;
    assert.equal(verdict('owner-b'), 'serve', 'nothing held before the run lands it');

    serverTakeHold('owner-a', take, 'pending');
    assert.equal(adultHeldIndexForUser('owner-a').state({ url: view }), 'pending');
    assert.equal(adultFileChecksActive(), true, 'the readers judge every file now');
    assert.equal(verdict('owner-b'), 'refuse', 'another account: not before its check');
    assert.equal(verdict('owner-a'), 'serve', 'its owner, as a pending Gallery take');

    serverTakeHold('owner-a', take, 'withheld');
    assert.equal(verdict('owner-a'), 'refuse', 'withheld by its gate: nobody, its owner too');
    assert.equal(verdict('owner-b'), 'refuse');

    serverTakeHold('owner-a', take, null);
    assert.equal(adultHeldIndexForUser('owner-a').state({ url: view }), null);
    assert.equal(verdict('owner-b'), 'serve', 'passed: let go');
  });

  it('a file it can’t name is never held silently: it throws', async () => {
    const { serverTakeHold } = await import('./run-clip-adult-server');
    assert.throws(() => serverTakeHold('owner-a', { promptId: 'x', imageUrl: 'data:,' }, 'pending'));
  });
});

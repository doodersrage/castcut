/**
 * Backups while the adult check record can't be read (2026-12-08): /api/storage/export refuses,
 * saying why, and the scheduled export skips the user (counted) — neither is written without
 * its Gallery, and nothing held leaves. Kept apart from adult-register-unreadable.test.ts: the
 * signed-in user and the user list are stand-ins here (module mocks).
 */

import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, before, beforeEach, describe, it, mock } from 'node:test';

mock.module('server-only', { defaultExport: {}, namedExports: {} });
const USER = { id: 'u1', username: 'u1', enabled: true, exportEnabled: true };
mock.module('../auth/access', {
  namedExports: { resolveRequestUser: () => USER },
});
mock.module('../auth/store', {
  namedExports: {
    isAuthEnabled: () => true,
    listUsers: () => [USER],
    listUsersWithCampaigns: () => [],
    updateUserProfile: () => undefined,
  },
});

// Imported after the mocks above.
let closeStudioDb: typeof import('../sqlite/studio-db').closeStudioDb;
let getStudioDb: typeof import('../sqlite/studio-db').getStudioDb;
let resetAdultHeldRegisterCache: typeof import('../sqlite/adult-held').resetAdultHeldRegisterCache;
let listUserExportFiles: typeof import('./user-server-storage').listUserExportFiles;
let writeUserServerStorage: typeof import('./user-server-storage').writeUserServerStorage;
before(async () => {
  ({ closeStudioDb, getStudioDb } = await import('../sqlite/studio-db'));
  ({ resetAdultHeldRegisterCache } = await import('../sqlite/adult-held'));
  ({ listUserExportFiles, writeUserServerStorage } = await import('./user-server-storage'));
});

const previousDataDir = process.env.PROMPT_DATA_DIR;
let tempDir = '';
const realConsoleError = console.error;

beforeEach(() => {
  closeStudioDb();
  resetAdultHeldRegisterCache();
  tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cps-adult-unreadable-export-'));
  process.env.PROMPT_DATA_DIR = tempDir;
  writeUserServerStorage('u1', 'comfy-gallery', [
    {
      id: 'ok',
      promptId: 'p-ok',
      prompt: 'A walk',
      comfyUrl: '',
      status: 'completed',
      queuedAt: 1,
      images: [{ filename: 'ok.png', subfolder: '', type: 'output' }],
      adultCheck: { state: 'passed', at: 1 },
    },
  ]);
  getStudioDb()
    .prepare('INSERT OR REPLACE INTO kv (scope, key, json, updated_at) VALUES (?, ?, ?, ?)')
    .run('user:u1', 'adult-held-register', '{"v":1,"entries":{"x":', 1);
  resetAdultHeldRegisterCache();
  console.error = () => undefined;
});

afterEach(() => {
  console.error = realConsoleError;
  closeStudioDb();
  resetAdultHeldRegisterCache();
  if (previousDataDir === undefined) delete process.env.PROMPT_DATA_DIR;
  else process.env.PROMPT_DATA_DIR = previousDataDir;
  fs.rmSync(tempDir, { recursive: true, force: true });
});

describe('backups while the adult check record cannot be read', () => {
  it('POST /api/storage/export: refused (503), saying why; no snapshot written', async () => {
    const { POST } = await import('../../app/api/storage/export/route');
    const response = await POST(
      new Request('http://castcut.test/api/storage/export', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: '{}',
      })
    );
    assert.equal(response.status, 503);
    assert.match(
      ((await response.json()) as { error: string }).error,
      /the adult check record could not be read/
    );
    assert.deepEqual(listUserExportFiles('u1'), []);
  });

  it('the scheduled export: that user is skipped and counted, nothing written', async () => {
    const { runServerUserMaintenance } = await import('../server/server-user-maintenance');
    const result = await runServerUserMaintenance();
    assert.equal(result.exportsWritten, 0);
    assert.equal(result.exportsSkipped, 1);
    assert.deepEqual(listUserExportFiles('u1'), []);
  });
});

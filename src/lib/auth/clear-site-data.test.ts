/**
 * A response that changes who is signed in on a browser tells it to empty its HTTP cache for the
 * app (2026-12-09), so a picture kept for the last account is not reused for the next. Exactly
 * `"cache"`: "storage" or "*" would also wipe the browser-side data the app keeps.
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, it, mock } from 'node:test';
import { closeStudioDb } from '../sqlite/studio-db';
import { upsertUser } from './store';
import { CLEAR_SITE_DATA_ON_ACCOUNT_CHANGE, accountChangeHeaders } from './session';

mock.module('server-only', { defaultExport: {}, namedExports: {} });

describe('Clear-Site-Data on sign-in and sign-out', () => {
  const saved = { dataDir: process.env.PROMPT_DATA_DIR, auth: process.env.PROMPT_AUTH_ENABLED };
  let tempDir = '';
  beforeEach(() => {
    closeStudioDb();
    tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cps-clear-site-data-'));
    process.env.PROMPT_DATA_DIR = tempDir;
    process.env.PROMPT_AUTH_ENABLED = 'true';
  });
  afterEach(() => {
    closeStudioDb();
    if (saved.dataDir === undefined) delete process.env.PROMPT_DATA_DIR;
    else process.env.PROMPT_DATA_DIR = saved.dataDir;
    if (saved.auth === undefined) delete process.env.PROMPT_AUTH_ENABLED;
    else process.env.PROMPT_AUTH_ENABLED = saved.auth;
    fs.rmSync(tempDir, { recursive: true, force: true });
  });

  it('the value is "cache" only', () => {
    assert.equal(CLEAR_SITE_DATA_ON_ACCOUNT_CHANGE, '"cache"');
    assert.deepEqual(accountChangeHeaders('s=1'), {
      'Set-Cookie': 's=1',
      'Clear-Site-Data': '"cache"',
    });
  });

  it('a sign-in answers Clear-Site-Data: "cache"; a refused one does not', async () => {
    const password = 'a-long-test-password-2';
    upsertUser({ username: 'csd-user', password, role: 'user', groupIds: [], blockedFeatures: [], enabled: true });
    const { POST } = await import('../../app/api/auth/login/route');
    const login = (pw: string) =>
      POST(
        new Request('http://app/api/auth/login', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ username: 'csd-user', password: pw }),
        })
      );
    const ok = await login(password);
    assert.equal(ok.status, 200);
    assert.equal(ok.headers.get('clear-site-data'), '"cache"');
    assert.match(ok.headers.get('set-cookie') ?? '', /=/);
    const refused = await login('wrong-password-here');
    assert.equal(refused.status, 401);
    assert.equal(refused.headers.get('clear-site-data'), null);
  });

  it('a sign-out answers Clear-Site-Data: "cache"', async () => {
    const { POST } = await import('../../app/api/auth/logout/route');
    const response = await POST(new Request('http://app/api/auth/logout', { method: 'POST' }));
    assert.equal(response.status, 200);
    assert.equal(response.headers.get('clear-site-data'), '"cache"');
    assert.match(response.headers.get('set-cookie') ?? '', /Max-Age=0/);
  });
});

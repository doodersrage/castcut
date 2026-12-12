/**
 * Server-wide settings and runs: the scheduled batch's profile and schedule (its own route, and
 * the server-wide storage namespace it is kept in), a batch run and the per-account maintenance
 * run. With sign-in on, a signed-in account that isn't an administrator gets a 403 even with the
 * Settings feature (the proxy lets it through to the route); an administrator and the operator's
 * token (PROMPT_API_TOKEN, sent by the server's own timers) go through. With sign-in off, nothing
 * changes.
 */

import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, afterEach, before, beforeEach, describe, it, mock } from 'node:test';

mock.module('server-only', { defaultExport: {}, namedExports: {} });

type Mods = {
  db: typeof import('../sqlite/studio-db');
  auth: typeof import('./store');
  access: typeof import('./access');
  session: typeof import('./session');
  storage: typeof import('../storage/server-storage');
  runRoute: typeof import('../../app/api/scheduled-batch/run/route');
  profileRoute: typeof import('../../app/api/scheduled-batch/profile/route');
  maintenanceRoute: typeof import('../../app/api/maintenance/run/route');
  storageRoute: typeof import('../../app/api/storage/route');
};
let m: Mods;

before(async () => {
  m = {
    db: await import('../sqlite/studio-db'),
    auth: await import('./store'),
    access: await import('./access'),
    session: await import('./session'),
    storage: await import('../storage/server-storage'),
    runRoute: await import('../../app/api/scheduled-batch/run/route'),
    profileRoute: await import('../../app/api/scheduled-batch/profile/route'),
    maintenanceRoute: await import('../../app/api/maintenance/run/route'),
    storageRoute: await import('../../app/api/storage/route'),
  };
});

const ENV_KEYS = [
  'PROMPT_DATA_DIR',
  'PROMPT_AUTH_ENABLED',
  'PROMPT_SESSION_SECRET',
  'PROMPT_API_TOKEN',
  'PROMPT_ADMIN_PASSWORD',
  'PROMPT_API_URL',
  'SERVER_SCHEDULED_BATCH',
  'SERVER_USER_MAINTENANCE',
] as const;
const savedEnv: Partial<Record<(typeof ENV_KEYS)[number], string | undefined>> = {};
let tempDir = '';
const TOKEN = 'operator-token-for-this-test-0123456789';

beforeEach(() => {
  for (const key of ENV_KEYS) savedEnv[key] = process.env[key];
  tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'castcut-server-admin-'));
  process.env.PROMPT_DATA_DIR = tempDir;
  delete process.env.PROMPT_AUTH_ENABLED;
  delete process.env.PROMPT_API_TOKEN;
  delete process.env.PROMPT_ADMIN_PASSWORD;
  delete process.env.SERVER_SCHEDULED_BATCH;
  // Nothing here may reach a real server: a batch that did run would call this dead address.
  process.env.PROMPT_API_URL = 'http://127.0.0.1:1';
  process.env.SERVER_USER_MAINTENANCE = 'true';
  process.env.PROMPT_SESSION_SECRET = 'a-test-secret-that-is-long-enough-0123456789';
  m.db.closeStudioDb();
  m.auth.invalidateAuthStoreCache();
});

afterEach(() => {
  m.db.closeStudioDb();
  m.auth.invalidateAuthStoreCache();
  for (const key of ENV_KEYS) {
    if (savedEnv[key] === undefined) delete process.env[key];
    else process.env[key] = savedEnv[key];
  }
  fs.rmSync(tempDir, { recursive: true, force: true });
});

after(() => m.db.closeStudioDb());

/** Sign-in on with an admin and a user who has every feature (Settings too); their cookies. */
function signIn(): { admin: string; user: string } {
  process.env.PROMPT_AUTH_ENABLED = 'true';
  m.auth.invalidateAuthStoreCache();
  const cookie = (id: string, role: 'admin' | 'user') => {
    const user = m.auth.upsertUser({
      id,
      username: id,
      password: `${id}-password-long-enough`,
      role,
      groupIds: [],
      blockedFeatures: [],
      enabled: true,
    });
    const token = m.session.createSessionToken({
      userId: user.id,
      username: user.username,
      role: user.role,
    });
    return `prompt-studio-session=${token}`;
  };
  return { admin: cookie('boss', 'admin'), user: cookie('alice', 'user') };
}

const at = (route: string, body: unknown, headers: Record<string, string> = {}) =>
  new Request(`http://castcut.test${route}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...headers },
    body: JSON.stringify(body),
  });

const stored = () => m.storage.readServerStorage<Record<string, unknown>>('scheduled-batch');

/** A schedule and target another account might try to set. */
const CHANGE = { enabled: true, intervalMinutes: 5, target: 'topics', count: 9 };

type Call = { route: string; body: unknown; send: (request: Request) => Promise<Response> };
const CALLS: Call[] = [
  {
    route: '/api/scheduled-batch/profile',
    body: CHANGE,
    send: request => m.profileRoute.POST(request),
  },
  {
    route: '/api/scheduled-batch/run',
    // The timer's call: with the schedule off it is skipped, and nothing is sent anywhere.
    body: { gated: true },
    send: request => m.runRoute.POST(request),
  },
  { route: '/api/maintenance/run', body: {}, send: request => m.maintenanceRoute.POST(request) },
  {
    route: '/api/storage',
    body: { namespace: 'scheduled-batch', data: { schedulerEnabled: true, intervalMinutes: 5 } },
    send: request => m.storageRoute.POST(request),
  },
];

describe('server-wide batch and maintenance, with sign-in on', () => {
  for (const call of CALLS) {
    it(`${call.route}: a non-admin with the Settings feature gets 403, nothing written`, async () => {
      const { user } = signIn();
      const request = at(call.route, call.body, { cookie: user });
      // The proxy lets this account through to the route: it has the Settings feature.
      const proxied = m.access.authorizeAppRequest(at(call.route, call.body, { cookie: user }));
      assert.equal(proxied.ok, true);
      const response = await call.send(request);
      assert.equal(response.status, 403);
      assert.equal(stored(), null);
    });

    it(`${call.route}: no account gets 401`, async () => {
      signIn();
      const response = await call.send(at(call.route, call.body));
      assert.equal(response.status, 401);
      assert.equal(stored(), null);
    });

    it(`${call.route}: the admin goes through`, async () => {
      const { admin } = signIn();
      const response = await call.send(at(call.route, call.body, { cookie: admin }));
      assert.equal(response.status, 200, await response.clone().text());
    });

    it(`${call.route}: the operator's token goes through`, async () => {
      signIn();
      process.env.PROMPT_API_TOKEN = TOKEN;
      const response = await call.send(
        at(call.route, call.body, { authorization: `Bearer ${TOKEN}` })
      );
      assert.equal(response.status, 200, await response.clone().text());
      const wrong = await call.send(
        at(call.route, call.body, { authorization: `Bearer ${TOKEN}-not` })
      );
      assert.equal(wrong.status, 401);
    });
  }

  it('the admin saves the schedule and target', async () => {
    const { admin } = signIn();
    const response = await m.profileRoute.POST(
      at('/api/scheduled-batch/profile', CHANGE, { cookie: admin })
    );
    assert.equal(response.status, 200);
    const saved = stored();
    assert.equal(saved?.schedulerEnabled, true);
    assert.equal(saved?.intervalMinutes, 5);
    assert.equal((saved?.profile as { target?: string })?.target, 'topics');
  });

  it('a per-account namespace still syncs for a non-admin', async () => {
    const { user } = signIn();
    const response = await m.storageRoute.POST(
      at('/api/storage', { namespace: 'prompt-history', data: [] }, { cookie: user })
    );
    assert.equal(response.status, 200);
  });

  it('reading the profile is unchanged (any account past the proxy)', async () => {
    signIn();
    const response = await m.profileRoute.GET();
    assert.equal(response.status, 200);
  });
});

describe('server-wide batch and maintenance, with sign-in off', () => {
  for (const call of CALLS) {
    it(`${call.route}: unchanged, goes through with no account`, async () => {
      const response = await call.send(at(call.route, call.body));
      assert.equal(response.status, 200, await response.clone().text());
    });
  }
});

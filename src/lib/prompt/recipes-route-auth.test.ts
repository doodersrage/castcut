/**
 * /api/recipes/run checks sign-in itself (#134), as well as the proxy: with sign-in on, a session,
 * the user's own pt_ key or the operator token, and the user must be allowed llm-api.
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, afterEach, before, beforeEach, describe, it } from 'node:test';

let m: {
  db: typeof import('../sqlite/studio-db');
  auth: typeof import('../auth/store');
  session: typeof import('../auth/session');
  keys: typeof import('../auth/api-keys');
  route: typeof import('../../app/api/recipes/run/route');
};

before(async () => {
  m = {
    db: await import('../sqlite/studio-db'),
    auth: await import('../auth/store'),
    session: await import('../auth/session'),
    keys: await import('../auth/api-keys'),
    route: await import('../../app/api/recipes/run/route'),
  };
});

const ENV_KEYS = [
  'PROMPT_DATA_DIR',
  'PROMPT_AUTH_ENABLED',
  'PROMPT_SESSION_SECRET',
  'PROMPT_API_TOKEN',
  'PROMPT_ADMIN_PASSWORD',
] as const;
const savedEnv: Partial<Record<(typeof ENV_KEYS)[number], string | undefined>> = {};
let tempDir = '';
const OPERATOR_TOKEN = 'operator-token-for-the-recipes-test-0123456789';

beforeEach(() => {
  for (const key of ENV_KEYS) savedEnv[key] = process.env[key];
  tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'castcut-recipes-auth-'));
  process.env.PROMPT_DATA_DIR = tempDir;
  delete process.env.PROMPT_AUTH_ENABLED;
  delete process.env.PROMPT_API_TOKEN;
  delete process.env.PROMPT_ADMIN_PASSWORD;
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

after(() => {
  m.db.closeStudioDb();
});

/** Sign-in on, with one user; returns their session cookie. */
function signIn(name: string, blockedFeatures: string[] = []): string {
  process.env.PROMPT_AUTH_ENABLED = 'true';
  process.env.PROMPT_API_TOKEN = OPERATOR_TOKEN;
  m.auth.invalidateAuthStoreCache();
  const user = m.auth.upsertUser({
    id: name,
    username: name,
    password: `${name}-password-long-enough`,
    role: 'user',
    groupIds: [],
    blockedFeatures: blockedFeatures as never,
    enabled: true,
  });
  const token = m.session.createSessionToken({
    userId: user.id,
    username: user.username,
    role: user.role,
  });
  return `prompt-studio-session=${token}`;
}

function run(headers: Record<string, string> = {}): Promise<Response> {
  return m.route.POST(
    new Request('http://castcut.test/api/recipes/run', {
      method: 'POST',
      headers: { 'content-type': 'application/json', ...headers },
      body: JSON.stringify({ prompt: 'a red door', steps: ['lint'] }),
    })
  );
}

describe('POST /api/recipes/run: who may run a recipe', () => {
  it('sign-in off: anyone the proxy lets through', async () => {
    assert.equal((await run()).status, 200);
  });

  it('sign-in on: no session and no token is 401, and no step runs', async () => {
    signIn('casey');
    const response = await run();
    assert.equal(response.status, 401);
    assert.deepEqual(await response.json(), { error: 'Sign in required.' });
  });

  it('sign-in on: a session is accepted', async () => {
    const cookie = signIn('casey');
    assert.equal((await run({ cookie })).status, 200);
  });

  it("sign-in on: the user's own pt_ key is accepted", async () => {
    signIn('casey');
    const { token } = m.keys.createUserApiKey({ userId: 'casey', label: 'cli' });
    assert.equal((await run({ authorization: `Bearer ${token}` })).status, 200);
  });

  it('sign-in on: the operator token is accepted; a wrong one is 401', async () => {
    signIn('casey');
    assert.equal((await run({ authorization: `Bearer ${OPERATOR_TOKEN}` })).status, 200);
    assert.equal((await run({ 'x-prompt-api-token': OPERATOR_TOKEN })).status, 200);
    assert.equal((await run({ authorization: 'Bearer not-the-token' })).status, 401);
  });

  it('sign-in on: a user blocked from llm-api is 403', async () => {
    const cookie = signIn('casey', ['llm-api']);
    const response = await run({ cookie });
    assert.equal(response.status, 403);
    assert.match(((await response.json()) as { error: string }).error, /llm-api is blocked/);
  });

  it('sign-in on: a disabled user is 401', async () => {
    const cookie = signIn('casey');
    m.auth.upsertUser({
      id: 'casey',
      username: 'casey',
      role: 'user',
      groupIds: [],
      blockedFeatures: [],
      enabled: false,
    });
    m.auth.invalidateAuthStoreCache();
    assert.equal((await run({ cookie })).status, 401);
  });
});

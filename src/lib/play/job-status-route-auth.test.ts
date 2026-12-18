/**
 * GET /api/jobs with sign-in on (App-wide item 2): the route decides who is asking from the
 * request, never from anything the page sends — your own jobs; an administrator's view every job
 * with whose it is; a job with no owner, administrators only; nobody signed in, 401. Kept apart
 * from job-status-server.test.ts: the signed-in user and the user list are stand-ins here.
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, afterEach, before, beforeEach, describe, it, mock } from 'node:test';

mock.module('server-only', { defaultExport: {}, namedExports: {} });

type User = { id: string; username: string; role: 'admin' | 'user'; enabled: boolean };
const USERS: Record<string, User> = {
  u1: { id: 'u1', username: 'ada', role: 'user', enabled: true },
  u2: { id: 'u2', username: 'bo', role: 'user', enabled: true },
  boss: { id: 'boss', username: 'root', role: 'admin', enabled: true },
  off: { id: 'off', username: 'gone', role: 'user', enabled: false },
};
let asking: User | null = null;

let GET: typeof import('../../app/api/jobs/route').GET;
let closeStudioDb: typeof import('../sqlite/studio-db').closeStudioDb;
let journalServerJob: typeof import('../sqlite/server-jobs').journalServerJob;
const previousDataDir = process.env.PROMPT_DATA_DIR;
let dataDir = '';

before(async () => {
  // The real modules' other exports stay as they are; only who is asking is a stand-in.
  const access = await import('../auth/access');
  const store = await import('../auth/store');
  mock.module('../auth/access', {
    namedExports: { ...access, resolveRequestUser: () => asking },
  });
  mock.module('../auth/store', {
    namedExports: {
      ...store,
      isAuthEnabled: () => true,
      findUserById: (id: string) => USERS[id] ?? null,
    },
  });
  ({ GET } = await import('../../app/api/jobs/route'));
  ({ closeStudioDb } = await import('../sqlite/studio-db'));
  ({ journalServerJob } = await import('../sqlite/server-jobs'));
});
after(() => mock.reset());

describe('GET /api/jobs, signed in', () => {
  beforeEach(() => {
    closeStudioDb();
    dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'castcut-jobs-auth-'));
    process.env.PROMPT_DATA_DIR = dataDir;
    delete (globalThis as { __castcutCutRenders?: unknown }).__castcutCutRenders;
    const at = Date.now();
    journalServerJob('writer', { id: 'w-u1', status: 'running', owner: 'u1', startedAt: at });
    journalServerJob('lines', { id: 'l-u2', status: 'running', owner: 'u2', startedAt: at, done: 1, total: 2 });
    // A film encode's owner, recorded since #174.
    journalServerJob('film', { id: 'f-u2', status: 'running', owner: 'u2', createdAt: at, ratio: 0.5 });
    journalServerJob('extend', { id: 'x-none', status: 'running', done: 0, total: 3 });
  });
  afterEach(() => {
    closeStudioDb();
    delete (globalThis as { __castcutCutRenders?: unknown }).__castcutCutRenders;
    if (previousDataDir === undefined) delete process.env.PROMPT_DATA_DIR;
    else process.env.PROMPT_DATA_DIR = previousDataDir;
    fs.rmSync(dataDir, { recursive: true, force: true });
  });

  async function jobsAs(user: User | null) {
    asking = user;
    const response = await GET(new Request('http://app/api/jobs'));
    if (response.status !== 200) return response.status;
    const { jobs } = (await response.json()) as { jobs: Array<{ kind: string; user?: string }> };
    return jobs.map(job => `${job.kind}:${job.user ?? '-'}`).sort();
  }

  it('your own jobs only: not another user’s, not one with no owner', async () => {
    assert.deepEqual(await jobsAs(USERS.u1!), ['writer:-']);
    assert.deepEqual(await jobsAs(USERS.u2!), ['film:-', 'lines:-']);
  });

  it('an administrator: every job, with whose it is; the unowned one with no name', async () => {
    assert.deepEqual(await jobsAs(USERS.boss!), ['extend:-', 'film:bo', 'lines:bo', 'writer:ada']);
  });

  it('nobody signed in, or a disabled account: 401', async () => {
    assert.equal(await jobsAs(null), 401);
    assert.equal(await jobsAs(USERS.off!), 401);
  });

  it('a page-sent user id or role changes nothing', async () => {
    asking = USERS.u1!;
    const response = await GET(
      new Request('http://app/api/jobs?userId=u2&role=admin&owner=u2', {
        headers: { 'X-User-Id': 'u2', 'X-Role': 'admin' },
      })
    );
    const { jobs } = (await response.json()) as { jobs: Array<{ kind: string }> };
    assert.deepEqual(
      jobs.map(job => job.kind),
      ['writer']
    );
  });
});

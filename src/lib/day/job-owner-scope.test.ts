/**
 * Server jobs belong to the person who started them (the writer, the autopilot, Cut's line
 * reads, the "ready to cut" marks, the Director's video read): with sign-in on, a user reads and
 * controls only their own; an administrator sees everyone's; a job recorded with no owner (made
 * with sign-in off) is the administrator's alone. With sign-in off, the one local user sees
 * every job, as before.
 */

import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, afterEach, before, beforeEach, describe, it, mock } from 'node:test';

mock.module('server-only', { defaultExport: {}, namedExports: {} });

type Mods = {
  db: typeof import('../sqlite/studio-db');
  jobsLog: typeof import('../sqlite/server-jobs');
  auth: typeof import('../auth/store');
  session: typeof import('../auth/session');
  writer: typeof import('./writer-job-server');
  autopilot: typeof import('./autopilot-job-server');
  lines: typeof import('../film/line-read-job-server');
  pose: typeof import('../director/video-pose-server');
  writerRoute: typeof import('../../app/api/script-episode/writer/route');
  autopilotRoute: typeof import('../../app/api/script-episode/autopilot/route');
  linesRoute: typeof import('../../app/api/film/read-lines/job/route');
  readyRoute: typeof import('../../app/api/film/ready-to-cut/route');
  poseRoute: typeof import('../../app/api/director/video-pose/route');
  notices: typeof import('../sqlite/server-notices');
  noticesRoute: typeof import('../../app/api/notices/route');
};
let m: Mods;

before(async () => {
  m = {
    db: await import('../sqlite/studio-db'),
    jobsLog: await import('../sqlite/server-jobs'),
    auth: await import('../auth/store'),
    session: await import('../auth/session'),
    writer: await import('./writer-job-server'),
    autopilot: await import('./autopilot-job-server'),
    lines: await import('../film/line-read-job-server'),
    pose: await import('../director/video-pose-server'),
    writerRoute: await import('../../app/api/script-episode/writer/route'),
    autopilotRoute: await import('../../app/api/script-episode/autopilot/route'),
    linesRoute: await import('../../app/api/film/read-lines/job/route'),
    readyRoute: await import('../../app/api/film/ready-to-cut/route'),
    poseRoute: await import('../../app/api/director/video-pose/route'),
    notices: await import('../sqlite/server-notices'),
    noticesRoute: await import('../../app/api/notices/route'),
  };
  // The video read never runs here: it waits until the test ends.
  m.pose.setVideoPoseReaderForTest(() => new Promise(() => {}));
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

beforeEach(() => {
  for (const key of ENV_KEYS) savedEnv[key] = process.env[key];
  tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'castcut-job-scope-'));
  process.env.PROMPT_DATA_DIR = tempDir;
  delete process.env.PROMPT_AUTH_ENABLED;
  delete process.env.PROMPT_API_TOKEN;
  delete process.env.PROMPT_ADMIN_PASSWORD;
  process.env.PROMPT_SESSION_SECRET = 'a-test-secret-that-is-long-enough-0123456789';
  m.db.closeStudioDb();
  m.auth.invalidateAuthStoreCache();
});

afterEach(() => {
  m.writer.resetWriterJobsForTest();
  m.autopilot.resetAutopilotJobsForTest();
  m.lines.resetLineReadJobsForTest();
  m.db.closeStudioDb();
  m.auth.invalidateAuthStoreCache();
  for (const key of ENV_KEYS) {
    if (savedEnv[key] === undefined) delete process.env[key];
    else process.env[key] = savedEnv[key];
  }
  fs.rmSync(tempDir, { recursive: true, force: true });
});

after(() => {
  m.pose.setVideoPoseReaderForTest(null);
  m.db.closeStudioDb();
});

/** Sign-in on with these accounts (the first is an admin); their session cookies. */
function signIn(...names: string[]): Record<string, string> {
  process.env.PROMPT_AUTH_ENABLED = 'true';
  m.auth.invalidateAuthStoreCache();
  const cookies: Record<string, string> = {};
  names.forEach((name, index) => {
    const user = m.auth.upsertUser({
      id: name,
      username: name,
      password: `${name}-password-long-enough`,
      role: index === 0 ? 'admin' : 'user',
      groupIds: [],
      blockedFeatures: [],
      enabled: true,
    });
    const token = m.session.createSessionToken({
      userId: user.id,
      username: user.username,
      role: user.role,
    });
    cookies[name] = `prompt-studio-session=${token}`;
  });
  return cookies;
}

const at = (pathAndQuery: string, cookie?: string, method = 'GET', body?: unknown) =>
  new Request(`http://castcut.test${pathAndQuery}`, {
    method,
    headers: {
      ...(cookie ? { cookie } : {}),
      ...(body !== undefined ? { 'content-type': 'application/json' } : {}),
    },
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
  });

const SECRET = 'INT. KITCHEN - NIGHT. The secret scene text.';

/** A finished writer job as recorded, with this owner (none: made with sign-in off). */
function writerRow(id: string, owner?: string) {
  m.jobsLog.journalServerJob('writer', {
    id,
    status: 'completed',
    stage: 'Written',
    outline: { title: 'The Letter', logline: '', scenes: [] },
    castId: 'mara',
    sheet: {},
    written: [SECRET],
    notes: [],
    bible: { people: '', happened: [], open: '' },
    startedAt: 1,
    updatedAt: 1,
    input: { base: {}, outline: { title: 'The Letter', scenes: [] }, written: [], notes: [] },
    ...(owner ? { owner } : {}),
  });
}

/** An autopilot job that stopped with an error, as recorded. */
function autopilotRow(id: string, owner?: string) {
  m.jobsLog.journalServerJob('autopilot', {
    id,
    status: 'error',
    stage: 'Stopped',
    castId: 'mara',
    title: 'The Letter',
    scenes: 1,
    drafted: 1,
    draftedText: { s1: SECRET },
    shots: 0,
    toCast: [],
    startedAt: 1,
    updatedAt: 1,
    input: { castId: 'mara', source: SECRET, owner: owner ?? null, scope: 'global', llm: {} },
  });
}

function linesRow(id: string, owner?: string) {
  m.jobsLog.journalServerJob('lines', {
    id,
    status: 'completed',
    label: 'The Letter',
    total: 1,
    done: 1,
    failed: 0,
    read: { k1: '/api/film/narration/file?id=secret-read' },
    startedAt: 1,
    updatedAt: 1,
    lines: [],
    ...(owner ? { owner } : {}),
  });
}

function readyRow(id: string, owner?: string) {
  m.jobsLog.journalServerJob('cut-ready', {
    id,
    status: 'ready',
    castId: 'mara',
    scriptId: 'ep',
    label: `Script of ${owner ?? 'nobody'}`,
    startedAt: 1,
    updatedAt: 1,
    scope: owner ? `user:${owner}` : 'global',
    owner: owner ?? null,
  });
}

const status = async (response: Response | Promise<Response>) => (await response).status;

describe('writer jobs: each person reads and stops their own', () => {
  it('another user gets 404 for a job with no owner; the admin reads it', async () => {
    const cookie = signIn('admin', 'alice', 'bob');
    writerRow('old-writer');
    const byId = '/api/script-episode/writer?id=old-writer';
    assert.equal(await status(m.writerRoute.GET(at(byId, cookie.bob))), 404);
    for (const action of ['stop', 'keep']) {
      const post = at('/api/script-episode/writer', cookie.bob, 'POST', {
        action,
        id: 'old-writer',
      });
      assert.equal(await status(m.writerRoute.POST(post)), 404, action);
    }
    assert.equal(m.writer.getWriterJob('old-writer')?.kept, undefined, 'not marked kept');
    const shown = await m.writerRoute.GET(at(byId, cookie.admin));
    assert.equal(shown.status, 200);
    const body = (await shown.json()) as { job: Record<string, unknown> };
    assert.equal('owner' in body.job, false);
  });

  it('another user gets 404 for alice’s job; alice and the admin read it', async () => {
    const cookie = signIn('admin', 'alice', 'bob');
    writerRow('w-alice', 'alice');
    const byId = '/api/script-episode/writer?id=w-alice';
    assert.equal(await status(m.writerRoute.GET(at(byId, cookie.bob))), 404);
    assert.equal(await status(m.writerRoute.GET(at(byId, cookie.alice))), 200);
    assert.equal(await status(m.writerRoute.GET(at(byId, cookie.admin))), 200);
  });

  it('with sign-in off, every job is read as before', async () => {
    writerRow('old-writer');
    writerRow('w-alice', 'alice');
    for (const id of ['old-writer', 'w-alice']) {
      assert.equal(await status(m.writerRoute.GET(at(`/api/script-episode/writer?id=${id}`))), 200);
    }
  });
});

describe('autopilot jobs: each person reads and controls their own', () => {
  it('another user cannot read, stop, give voices to or carry on a job with no owner', async () => {
    const cookie = signIn('admin', 'alice', 'bob');
    autopilotRow('old-pilot');
    const byId = '/api/script-episode/autopilot?id=old-pilot';
    assert.equal(await status(m.autopilotRoute.GET(at(byId, cookie.bob))), 404);
    for (const action of ['stop', 'voices', 'started', 'carry-on']) {
      const post = at('/api/script-episode/autopilot', cookie.bob, 'POST', {
        action,
        id: 'old-pilot',
        llmBaseUrl: 'http://bob.example/v1',
      });
      assert.equal(await status(m.autopilotRoute.POST(post)), 404, action);
    }
    assert.equal(m.autopilot.getAutopilotJob('old-pilot')?.status, 'error', 'left as it was');
    assert.equal(await status(m.autopilotRoute.GET(at(byId, cookie.admin))), 200);
  });

  it('an admin carrying on someone else’s job keeps its own LLM settings; the owner may change them', async () => {
    const cookie = signIn('admin', 'alice');
    // Each carry-on starts the job's steps: a stand-in that never answers keeps it running.
    m.autopilot.setAutopilotStepsForTest(
      new Proxy({}, { get: () => () => new Promise(() => {}) }) as never
    );
    const carryOn = (who: string, id: string) =>
      m.autopilotRoute.POST(
        at('/api/script-episode/autopilot', who, 'POST', {
          action: 'carry-on',
          id,
          llmProvider: 'openrouter',
          llmApiKey: 'sk-caller-key',
          llmModel: 'caller-model',
        })
      );
    const settings = (id: string) => {
      m.autopilot.resetAutopilotJobsForTest(); // read the record, not memory
      const stored = m.jobsLog.readJournaledServerJob<{
        status: string;
        input: { llm: Record<string, unknown> };
      }>(
        'autopilot',
        id
      );
      return stored?.input.llm;
    };
    for (const [id, owner] of [
      ['pilot-alice', 'alice'],
      ['pilot-old', undefined],
    ] as const) {
      autopilotRow(id, owner);
      assert.equal(await status(carryOn(cookie.admin, id)), 200);
      assert.deepEqual(settings(id), {}, `${id}: the admin's settings were not taken`);
    }
    assert.equal(await status(carryOn(cookie.alice, 'pilot-alice')), 200);
    const mine = settings('pilot-alice');
    assert.equal(mine?.llmModel, 'caller-model', 'the owner’s own settings are taken');
    assert.equal('llmApiKey' in (mine ?? {}), false, 'a key is never written');
    m.autopilot.setAutopilotStepsForTest(null);
  });

  it('alice’s job is hers and the admin’s', async () => {
    const cookie = signIn('admin', 'alice', 'bob');
    autopilotRow('p-alice', 'alice');
    const byId = '/api/script-episode/autopilot?id=p-alice';
    assert.equal(await status(m.autopilotRoute.GET(at(byId, cookie.bob))), 404);
    assert.equal(await status(m.autopilotRoute.GET(at(byId, cookie.alice))), 200);
    assert.equal(await status(m.autopilotRoute.GET(at(byId, cookie.admin))), 200);
  });

  it('with sign-in off, a job is read as before', async () => {
    autopilotRow('old-pilot');
    assert.equal(
      await status(m.autopilotRoute.GET(at('/api/script-episode/autopilot?id=old-pilot'))),
      200
    );
  });
});

describe('line-read jobs: each person reads their own', () => {
  it('a job with no owner is the admin’s; alice’s is hers', async () => {
    const cookie = signIn('admin', 'alice', 'bob');
    linesRow('old-lines');
    linesRow('l-alice', 'alice');
    const url = (id: string) => `/api/film/read-lines/job?id=${id}`;
    assert.equal(await status(m.linesRoute.GET(at(url('old-lines'), cookie.bob))), 404);
    assert.equal(await status(m.linesRoute.GET(at(url('old-lines'), cookie.admin))), 200);
    assert.equal(await status(m.linesRoute.GET(at(url('l-alice'), cookie.bob))), 404);
    assert.equal(await status(m.linesRoute.GET(at(url('l-alice'), cookie.alice))), 200);
    assert.equal(await status(m.linesRoute.GET(at(url('l-alice'), cookie.admin))), 200);
  });

  it('with sign-in off, a job is read as before', async () => {
    linesRow('old-lines');
    assert.equal(await status(m.linesRoute.GET(at('/api/film/read-lines/job?id=old-lines'))), 200);
  });
});

describe('ready-to-cut marks: each person sees and clears their own', () => {
  const labels = async (cookie?: string) => {
    const response = await m.readyRoute.GET(at('/api/film/ready-to-cut', cookie));
    assert.equal(response.status, 200);
    const body = (await response.json()) as { marks: Array<{ label: string }> };
    return body.marks.map(mark => mark.label).sort();
  };
  const mark = async (runId: string, cookie?: string) => {
    const response = await m.readyRoute.GET(at(`/api/film/ready-to-cut?runId=${runId}`, cookie));
    return ((await response.json()) as { mark: unknown }).mark;
  };

  it('a mark with no owner is listed to the admin only; another user’s is never listed', async () => {
    const cookie = signIn('admin', 'alice', 'bob');
    readyRow('run-old');
    readyRow('run-alice', 'alice');
    assert.deepEqual(await labels(cookie.bob), []);
    assert.deepEqual(await labels(cookie.alice), ['Script of alice']);
    assert.deepEqual(await labels(cookie.admin), ['Script of nobody']);

    assert.equal(await mark('run-old', cookie.bob), null);
    assert.equal(await mark('run-alice', cookie.bob), null);
    assert.notEqual(await mark('run-alice', cookie.alice), null);
    assert.notEqual(await mark('run-alice', cookie.admin), null);
    assert.notEqual(await mark('run-old', cookie.admin), null);
  });

  it('another user clears nothing; the admin clears the one with no owner', async () => {
    const cookie = signIn('admin', 'alice', 'bob');
    readyRow('run-old');
    const clear = (who: string) =>
      m.readyRoute.POST(
        at('/api/film/ready-to-cut', who, 'POST', { castId: 'mara', scriptId: 'ep' })
      );
    const cleared = async (who: string) =>
      ((await (await clear(who)).json()) as { cleared: number }).cleared;
    assert.equal(await cleared(cookie.bob), 0);
    assert.equal(await cleared(cookie.admin), 1);
  });

  it('with sign-in off, marks with no owner are listed and cleared as before', async () => {
    readyRow('run-old');
    assert.deepEqual(await labels(), ['Script of nobody']);
    assert.notEqual(await mark('run-old'), null);
  });
});

describe('the Director’s video read: each person reads their own', () => {
  const start = async (cookie?: string) => {
    const form = new FormData();
    form.set('video', new Blob([new Uint8Array([1, 2, 3])], { type: 'video/mp4' }), 'a.mp4');
    const response = await m.poseRoute.POST(
      new Request('http://castcut.test/api/director/video-pose', {
        method: 'POST',
        headers: cookie ? { cookie } : {},
        body: form,
      })
    );
    assert.equal(response.status, 200);
    return ((await response.json()) as { job: { id: string } }).job.id;
  };
  const read = (id: string, cookie?: string) =>
    status(m.poseRoute.GET(at(`/api/director/video-pose?jobId=${id}`, cookie)));

  it('another user gets 404; the owner and the admin read it', async () => {
    const cookie = signIn('admin', 'alice', 'bob');
    const id = await start(cookie.alice);
    assert.equal(await read(id, cookie.bob), 404);
    assert.equal(await read(id, cookie.alice), 200);
    assert.equal(await read(id, cookie.admin), 200);
  });

  it('with sign-in off, it is read as before', async () => {
    const id = await start();
    assert.equal(await read(id), 200);
  });
});

describe('notices: a job’s with no owner reaches the admin only; a system one, everyone', () => {
  const keys = async (cookie?: string) => {
    const response = await m.noticesRoute.GET(at('/api/notices?since=0', cookie));
    assert.equal(response.status, 200);
    const body = (await response.json()) as { notices: Array<{ key: string }> };
    return body.notices.map(notice => notice.key);
  };
  const seed = () => {
    // A writer that finished while sign-in was off: its title and a link with its id.
    m.notices.addServerNotice({
      key: 'writer:old-writer:3',
      title: '“The Letter” is written',
      href: '/script?character=mara&writer=old-writer',
      tone: 'success',
    });
    m.notices.addServerNotice({
      key: 'adult-register-unreadable:2026-12-10',
      title: 'The adult check record could not be read',
      tone: 'danger',
    });
    m.notices.addServerNotice({ key: 'clip:mine', owner: 'bob', title: 'Mine', tone: 'success' });
  };

  it('with sign-in on', async () => {
    const cookie = signIn('admin', 'bob');
    seed();
    assert.deepEqual(await keys(cookie.bob), ['adult-register-unreadable:2026-12-10', 'clip:mine']);
    assert.deepEqual(await keys(cookie.admin), [
      'writer:old-writer:3',
      'adult-register-unreadable:2026-12-10',
    ]);
  });

  it('with sign-in off, nothing changes', async () => {
    seed();
    assert.deepEqual(await keys(), ['writer:old-writer:3', 'adult-register-unreadable:2026-12-10']);
  });
});

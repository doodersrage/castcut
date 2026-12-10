/**
 * The server's own calls to its own routes with sign-in on and no PROMPT_API_TOKEN (#171): the
 * start-up resume calls go through (proxy and route alike), a resumed job stays its owner's, a
 * call that can't go through is said to the administrator, and the internal key opens nothing
 * else — no other route, no other caller, no other machine.
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, afterEach, before, beforeEach, describe, it, mock } from 'node:test';

mock.module('server-only', { defaultExport: {}, namedExports: {} });

type Mods = {
  proxy: typeof import('../../proxy');
  next: typeof import('next/server');
  calls: typeof import('./internal-call-server');
  startup: typeof import('../server/startup-calls-server');
  db: typeof import('../sqlite/studio-db');
  auth: typeof import('./store');
  session: typeof import('./session');
  jobs: typeof import('../sqlite/server-jobs');
  notices: typeof import('../sqlite/server-notices');
  writer: typeof import('../day/writer-job-server');
};
let m: Mods;

/** The resume routes instrumentation-node.ts calls after a restart, and their route files. */
const RESUME_ROUTES: Record<string, string> = {
  '/api/scene-runs/server/resume': '../../app/api/scene-runs/server/resume/route',
  '/api/cut/renders/resume': '../../app/api/cut/renders/resume/route',
  '/api/script-episode/writer/resume': '../../app/api/script-episode/writer/resume/route',
  '/api/script-episode/autopilot/resume': '../../app/api/script-episode/autopilot/resume/route',
  '/api/film/read-lines/job/resume': '../../app/api/film/read-lines/job/resume/route',
  '/api/film/ready-to-cut/resume': '../../app/api/film/ready-to-cut/resume/route',
};
/** The scheduled batch's prompt steps: run in-process, never opened by the key. */
const BATCH_STEPS = ['/api/topics/batch', '/api/random-scene', '/api/nsfw-generate'];
const ORIGIN = 'http://127.0.0.1:47999';

before(async () => {
  m = {
    proxy: await import('../../proxy'),
    next: await import('next/server'),
    calls: await import('./internal-call-server'),
    startup: await import('../server/startup-calls-server'),
    db: await import('../sqlite/studio-db'),
    auth: await import('./store'),
    session: await import('./session'),
    jobs: await import('../sqlite/server-jobs'),
    notices: await import('../sqlite/server-notices'),
    writer: await import('../day/writer-job-server'),
  };
});

const ENV_KEYS = [
  'PROMPT_DATA_DIR',
  'PROMPT_AUTH_ENABLED',
  'PROMPT_SESSION_SECRET',
  'PROMPT_API_TOKEN',
  'PROMPT_ADMIN_PASSWORD',
  'PROMPT_API_URL',
  'PORT',
  'API_RATE_LIMIT_MAX',
];
const savedEnv: Record<string, string | undefined> = {};
let tempDir = '';

beforeEach(() => {
  for (const key of ENV_KEYS) savedEnv[key] = process.env[key];
  tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'castcut-internal-call-'));
  m.db.closeStudioDb();
  process.env.PROMPT_DATA_DIR = tempDir;
  process.env.PROMPT_SESSION_SECRET = 'a-test-secret-that-is-long-enough-0123456789';
  process.env.PROMPT_API_URL = ORIGIN;
  process.env.API_RATE_LIMIT_MAX = '100000';
  delete process.env.PROMPT_API_TOKEN;
  delete process.env.PROMPT_ADMIN_PASSWORD;
  m.calls.resetInternalCallsForTest();
  signIn();
});

afterEach(() => {
  m.writer.setWriterPostForTest(null);
  m.writer.resetWriterJobsForTest();
  m.calls.resetInternalCallsForTest();
  m.db.closeStudioDb();
  m.auth.invalidateAuthStoreCache();
  for (const key of ENV_KEYS) {
    if (savedEnv[key] === undefined) delete process.env[key];
    else process.env[key] = savedEnv[key];
  }
  fs.rmSync(tempDir, { recursive: true, force: true });
});

after(() => m.db.closeStudioDb());

/** Sign-in on with an administrator and one other user; their session cookies. */
function signIn(): { admin: string; bob: string } {
  process.env.PROMPT_AUTH_ENABLED = 'true';
  m.auth.invalidateAuthStoreCache();
  const cookie = (name: string, role: 'admin' | 'user') => {
    const user = m.auth.upsertUser({
      id: name,
      username: name,
      password: `${name}-password-long-enough`,
      role,
      groupIds: [],
      blockedFeatures: [],
      enabled: true,
    });
    return `prompt-studio-session=${m.session.createSessionToken({
      userId: user.id,
      username: user.username,
      role: user.role,
    })}`;
  };
  return { admin: cookie('admin', 'admin'), bob: cookie('bob', 'user') };
}

/** The proxy's answer to a request: 'next' when it lets it through, else the status. */
function proxyAnswer(
  pathname: string,
  init: { method?: string; headers?: Record<string, string> } = {}
): 'next' | number {
  const request = new m.next.NextRequest(`${ORIGIN}${pathname}`, {
    method: init.method ?? 'POST',
    headers: init.headers,
  });
  const response = m.proxy.proxy(request);
  return response.headers.get('x-middleware-next') === '1' ? 'next' : response.status;
}

/**
 * The server as its own call meets it: Next records the connection's address (x-forwarded-for,
 * here this machine's), the proxy decides, then the route answers.
 */
function serverFetch(address = '127.0.0.1'): typeof fetch {
  return (async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(String(input));
    const headers = { ...(init?.headers as Record<string, string>), 'x-forwarded-for': address };
    const request = new m.next.NextRequest(url, { method: init?.method, headers });
    const decided = m.proxy.proxy(request);
    if (decided.headers.get('x-middleware-next') !== '1') return decided;
    const file = RESUME_ROUTES[url.pathname];
    if (!file) return Response.json({ reached: url.pathname });
    const route = (await import(file)) as { POST: (request: Request) => Promise<Response> };
    return route.POST(new Request(url, { method: 'POST', headers }));
  }) as typeof fetch;
}

const waitFor = async (check: () => boolean) => {
  const deadline = Date.now() + 3000;
  while (!check()) {
    if (Date.now() > deadline) throw new Error('timed out');
    await new Promise(resolve => setTimeout(resolve, 5));
  }
};

describe("the server's own calls with sign-in on and no API token (#171)", () => {
  it('every start-up resume call goes through, and the job it resumes stays its owner’s', async () => {
    // Bob's writer was writing when the server stopped.
    let release = () => {};
    const held = new Promise<void>(resolve => (release = resolve));
    m.writer.setWriterPostForTest(async <T>(body: Record<string, unknown>) => {
      if (body.step === 'scene' && body.index === 1) await held;
      return (body.step === 'scene' ? { text: `INT. ROOM - DAY\n\nLine ${String(body.index)}.` } : {
        text: 'Happened.',
        open: 'Still open.',
      }) as T;
    });
    const started = m.writer.startWriterJob({
      input: {
        base: { lead: 'Mara', cast: [], llmEnabled: true },
        outline: {
          title: 'The Letter',
          logline: 'A letter.',
          scenes: [1, 2].map(n => ({ heading: 'INT. ROOM - DAY', summary: `Beat ${n}`, who: ['Mara'] })),
        },
        written: [],
        notes: [],
        bible: { people: 'Mara: quiet.', happened: [], open: 'The letter.' },
        seriesHappened: 0,
        checkScenes: false,
        editScenes: false,
        bestOfTwo: false,
      },
      castId: 'mara',
      sheet: {},
      owner: 'bob',
    })!;
    await waitFor(() => (m.writer.getWriterJob(started.id)?.written.length ?? 0) === 1);
    // The server stops: this process forgets the job; its record is what's left.
    m.writer.resetWriterJobsForTest();
    m.jobs.restartServerJobsForTest();
    release();

    // The next start: its key made, then each resume call.
    m.calls.beginInternalCalls();
    for (const route of Object.keys(RESUME_ROUTES)) {
      assert.equal(await m.startup.startupCall(route, route, serverFetch()), true, route);
    }
    await waitFor(() => m.writer.getWriterJob(started.id)?.status === 'completed');
    assert.equal(m.writer.writerJobOwner(started.id), 'bob', 'resumed as its owner');
    assert.deepEqual(m.notices.readServerNotices({ owner: 'admin' }).notices, [], 'nothing to say');
  });

  it("says to the administrator, and only to them, what didn't resume and why", async () => {
    // No key this start (as before the fix, or a proxy in another process): sign-in refuses it.
    assert.equal(
      await m.startup.startupCall('/api/scene-runs/server/resume', 'Scene runs', serverFetch()),
      false
    );
    const said = m.notices.readServerNotices({ owner: 'admin' }).notices;
    assert.equal(said.length, 1);
    assert.equal(said[0]!.title, "Scene runs didn't resume after the restart");
    assert.match(said[0]!.body ?? '', /HTTP 401/);
    assert.equal(said[0]!.tone, 'danger');
    assert.deepEqual(m.notices.readServerNotices({ owner: 'bob' }).notices, [], 'not for others');
    // Once per start.
    await m.startup.startupCall('/api/scene-runs/server/resume', 'Scene runs', serverFetch());
    assert.equal(m.notices.readServerNotices({ owner: 'admin' }).notices.length, 1);

    // A public PROMPT_API_URL (emails link to it, through a reverse proxy): the key is sent only
    // to this machine's loopback address, never there.
    process.env.PROMPT_API_URL = 'https://castcut.example';
    process.env.PORT = '47999';
    m.calls.beginInternalCalls();
    const sent: string[] = [];
    const via = (async (input: string | URL | Request, init?: RequestInit) => {
      sent.push(String(input));
      return serverFetch()(input, init);
    }) as typeof fetch;
    assert.equal(await m.startup.startupCall('/api/cut/renders/resume', "Cut's renders", via), true);
    assert.deepEqual(sent, ['http://127.0.0.1:47999/api/cut/renders/resume']);

    // Unreachable: said too.
    process.env.PROMPT_API_URL = ORIGIN;
    const down = (async () => {
      throw new Error('connect ECONNREFUSED');
    }) as typeof fetch;
    assert.equal(await m.startup.startupCall('/api/film/ready-to-cut/resume', 'Ready', down), false);
    assert.match(
      m.notices.readServerNotices({ owner: 'admin' }).notices.at(-1)!.body ?? '',
      /couldn't reach itself/
    );
  });

  it('an outside request without sign-in is still 401 on every resume route', () => {
    m.calls.beginInternalCalls();
    const routes = [
      ...Object.keys(RESUME_ROUTES),
      ...BATCH_STEPS,
      '/api/scheduled-batch/run',
      '/api/maintenance/run',
    ];
    for (const route of routes) {
      for (const headers of [
        {} as Record<string, string>,
        { 'x-forwarded-for': '127.0.0.1' },
        { 'x-forwarded-for': '203.0.113.5' },
        { 'x-forwarded-for': '127.0.0.1', [m.calls.INTERNAL_CALL_HEADER]: 'a-guess' },
        { 'x-forwarded-for': '127.0.0.1', [m.calls.INTERNAL_CALL_HEADER]: '' },
      ]) {
        assert.equal(proxyAnswer(route, { headers }), 401, `${route} ${JSON.stringify(headers)}`);
      }
    }
    // Signed in it is as before: the route is reached.
    const { bob } = signIn();
    assert.equal(proxyAnswer('/api/script-episode/writer/resume', { headers: { cookie: bob } }), 'next');
  });

  it('the key is refused from another machine, on any other route, and by any other method', () => {
    m.calls.beginInternalCalls();
    const key = m.calls.internalCallSecret()!;
    const withKey = (extra: Record<string, string>) => ({
      [m.calls.INTERNAL_CALL_HEADER]: key,
      ...extra,
    });
    const route = '/api/scene-runs/server/resume';
    assert.equal(proxyAnswer(route, { headers: withKey({ 'x-forwarded-for': '127.0.0.1' }) }), 'next');
    assert.equal(proxyAnswer(route, { headers: withKey({ 'x-forwarded-for': '::1' }) }), 'next');
    // Another machine, or relayed by a reverse proxy (which adds the visitor's address).
    for (const extra of [
      { 'x-forwarded-for': '203.0.113.5' } as Record<string, string>,
      { 'x-forwarded-for': '192.168.1.20' },
      { 'x-forwarded-for': '127.0.0.1, 203.0.113.5' },
      { 'x-forwarded-for': '203.0.113.5, 127.0.0.1' },
      { 'x-forwarded-for': '127.0.0.1', 'x-real-ip': '203.0.113.5' },
      { 'x-forwarded-for': '127.0.0.1', forwarded: 'for=203.0.113.5' },
      {},
    ]) {
      assert.equal(proxyAnswer(route, { headers: withKey(extra) }), 401, JSON.stringify(extra));
    }
    // Any other route: as without it.
    for (const other of [
      '/api/scene-runs/server',
      '/api/script-episode/writer',
      '/api/scheduled-batch/run',
      '/api/maintenance/run',
      '/api/auth/users',
      '/api/gallery',
      '/api/comfyui/view',
      `${route}/`,
      '/api/scene-runs/server/resume/x',
    ]) {
      assert.equal(
        proxyAnswer(other, { headers: withKey({ 'x-forwarded-for': '127.0.0.1' }) }),
        401,
        other
      );
    }
    // A page: the sign-in page, as without it.
    assert.equal(
      proxyAnswer('/settings', { method: 'GET', headers: withKey({ 'x-forwarded-for': '127.0.0.1' }) }),
      307
    );
    // Only POST.
    assert.equal(
      proxyAnswer(route, { method: 'GET', headers: withKey({ 'x-forwarded-for': '127.0.0.1' }) }),
      401
    );
    // A key from an earlier start is no key.
    m.calls.resetInternalCallsForTest();
    m.calls.beginInternalCalls();
    assert.notEqual(m.calls.internalCallSecret(), key);
    assert.equal(proxyAnswer(route, { headers: withKey({ 'x-forwarded-for': '127.0.0.1' }) }), 401);
  });

  it("the key opens none of the scheduled batch's prompt steps (they run in-process)", () => {
    m.calls.beginInternalCalls();
    const key = m.calls.internalCallSecret()!;
    for (const step of BATCH_STEPS) {
      assert.equal(
        proxyAnswer(step, {
          headers: { [m.calls.INTERNAL_CALL_HEADER]: key, 'x-forwarded-for': '127.0.0.1' },
        }),
        401,
        step
      );
      assert.deepEqual(m.calls.internalCallHeaders(new URL(step, ORIGIN)), {}, `${step}: not sent`);
    }
  });

  it('never follows a redirect with the key or the token', async () => {
    // A stand-in answering 302 to a second server: the call asks fetch not to follow, and fails.
    m.calls.beginInternalCalls();
    const asked: Array<{ url: string; redirect?: RequestRedirect }> = [];
    const redirecting = (async (input: string | URL | Request, init?: RequestInit) => {
      asked.push({ url: String(input), redirect: init?.redirect });
      return new Response(null, { status: 302, headers: { location: 'http://203.0.113.9/x' } });
    }) as typeof fetch;
    const result = await m.startup.postOwnRoute('/api/cut/renders/resume', undefined, redirecting);
    assert.equal(result.ok, false);
    assert.deepEqual(asked, [
      { url: 'http://127.0.0.1:47999/api/cut/renders/resume', redirect: 'error' },
    ]);

    // Real servers: this one redirects, the other records what reached it. Node's fetch with
    // redirect 'error' never asks the other one.
    const http = await import('node:http');
    const reached: Array<Record<string, unknown>> = [];
    const elsewhere = http.createServer((req, res) => {
      reached.push(req.headers);
      res.end('{}');
    });
    await new Promise<void>(resolve => elsewhere.listen(0, '127.0.0.1', resolve));
    const elsewherePort = (elsewhere.address() as { port: number }).port;
    const redirect = http.createServer((_req, res) => {
      res.writeHead(307, { location: `http://127.0.0.1:${elsewherePort}/api/cut/renders/resume` });
      res.end();
    });
    await new Promise<void>(resolve => redirect.listen(0, '127.0.0.1', resolve));
    try {
      process.env.PROMPT_API_URL = `http://127.0.0.1:${(redirect.address() as { port: number }).port}`;
      for (const token of [undefined, 'operator-token']) {
        if (token) process.env.PROMPT_API_TOKEN = token;
        else delete process.env.PROMPT_API_TOKEN;
        const real = await m.startup.postOwnRoute('/api/cut/renders/resume');
        assert.equal(real.ok, false, `token: ${token ?? 'none'}`);
      }
      assert.deepEqual(reached, [], 'the redirect target was never asked');
    } finally {
      redirect.closeAllConnections();
      elsewhere.closeAllConnections();
      await new Promise<void>(resolve => redirect.close(() => resolve()));
      await new Promise<void>(resolve => elsewhere.close(() => resolve()));
    }
  });

  it('the key is made in memory only and is never sent with a token set, nor to another host', () => {
    m.calls.beginInternalCalls();
    const key = m.calls.internalCallSecret()!;
    assert.ok(key.length >= 40);
    m.calls.beginInternalCalls();
    assert.equal(m.calls.internalCallSecret(), key, 'once per process');
    assert.ok(!Object.values(process.env).includes(key), 'not in the environment');
    const own = (p: string) => ({ headers: m.calls.internalCallHeaders(new URL(p, ORIGIN)) });
    assert.deepEqual(own('/api/cut/renders/resume').headers, {
      [m.calls.INTERNAL_CALL_HEADER]: key,
    });
    assert.deepEqual(own('/api/gallery').headers, {}, 'only for the routes it opens');
    assert.deepEqual(
      m.calls.internalCallHeaders(new URL('http://192.168.1.5:47999/api/cut/renders/resume')),
      {}
    );
    process.env.PROMPT_API_TOKEN = 'operator-token';
    assert.deepEqual(own('/api/cut/renders/resume').headers, {
      Authorization: 'Bearer operator-token',
    });
  });

  it('with PROMPT_API_TOKEN set the resume calls go through with it, as before', async () => {
    process.env.PROMPT_API_TOKEN = 'operator-token';
    for (const route of Object.keys(RESUME_ROUTES)) {
      assert.equal(await m.startup.startupCall(route, route, serverFetch()), true, route);
    }
  });
});

describe('loopback', () => {
  it('knows this machine’s addresses and no others', () => {
    for (const yes of ['127.0.0.1', '127.1.2.3', '::1', '::ffff:127.0.0.1']) {
      assert.equal(m.calls.isLoopbackAddress(yes), true, yes);
    }
    for (const no of ['', '10.0.0.1', '192.168.1.5', '::ffff:10.0.0.1', '1127.0.0.1', 'localhost']) {
      assert.equal(m.calls.isLoopbackAddress(no), false, no);
    }
    assert.equal(m.calls.isLoopbackHost('localhost'), true);
    assert.equal(m.calls.isLoopbackHost('[::1]'), true);
    assert.equal(m.calls.isLoopbackHost('castcut.example'), false);
  });
});

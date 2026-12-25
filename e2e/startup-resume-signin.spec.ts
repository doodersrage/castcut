/**
 * #171: with sign-in on and no PROMPT_API_TOKEN, work the server was doing when it stopped
 * resumes after a restart. Before, the server's start-up calls to its own resume routes were
 * refused (401), only logged, and nothing resumed. Now the work is resumed in the server itself
 * (server/startup-resume-registry.ts), with no call over HTTP, and a resume that fails is said to
 * the administrator in a notice.
 *
 * The spec runs a server of its own (the playwright server can't be restarted mid-test): the
 * build's `next start` on a free port, sign-in on, no token, its own data folder, and the episode
 * writer's steps answered by a stand-in here. It starts a writer as the signed-in user, kills the
 * server while a scene is being written, starts it again, and waits for the writer to finish.
 * Needs a production build (CI, or E2E_PROD=1 locally); under `next dev` it is skipped, as a
 * second server can't share the dev server's .next.
 */
import { spawn, type ChildProcess } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { expect, request as playwrightRequest, test, type APIRequestContext } from '@playwright/test';

test.skip(
  !process.env.CI && !process.env.E2E_PROD,
  'Needs a production build for a second server (CI, or E2E_PROD=1).'
);
test.describe.configure({ mode: 'serial' });

const ROOT = path.resolve(__dirname, '..');

async function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address() as net.AddressInfo;
      server.close(() => resolve(port));
    });
  });
}

/**
 * The writer's steps. Scenes from `holdFrom` on are held, unanswered: `drop` closes them (the
 * server that asked is gone), `release` answers them.
 */
async function writerStandIn() {
  const sceneIndexes: number[] = [];
  let holdFrom = 1;
  const held: Array<{ res: http.ServerResponse; body: Record<string, unknown> }> = [];
  const answer = (res: http.ServerResponse, body: Record<string, unknown>) => {
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(
      JSON.stringify(
        body.step === 'scene'
          ? { text: `INT. KITCHEN - DAY\n\nMara reads line ${Number(body.index) + 1}.` }
          : { text: `Happened ${String(body.index ?? '')}.`, open: 'The letter.' }
      )
    );
  };
  const server = http.createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on('data', chunk => chunks.push(chunk as Buffer));
    req.on('end', () => {
      let body: Record<string, unknown> = {};
      try {
        body = JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}');
      } catch {
        body = {};
      }
      if (body.step === 'scene') sceneIndexes.push(Number(body.index));
      if (body.step === 'scene' && Number(body.index) >= holdFrom) {
        held.push({ res, body });
        return;
      }
      answer(res, body);
    });
  });
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address() as net.AddressInfo;
  return {
    url: `http://127.0.0.1:${port}`,
    sceneIndexes,
    heldCount: () => held.length,
    /** The server that asked is gone: its held requests are closed; hold from `next` on. */
    drop(next: number) {
      holdFrom = next;
      for (const entry of held.splice(0)) entry.res.destroy();
    },
    /** Answer what is held, and everything after. */
    release() {
      holdFrom = Number.POSITIVE_INFINITY;
      for (const entry of held.splice(0)) answer(entry.res, entry.body);
    },
    async close() {
      server.closeAllConnections();
      await new Promise<void>(resolve => server.close(() => resolve()));
    },
  };
}

type Server = { child: ChildProcess; log: () => string };

function startServer(port: number, env: NodeJS.ProcessEnv): Server {
  let log = '';
  const child = spawn('npx', ['next', 'start', '-p', String(port), '-H', '127.0.0.1'], {
    cwd: ROOT,
    env,
    detached: true,
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  child.stdout?.on('data', chunk => (log += String(chunk)));
  child.stderr?.on('data', chunk => (log += String(chunk)));
  return { child, log: () => log };
}

/** The whole process group: npx and the server under it. */
async function killServer(server: Server): Promise<void> {
  if (server.child.exitCode !== null || !server.child.pid) return;
  const exited = new Promise<void>(resolve => server.child.once('exit', () => resolve()));
  try {
    process.kill(-server.child.pid, 'SIGKILL');
  } catch {
    // Already gone.
  }
  await exited;
}

async function waitUp(base: string, server: Server, token: string | undefined): Promise<void> {
  const deadline = Date.now() + 120_000;
  while (Date.now() < deadline) {
    if (server.child.exitCode !== null) {
      throw new Error(`The test server exited (${server.child.exitCode}):\n${server.log()}`);
    }
    // With PROMPT_API_TOKEN set, a client that isn't the page sends it (the proxy's token gate).
    const ok = await fetch(`${base}/api/health`, {
      headers: token ? { Authorization: `Bearer ${token}` } : {},
    })
      .then(response => response.ok)
      .catch(() => false);
    if (ok) return;
    await new Promise(resolve => setTimeout(resolve, 500));
  }
  throw new Error(`The test server didn't start:\n${server.log()}`);
}

async function signedIn(
  base: string,
  password: string,
  token: string | undefined
): Promise<APIRequestContext> {
  const context = await playwrightRequest.newContext({
    baseURL: base,
    extraHTTPHeaders: token ? { Authorization: `Bearer ${token}` } : {},
  });
  const response = await context.post('/api/auth/login', {
    data: { username: 'admin', password },
  });
  expect(response.ok(), await response.text()).toBe(true);
  return context;
}

test('sign-in on: a writer cut short by a restart carries on by itself, and a resume that fails is said to the administrator', async () => {
  test.setTimeout(300_000);
  const port = await freePort();
  const base = `http://127.0.0.1:${port}`;
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'castcut-e2e-resume-'));
  const password = randomBytes(12).toString('hex');
  const standIn = await writerStandIn();
  const env: NodeJS.ProcessEnv = { ...process.env };
  // PROMPT_API_TOKEN as the run has it: unset is the case #171 fixed; the sign-in lane with the
  // token set checks the token's way still works.
  const token = process.env.PROMPT_API_TOKEN?.trim();
  for (const key of ['PROMPT_API_URL', 'PORT', 'PROMPT_E2E_AUTH', 'CASTCUT_E2E_RESUME_FAULT']) {
    delete env[key];
  }
  Object.assign(env, {
    PROMPT_AUTH_ENABLED: 'true',
    PROMPT_ADMIN_USERNAME: 'admin',
    PROMPT_ADMIN_PASSWORD: password,
    PROMPT_SESSION_SECRET: randomBytes(32).toString('hex'),
    PROMPT_DATA_DIR: dataDir,
    CASTCUT_WRITER_STEPS_URL: standIn.url,
    CASTCUT_STARTUP_RESUME_DELAY_MS: '1000',
    // Nothing real is reached: dead ports for the engines.
    COMFYUI_API_URL: 'http://127.0.0.1:27942',
    LLM_API_BASE_URL: 'http://127.0.0.1:1/v1',
    CASTCUT_NARRATION_URL: 'http://127.0.0.1:27944',
    LUMA_API_URL: 'http://127.0.0.1:27941',
    CASTCUT_NUDITY_CLASSIFIER: 'off',
    NEXT_PUBLIC_PLAYWRIGHT: '1',
    API_RATE_LIMIT_MAX: '100000',
  });
  let server = startServer(port, env);
  try {
    await waitUp(base, server, token);
    let api = await signedIn(base, password, token);
    const started = await api.post('/api/script-episode/writer', {
      data: {
        action: 'start',
        castId: 'mara',
        sheet: {},
        base: { lead: 'Mara', cast: [], llmEnabled: true },
        outline: {
          title: 'The Letter',
          logline: 'A letter brings her home.',
          scenes: [1, 2, 3].map(n => ({
            heading: 'INT. KITCHEN - DAY',
            summary: `Beat ${n}`,
            who: ['Mara'],
          })),
        },
        written: [],
        notes: [],
        bible: { people: 'Mara: quiet.', happened: [], open: 'The letter.' },
      },
    });
    expect(started.ok(), await started.text()).toBe(true);
    const { job } = (await started.json()) as { job: { id: string } };

    // The first scene written, the second being written: the server stops.
    await expect.poll(() => standIn.heldCount(), { timeout: 60_000 }).toBe(1);
    const before = await api.get(`/api/script-episode/writer?id=${job.id}`);
    const mid = (await before.json()) as { job: { status: string; written: string[] } };
    expect(mid.job.status).toBe('running');
    expect(mid.job.written).toHaveLength(1);
    await api.dispose();
    await killServer(server);
    // Scene 3 is held this time: the job is read while the resumed writer is on it.
    standIn.drop(2);

    // Started again: nobody opens a page, and nothing asks the server about the writer (reading a
    // writer job resumes it too, writer-job-server.ts getWriterJob): only the start-up resume can
    // pick it up. Watched from the stand-in: the scenes after the first are asked again.
    const askedBefore = standIn.sceneIndexes.length;
    // One resume made to fail on this start (a Playwright build only: startup-resume-registry.ts):
    // the others still resume, and the administrator is told which one didn't.
    server = startServer(port, { ...env, CASTCUT_E2E_RESUME_FAULT: 'cut-renders' });
    await waitUp(base, server, token);
    await expect
      .poll(() => standIn.heldCount(), { timeout: 90_000, message: `server log:\n${server.log()}` })
      .toBe(1);
    expect(standIn.sceneIndexes.slice(askedBefore)).toEqual([1, 2]);

    // Read while it runs: the pages see the job the start-up resume runs (the same jobs in
    // memory), and reading it starts no second writer.
    api = await signedIn(base, password, token);
    const during = (await (
      await api.get(`/api/script-episode/writer?id=${job.id}`)
    ).json()) as { job: { status: string; written: string[] } };
    expect(during.job.status).toBe('running');
    expect(during.job.written).toHaveLength(2);
    await new Promise(resolve => setTimeout(resolve, 1_000));
    expect(standIn.sceneIndexes.slice(askedBefore)).toEqual([1, 2]);

    standIn.release();
    await expect
      .poll(
        async () => {
          const response = await api.get(`/api/script-episode/writer?id=${job.id}`);
          return ((await response.json()) as { job?: { status?: string } }).job?.status;
        },
        { timeout: 30_000 }
      )
      .toBe('completed');
    const done = (await (
      await api.get(`/api/script-episode/writer?id=${job.id}`)
    ).json()) as { job: { written: string[] } };
    expect(done.job.written).toHaveLength(3);
    // Carried on from the scene the restart cut short, not from the start.
    expect(standIn.sceneIndexes.filter(index => index === 0)).toHaveLength(1);
    expect(standIn.sceneIndexes.slice(askedBefore)).toEqual([1, 2]);

    // The one resume made to fail is said to the administrator, once; nothing else is.
    await expect
      .poll(
        async () => {
          const notices = (await (await api.get('/api/notices?since=0')).json()) as {
            notices: Array<{ title: string; tone: string }>;
          };
          return notices.notices
            .filter(notice => notice.title.includes("didn't resume"))
            .map(notice => `${notice.tone}: ${notice.title}`);
        },
        { timeout: 15_000 }
      )
      .toEqual(["danger: Cut's renders didn't resume after the restart"]);
    expect(server.log()).toContain("[startup] Cut's renders didn't resume");
    await api.dispose();

    // From outside, without sign-in or token, nothing opens: not the paths the resume routes had,
    // and not a header the earlier design of #171 used for the server's own calls, sent from this
    // machine. Plain fetch: a Playwright context would carry the run's token.
    const oldHeader = { 'x-castcut-internal-call': randomBytes(16).toString('hex') };
    for (const route of [
      '/api/scene-runs/server/resume',
      '/api/cut/renders/resume',
      '/api/script-episode/writer/resume',
      '/api/script-episode/autopilot/resume',
      '/api/film/read-lines/job/resume',
      '/api/film/ready-to-cut/resume',
    ]) {
      const response = await fetch(`${base}${route}`, { method: 'POST', headers: oldHeader });
      expect(response.status, route).toBe(401);
    }
    const read = await fetch(`${base}/api/script-episode/writer?id=${job.id}`, {
      headers: oldHeader,
    });
    expect(read.status).toBe(401);
  } finally {
    await killServer(server);
    await standIn.close();
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
});

import { createHash, randomBytes } from 'node:crypto';
import { test, expect, type APIRequestContext } from '@playwright/test';
import { ensureAuthenticated, e2eApiHeaders } from './helpers/auth';
import { isolateServerStorage } from './helpers/storage';
import { apiPost } from './helpers/read-retry';

/**
 * GET /api/jobs (App-wide item 2, PR 1: the endpoint): the server's long jobs summed up for the
 * app frame. A job of the lines read aloud (its reads go to the narration stand-in's port, where
 * nothing answers, so it ends quickly) carries a marker in its label and its line; the summary
 * never does. With sign-in on (`npm run test:e2e:signin`, with and without PROMPT_API_TOKEN): a
 * second account sees its own job and not the administrator's; the administrator sees the second
 * account's, with its name.
 */

test.beforeEach(async ({ page }) => {
  await isolateServerStorage(page);
  await ensureAuthenticated(page);
});

const MARK = 'JOBSBARMARKER';
/** The summary's key for a job: its kind and id, hashed (play/job-status-server.ts jobKeyOf). */
const keyOf = (kind: string, id: string) =>
  createHash('sha256').update(`${kind}\u0000${id}`).digest('hex').slice(0, 16);

type Summary = { key: string; kind: string; state: string; label: string; user?: string };

async function startLines(request: APIRequestContext, origin?: string): Promise<string> {
  const response = await apiPost(request, '/api/film/read-lines/job', {
    data: {
      label: `${MARK} episode`,
      lines: [{ key: `e2e-jobs-${Date.now()}`, input: { line: `${MARK} says a line`, speaker: 'woman' } }],
    },
    ...(origin ? { headers: { origin } } : {}),
  });
  expect(response.ok(), await response.text()).toBe(true);
  const { job } = (await response.json()) as { job: { id: string } };
  return job.id;
}

async function jobsOf(request: APIRequestContext, origin?: string) {
  const response = await request.get('/api/jobs', origin ? { headers: { origin } } : {});
  const text = await response.text();
  return { status: response.status(), text, etag: response.headers()['etag'] };
}

test('a job is summed up without its words, and 304 when nothing changed', async ({ page }) => {
  const id = await startLines(page.request);
  const key = keyOf('lines', id);
  let listed: Summary | undefined;
  await expect
    .poll(
      async () => {
        const { status, text } = await jobsOf(page.request);
        if (status !== 200) return `status ${status}`;
        expect(text).not.toContain(MARK);
        listed = (JSON.parse(text) as { jobs: Summary[] }).jobs.find(job => job.key === key);
        // Settled: its one line failed at the stand-in's empty port (or was read).
        return listed && listed.state !== 'running' ? listed.state : 'not yet';
      },
      { timeout: 30_000 }
    )
    .toMatch(/^(failed|done)$/);
  expect(listed?.label).toBe('Reading lines aloud');
  const first = await jobsOf(page.request);
  expect(first.text).not.toContain(MARK);
  expect(first.etag).toBeTruthy();
  const again = await page.request.get('/api/jobs', { headers: { 'If-None-Match': first.etag! } });
  // Another test's job could change the list in between; then it is a 200 with a new ETag.
  if (again.status() === 200) expect(again.headers()['etag']).not.toBe(first.etag);
  else expect(again.status()).toBe(304);
});

test('signed in: your own jobs; an administrator sees everyone’s, with whose', async ({
  page,
  playwright,
}) => {
  test.skip(process.env.PROMPT_AUTH_ENABLED !== 'true', 'whose job matters with sign-in on');
  const baseURL = test.info().project.use.baseURL!;
  const password = randomBytes(16).toString('hex');
  const created = await apiPost(page.request, '/api/auth/users', {
    data: { username: `jobs${Date.now().toString(36)}`, password, role: 'user', enabled: true },
  });
  expect(created.ok(), await created.text()).toBe(true);
  const { user } = (await created.json()) as { user: { username: string } };
  const second = await playwright.request.newContext({
    baseURL,
    storageState: { cookies: [], origins: [] },
    extraHTTPHeaders: {},
  });
  try {
    const login = await apiPost(second, '/api/auth/login', {
      data: { username: user.username, password },
      headers: { origin: baseURL },
    });
    expect(login.ok(), await login.text()).toBe(true);
    // The proxy's account list is re-read every few seconds: wait for the new account.
    await expect.poll(async () => (await jobsOf(second, baseURL)).status, { timeout: 30_000 }).toBe(200);

    const admins = keyOf('lines', await startLines(page.request));
    const theirs = keyOf('lines', await startLines(second, baseURL));

    const asSecond = await jobsOf(second, baseURL);
    expect(asSecond.text).not.toContain(MARK);
    const secondKeys = (JSON.parse(asSecond.text) as { jobs: Summary[] }).jobs.map(job => job.key);
    expect(secondKeys).toContain(theirs);
    expect(secondKeys).not.toContain(admins);
    // Nobody else's name in a user's own view.
    expect(asSecond.text).not.toContain('"user"');

    const asAdmin = await jobsOf(page.request);
    expect(asAdmin.text).not.toContain(MARK);
    const adminJobs = (JSON.parse(asAdmin.text) as { jobs: Summary[] }).jobs;
    expect(adminJobs.find(job => job.key === theirs)?.user).toBe(user.username);
    expect(adminJobs.map(job => job.key)).toContain(admins);

    // The service token alone is nobody's session: refused, never every job.
    if (Object.keys(e2eApiHeaders()).length) {
      const bare = await playwright.request.newContext({
        baseURL,
        storageState: { cookies: [], origins: [] },
        extraHTTPHeaders: e2eApiHeaders(),
      });
      try {
        expect((await bare.get('/api/jobs')).status()).toBe(401);
      } finally {
        await bare.dispose();
      }
    }
  } finally {
    await second.dispose();
  }
});

import { randomBytes } from 'node:crypto';
import { test, expect, type APIRequestContext, type Page, type Route } from '@playwright/test';
import { ensureAuthenticated } from './helpers/auth';
import { gotoStable } from './helpers/navigation';
import { isolateServerStorage } from './helpers/storage';
import { apiPost } from './helpers/read-retry';

/**
 * "On the server" on the Queue page (App-wide item 2, PR 4): the server's live jobs, then what
 * ended in the last day, a restart's stopped jobs in one group the keyboard opens; on a desk
 * (/queue) and a phone (/m/queue); checking, could not check and nothing running each said.
 * The jobs panel's one line for what went wrong leads here. Most answers are a stand-in; the
 * last tests ask the real endpoint with a real job (and, with sign-in on, whose job it is).
 */

test.beforeEach(async ({ page }) => {
  await isolateServerStorage(page);
  await ensureAuthenticated(page);
});

const MARK = 'JOBSBARMARKER';
const now = Date.now();
const job = (key: string, kind: string, state: string, label: string, extra: object = {}) => ({
  key,
  kind,
  state,
  progress: null,
  startedAt: now - 2 * 3_600_000,
  label,
  ...extra,
});
const mixed = {
  jobs: [
    job('00000000000000a1', 'scene-run', 'running', 'Scene run', {
      progress: 0.25,
      prompt: `${MARK} prompt`,
    }),
    job('00000000000000a2', 'film', 'failed', 'Film encode', { error: `${MARK} /data/x.mp4` }),
    job('00000000000000a3', 'cut-render', 'done', 'Film render'),
    ...[4, 5, 6].map(n =>
      job(`00000000000000a${n}`, 'writer', 'stopped', 'Writing the episode', { reason: 'restarted' })
    ),
  ],
};

async function standInJobs(page: Page, answer: () => { status?: number; body: unknown } | 'hold') {
  await page.route(/\/api\/jobs(?:\?.*)?$/, async (route: Route) => {
    const next = answer();
    if (next === 'hold') return;
    return route.fulfill({ status: next.status ?? 200, json: next.body });
  });
}

test('desk: live, then what ended in the last day, a restart’s in one group the keyboard opens', async ({
  page,
}) => {
  await standInJobs(page, () => ({ body: mixed }));
  await gotoStable(page, '/queue');
  const section = page.getByTestId('server-jobs-section');
  await expect(section.getByRole('heading', { name: 'On the server (1)' })).toBeVisible({
    timeout: 20_000,
  });
  const live = section.getByTestId('server-jobs-live').getByTestId('server-job-row');
  await expect(live).toHaveCount(1);
  await expect(live).toContainText('Scene run');
  await expect(live).toContainText('Running · 25%');
  await expect(live).toContainText('started 2 h ago');

  const ended = section.getByTestId('server-jobs-ended');
  await expect(ended.getByRole('heading', { name: 'Ended in the last day (5)' })).toBeVisible();
  await expect(ended.locator('[data-testid="server-job-row"][data-state="failed"]')).toContainText(
    'Film encode'
  );
  await expect(ended.locator('[data-testid="server-job-row"][data-state="done"]')).toContainText(
    'Film render'
  );
  // Three stopped by a restart: one line, closed, not three rows.
  const group = section.getByTestId('server-jobs-restarted');
  await expect(group.locator('summary')).toHaveText('3 stopped when the server restarted');
  await expect(group.getByTestId('server-job-row').first()).toBeHidden();
  await group.locator('summary').focus();
  await page.keyboard.press('Enter');
  await expect(group.getByTestId('server-job-row')).toHaveCount(3);
  await expect(group.getByTestId('server-job-row').first()).toBeVisible();
  await expect(group.getByTestId('server-job-row').first()).toContainText('the server restarted');

  await expect(page.locator('body')).not.toContainText(MARK);
  await expect(section.getByTestId('server-jobs-live-line')).toHaveText(
    '1 job on the server: 1 running.'
  );
});

test('phone: the phone Queue lists the same, inside the screen', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await standInJobs(page, () => ({ body: mixed }));
  await gotoStable(page, '/m/queue');
  const section = page.getByTestId('server-jobs-section');
  await expect(section.getByTestId('server-jobs-live').getByTestId('server-job-row')).toHaveCount(
    1,
    { timeout: 20_000 }
  );
  await expect(section.getByTestId('server-jobs-restarted')).toBeVisible();
  const box = await section.boundingBox();
  expect(box).not.toBeNull();
  expect(box!.x).toBeGreaterThanOrEqual(0);
  expect(box!.x + box!.width).toBeLessThanOrEqual(390);
  const scrollWidth = await page.evaluate(() => document.documentElement.scrollWidth);
  expect(scrollWidth).toBeLessThanOrEqual(390);
});

test('checking, could not check (Try again), nothing running: each said, none a zero', async ({
  page,
}) => {
  let mode: 'hold' | 'fail' | 'empty' = 'hold';
  await standInJobs(page, () =>
    mode === 'hold'
      ? 'hold'
      : mode === 'fail'
        ? { status: 500, body: { error: 'Could not read the jobs.' } }
        : { body: { jobs: [] } }
  );
  await gotoStable(page, '/queue');
  const section = page.getByTestId('server-jobs-section');
  await expect(section.getByTestId('server-jobs-loading')).toBeVisible({ timeout: 20_000 });
  await expect(section.getByRole('heading', { name: 'On the server', exact: true })).toBeVisible();
  await expect(section.getByTestId('server-jobs-empty')).toHaveCount(0);

  mode = 'fail';
  await page.reload();
  await expect(section.getByTestId('server-jobs-error')).toBeVisible({ timeout: 20_000 });
  await expect(section.getByTestId('server-jobs-empty')).toHaveCount(0);
  mode = 'empty';
  await section.getByTestId('server-jobs-retry').click();
  await expect(section.getByTestId('server-jobs-empty')).toHaveText('Nothing running on the server.', {
    timeout: 15_000,
  });
  await expect(section.getByRole('heading', { name: 'On the server (0)' })).toBeVisible();
  await expect(section.getByTestId('server-jobs-ended')).toHaveCount(0);
});

test('the jobs panel’s line for what went wrong leads to the Queue page', async ({ page }) => {
  await standInJobs(page, () => ({ body: mixed }));
  await gotoStable(page, '/gallery');
  const chip = page.locator('[data-testid="active-jobs-chip"]:visible').first();
  await expect(chip).toHaveAttribute('data-server-jobs', '1', { timeout: 20_000 });
  await chip.click();
  const trouble = page.getByTestId('server-jobs-trouble');
  await expect(trouble).toContainText('In the last day: 1 failed · 3 stopped by a restart');
  await trouble.getByRole('link', { name: 'see them in Queue' }).click();
  await expect(page).toHaveURL(/\/queue$/);
  await expect(page.getByTestId('server-jobs-ended')).toBeVisible({ timeout: 20_000 });
});

/** A job of the lines read aloud (its reads go to a port where nothing answers: it ends fast). */
async function startLines(request: APIRequestContext, origin?: string): Promise<void> {
  const response = await apiPost(request, '/api/film/read-lines/job', {
    data: {
      label: `${MARK} episode`,
      lines: [{ key: `e2e-jobsq-${Date.now()}`, input: { line: `${MARK} says`, speaker: 'woman' } }],
    },
    ...(origin ? { headers: { origin } } : {}),
  });
  expect(response.ok(), await response.text()).toBe(true);
}

test('a real job on the real endpoint: listed by its fixed label, never its words', async ({
  page,
}) => {
  await startLines(page.request);
  await gotoStable(page, '/queue');
  const section = page.getByTestId('server-jobs-section');
  await expect(
    section.locator('[data-testid="server-job-row"]', { hasText: 'Reading lines aloud' }).first()
  ).toBeVisible({ timeout: 30_000 });
  await expect(section.getByTestId('server-jobs-error')).toHaveCount(0);
  await expect(page.locator('body')).not.toContainText(MARK);
});

test('signed in: an administrator’s Queue shows whose job; the account’s own shows only its own', async ({
  page,
}) => {
  test.skip(process.env.PROMPT_AUTH_ENABLED !== 'true', 'whose job matters with sign-in on');
  const baseURL = test.info().project.use.baseURL!;
  const password = randomBytes(16).toString('hex');
  const created = await apiPost(page.request, '/api/auth/users', {
    data: { username: `jobsq${Date.now().toString(36)}`, password, role: 'user', enabled: true },
  });
  expect(created.ok(), await created.text()).toBe(true);
  const { user } = (await created.json()) as { user: { username: string } };

  const browser = page.context().browser()!;
  const theirs = await browser.newContext({ baseURL, storageState: { cookies: [], origins: [] } });
  try {
    const login = await apiPost(theirs.request, '/api/auth/login', {
      data: { username: user.username, password },
      headers: { origin: baseURL },
    });
    expect(login.ok(), await login.text()).toBe(true);
    // The proxy's account list is re-read every few seconds: wait for the new account.
    await expect
      .poll(async () => (await theirs.request.get('/api/jobs', { headers: { origin: baseURL } })).status(), {
        timeout: 30_000,
      })
      .toBe(200);
    await startLines(theirs.request, baseURL);

    // Theirs: their one job only (not the administrator's from the test before), nobody's name.
    const theirPage = await theirs.newPage();
    await isolateServerStorage(theirPage);
    await gotoStable(theirPage, '/queue');
    const theirSection = theirPage.getByTestId('server-jobs-section');
    await expect(theirSection.getByTestId('server-job-row')).toHaveCount(1, { timeout: 30_000 });
    await expect(theirSection).not.toContainText(user.username);
    await expect(theirPage.locator('body')).not.toContainText(MARK);

    // The administrator's: that job, with whose it is.
    await gotoStable(page, '/queue');
    await expect(
      page.getByTestId('server-jobs-section').locator('[data-testid="server-job-row"]', {
        hasText: user.username,
      })
    ).toBeVisible({ timeout: 30_000 });
  } finally {
    await theirs.close();
  }
});

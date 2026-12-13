import { test, expect, type Page, type Route } from '@playwright/test';
import { ensureAuthenticated } from './helpers/auth';
import { gotoStable } from './helpers/navigation';
import { isolateServerStorage } from './helpers/storage';

/**
 * "On the server" in the jobs panel (App-wide item 2, PR 3): the server's live jobs, each with
 * its fixed label, where it is, how far and when it started; opened and closed from the keyboard,
 * on a desk and on a phone; checking, could not check (with Try again), nothing running and a
 * stale answer each said, never a made-up zero. The server's answer is a stand-in here (the
 * endpoint itself, and whose jobs each account sees: jobs-status.spec.ts).
 */

test.beforeEach(async ({ page }) => {
  await isolateServerStorage(page);
  await ensureAuthenticated(page);
});

const MARK = 'JOBSBARMARKER';
const now = Date.now();
const job = (key: string, kind: string, state: string, extra: Record<string, unknown> = {}) => ({
  key,
  kind,
  state,
  progress: null,
  startedAt: now - 4 * 60_000,
  label: kind === 'writer' ? 'Writing the episode' : kind === 'autopilot' ? 'Episode autopilot' : 'Film encode',
  ...extra,
});
const twoLive = {
  jobs: [
    // Anything beyond the fixed fields is never read (the server never sends it either).
    job('0000000000000001', 'writer', 'running', { progress: 0.5, prompt: `${MARK} prompt` }),
    job('0000000000000002', 'autopilot', 'waiting'),
    job('0000000000000003', 'film', 'done'),
  ],
};

/** Answer /api/jobs with what `answer` says (a body, or a status and body); counts the asks. */
async function standInJobs(
  page: Page,
  answer: () => { status?: number; body: unknown } | 'hold'
) {
  const asks: number[] = [];
  await page.route(/\/api\/jobs(?:\?.*)?$/, async (route: Route) => {
    asks.push(Date.now());
    const next = answer();
    if (next === 'hold') return; // never answered: still checking
    return route.fulfill({ status: next.status ?? 200, json: next.body });
  });
  return asks;
}

/**
 * A model download going, so the jobs panel opens whatever the server says. The tray polls
 * downloads; the desk's header chip doesn't, so these tests open the panel from the phone's
 * corner badge.
 */
async function openPanelOnPhone(page: Page) {
  const toggle = page.getByTestId('system-tray-toggle');
  await expect(toggle).toBeVisible({ timeout: 20_000 });
  await toggle.click();
  await expect(page.getByTestId('server-jobs-section')).toBeVisible();
}

async function standInDownload(page: Page) {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.route(/\/api\/comfyui\/assets(?:\?.*)?$/, (route: Route) =>
    route.request().method() === 'GET'
      ? route.fulfill({
          json: { jobs: [{ id: 'dl-1', label: 'A model file', status: 'downloading', progress: 0.3 }] },
        })
      : route.fulfill({ json: { ok: true } })
  );
}

test('desk: the open panel lists the server’s live jobs, from the keyboard', async ({ page }) => {
  await standInJobs(page, () => ({ body: twoLive }));
  await gotoStable(page, '/gallery');
  const chip = page.locator('[data-testid="active-jobs-chip"]:visible').first();
  await expect(chip).toHaveAttribute('data-server-jobs', '2', { timeout: 20_000 });
  const section = page.getByTestId('server-jobs-section');
  // From the keyboard (pressed again only if a re-render ate the first press).
  await expect(async () => {
    if (!(await section.isVisible())) await chip.press('Enter');
    await expect(section).toBeVisible({ timeout: 2_000 });
  }).toPass({ timeout: 15_000 });
  await expect(section.getByRole('heading', { name: 'On the server (2)' })).toBeVisible();
  const rows = section.getByTestId('server-job-row');
  await expect(rows).toHaveCount(2);
  await expect(rows.nth(0)).toContainText('Writing the episode');
  await expect(rows.nth(0)).toContainText('Running · 50%');
  await expect(rows.nth(0)).toContainText('started 4 min ago');
  await expect(rows.nth(0).getByRole('progressbar')).toHaveAttribute('aria-valuenow', '50');
  await expect(rows.nth(1)).toContainText('Episode autopilot');
  await expect(rows.nth(1)).toContainText('Waiting for you');
  // The ended one isn't in the panel; the words of a job never are.
  await expect(section).not.toContainText('Film encode');
  await expect(page.locator('body')).not.toContainText(MARK);
  // One line with the counts is read out; the rows themselves don't speak as they move.
  await expect(section.getByTestId('server-jobs-live-line')).toHaveText(
    '2 jobs on the server: 1 running, 1 waiting for you.'
  );
  await expect(section.locator('[aria-live="off"]')).toHaveCount(1);

  await page.keyboard.press('Escape');
  await expect(section).toHaveCount(0);
});

test('phone: the header’s ▾ opens the same list (the corner badge steps aside)', async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await standInJobs(page, () => ({ body: twoLive }));
  await gotoStable(page, '/gallery');
  // The status line's ▾ says it in the header; the corner badge would say it twice (#286).
  const toggle = page.locator('[data-testid="active-jobs-chip"]:visible').first();
  await expect(toggle).toHaveAttribute('data-server-jobs', '2', { timeout: 20_000 });
  await expect(page.getByTestId('system-tray-count')).toBeHidden();
  await toggle.click();
  const section = page.getByTestId('server-jobs-section');
  await expect(section.getByTestId('server-job-row')).toHaveCount(2);
  // Fits the phone: nothing wider than the screen.
  const box = await section.boundingBox();
  expect(box).not.toBeNull();
  expect(box!.x).toBeGreaterThanOrEqual(0);
  expect(box!.x + box!.width).toBeLessThanOrEqual(390);
});

test('checking, could not check (Try again), nothing running, stale: each said, none a zero', async ({
  page,
}) => {
  await standInDownload(page);
  let mode: 'hold' | 'fail' | 'empty' | 'one' | 'busy' = 'hold';
  await standInJobs(page, () => {
    switch (mode) {
      case 'hold':
        return 'hold';
      case 'fail':
        return { status: 500, body: { error: 'Could not read the jobs.' } };
      case 'empty':
        return { body: { jobs: [] } };
      case 'one':
        return { body: { jobs: [twoLive.jobs[0]] } };
      case 'busy':
        return { status: 429, body: { error: 'Too many requests.' } };
    }
  });
  await gotoStable(page, '/gallery');
  await openPanelOnPhone(page);
  const section = page.getByTestId('server-jobs-section');

  // The first ask is never answered: checking, not "nothing running".
  await expect(section.getByTestId('server-jobs-loading')).toBeVisible();
  await expect(section.getByTestId('server-jobs-empty')).toHaveCount(0);
  await expect(section.getByRole('heading', { name: 'On the server' })).toBeVisible();

  // Refused: could not check; Try again asks again.
  mode = 'fail';
  await page.reload();
  await openPanelOnPhone(page);
  await expect(section.getByTestId('server-jobs-error')).toBeVisible({ timeout: 15_000 });
  await expect(section.getByTestId('server-jobs-live-line')).toHaveText(
    'Could not check the server’s jobs.'
  );
  // Nothing listed and no count made up: no rows, no "(0)".
  await expect(section.getByTestId('server-job-row')).toHaveCount(0);
  await expect(section.getByRole('heading', { name: 'On the server', exact: true })).toBeVisible();
  mode = 'empty';
  await section.getByTestId('server-jobs-retry').click();
  await expect(section.getByTestId('server-jobs-empty')).toHaveText('Nothing running on the server.', {
    timeout: 15_000,
  });
  await expect(section.getByRole('heading', { name: 'On the server (0)' })).toBeVisible();

  // A job, then a busy answer: the last list stays, said to be the last answer.
  mode = 'one';
  await expect(section.getByTestId('server-job-row')).toHaveCount(1, { timeout: 15_000 });
  mode = 'busy';
  await expect(section.getByTestId('server-jobs-stale')).toBeVisible({ timeout: 15_000 });
  await expect(section.getByTestId('server-job-row')).toHaveCount(1);
});

test('the real endpoint answers the panel (sign-in off, on, and on with the API token)', async ({
  page,
}) => {
  await standInDownload(page);
  const answers: number[] = [];
  page.on('response', response => {
    if (/\/api\/jobs(?:\?.*)?$/.test(response.url())) answers.push(response.status());
  });
  await gotoStable(page, '/gallery');
  await openPanelOnPhone(page);
  const section = page.getByTestId('server-jobs-section');
  // Whatever this server runs for this account: listed or "nothing running", never "could not check".
  await expect(
    section.getByTestId('server-jobs-empty').or(section.getByTestId('server-jobs-live'))
  ).toBeVisible({ timeout: 20_000 });
  await expect(section.getByTestId('server-jobs-error')).toHaveCount(0);
  expect(answers.length).toBeGreaterThan(0);
  expect(answers.every(status => status === 200 || status === 304)).toBe(true);
});

import { test, expect, type Page, type Route } from '@playwright/test';
import { ensureAuthenticated } from './helpers/auth';
import { gotoStable } from './helpers/navigation';
import { isolateServerStorage } from './helpers/storage';

/**
 * The server's jobs in the app frame (App-wide item 2, PR 2): the shared poller asks GET /api/jobs
 * and the jobs chip counts what it says, and says how many are on the server; opening the jobs
 * panel asks every 4 s; a refused answer is unknown and counts nothing. The server's answer is a
 * stand-in here (the endpoint itself: jobs-status.spec.ts).
 */

test.beforeEach(async ({ page }) => {
  await isolateServerStorage(page);
  await ensureAuthenticated(page);
});

const writerRunning = {
  jobs: [
    {
      key: '0123456789abcdef',
      kind: 'writer',
      state: 'running',
      progress: 0.5,
      startedAt: Date.now() - 60_000,
      label: 'Writing the episode',
    },
  ],
};

/** Answer /api/jobs with `body` (status 200, or `status`); counts the asks. */
async function standInJobs(page: Page, body: unknown, status = 200) {
  const asks: number[] = [];
  await page.route(/\/api\/jobs(?:\?.*)?$/, (route: Route) => {
    asks.push(Date.now());
    return route.fulfill({ status, json: body, headers: { ETag: `W/"${status}"` } });
  });
  return asks;
}

test('a job on the server is counted in the jobs chip, and the open panel asks every 4 s', async ({
  page,
}) => {
  const asks = await standInJobs(page, writerRunning);
  await gotoStable(page, '/gallery');
  const chip = page.locator('[data-testid="active-jobs-chip"]:visible').first();
  await expect(chip).toBeVisible({ timeout: 20_000 });
  await expect(chip).toHaveAttribute('data-server-jobs', '1');
  await expect(chip).toHaveAttribute('title', /1 on the server/);
  await expect(chip).toContainText('1');
  // Idle with one job going: every 10 s, never faster (one poller for the chip and the tray).
  const firstAsks = asks.length;
  await page.waitForTimeout(3_000);
  expect(asks.length - firstAsks).toBeLessThanOrEqual(1);

  await chip.click();
  await expect(page.getByTestId('system-tray-card')).toContainText('1 job on the server');
  const openedAt = asks.length;
  await page.waitForTimeout(9_000);
  // Open: about one ask in 4 s (2 or 3 in 9 s), and nowhere near the 120 a minute limit.
  expect(asks.length - openedAt).toBeGreaterThanOrEqual(2);
  expect(asks.length - openedAt).toBeLessThanOrEqual(4);
});

test('refused (signed out, or no such endpoint): nothing made up', async ({ page }) => {
  const asks = await standInJobs(page, { error: 'Sign in required.' }, 401);
  await gotoStable(page, '/gallery');
  await expect.poll(() => asks.length, { timeout: 20_000 }).toBeGreaterThan(0);
  await expect(page.locator('[data-testid="active-jobs-chip"][data-server-jobs="1"]')).toHaveCount(0);
  await expect(page.getByText(/on the server/)).toHaveCount(0);
});

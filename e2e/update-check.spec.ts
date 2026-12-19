import { test, expect } from '@playwright/test';
import { ensureAuthenticated } from './helpers/auth';
import { gotoStable } from './helpers/navigation';
import { isolateServerStorage } from './helpers/storage';

/**
 * The test server never asks GitHub for the newest release (#438): asked live, every branch still
 * on the previous version showed "update available" after each release, and the tests that
 * measure a page with a notice failed. The notice itself is turned on here, by answering
 * /api/version in the page. The real app's check: src/lib/app/version.test.ts.
 */

test.beforeEach(async ({ page }) => {
  await isolateServerStorage(page);
  await ensureAuthenticated(page);
});

test('the test server’s release check never reaches GitHub (#438)', async ({ request }) => {
  // force=1 skips the cached answer: a server that asked GitHub says enabled, and the newest tag.
  const response = await request.get('/api/version?force=1');
  expect(response.ok()).toBe(true);
  const result = await response.json();
  expect(result).toMatchObject({
    enabled: false,
    updateAvailable: false,
    latestVersion: null,
    releaseUrl: null,
    error: null,
  });
});

test('a newer release, answered by the spec, shows the update notice once', async ({ page }) => {
  let asks = 0;
  await page.route('**/api/version', route => {
    asks += 1;
    return route.fulfill({
      json: {
        enabled: true,
        currentVersion: '1.0.0',
        latestVersion: '99.0.0',
        updateAvailable: true,
        releaseUrl: null,
        releaseName: 'v99.0.0',
        publishedAt: null,
        checkedAt: Date.now(),
        error: null,
      },
    });
  });
  await gotoStable(page, '/');
  await expect(page.getByText('Castcut 99.0.0 is available — you\'re on 1.0.0.')).toBeVisible({
    timeout: 20_000,
  });
  expect(asks).toBeGreaterThan(0);
});

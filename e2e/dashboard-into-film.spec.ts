import { expect, test, type Page } from '@playwright/test';
import { ensureAuthenticated } from './helpers/auth';
import { putAppKv } from './helpers/idb';
import { gotoStable } from './helpers/navigation';
import { dismissBlockingOverlays } from './helpers/overlays';
import { isolateServerStorage } from './helpers/storage';

/** What was only on the Dashboard is on Film and Queue: the setup, the last draft, queue controls. */

test.beforeEach(async ({ page }) => {
  await isolateServerStorage(page);
  await ensureAuthenticated(page);
});

async function openWith(page: Page, path: string, kv: Record<string, unknown>) {
  await page.goto('/manifest.json');
  await putAppKv(page, kv);
  await gotoStable(page, path);
  await dismissBlockingOverlays(page);
}

test('Film: the setup shows while it is not finished, and Dismiss puts it away', async ({ page }) => {
  await openWith(page, '/play', {});
  const setup = page.getByTestId('film-setup');
  await expect(setup).toBeVisible({ timeout: 30_000 });
  await expect(setup.getByTestId('film-setup-heal')).toHaveAttribute('href', /\/settings\?.*heal/);
  await expect(setup.getByTestId('film-setup-models')).toHaveAttribute('href', /\/settings\?/);
  await setup.getByTestId('film-setup-dismiss').click();
  await expect(setup).toHaveCount(0);
  await page.waitForTimeout(1_000);
  await page.reload();
  await expect(page.getByTestId('play-film-numbers')).toBeVisible({ timeout: 30_000 });
  // The checklist waits up to 8 s for the first sync before it shows.
  await page.waitForTimeout(9_000);
  await expect(setup).toHaveCount(0);
});

test('Film: no setup once it is finished', async ({ page }) => {
  await openWith(page, '/play', { 'comfy-onboarding-v2': { 'system-workflows': true } });
  await expect(page.getByTestId('play-film-numbers')).toBeVisible({ timeout: 30_000 });
  await page.waitForTimeout(9_000);
  await expect(page.getByTestId('film-setup')).toHaveCount(0);
});

test('Film: a draft left in another tool can be resumed or dismissed', async ({ page }) => {
  await openWith(page, '/play', {
    'comfy-last-tool-draft-v1': {
      toolKey: 'refine',
      label: 'Refine',
      href: '/refine',
      preview: 'warmer light by the window',
      updatedAt: Date.now(),
    },
  });
  const draft = page.getByTestId('play-film-draft');
  await expect(draft).toContainText('warmer light by the window', { timeout: 30_000 });
  await expect(draft.getByTestId('play-film-draft-resume')).toHaveAttribute('href', '/refine');
  await draft.getByTestId('play-film-draft-dismiss').click();
  await expect(draft).toHaveCount(0);
});

test('Queue: the controls for held Best jobs are there', async ({ page }) => {
  await openWith(page, '/queue', {});
  const controls = page.getByTestId('queue-controls');
  await expect(controls).toBeVisible({ timeout: 30_000 });
  await controls.locator('summary').first().click();
  await expect(controls.getByRole('button', { name: /poll pending/i })).toBeVisible();
});

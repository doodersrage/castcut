import { test, expect, type Page } from '@playwright/test';
import { ensureAuthenticated } from './helpers/auth';
import { ensureStudioWorkspace } from './helpers/gallery';
import { replaceGalleryIdb, seedSettingsCacheOnNextLoad } from './helpers/idb';
import { gotoStable } from './helpers/navigation';
import { dismissBlockingOverlays } from './helpers/overlays';
import { isolateServerStorage } from './helpers/storage';

/**
 * A ComfyUI address saved only in the browser (Settings → ComfyUI, "Use the server's ComfyUI URL"
 * off) that the server isn't configured with: the server refuses it with a 400
 * `address_not_configured` and never contacts it (server/engine-addresses.ts). The page must say
 * so in words that point to Settings → ComfyUI, not only in the network log. Nothing listens on
 * this port, and no spec saves it on the test server.
 */
const UNCONFIGURED = 'http://127.0.0.1:27949';
const REFUSED = 'is not one this server is configured with';
const POINTS_TO_SETTINGS = 'Settings → ComfyUI';
/** The server never contacted it, so nothing may say it "tried". */
const NOT_CONTACTED = 'so the server refused it without contacting it';
const SAVE_STEP = 'click into the ComfyUI API URL field, then out of it';

async function seedUnconfiguredAddress(page: Page) {
  await seedSettingsCacheOnNextLoad(page, {
    comfyUi: { apiUrl: UNCONFIGURED, useServerDefaults: false },
  });
}

test.beforeEach(async ({ page }) => {
  await isolateServerStorage(page);
  await ensureAuthenticated(page);
});

test('an unconfigured ComfyUI address: the offline banner and Settings say why and point to Settings', async ({
  page,
}) => {
  // The banner's real check (an e2e build skips it unless asked), against the server's real
  // /api/health: nothing here is mocked.
  await page.addInitScript(() => {
    (window as unknown as { __castcutRenderOffline: boolean }).__castcutRenderOffline = true;
  });
  await seedUnconfiguredAddress(page);
  await gotoStable(page, '/day');
  await dismissBlockingOverlays(page);
  const detail = page.getByTestId('render-offline-detail').first();
  await expect(detail).toBeVisible({ timeout: 30_000 });
  await expect(detail).toContainText(REFUSED);
  await expect(detail).toContainText(POINTS_TO_SETTINGS);
  await expect(detail).toContainText(NOT_CONTACTED);
  await expect(detail).toContainText(SAVE_STEP);
  await expect(detail).not.toContainText('The server tried');
  // The app's status line (it replaced the sidebar's health dot) says it in words.
  const status = page.locator('[data-testid="app-status-line"]:visible').first();
  await expect(status).toHaveAttribute('data-engine', 'offline');
  await expect(status).toContainText('ComfyUI offline');

  // Settings → ComfyUI's Test connection shows the same words in the page.
  await gotoStable(page, '/settings?tab=comfyui&section=connection');
  await dismissBlockingOverlays(page);
  const health = page.waitForResponse(
    response =>
      response.url().includes('/api/health?comfyUrl=') && response.request().method() === 'GET'
  );
  await page.getByRole('main').getByRole('button', { name: 'Test connection' }).first().click();
  await health;
  const main = page.getByRole('main');
  await expect(main.getByText(REFUSED).first()).toBeVisible({ timeout: 15_000 });
  await expect(main.getByText(POINTS_TO_SETTINGS).first()).toBeVisible();
  await expect(main.getByText(NOT_CONTACTED).first()).toBeVisible();
  await expect(main.getByText(SAVE_STEP).first()).toBeVisible();
});

test('a queue to an unconfigured ComfyUI address: the 400 refusal shows in the page and names Settings', async ({
  page,
}) => {
  const entry = {
    id: 'e2e-address-refused',
    promptId: 'e2e-address-refused-prompt',
    prompt: 'address refused fixture',
    model: 'qwen-image-2512',
    tool: 'generate',
    comfyUrl: UNCONFIGURED,
    status: 'completed',
    queuedAt: Date.now(),
    completedAt: Date.now(),
    hasStoredWorkflow: true,
    workflowJson: JSON.stringify({
      '1': { class_type: 'CheckpointLoaderSimple', inputs: { ckpt_name: 'model.safetensors' } },
    }),
    images: [{ filename: 'e2e-address-refused.png', subfolder: '', type: 'output' }],
  };
  // Only the steps before the queue are answered here; the queue itself (POST /api/comfyui) goes
  // to the server, which refuses the address.
  await page.route(/\/api\/comfyui\/(preview|object-info)/, route =>
    route.request().url().includes('/preview')
      ? route.fulfill({
          json: {
            ok: true,
            workflowSource: 'minimal',
            replacements: { positive: 1, negative: 0, params: {} },
            workflowJson: entry.workflowJson,
          },
        })
      : route.fulfill({ status: 502, json: { error: 'e2e: no ComfyUI' } })
  );
  await seedUnconfiguredAddress(page);
  await ensureStudioWorkspace(page);
  await replaceGalleryIdb(page, [entry]);
  await gotoStable(page, '/gallery');
  await replaceGalleryIdb(page, [entry]);
  await page.reload();
  await dismissBlockingOverlays(page);
  await expect(page.getByText('Exact graph', { exact: true }).first()).toBeVisible({
    timeout: 15_000,
  });

  await page.getByTestId('gallery-card-menu').first().click();
  const menu = page.getByRole('menu');
  await expect(menu).toBeVisible({ timeout: 10_000 });
  await menu.locator('summary', { hasText: 'Queue & graph' }).click();
  const replay = menu.getByTestId('gallery-replay-exact');
  await replay.scrollIntoViewIfNeeded();
  const queued = page.waitForResponse(
    response =>
      new URL(response.url()).pathname === '/api/comfyui' && response.request().method() === 'POST'
  );
  await replay.click();
  const response = await queued;
  expect(response.status()).toBe(400);
  expect(((await response.json()) as { code?: string }).code).toBe('address_not_configured');

  const status = page.getByTestId('gallery-requeue-status');
  await expect(status).toContainText(REFUSED, { timeout: 15_000 });
  await expect(status).toContainText(POINTS_TO_SETTINGS);
  await expect(status).toContainText(NOT_CONTACTED);
  await expect(status).toContainText(SAVE_STEP);
});

import { test, expect, type Page } from '@playwright/test';
import { ensureAuthenticated } from './helpers/auth';
import { gotoStable } from './helpers/navigation';
import { dismissBlockingOverlays } from './helpers/overlays';
import { isolateServerStorage } from './helpers/storage';
import { FAKE_COMFY_URL, startFakeComfyUi } from './helpers/fake-comfyui';

/**
 * "Interrupt queue" on the Queue page asks first (2026-12-15): an untargeted `/interrupt` stops
 * whatever ComfyUI runs, whoever queued it. Against the stand-in ComfyUI holding two jobs Castcut
 * didn't start (one running, one waiting): the question says the running one wasn't started by
 * Castcut, that its progress is lost and what stays; Keep running (and Escape) send ComfyUI
 * nothing; Stop this render, reached by keyboard, sends one `/interrupt`. When the queue can't be
 * read, it still asks, and says it couldn't check.
 */

test.beforeEach(async ({ page }) => {
  await isolateServerStorage(page);
  await ensureAuthenticated(page);
});

async function startHoldingForeignJobs() {
  // Slow enough that both jobs stay on the stand-in's queue for the whole test.
  const fake = await startFakeComfyUi({
    renderMs: 10 * 60_000,
    port: Number(new URL(FAKE_COMFY_URL).port),
  });
  // Put on ComfyUI directly (as another app would): the app never queued them.
  for (const id of ['other-app-running', 'other-app-waiting']) {
    fake.jobs.push({ id, prompt: {}, at: Date.now(), text: '{}' });
  }
  return fake;
}

async function openQueue(page: Page) {
  await gotoStable(page, '/queue');
  await dismissBlockingOverlays(page);
  const button = page.getByRole('button', { name: 'Interrupt queue' });
  await expect(button).toBeVisible({ timeout: 45_000 });
  return button;
}

test('Interrupt queue asks first: Keep running and Escape send nothing, Stop this render sends it', async ({
  page,
}) => {
  const fake = await startHoldingForeignJobs();
  try {
    const button = await openQueue(page);
    const dialog = page.getByTestId('queue-interrupt-confirm');

    await button.click();
    await expect(dialog).toBeVisible({ timeout: 15_000 });
    await expect(dialog).toContainText('Stop the running job?');
    await expect(dialog).toContainText(
      "This job wasn't started by Castcut. Its progress is lost. 1 job Castcut didn't start stays in ComfyUI's queue."
    );
    // Danger tone: Cancel has the focus first, so Enter keeps the job running.
    await expect(page.getByTestId('confirm-dialog-cancel')).toBeFocused();
    await expect(page.getByTestId('confirm-dialog-cancel')).toHaveText('Keep running');
    await page.keyboard.press('Enter');
    await expect(dialog).toBeHidden();

    // Escape answers Cancel too.
    await button.click();
    await expect(dialog).toBeVisible({ timeout: 15_000 });
    await page.keyboard.press('Escape');
    await expect(dialog).toBeHidden();
    // Give a stray request time to land before saying none went out.
    await page.waitForTimeout(1500);
    expect(fake.interrupts).toEqual([]);

    // Stop this render, by keyboard: Tab from Keep running to the red button, then Enter.
    await button.click();
    await expect(dialog).toBeVisible({ timeout: 15_000 });
    await expect(page.getByTestId('confirm-dialog-cancel')).toBeFocused();
    await page.keyboard.press('Tab');
    const confirm = page.getByTestId('confirm-dialog-confirm');
    await expect(confirm).toBeFocused();
    await expect(confirm).toHaveText('Stop this render');
    await page.keyboard.press('Enter');
    await expect(dialog).toBeHidden();
    await expect.poll(() => fake.interrupts.length, { timeout: 15_000 }).toBe(1);
    // To that ComfyUI only, while that job is the one running there (#369); untargeted, as the
    // stand-in doesn't say its version (a targeted interrupt needs v0.3.57+).
    expect(fake.interrupts[0]).toEqual({});
    await expect(page.getByText('ComfyUI interrupt sent.')).toBeVisible();
  } finally {
    await fake.close();
  }
});

test('Interrupt queue when the queue read fails: still asks, says it couldn’t check', async ({
  page,
}) => {
  const fake = await startHoldingForeignJobs();
  try {
    await page.route(/\/api\/comfyui\/interrupt(?:\?.*)?$/, route =>
      route.request().method() === 'GET' ? route.abort() : route.fallback()
    );
    const button = await openQueue(page);
    await button.click();
    const dialog = page.getByTestId('queue-interrupt-confirm');
    await expect(dialog).toBeVisible({ timeout: 15_000 });
    await expect(dialog).toContainText('Stop the running job?');
    await expect(dialog).toContainText("Couldn't check what's running on ComfyUI.");
    await page.getByTestId('confirm-dialog-cancel').click();
    await expect(dialog).toBeHidden();
    await page.waitForTimeout(1500);
    expect(fake.interrupts).toEqual([]);
  } finally {
    await fake.close();
  }
});

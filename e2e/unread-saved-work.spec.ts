import { expect, test } from '@playwright/test';

/**
 * #715, #722: when reading IndexedDB fails twice (initial read + 1 s retry),
 * Castcut shows the unread-work notice with Reload, refuses to overwrite stored work,
 * and after Reload with working storage the original data is still there and the notice clears.
 */
const LOCATIONS_KEY = 'castcut-locations-v1';
const RELOAD_FLAG = '__e2e_733_reloaded';

for (const vp of [
  { name: 'desk', width: 1440, height: 900 },
  { name: 'phone', width: 390, height: 844 },
]) {
  test(`unread saved work notice, write refusal, and reload recovery (${vp.name})`, async ({
    page,
  }) => {
    await page.setViewportSize({ width: vp.width, height: vp.height });

    // Seed original work in localStorage, and throw UnknownError on kv.getAll until Reload succeeds.
    await page.addInitScript(
      ({ locKey, reloadFlag }) => {
        if (!sessionStorage.getItem(reloadFlag)) {
          const origGetAll = IDBObjectStore.prototype.getAll;
          IDBObjectStore.prototype.getAll = function (...args) {
            if (this.name === 'kv') {
              throw new DOMException('Simulated read error', 'UnknownError');
            }
            return origGetAll.apply(this, args);
          };
          localStorage.setItem(
            locKey,
            JSON.stringify([{ id: 'orig-loc', name: 'Harbour cafe', look: 'warm light' }])
          );
        }
      },
      { locKey: LOCATIONS_KEY, reloadFlag: RELOAD_FLAG }
    );

    await page.goto('/queue', { waitUntil: 'domcontentloaded' });

    // Wait past READ_AGAIN_MS (1 s) for the unread-work notice with Reload button.
    const notice = page.getByTestId('tray-notice').filter({ hasText: /couldn’t read/i });
    await expect(notice).toBeVisible({ timeout: 10_000 });
    const reloadBtn = notice.getByRole('button', { name: 'Reload' });
    await expect(reloadBtn).toBeVisible();

    // Original localStorage entry is untouched while unread.
    const beforeReload = await page.evaluate(k => localStorage.getItem(k), LOCATIONS_KEY);
    expect(beforeReload).toContain('orig-loc');

    // Simulate working storage on reload and click Reload.
    await page.evaluate(flag => sessionStorage.setItem(flag, '1'), RELOAD_FLAG);
    await reloadBtn.click();
    await page.waitForLoadState('domcontentloaded');

    await expect(notice).toHaveCount(0, { timeout: 10_000 });
    const afterReload = await page.evaluate(k => localStorage.getItem(k), LOCATIONS_KEY);
    expect(afterReload).toContain('orig-loc');
  });
}

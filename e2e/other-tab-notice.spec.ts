import { expect, test, type Page } from '@playwright/test';
import { ensureAuthenticated } from './helpers/auth';
import { gotoStable } from './helpers/navigation';
import { dismissBlockingOverlays } from './helpers/overlays';
import { isolateServerStorage } from './helpers/storage';

/** #723: every tab says when Castcut is open in another tab of the same browser. */

const notice = (page: Page) => page.getByTestId('other-tab-notice');

/** Film view has its own fixed header; the desk pages have the sidebar. */
async function useFilmView(page: Page): Promise<void> {
  const baseURL = test.info().project.use.baseURL!;
  await page
    .context()
    .addCookies([{ name: 'comfy-workspace-mode-v1', value: 'play', url: new URL(baseURL).origin }]);
  await page.addInitScript(() => {
    localStorage.setItem('comfy-workspace-mode-v1', 'play');
    localStorage.setItem('comfy-workspace-mode-chosen-v1', '1');
  });
}

async function open(page: Page, path: string): Promise<Page> {
  await isolateServerStorage(page);
  await ensureAuthenticated(page);
  await gotoStable(page, path);
  await dismissBlockingOverlays(page);
  return page;
}
const anotherTab = async (page: Page, path: string) => open(await page.context().newPage(), path);

test('two tabs both say so, a phone page too; with one closed, the other says to reload', async ({ page }) => {
  test.setTimeout(120_000);
  await open(page, '/gallery');
  await expect(notice(page)).toHaveCount(0);
  const phone = await anotherTab(page, '/m/film');
  await expect(notice(phone)).toBeVisible({ timeout: 30_000 });
  await expect(notice(page)).toBeVisible();
  await expect(notice(page)).toContainText('another tab or window');
  await phone.close();
  await expect(notice(page)).toContainText('was also open in another tab', { timeout: 30_000 });
  const loaded = page.waitForEvent('load');
  await page.getByTestId('other-tab-notice-reload').click();
  await loaded;
  await dismissBlockingOverlays(page);
  // Nothing to say any more, also after the time a closed tab is given.
  await page.waitForTimeout(6_000);
  await expect(notice(page)).toHaveCount(0);
});

test('put away it stays away, and comes back when another tab opens', async ({ page }) => {
  test.setTimeout(120_000);
  await open(page, '/play');
  const second = await anotherTab(page, '/gallery');
  await expect(notice(page)).toBeVisible({ timeout: 30_000 });
  await page.getByTestId('other-tab-notice-dismiss').press('Enter');
  await expect(notice(page)).toHaveCount(0);
  await expect(notice(second)).toBeVisible();
  // Longer than a tab waits before it asks again.
  await page.waitForTimeout(6_000);
  await expect(notice(page)).toHaveCount(0);
  const third = await anotherTab(page, '/queue');
  await expect(notice(page)).toBeVisible({ timeout: 30_000 });
  // Put away while they are open: the reload line still comes, once.
  await page.getByTestId('other-tab-notice-dismiss').click();
  await second.close();
  await third.close();
  await expect(notice(page)).toContainText('was also open in another tab', { timeout: 30_000 });
  await page.getByTestId('other-tab-notice-dismiss').click();
  await page.waitForTimeout(6_000);
  await expect(notice(page)).toHaveCount(0);
});

test('on a page scrolled down, the tray says it once too', async ({ page }) => {
  test.setTimeout(120_000);
  await page.setViewportSize({ width: 1280, height: 500 });
  await open(page, '/settings');
  await page.evaluate(() => {
    document.body.style.minHeight = '3000px';
    window.scrollTo(0, 1500);
  });
  await anotherTab(page, '/queue');
  const said = page.getByTestId('tray-notice').filter({ hasText: 'another tab or window' });
  await expect(said).toBeVisible({ timeout: 30_000 });
  await said.getByRole('button', { name: 'Dismiss' }).click();
  await page.waitForTimeout(6_000);
  await expect(said).toHaveCount(0);
  await expect(notice(page)).toHaveCount(1);
});

test('a tab that crashed doesn’t leave it standing', async ({ page }) => {
  test.setTimeout(120_000);
  await open(page, '/gallery');
  const second = await anotherTab(page, '/queue');
  await expect(notice(page)).toBeVisible({ timeout: 30_000 });
  const crashed = second.waitForEvent('crash');
  void second.goto('chrome://crash').catch(() => undefined);
  await crashed;
  await expect(notice(page)).toContainText('was also open in another tab', { timeout: 30_000 });
});

for (const { view, film, pages } of [
  {
    view: 'desk pages and phone pages',
    film: false,
    pages: [
      { path: '/gallery', size: { width: 1440, height: 900 } },
      { path: '/scene', size: { width: 390, height: 844 } },
      { path: '/m/scene', size: { width: 390, height: 844 } },
    ],
  },
  {
    view: 'Film view, on a desk and a phone',
    film: true,
    pages: [
      { path: '/day', size: { width: 1440, height: 900 } },
      { path: '/day', size: { width: 390, height: 844 } },
      { path: '/scene', size: { width: 390, height: 844 } },
    ],
  },
]) {
test(`it takes its own room, with nothing under it: ${view}`, async ({ page }) => {
  test.setTimeout(180_000);
  if (film) await useFilmView(page);
  const other = await anotherTab(page, '/gallery');
  for (const { path, size } of pages) {
    await page.setViewportSize(size);
    await open(page, path);
    await expect(notice(page)).toBeVisible({ timeout: 30_000 });
    await expect(notice(page)).toBeInViewport({ ratio: 1 });
    if (film) await expect(page.getByTestId('play-kiosk-dock')).toBeAttached();
    const under = await notice(page).evaluate(el => {
      const box = el.getBoundingClientRect();
      return [...document.querySelectorAll('button, a[href], input, select, textarea, summary')]
        .filter(control => !el.contains(control) && control.checkVisibility())
        .filter(control => {
          const rect = control.getBoundingClientRect();
          return (
            rect.width > 0 &&
            rect.top < box.bottom - 1 &&
            rect.bottom > box.top + 1 &&
            rect.left < box.right - 1 &&
            rect.right > box.left + 1
          );
        })
        .map(control => control.getAttribute('data-testid') ?? control.textContent?.trim());
    });
    expect(under, path).toEqual([]);
  }
  await other.close();
});
}

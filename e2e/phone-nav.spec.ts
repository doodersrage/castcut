import { test, expect, type Locator, type Page } from '@playwright/test';
import { ensureAuthenticated } from './helpers/auth';
import { ensureFilmWorkspace } from './helpers/gallery';
import { gotoStable } from './helpers/navigation';
import { dismissBlockingOverlays } from './helpers/overlays';
import { isolateServerStorage } from './helpers/storage';

/**
 * Phone navigation (owner's choice 2026-12-11): below 640 px both bottom bars are Film, Short,
 * Shot, Cut, Gallery and More, each an icon over its label; from 640 px to lg the Film dock keeps
 * all seven steps with the same icons; from lg the desk's header row is unchanged.
 */

const PHONE_TABS = ['Film', 'Short', 'Shot', 'Cut', 'Gallery'];
const STEPS = ['Film', 'Short', 'Outfit', 'Story', 'Script', 'Shot', 'Cut'];

test.beforeEach(async ({ page }) => {
  await isolateServerStorage(page);
  await ensureAuthenticated(page);
  // Story's tab shows (it waits for the first film).
  await page.addInitScript(() => {
    window.localStorage.setItem(
      'comfy-play-metrics-v1',
      JSON.stringify({ version: 1, firstFilmCutAt: Date.now() })
    );
  });
});

type BarItem = {
  label: string;
  name: string;
  hasIcon: boolean;
  width: number;
  height: number;
  top: number;
  current: string | null;
};

/** The visible tabs of a bar, in order: label, accessible name, icon, size, aria-current. */
async function readBar(items: Locator): Promise<BarItem[]> {
  return items.evaluateAll(list =>
    list
      .filter(el => (el as HTMLElement).offsetParent !== null)
      .map(el => {
        const box = el.getBoundingClientRect();
        const label = el.querySelector('span')?.textContent?.trim() ?? '';
        const svg = el.querySelector('svg');
        return {
          label,
          name: el.getAttribute('aria-label') ?? label,
          hasIcon: Boolean(svg && svg.getAttribute('aria-hidden') === 'true'),
          width: box.width,
          height: box.height,
          top: Math.round(box.top),
          current: el.getAttribute('aria-current'),
        };
      })
  );
}

function expectTapTargets(bar: BarItem[], where: string) {
  for (const item of bar) {
    expect(item.hasIcon, `${where}: ${item.label} icon`).toBe(true);
    expect(item.width, `${where}: ${item.label} width`).toBeGreaterThanOrEqual(44);
    expect(item.height, `${where}: ${item.label} height`).toBeGreaterThanOrEqual(44);
  }
  expect(new Set(bar.map(item => item.top)).size, `${where}: one row`).toBe(1);
}

async function phoneViewBar(page: Page) {
  const dock = page.getByTestId('mobile-studio-dock');
  await expect(dock).toBeVisible({ timeout: 30_000 });
  return readBar(dock.locator('ul > li > a, summary[data-testid="mobile-tab-more"]'));
}

test('phone view bar on a 390 px phone: five tabs + More with icons, aria-current, More names its page', async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await gotoStable(page, '/m/film');
  await dismissBlockingOverlays(page);
  await expect(page.getByTestId('mobile-tab-film')).toHaveAttribute('aria-current', 'page', {
    timeout: 30_000,
  });
  const bar = await phoneViewBar(page);
  console.log('[m 390 /m/film]', JSON.stringify(bar));
  expect(bar.map(item => item.label)).toEqual([...PHONE_TABS, 'More']);
  expectTapTargets(bar, '/m 390');
  expect(bar.filter(item => item.current === 'page').map(item => item.label)).toEqual(['Film']);
  await expect(page.getByTestId('mobile-tab-more')).toHaveAttribute('data-active', 'false');

  // A page under More: More lights up and reads the page's name; its menu item is current.
  await gotoStable(page, '/m/fitting');
  await dismissBlockingOverlays(page);
  const more = page.getByTestId('mobile-tab-more');
  await expect(more).toHaveAttribute('data-active', 'true', { timeout: 30_000 });
  await expect(more).toHaveText('Outfit');
  await expect(more).toHaveAccessibleName('More, Outfit open');
  const onFitting = await phoneViewBar(page);
  expect(onFitting.map(item => item.label)).toEqual([...PHONE_TABS, 'Outfit']);
  expect(onFitting.filter(item => item.current === 'page')).toEqual([]);
  await more.click();
  const menu = page.getByTestId('mobile-more-menu');
  await expect(menu).toBeVisible();
  await expect(menu.getByTestId('mobile-tab-fitting')).toHaveAttribute('aria-current', 'page');
  await expect(menu.getByTestId('mobile-tab-story')).not.toHaveAttribute('aria-current', /.+/);
  await expect(menu.getByTestId('mobile-tab-capture')).toHaveText('Cast');
  await expect(menu.getByTestId('mobile-tab-gallery')).toHaveCount(0);

  // A long name stays short on the bar and whole for screen readers.
  await gotoStable(page, '/m/production');
  await dismissBlockingOverlays(page);
  await expect(more).toHaveText('Director', { timeout: 30_000 });
  await expect(more).toHaveAccessibleName('More, Film Director open');
});

test('Film page dock on a 390 px phone: five tabs + More with icons, aria-current, More names its page', async ({
  page,
}) => {
  await ensureFilmWorkspace(page);
  await page.setViewportSize({ width: 390, height: 844 });
  await gotoStable(page, '/play');
  await dismissBlockingOverlays(page);
  const dock = page.getByRole('navigation', { name: 'Film', exact: true });
  await expect(dock.getByRole('link', { name: 'Gallery', exact: true })).toBeVisible({
    timeout: 30_000,
  });
  const items = dock.locator('ul > li > a, ul > li > button');
  const bar = await readBar(items);
  console.log('[film 390 /play]', JSON.stringify(bar));
  expect(bar.map(item => item.label)).toEqual([...PHONE_TABS, 'More']);
  expectTapTargets(bar, 'Film dock 390');
  expect(bar.filter(item => item.current === 'page').map(item => item.label)).toEqual(['Film']);
  for (const step of ['Outfit', 'Story', 'Script']) {
    await expect(dock.getByRole('link', { name: step, exact: true })).toBeHidden();
  }

  await gotoStable(page, '/fitting');
  await dismissBlockingOverlays(page);
  const more = dock.getByRole('button', { name: 'More, Outfit open' });
  await expect(more).toBeVisible({ timeout: 30_000 });
  await expect(more).toHaveText('Outfit');
  await expect(more).toHaveAttribute('data-active', 'true');
  const onFitting = await readBar(items);
  expect(onFitting.filter(item => item.current === 'page')).toEqual([]);
  await more.click();
  const menu = page.getByTestId('play-kiosk-more-menu');
  await expect(menu).toBeVisible();
  await expect(menu.getByRole('link', { name: 'Outfit', exact: true })).toHaveAttribute(
    'aria-current',
    'page'
  );
  for (const name of ['Story', 'Script', 'Cast', 'Queue']) {
    await expect(menu.getByRole('link', { name, exact: true })).toBeVisible();
  }
  // Gallery is on the bar, so not in the menu on a phone.
  await expect(menu.getByRole('link', { name: 'Gallery', exact: true })).toBeHidden();
});

test('at 820 px the Film dock keeps all seven steps with the phone icons; the phone view its six', async ({
  page,
}) => {
  await ensureFilmWorkspace(page);
  await page.setViewportSize({ width: 820, height: 1180 });
  await gotoStable(page, '/play');
  await dismissBlockingOverlays(page);
  const dock = page.getByRole('navigation', { name: 'Film', exact: true });
  await expect(dock.getByRole('link', { name: 'Story', exact: true })).toBeVisible({
    timeout: 30_000,
  });
  const bar = await readBar(dock.locator('ul > li > a, ul > li > button'));
  console.log('[film 820 /play]', JSON.stringify(bar));
  expect(bar.map(item => item.label)).toEqual(STEPS);
  expectTapTargets(bar, 'Film dock 820');
  expect(bar.filter(item => item.current === 'page').map(item => item.label)).toEqual(['Film']);
  await expect(dock.getByRole('button', { name: /^More/ })).toBeHidden();

  // The phone view from 640 px: its steps (no Script page there) and More.
  await gotoStable(page, '/m/film');
  await dismissBlockingOverlays(page);
  await expect(page.getByTestId('mobile-tab-fitting')).toBeVisible({ timeout: 30_000 });
  const phoneView = await phoneViewBar(page);
  console.log('[m 820 /m/film]', JSON.stringify(phoneView));
  expect(phoneView.map(item => item.label)).toEqual([
    'Film',
    'Short',
    'Outfit',
    'Story',
    'Shot',
    'Cut',
    'More',
  ]);
  expectTapTargets(phoneView, '/m 820');
});

test('at 1440 px the desk header row is unchanged and the dock is hidden', async ({ page }) => {
  await ensureFilmWorkspace(page);
  await page.setViewportSize({ width: 1440, height: 900 });
  await gotoStable(page, '/play');
  await dismissBlockingOverlays(page);
  const header = page.getByRole('navigation', { name: 'Film sections' });
  await expect(header.getByRole('link', { name: 'Story', exact: true })).toBeVisible({
    timeout: 30_000,
  });
  await expect(page.getByRole('navigation', { name: 'Film', exact: true })).toBeHidden();
  const row = await header.evaluate(el =>
    [...el.querySelectorAll('li a')].map(a => ({
      label: a.textContent ?? '',
      icons: a.querySelectorAll('svg').length,
      current: a.getAttribute('aria-current'),
      top: Math.round(a.getBoundingClientRect().top),
    }))
  );
  console.log('[header 1440]', JSON.stringify(row));
  expect(row.map(item => item.label)).toEqual([...STEPS, 'Cast', 'Gallery']);
  // Text tabs, as before: no icons in the header row.
  expect(row.every(item => item.icons === 0)).toBe(true);
  expect(new Set(row.map(item => item.top)).size).toBe(1);
  expect(row.filter(item => item.current === 'page').map(item => item.label)).toEqual(['Film']);
});

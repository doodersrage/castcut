import { expect, test, type Page } from '@playwright/test';
import { openShortSetup } from './helpers/day';
import { NORA, SETTINGS } from './helpers/demo-install';
import { seedSettingsCacheOnNextLoad } from './helpers/idb';
import { dismissBlockingOverlays } from './helpers/overlays';
import { isolateServerStorage } from './helpers/storage';

/**
 * Bars kept at the bottom of the screen (Short's board bar, Shot's action bar, Outfit's try
 * panel, Story's "What happens next?") pass over the page as it scrolls, as pinned bars do. What
 * must hold (owner brief, 2026-12-11):
 * - every control can be scrolled fully clear of them, at phone, tablet and desk widths;
 * - keyboard focus stops above a pinned bar, not under it;
 * - Story's newest scene picture fits whole above its picker on a desk;
 * - a notice floats above a pinned bar, can be scrolled clear of at the page's end, and is
 *   dismissed from the keyboard.
 * On the demo install (e2e/helpers/demo-install.ts, as the README pictures).
 */

const PHONE = { width: 390, height: 844 };
const TABLET = { width: 820, height: 1180 };
const DESK = { width: 1440, height: 900 };

async function openDemo(page: Page, path: string): Promise<void> {
  const baseURL = test.info().project.use.baseURL ?? 'http://127.0.0.1:47832';
  await page
    .context()
    .addCookies([{ name: 'comfy-workspace-mode-v1', value: 'play', url: new URL(baseURL).origin }]);
  await page.addInitScript(characterId => {
    try {
      localStorage.setItem('comfy-workspace-mode-v1', 'play');
      localStorage.setItem('comfy-workspace-mode-chosen-v1', '1');
      localStorage.setItem(
        'comfy-play-metrics-v1',
        JSON.stringify({ version: 1, firstFilmCutAt: Date.now() })
      );
      sessionStorage.setItem(
        'play-campaign-v1',
        JSON.stringify({ version: 1, characterId, stepIndex: 3, updatedAt: Date.now() })
      );
    } catch {
      /* storage unavailable */
    }
  }, NORA);
  await isolateServerStorage(page);
  await page.goto('/manifest.json');
  await seedSettingsCacheOnNextLoad(page, SETTINGS);
  await page.goto(path, { waitUntil: 'domcontentloaded' });
  await dismissBlockingOverlays(page);
}

/**
 * Scrolls the page top to bottom and returns the controls that a bottom bar covered every time
 * they were on screen. Hidden ones (a closed <details>, display: none) and the bars' own are left
 * out, and so are the notices (checked on their own below).
 */
async function controlsNeverClear(page: Page): Promise<string[]> {
  return page.evaluate(async () => {
    const vh = window.innerHeight;
    const shown = (el: Element) => {
      if (el.closest('details:not([open])') && !el.closest('summary')) return false;
      const style = getComputedStyle(el);
      const rect = el.getBoundingClientRect();
      return style.visibility !== 'hidden' && style.display !== 'none' && rect.width > 0 && rect.height > 0;
    };
    const pinned = (el: Element) => {
      const position = getComputedStyle(el).position;
      return position === 'sticky' || position === 'fixed';
    };
    const inPinned = (el: Element) => {
      for (let node: Element | null = el; node && node !== document.body; node = node.parentElement) {
        if (pinned(node)) return true;
      }
      return false;
    };
    const controls = [
      ...document.querySelectorAll('button, a[href], input, select, textarea, [role="button"]'),
    ].filter(el => shown(el) && !inPinned(el) && !el.closest('[data-testid="system-tray"]'));
    const clear = new Set<Element>();
    const covered = new Set<Element>();
    const scroller = document.scrollingElement!;
    const step = Math.max(60, Math.floor(vh / 4));
    for (let y = 0; y <= scroller.scrollHeight + step; y += step) {
      window.scrollTo(0, y);
      await new Promise(resolve => setTimeout(resolve, 50));
      const bars = [...document.querySelectorAll('body *')]
        .filter(el => pinned(el) && shown(el) && !el.closest('[data-testid="system-tray"]'))
        .map(el => el.getBoundingClientRect())
        .filter(rect => rect.width > window.innerWidth * 0.3 && rect.height < vh * 0.8);
      for (const el of controls) {
        const rect = el.getBoundingClientRect();
        if (rect.top < 0 || rect.bottom > vh) continue;
        const under = bars.some(
          bar =>
            rect.top < bar.bottom - 1 &&
            rect.bottom > bar.top + 1 &&
            rect.left < bar.right &&
            rect.right > bar.left
        );
        (under ? covered : clear).add(el);
      }
    }
    return controls
      .filter(el => covered.has(el) && !clear.has(el))
      .map(el =>
        (el.getAttribute('data-testid') || el.getAttribute('aria-label') || (el as HTMLElement).innerText || el.tagName)
          .replace(/\s+/g, ' ')
          .trim()
          .slice(0, 60)
      );
  });
}

const PAGES = [
  { name: 'Short', path: `/day?character=${NORA}`, ready: 'day-reel' },
  { name: 'Shot', path: `/scene?character=${NORA}`, ready: 'scene-takes' },
  { name: 'Story', path: `/story?character=${NORA}`, ready: 'story-reel' },
  { name: 'Outfit', path: `/fitting?character=${NORA}`, ready: 'fitting-try-panel' },
] as const;

test.describe('bottom bars never hide a control for good', () => {
  for (const target of PAGES) {
    for (const size of [PHONE, TABLET, DESK]) {
      test(`${target.name} at ${size.width} px`, async ({ page }) => {
        test.setTimeout(120_000);
        await page.setViewportSize(size);
        await openDemo(page, target.path);
        await page.getByTestId(target.ready).first().waitFor({ state: 'attached', timeout: 60_000 });
        await page.waitForLoadState('networkidle', { timeout: 15_000 }).catch(() => undefined);
        expect(await controlsNeverClear(page)).toEqual([]);
      });
    }
  }
  for (const [name, path, ready] of [
    ['phone Short', `/m/day?character=${NORA}`, 'mobile-day'],
    ['phone Shot', `/m/scene?character=${NORA}`, 'scene-takes'],
  ] as const) {
    test(`${name} (/m)`, async ({ page }) => {
      test.setTimeout(120_000);
      await page.setViewportSize(PHONE);
      await openDemo(page, path);
      await page.getByTestId(ready).first().waitFor({ state: 'attached', timeout: 60_000 });
      await page.waitForLoadState('networkidle', { timeout: 15_000 }).catch(() => undefined);
      expect(await controlsNeverClear(page)).toEqual([]);
    });
  }
});

/**
 * A control in `scope` that the pinned bar is covering, focused (as Tab would): the page scrolls
 * it above the bar. Without the bar's scroll padding the browser counts it as in view, and it
 * stays under the bar.
 */
async function focusLandsAboveBar(page: Page, scope: string, barTestId: string): Promise<void> {
  const bar = page.getByTestId(barTestId);
  await bar.waitFor({ timeout: 60_000 });
  await page.waitForLoadState('networkidle', { timeout: 15_000 }).catch(() => undefined);
  const found = await page.evaluate(
    async ({ scope, barTestId }) => {
      const pinnedBar = document.querySelector(`[data-testid="${barTestId}"]`)!;
      const controls = [
        ...document.querySelectorAll(`${scope} button, ${scope} a[href]`),
      ].filter(el => !pinnedBar.contains(el) && !el.closest('details:not([open])'));
      const scroller = document.scrollingElement!;
      for (let y = 0; y <= scroller.scrollHeight; y += 40) {
        window.scrollTo(0, y);
        await new Promise(resolve => setTimeout(resolve, 30));
        const barRect = pinnedBar.getBoundingClientRect();
        if (barRect.bottom < window.innerHeight - 120) continue; // not pinned at the bottom here
        const under = controls.find(el => {
          const rect = el.getBoundingClientRect();
          return rect.height > 0 && rect.top > barRect.top + 2 && rect.bottom < window.innerHeight;
        });
        if (under) {
          under.setAttribute('data-e2e-under-bar', '');
          return true;
        }
      }
      return false;
    },
    { scope, barTestId }
  );
  expect(found, 'a control under the pinned bar to focus').toBe(true);
  const control = page.locator('[data-e2e-under-bar]');
  await control.focus();
  await expect
    .poll(async () => {
      const [box, pinnedBar] = await Promise.all([control.boundingBox(), bar.boundingBox()]);
      return box && pinnedBar ? box.y + box.height <= pinnedBar.y + 1 : false;
    })
    .toBe(true);
}

test('keyboard focus stops above Short’s pinned bar', async ({ page }) => {
  test.setTimeout(120_000);
  await page.setViewportSize(DESK);
  await openDemo(page, `/day?character=${NORA}`);
  // Folded, the board fits above the bar on a desk and nothing passes under it (2026-12-11):
  // open the setup so the bar pins over the board again.
  await openShortSetup(page);
  await focusLandsAboveBar(page, '[data-testid="day-slot-board"]', 'day-action-bar');
});

test('keyboard focus stops above the phone Shot action bar', async ({ page }) => {
  test.setTimeout(120_000);
  await page.setViewportSize(PHONE);
  await openDemo(page, `/m/scene?character=${NORA}`);
  await page.getByTestId('scene-takes').first().waitFor({ timeout: 60_000 });
  await focusLandsAboveBar(page, '[data-testid="scene-takes"]', 'scene-action-bar');
});

test('Story on a desk: the scene picture fits whole above “What happens next?”', async ({ page }) => {
  test.setTimeout(120_000);
  await page.setViewportSize(DESK);
  await openDemo(page, `/story?character=${NORA}`);
  const frame = page.getByRole('button', { name: /full size$/ }).last();
  await frame.waitFor({ timeout: 60_000 });
  await frame.scrollIntoViewIfNeeded();
  const box = await frame.boundingBox();
  expect(box).not.toBeNull();
  const header = await page.evaluate(() => parseFloat(getComputedStyle(document.documentElement).fontSize) * 4.35);
  const picker = await page.getByTestId('story-beat-picker').boundingBox();
  const floor = picker && picker.y > box!.y ? picker.y : DESK.height;
  expect(box!.height).toBeLessThanOrEqual(floor - header + 1);
  // Its shape is kept (4:5).
  expect(Math.abs(box!.width / box!.height - 0.8)).toBeLessThan(0.02);
});

test.describe('a notice', () => {
  const NOTICE =
    'A long notice for the layout check: it says enough to take three or four lines in the corner of the screen.';

  test.beforeEach(async ({ page }) => {
    await page.route('**/api/notices?**', route =>
      route.fulfill({
        json: { notices: [{ key: `e2e-layout-${Date.now()}`, title: NOTICE, at: Date.now() }], seq: 1 },
      })
    );
  });

  test('floats above Short’s pinned bar, and the page end scrolls clear of it', async ({ page }) => {
    test.setTimeout(120_000);
    await page.setViewportSize(DESK);
    await openDemo(page, `/day?character=${NORA}`);
    // Folded, the board fits above the bar on a desk and the bar sits in the page (2026-12-11):
    // open the setup so the bar pins at the bottom again.
    await openShortSetup(page);
    const notice = page.getByTestId('system-tray').getByText(NOTICE);
    await notice.waitFor({ timeout: 30_000 });
    const bar = page.getByTestId('day-action-bar');
    await bar.scrollIntoViewIfNeeded();
    await expect
      .poll(async () => {
        const [tray, pinnedBar] = await Promise.all([
          page.getByTestId('system-tray').boundingBox(),
          bar.boundingBox(),
        ]);
        return tray && pinnedBar ? tray.y + tray.height <= pinnedBar.y + 1 : false;
      })
      .toBe(true);
    // At the page's end the last control comes clear of the notice.
    await page.evaluate(() => window.scrollTo(0, document.scrollingElement!.scrollHeight));
    const lastControl = page.locator('main button:visible, main a[href]:visible').last();
    const [tray, control] = await Promise.all([
      page.getByTestId('system-tray').boundingBox(),
      lastControl.boundingBox(),
    ]);
    if (tray && control && control.x + control.width > tray.x) {
      expect(control.y + control.height).toBeLessThanOrEqual(tray.y + 1);
    }
  });

  test('is dismissed from the keyboard', async ({ page }) => {
    test.setTimeout(120_000);
    await page.setViewportSize(DESK);
    await openDemo(page, `/day?character=${NORA}`);
    const tray = page.getByTestId('system-tray');
    await tray.getByText(NOTICE).waitFor({ timeout: 30_000 });
    const dismiss = tray.getByRole('button', { name: 'Dismiss' }).first();
    expect(await dismiss.getAttribute('tabindex')).not.toBe('-1');
    await dismiss.focus();
    await page.keyboard.press('Enter');
    await expect(tray.getByText(NOTICE)).toHaveCount(0);
  });
});

/**
 * A phone, several long notices (#751). One with a link beside its text ran to a dozen lines, past
 * the middle of the screen, and the controls there took no tap.
 */
test.describe('long notices on a phone', () => {
  test.use({ viewport: PHONE, isMobile: true, hasTouch: true });

  test('leave the page’s controls free to tap', async ({ page }) => {
    test.setTimeout(120_000);
    // The notices come once the page is ready: they last only a few seconds.
    let ready = false;
    const body =
      'the picture could not be read, so it was left as it was (ids: 0a1b2c3d-0000-4000-8000-000000000001, 0a1b2c3d-0000-4000-8000-000000000002, 0a1b2c3d-0000-4000-8000-000000000003)';
    await page.route('**/api/notices?**', route =>
      route.fulfill({
        json: ready
          ? {
              notices: [1, 2, 3, 4].map(n => ({
                key: `e2e-751-${n}`,
                title: `Layout check ${n}`,
                body,
                href: '/gallery',
                at: Date.now(),
              })),
              seq: 4,
            }
          : { notices: [], seq: 0 },
      })
    );
    await openDemo(page, `/m/day?character=${NORA}`);
    await page.getByTestId('mobile-day').first().waitFor({ timeout: 60_000 });
    await page.waitForLoadState('networkidle', { timeout: 15_000 }).catch(() => undefined);
    ready = true;
    await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
    const tray = page.getByTestId('system-tray');
    const notices = tray.getByTestId('tray-notice');
    await expect(tray.getByRole('button', { name: 'Show 3 more notices' })).toBeVisible({
      timeout: 30_000,
    });
    // Held, as under a pointer: they don't fade while this looks at them.
    await notices.first().dispatchEvent('pointerover');

    // The notice stays in the lower half, and all of its text can be reached.
    await expect
      .poll(async () => (await notices.first().boundingBox())!.y)
      .toBeGreaterThan(PHONE.height / 2);
    const reached = await notices
      .first()
      .locator('p')
      .evaluate(el => {
        el.scrollTop = el.scrollHeight;
        return {
          scrolls: el.scrollHeight > el.clientHeight,
          left: el.scrollHeight - el.clientHeight - el.scrollTop,
        };
      });
    expect(reached.scrolls).toBe(true);
    expect(reached.left).toBeLessThanOrEqual(1);

    // A bar that comes up at the bottom is clear of it at once: no slide over the bar's buttons.
    const above = await page.evaluate(() => {
      const root = document.documentElement;
      const before = root.style.getPropertyValue('--page-action-bar-height');
      root.style.setProperty('--page-action-bar-height', '300px');
      const box = document.querySelector('[data-testid="system-tray"]')!.getBoundingClientRect();
      if (before) root.style.setProperty('--page-action-bar-height', before);
      else root.style.removeProperty('--page-action-bar-height');
      return window.innerHeight - box.bottom;
    });
    expect(above).toBeGreaterThanOrEqual(300);

    // The page's last control scrolls clear of the notice, and a tap lands on it.
    const last = page
      .locator(
        'main button:not([disabled]):not([aria-disabled="true"]):visible, main a[href]:visible'
      )
      .last();
    // On window, not on the control: React may replace that, and the tap would run its real action.
    await page.evaluate(() =>
      window.addEventListener(
        'click',
        event => {
          if (!(event.target as Element | null)?.closest?.('main button, main a')) return;
          event.preventDefault();
          event.stopImmediatePropagation();
          document.documentElement.dataset.e2eTapped = '1';
        },
        { capture: true }
      )
    );
    await page.evaluate(() => window.scrollTo(0, document.scrollingElement!.scrollHeight));
    await last.tap({ timeout: 15_000 });
    await expect(page.locator('html')).toHaveAttribute('data-e2e-tapped', '1');
    await expect(notices.first()).toBeVisible();

    // All of them: the list keeps to its own box, and its first and last can be reached.
    await tray.getByRole('button', { name: 'Show 3 more notices' }).tap();
    await expect(notices).toHaveCount(4);
    expect((await tray.boundingBox())!.height).toBeLessThanOrEqual(PHONE.height * 0.4 + 1);
    for (const notice of [notices.last(), notices.first()]) {
      const dismiss = notice.getByRole('button', { name: 'Dismiss' });
      await dismiss.scrollIntoViewIfNeeded();
      await dismiss.tap({ trial: true, timeout: 15_000 });
    }

    // A finger on a notice's text (at the text's own end) moves the list too.
    const listTop = () => tray.evaluate(el => el.scrollTop);
    await tray.evaluate(el => {
      el.scrollTop = 0;
      for (const text of el.querySelectorAll('p')) text.scrollTop = text.scrollHeight;
    });
    expect(await listTop()).toBe(0);
    const words = (await notices.first().locator('p').boundingBox())!;
    const x = words.x + 20;
    const y = words.y + words.height - 8;
    const touch = await page.context().newCDPSession(page);
    await touch.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x, y }] });
    for (let step = 1; step <= 12; step += 1) {
      await touch.send('Input.dispatchTouchEvent', {
        type: 'touchMove',
        touchPoints: [{ x, y: y - step * 7 }],
      });
      await page.waitForTimeout(16);
    }
    await touch.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
    await expect.poll(listTop).toBeGreaterThan(20);
  });
});

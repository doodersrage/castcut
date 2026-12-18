import { expect, test, type Page } from '@playwright/test';
import AxeBuilder from '@axe-core/playwright';
import { NORA, SETTINGS } from './helpers/demo-install';
import { seedSettingsCacheOnNextLoad } from './helpers/idb';
import { dismissBlockingOverlays } from './helpers/overlays';
import { isolateServerStorage } from './helpers/storage';

/**
 * The Short row under the cards (owner's arrangement A, 2026-12-12): a title line, Render the
 * short with what it makes joined to it, and "Short options ▾" holding the short's links — Its
 * script first — and One room a scene, a checkbox item that toggles without closing the menu.
 * On the demo install (e2e/helpers/demo-install.ts): opening Short makes its script, so the row
 * is linked; `shortLinkedFor` keeps it unlinked.
 */

const DESK = { width: 1440, height: 900 };
const PHONE = { width: 390, height: 844 };

async function openShort(
  page: Page,
  { path = '/day', unlinked = false }: { path?: string; unlinked?: boolean } = {}
): Promise<void> {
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
  const settings = unlinked
    ? {
        ...SETTINGS,
        tools: {
          ...SETTINGS.tools,
          day: { ...(SETTINGS.tools.day as Record<string, unknown>), shortLinkedFor: [NORA] },
        },
      }
    : SETTINGS;
  await seedSettingsCacheOnNextLoad(page, settings);
  await page.goto(`${path}?character=${NORA}`, { waitUntil: 'domcontentloaded' });
  await dismissBlockingOverlays(page);
  await expect(page.getByTestId('day-short-panel')).toBeVisible({ timeout: 60_000 });
}

/** Focus the trigger and press ArrowDown until the menu is open (a key before hydration is lost). */
async function openByKeyboard(page: Page): Promise<void> {
  const trigger = page.getByTestId('day-short-options-trigger');
  const panel = page.getByTestId('day-short-options-panel');
  await expect(async () => {
    if (await panel.isVisible().catch(() => false)) return;
    await trigger.focus();
    await page.keyboard.press('ArrowDown');
    await expect(panel).toBeVisible({ timeout: 2_000 });
  }).toPass({ timeout: 30_000 });
}

test.describe('Short options', () => {
  test.use({ viewport: DESK });

  test('linked: Its script is first, the keyboard reaches One room a scene, Space toggles it and the menu stays open, Escape returns focus', async ({
    page,
  }) => {
    await openShort(page);
    // Linked: the title names the script, and the row has no loose links.
    await expect(page.getByTestId('day-short-sync')).toContainText('Script:', { timeout: 60_000 });
    await expect(page.getByTestId('day-short-sync')).toContainText(/^Script: .+ · the board and its shots stay in step$/);
    await expect(page.getByTestId('day-cut-short')).toHaveCount(0);
    const trigger = page.getByTestId('day-short-options-trigger');
    await expect(trigger).toHaveText('Short options ▾');
    await expect(trigger).toHaveAttribute('aria-haspopup', 'menu');
    await expect(page.getByTestId('day-make-short-animate')).toHaveAccessibleName(
      'What Render the short makes'
    );

    await openByKeyboard(page);
    const panel = page.getByTestId('day-short-options-panel');
    await expect(trigger).toHaveAttribute('aria-expanded', 'true');
    // ArrowDown from the trigger lands on the first item: Its script.
    const items = panel.locator('[role="menuitem"], [role="menuitemcheckbox"]');
    await expect(items).toHaveText([
      'Its script →',
      'Cut this short →',
      'Add to a cut →',
      'Write its next short →',
      'One room a scene',
    ]);
    await expect(page.getByTestId('day-as-short')).toBeFocused();

    // The open menu and the row: no critical or serious axe findings (roles, names, contrast).
    const scan = await new AxeBuilder({ page })
      .include('[data-testid="day-short-options-panel"]')
      .include('[data-testid="day-short-head"]')
      .analyze();
    const serious = scan.violations.filter(v => v.impact === 'critical' || v.impact === 'serious');
    expect(serious.map(v => `${v.id}: ${v.nodes.map(n => n.target.join(' ')).join(', ')}`)).toEqual([]);

    // ArrowDown on through the links reaches the checkbox.
    const box = page.getByTestId('day-make-short-one-room');
    await expect(box).toHaveAttribute('role', 'menuitemcheckbox');
    await expect(box).toHaveAttribute('aria-checked', 'false');
    for (let i = 0; i < 4; i += 1) await page.keyboard.press('ArrowDown');
    await expect(box).toBeFocused();

    // Space toggles it, and the menu stays open with the focus on it.
    await page.keyboard.press('Space');
    await expect(box).toHaveAttribute('aria-checked', 'true');
    await expect(panel).toBeVisible();
    await expect(box).toBeFocused();
    // A click toggles it back, and the menu stays open too.
    await box.click();
    await expect(box).toHaveAttribute('aria-checked', 'false');
    await expect(panel).toBeVisible();
    // ArrowDown wraps to the top.
    await box.focus();
    await page.keyboard.press('ArrowDown');
    await expect(page.getByTestId('day-as-short')).toBeFocused();

    // Escape closes it and puts the focus back on Short options.
    await page.keyboard.press('Escape');
    await expect(panel).toBeHidden();
    await expect(trigger).toBeFocused();
    await expect(trigger).toHaveAttribute('aria-expanded', 'false');

    // The choice is kept while the page is open: reopened, it is still as left.
    await openByKeyboard(page);
    await expect(page.getByTestId('day-as-short')).toBeFocused();
    await page.keyboard.press('End');
    await expect(box).toBeFocused();
    await page.keyboard.press('Space');
    await page.keyboard.press('Escape');
    await openByKeyboard(page);
    await expect(box).toHaveAttribute('aria-checked', 'true');
  });

  test('unlinked: the menu holds These moments as a script and One room a scene', async ({ page }) => {
    await openShort(page, { unlinked: true });
    await expect(page.getByTestId('day-short-title')).toHaveText(/^Script: none yet/);
    await expect(page.getByTestId('day-short-sync')).toHaveCount(0);
    await openByKeyboard(page);
    const items = page
      .getByTestId('day-short-options-panel')
      .locator('[role="menuitem"], [role="menuitemcheckbox"]');
    await expect(items).toHaveText(['These moments as a script →', 'One room a scene']);
    await expect(page.getByTestId('day-as-short')).toBeFocused();
  });
});

test.describe('Short row on the phone', () => {
  test.use({ viewport: PHONE });

  for (const path of ['/m/day', '/day']) {
    test(`${path} at 390: Render the short is one line, 44 px halves, the menu on its own line under the readiness line`, async ({
      page,
    }) => {
      await openShort(page, { path });
      const render = page.getByTestId('day-make-short');
      const select = page.getByTestId('day-make-short-animate');
      const trigger = page.getByTestId('day-short-options-trigger');
      await expect(render).toBeVisible({ timeout: 60_000 });
      await expect(page.getByTestId('day-short-sync')).toBeVisible({ timeout: 60_000 });
      await render.scrollIntoViewIfNeeded();
      const box = async (locator: typeof render) => (await locator.boundingBox())!;
      const button = await box(render);
      const choice = await box(select);
      const menu = await box(trigger);
      const title = await box(page.getByTestId('day-short-sync'));
      const panel = await box(page.getByTestId('day-short-panel'));
      // One line: 44 px tall, not two lines of text.
      expect(button.height).toBeGreaterThanOrEqual(44);
      expect(button.height).toBeLessThan(56);
      const lineHeight = await render.evaluate(el => parseFloat(getComputedStyle(el).lineHeight));
      const textHeight = await render.evaluate(el => {
        const range = document.createRange();
        range.selectNodeContents(el);
        return range.getBoundingClientRect().height;
      });
      expect(textHeight).toBeLessThan(lineHeight * 1.5);
      expect(choice.height).toBeGreaterThanOrEqual(44);
      expect(menu.height).toBeGreaterThanOrEqual(44);
      // The split control stays inside the panel, its halves side by side.
      expect(Math.abs(choice.y - button.y)).toBeLessThan(2);
      expect(choice.x + choice.width).toBeLessThanOrEqual(panel.x + panel.width);
      // Order: title, button, readiness line, then the menu, at the content edge.
      expect(button.y).toBeGreaterThan(title.y);
      const readiness = page.getByTestId('day-short-readiness');
      if (await readiness.isVisible().catch(() => false)) {
        const ready = await box(readiness);
        expect(ready.y).toBeGreaterThanOrEqual(button.y + button.height - 1);
        expect(menu.y).toBeGreaterThanOrEqual(ready.y + ready.height - 1);
      } else {
        expect(menu.y).toBeGreaterThanOrEqual(button.y + button.height - 1);
      }
      // At the content edge: the menu's text starts where the title's and the readiness line's do.
      const textLeft = (testId: string) =>
        page.getByTestId(testId).first().evaluate(el => {
          const range = document.createRange();
          range.selectNodeContents(el);
          return range.getBoundingClientRect().left;
        });
      const edge = await textLeft('day-short-sync');
      expect(Math.abs((await textLeft('day-short-options-trigger')) - edge)).toBeLessThan(2);
      expect(Math.abs(button.x - edge)).toBeLessThan(2);
      // Open, every row of the menu is a 44 px tap too.
      await trigger.click();
      const rows = page
        .getByTestId('day-short-options-panel')
        .locator('[role="menuitem"], [role="menuitemcheckbox"]');
      await expect(rows).toHaveCount(5);
      for (const row of await rows.all()) {
        expect((await row.boundingBox())!.height).toBeGreaterThanOrEqual(44);
      }
    });
  }
});

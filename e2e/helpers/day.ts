import { expect, type Page } from '@playwright/test';

/**
 * Day's slot editor is a side sheet (desk: right drawer; phone: bottom sheet), opened from a
 * card's Edit / ⋯ → Edit slot. Tapping a finished card opens the lightbox instead, so tests
 * open the sheet through the card's Edit button. The sheet is modal: only one is open at a
 * time, and the board behind it cannot be clicked until it closes.
 */
export async function openDaySlotSheet(page: Page, slotId: string): Promise<void> {
  const sheet = page.getByTestId('day-slot-sheet');
  if (await sheet.isVisible().catch(() => false)) {
    if ((await sheet.getAttribute('data-slot')) === slotId) {
      return;
    }
    await closeDaySheets(page);
  }
  await page.getByTestId(`day-progress-edit-${slotId}`).first().click({ timeout: 30_000 });
  await expect(sheet).toBeVisible({ timeout: 30_000 });
  await expect(sheet).toHaveAttribute('data-slot', slotId);
}

/** Close any open Day sheet (slot, Setup, Clothing) with Escape. */
export async function closeDaySheets(page: Page): Promise<void> {
  for (let i = 0; i < 4; i += 1) {
    const open = page.locator(
      '[data-testid="clothing-sheet"], [data-testid="day-slot-sheet"], [data-testid="day-setup-sheet"], [data-testid="day-outfit-sheet"]'
    );
    if ((await open.count()) === 0) {
      return;
    }
    await page.keyboard.press('Escape');
    await page.waitForTimeout(150);
  }
  await expect(page.getByTestId('day-slot-sheet')).toHaveCount(0);
}

/** Setup (Cast lead, look, plate) lives behind the status chip beside the Day title. */
export async function openDaySetup(page: Page): Promise<void> {
  const sheet = page.getByTestId('day-setup-sheet');
  if (await sheet.isVisible().catch(() => false)) {
    return;
  }
  await page.getByTestId('day-setup-chip').first().click({ timeout: 30_000 });
  await expect(sheet).toBeVisible({ timeout: 30_000 });
}

/**
 * Once a short has moments, its idea box, plan bar, held chips and clothing row fold into one
 * line above the cards (ShortSetupLine, 2026-12-11): open it. A short with no moments has no line
 * and its setup open already — nothing to do.
 */
export async function openShortSetup(page: Page): Promise<void> {
  const line = page.getByTestId('short-setup-line').first();
  const bar = page.getByTestId('day-plan-bar').first();
  await expect(line.or(bar).first()).toBeVisible({ timeout: 30_000 });
  if (!(await line.isVisible().catch(() => false))) return;
  if ((await line.getAttribute('aria-expanded')) !== 'true') {
    await line.click();
  }
  await expect(line).toHaveAttribute('aria-expanded', 'true');
}

/** The check switches, pose pack and notes sit in the Advanced drawer under the plan bar. */
export async function openDayAdvanced(page: Page): Promise<void> {
  // Folded with the rest of the setup once the short has moments (ShortSetupLine): open the line
  // whenever it shows folded — it can fold as the seeded short loads.
  const line = page.getByTestId('short-setup-line').first();
  const toggle = page.getByTestId('day-quality-advanced').first();
  await expect(async () => {
    if (
      (await line.isVisible().catch(() => false)) &&
      (await line.getAttribute('aria-expanded')) !== 'true'
    ) {
      await line.click();
    }
    await expect(toggle).toBeVisible({ timeout: 1_000 });
  }).toPass({ timeout: 30_000 });
  if ((await toggle.getAttribute('aria-expanded')) !== 'true') {
    await toggle.click();
  }
  await expect(page.getByTestId('day-advanced-drawer')).toBeVisible();
}

/**
 * Short options ▾ (the Short row under the cards, 2026-12-12) holds the short's links — Its
 * script, Cut this short, Add to a cut, Write its next short, or These moments as a script — and
 * One room a scene. Its items exist only while it is open: open it first.
 */
export async function openShortOptions(page: Page): Promise<void> {
  const panel = page.getByTestId('day-short-options-panel');
  if (await panel.isVisible().catch(() => false)) return;
  await expect(async () => {
    if (await panel.isVisible().catch(() => false)) return;
    // A click before hydration is lost: click until it opens.
    await page.getByTestId('day-short-options-trigger').first().click({ timeout: 10_000 });
    await expect(panel).toBeVisible({ timeout: 3_000 });
  }).toPass({ timeout: 60_000 });
}

/** Opens Short options and clicks one of its items until the page is at `url`. */
export async function clickShortOptionUntilAt(
  page: Page,
  testId: string,
  url: RegExp
): Promise<void> {
  await expect(async () => {
    if (url.test(page.url())) return;
    await openShortOptions(page);
    await page.getByTestId(testId).first().click({ timeout: 10_000 });
    await expect(page).toHaveURL(url, { timeout: 10_000 });
  }).toPass({ timeout: 90_000 });
}

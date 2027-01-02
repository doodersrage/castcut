import { expect, type Locator, type Page } from '@playwright/test';

/** Open "Film numbers & Gallery overview", low on Film, and give back what is in it. */
export async function openFilmNumbers(page: Page): Promise<Locator> {
  const section = page.getByTestId('play-film-numbers');
  await expect(section).toBeVisible({ timeout: 30_000 });
  const metrics = section.getByTestId('play-film-metrics');
  // A click while the page is still loading can land before it is ready: look again, then click.
  await expect(async () => {
    if (!(await metrics.isVisible())) await section.locator('summary').first().click();
    await expect(metrics).toBeVisible({ timeout: 3_000 });
  }).toPass({ timeout: 30_000 });
  return metrics;
}

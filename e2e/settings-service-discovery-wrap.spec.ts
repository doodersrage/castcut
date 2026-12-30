import { test, expect } from '@playwright/test';
import { ensureAuthenticated } from './helpers/auth';
import { gotoStable } from './helpers/navigation';
import { dismissBlockingOverlays } from './helpers/overlays';

test('Settings ComfyUI: LLM_API_BASE_URL code line wraps at 320 and 390 px', async ({ page }) => {
  await ensureAuthenticated(page);
  await page.route('**/api/health', route =>
    route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({
        ok: false,
        comfyui: { ok: false, error: 'offline' },
        llm: { ok: false, enabled: true, error: 'offline' },
      }),
    })
  );
  await page.route('**/api/discover-services', route =>
    route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({
        comfy: [],
        llm: [{ label: 'Ollama', baseUrl: 'http://127.0.0.1:11434/v1', models: 1 }],
      }),
    })
  );

  for (const width of [320, 390]) {
    await page.setViewportSize({ width, height: 900 });
    await gotoStable(page, '/settings?tab=comfyui&section=connection');
    await dismissBlockingOverlays(page);
    const card = page.getByTestId('service-discovery');
    await expect(card).toBeVisible({ timeout: 20_000 });
    const codeLine = card.locator('code', { hasText: 'LLM_API_BASE_URL=' });
    await expect(codeLine).toBeVisible({ timeout: 20_000 });
    const dismiss = page.getByTestId('llm-offline-dismiss');
    if (await dismiss.isVisible({ timeout: 1_500 }).catch(() => false)) {
      await dismiss.click();
    }

    const fit = await page.evaluate(() => {
      const code = Array.from(document.querySelectorAll('[data-testid="service-discovery"] code')).find(
        el => el.textContent?.includes('LLM_API_BASE_URL=')
      );
      const cardEl = document.querySelector('[data-testid="service-discovery"]');
      const codeRect = code?.getBoundingClientRect();
      const cardRect = cardEl?.getBoundingClientRect();
      return {
        scrollWidth: document.documentElement.scrollWidth,
        innerWidth: window.innerWidth,
        codeRight: codeRect ? Math.round(codeRect.right) : 0,
        cardRight: cardRect ? Math.round(cardRect.right) : 0,
      };
    });
    expect(
      fit.codeRight,
      `width ${width}: code right (${fit.codeRight}) should fit inside card right (${fit.cardRight})`
    ).toBeLessThanOrEqual(fit.cardRight + 1);
    expect(
      fit.scrollWidth,
      `width ${width}: scrollWidth (${fit.scrollWidth}) should fit inside innerWidth (${fit.innerWidth})`
    ).toBeLessThanOrEqual(fit.innerWidth);
  }
});

import { test, expect } from '@playwright/test';
import { ensureAuthenticated } from './helpers/auth';
import { gotoStable } from './helpers/navigation';
import { dismissBlockingOverlays } from './helpers/overlays';

test('LLM offline banner wraps at 320 and 390 px with 44 px targets', async ({ page }) => {
  await ensureAuthenticated(page);
  await page.route('**/api/health', route =>
    route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({
        ok: false,
        comfyui: { ok: true },
        llm: { ok: false, enabled: true, error: 'offline', baseUrl: 'http://127.0.0.1:11434/v1' },
      }),
    })
  );

  for (const width of [320, 390]) {
    await page.setViewportSize({ width, height: 900 });
    await gotoStable(page, '/gallery');
    await dismissBlockingOverlays(page);

    const banner = page.getByTestId('llm-offline-banner');
    await expect(banner).toBeVisible({ timeout: 20_000 });

    const fit = await page.evaluate(() => {
      const el = document.querySelector('[data-testid="llm-offline-banner"]');
      const rect = el?.getBoundingClientRect();
      const targets = Array.from(el?.querySelectorAll('a, button') ?? []).map(t => {
        const r = t.getBoundingClientRect();
        return {
          text: (t.textContent ?? '').trim(),
          height: Math.round(r.height),
          right: Math.round(r.right),
        };
      });
      return {
        scrollWidth: document.documentElement.scrollWidth,
        innerWidth: window.innerWidth,
        bannerRight: rect ? Math.round(rect.right) : 0,
        targets,
      };
    });

    expect(
      fit.scrollWidth,
      `width ${width}: scrollWidth (${fit.scrollWidth}) should fit inside innerWidth (${fit.innerWidth})`
    ).toBeLessThanOrEqual(fit.innerWidth);
    expect(
      fit.bannerRight,
      `width ${width}: banner right (${fit.bannerRight}) should fit inside innerWidth (${fit.innerWidth})`
    ).toBeLessThanOrEqual(fit.innerWidth + 1);
    for (const target of fit.targets) {
      expect(
        target.height,
        `width ${width}: "${target.text}" height (${target.height}) should be >= 44 px`
      ).toBeGreaterThanOrEqual(44);
      expect(
        target.right,
        `width ${width}: "${target.text}" right (${target.right}) should fit inside innerWidth (${fit.innerWidth})`
      ).toBeLessThanOrEqual(fit.innerWidth + 1);
    }
  }
});

test('Render offline banner wraps at 320 and 390 px with 44 px targets', async ({ page }) => {
  await ensureAuthenticated(page);
  await page.addInitScript(() => {
    sessionStorage.setItem('castcut-llm-offline-dismissed-v1', '1');
    (window as unknown as { __castcutRenderOffline: boolean }).__castcutRenderOffline = true;
  });
  await page.route('**/api/health', route =>
    route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({
        ok: false,
        comfyui: { ok: false, queuePending: 0, queueRunning: 0, url: 'http://127.0.0.1:8188', error: 'connection refused' },
        diffusers: { ok: false },
        llm: { ok: true, enabled: true },
      }),
    })
  );
  for (const width of [320, 390]) {
    await page.setViewportSize({ width, height: 900 });
    await gotoStable(page, '/queue');
    await dismissBlockingOverlays(page);

    const banner = page.getByTestId('render-offline-banner');
    await expect(banner).toBeVisible({ timeout: 25_000 });

    const fit = await page.evaluate(() => {
      const el = document.querySelector('[data-testid="render-offline-banner"]');
      const rect = el?.getBoundingClientRect();
      const targets = Array.from(el?.querySelectorAll('a, button') ?? []).map(t => {
        const r = t.getBoundingClientRect();
        return {
          text: (t.textContent ?? '').trim(),
          height: Math.round(r.height),
          right: Math.round(r.right),
        };
      });
      return {
        scrollWidth: document.documentElement.scrollWidth,
        innerWidth: window.innerWidth,
        bannerRight: rect ? Math.round(rect.right) : 0,
        targets,
      };
    });

    expect(
      fit.scrollWidth,
      `width ${width}: scrollWidth (${fit.scrollWidth}) should fit inside innerWidth (${fit.innerWidth})`
    ).toBeLessThanOrEqual(fit.innerWidth);
    expect(
      fit.bannerRight,
      `width ${width}: banner right (${fit.bannerRight}) should fit inside innerWidth (${fit.innerWidth})`
    ).toBeLessThanOrEqual(fit.innerWidth + 1);
    for (const target of fit.targets) {
      expect(
        target.height,
        `width ${width}: "${target.text}" height (${target.height}) should be >= 44 px`
      ).toBeGreaterThanOrEqual(44);
      expect(
        target.right,
        `width ${width}: "${target.text}" right (${target.right}) should fit inside innerWidth (${fit.innerWidth})`
      ).toBeLessThanOrEqual(fit.innerWidth + 1);
    }
  }
});

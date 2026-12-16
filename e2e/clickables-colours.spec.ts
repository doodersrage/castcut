import { expect, test, type Page } from '@playwright/test';
import { ensureAuthenticated } from './helpers/auth';
import { gotoStable } from './helpers/navigation';
import { dismissBlockingOverlays } from './helpers/overlays';
import { isolateServerStorage } from './helpers/storage';

/**
 * The clickable rule's colours (docs/ui-clickables.md) in the real stylesheet. The button looks
 * (.ui-btn-ghost and the rest) are unlayered, and an unlayered rule beats any rule in a cascade
 * layer whatever its specificity, so the clickables' own colour rules must be unlayered too.
 * Inside @layer components they lost: DangerAction (line 6) showed the ghost's blue, not red, and a
 * greyed control (line 9) took the normal hover. The buttons carry the classes the components
 * render (LookButton: `ui-btn-<look> ui-clickable ui-focus ui-hit <look class>`).
 */

const THEMES = ['light', 'dark'] as const;

async function openPage(page: Page, theme: (typeof THEMES)[number]) {
  await isolateServerStorage(page);
  await ensureAuthenticated(page);
  await page.emulateMedia({ reducedMotion: 'reduce', colorScheme: theme });
  await page.addInitScript(t => localStorage.setItem('comfy-app-theme-v1', t), theme);
  await gotoStable(page, '/script');
  await dismissBlockingOverlays(page);
  // The buttons as the components render them, pinned in a corner above the page.
  await page.evaluate(() => {
    const strip = document.createElement('div');
    strip.style.cssText = 'position:fixed;left:8px;top:8px;z-index:2147483647;display:flex;gap:8px';
    strip.innerHTML = `
      <button data-probe="danger" class="ui-btn-ghost ui-clickable ui-focus ui-hit ui-danger-action">Don’t make it</button>
      <button data-probe="danger-greyed" aria-disabled="true" class="ui-btn-ghost ui-clickable ui-focus ui-hit ui-danger-action">Greyed</button>
      <button data-probe="ghost-greyed" aria-disabled="true" class="ui-btn-ghost ui-clickable ui-focus ui-hit">Greyed</button>
      <button data-probe="primary-greyed" aria-disabled="true" class="ui-btn-primary ui-clickable ui-focus ui-hit">Greyed</button>
      <button data-probe="chip-greyed" aria-disabled="true" aria-pressed="false" class="ui-btn-chip ui-clickable ui-focus ui-hit ui-toggle-chip">Off</button>
      <button data-probe="chip-greyed-on" aria-disabled="true" aria-pressed="true" data-active="true" class="ui-btn-chip ui-clickable ui-focus ui-hit ui-toggle-chip">On</button>
      <span data-probe="danger-text" style="color: var(--tint-danger-text)">x</span>
      <span data-probe="danger-bg" style="color: var(--tint-danger-bg)">x</span>
      <span data-probe="accent-text" style="color: var(--accent-text)">x</span>
      <span data-probe="accent" style="color: var(--accent)">x</span>`;
    document.body.append(strip);
  });
}

async function colour(page: Page, probe: string, property: 'color' | 'backgroundColor' = 'color') {
  return page
    .locator(`[data-probe="${probe}"]`)
    .evaluate((node, prop) => getComputedStyle(node)[prop], property);
}

async function looks(page: Page, probe: string) {
  return page.locator(`[data-probe="${probe}"]`).evaluate(node => {
    const s = getComputedStyle(node);
    return { color: s.color, border: s.borderColor, background: s.backgroundColor };
  });
}

for (const theme of THEMES) {
  test(`clickables colours (${theme}): DangerAction is red; a greyed control keeps its look on hover`, async ({
    page,
  }) => {
    await openPage(page, theme);
    const danger = await colour(page, 'danger-text');
    const dangerBg = await colour(page, 'danger-bg');
    const accentText = await colour(page, 'accent-text');
    const accent = await colour(page, 'accent');
    expect(danger, 'the theme tells red from blue').not.toBe(accentText);

    // Line 6: red text at rest, red text on a red tint on hover.
    expect(await colour(page, 'danger')).toBe(danger);
    await page.mouse.move(0, 0);
    await page.locator('[data-probe="danger"]').hover();
    expect(await colour(page, 'danger')).toBe(danger);
    expect(await colour(page, 'danger', 'backgroundColor')).toBe(dangerBg);

    // Line 9: a greyed control's hover changes nothing.
    await page.locator('[data-probe="danger-greyed"]').hover({ force: true });
    expect(await colour(page, 'danger-greyed')).toBe(danger);
    await page.locator('[data-probe="ghost-greyed"]').hover({ force: true });
    expect(await colour(page, 'ghost-greyed')).toBe(accentText);
    expect(await colour(page, 'ghost-greyed', 'backgroundColor')).toBe('rgba(0, 0, 0, 0)');
    await page.locator('[data-probe="primary-greyed"]').hover({ force: true });
    expect(await colour(page, 'primary-greyed', 'backgroundColor')).toBe(accent);

    // A greyed toggle chip, off or on (ToggleChip: data-active and aria-pressed when on): its
    // hover shows the same colours as at rest.
    for (const chip of ['chip-greyed', 'chip-greyed-on']) {
      await page.mouse.move(0, 0);
      await page.waitForTimeout(400);
      const rest = await looks(page, chip);
      await page.locator(`[data-probe="${chip}"]`).hover({ force: true });
      await page.waitForTimeout(400); // past any colour transition
      expect(await looks(page, chip), chip).toEqual(rest);
    }
  });
}

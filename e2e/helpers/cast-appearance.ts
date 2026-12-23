import { expect, type Page } from '@playwright/test';

/**
 * Cast → Character bible → Appearance: click a trait's word (or its "+ Trait" chip) and pick an
 * option by its stored value ('unset' for Not set). The picker stays open.
 */
export async function pickTrait(page: Page, trait: string, value: string): Promise<void> {
  const option = page.getByTestId(`cast-trait-${trait}-${value}`);
  const opener = page.getByTestId(`cast-trait-${trait}`);
  if ((await opener.getAttribute('aria-expanded')) !== 'true') await opener.click();
  await option.click();
  // A swatch or step is a radio; Custom… and Bald are buttons of their own.
  const state = (await option.getAttribute('role')) === 'radio' ? 'aria-checked' : 'aria-pressed';
  await expect(option).toHaveAttribute(state, 'true');
}

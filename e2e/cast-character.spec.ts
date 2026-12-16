import { test, expect, type Page } from '@playwright/test';
import { ensureAuthenticated } from './helpers/auth';
import { gotoStable } from './helpers/navigation';
import { seedSettingsCacheOnNextLoad } from './helpers/idb';
import { dismissBlockingOverlays } from './helpers/overlays';
import { isolateServerStorage } from './helpers/storage';

/**
 * Cast item 1 (2026-12-15): Bible → Character — who they are, for the writers. Each part saves on
 * leaving it; Suggest fills empty parts only and asks before replacing what the user wrote; a
 * personality is never replaced or cleared without a question that names it.
 */

test.beforeEach(async ({ page }) => {
  await isolateServerStorage(page);
  await ensureAuthenticated(page);
});

const personality = 'Dry, loyal, always late.';

async function openBible(page: Page, extra: Record<string, unknown> = {}) {
  await seedSettingsCacheOnNextLoad(
    page,
    {
      shared: { activeCharacterId: 'e2e-character' },
      characters: {
        version: 1,
        characters: [
          {
            id: 'e2e-character',
            name: 'Wren',
            version: 1,
            updatedAt: Date.now(),
            bio: { name: 'Wren', look: 'an ink coat', personality },
            ...extra,
          },
        ],
        removedIds: [],
      },
    },
    { once: true }
  );
  await gotoStable(page, '/characters/e2e-character');
  await dismissBlockingOverlays(page);
  await page.getByText('Bible', { exact: true }).first().click();
  await expect(page.getByTestId('cast-character-section')).toBeVisible({ timeout: 30_000 });
}

test('Character: parts save on leaving them, survive a reload, and Clear names what goes', async ({
  page,
}) => {
  await openBible(page);
  await expect(page.getByTestId('cast-character-personality')).toHaveValue(personality);
  // Typed before hydration is wiped: type until it holds after leaving the field.
  await expect(async () => {
    await page.getByTestId('cast-character-wants').fill('To be taken seriously.');
    await page.getByTestId('cast-character-line-0').click();
    await expect(page.getByTestId('cast-character-wants')).toHaveValue('To be taken seriously.', {
      timeout: 1_000,
    });
  }).toPass({ timeout: 30_000 });
  await page.getByTestId('cast-character-line-0').fill('Not now, I am counting.');
  await page.getByTestId('cast-character-never').click();
  await page.getByTestId('cast-character-never').fill('Lie to a child.');
  await page.getByTestId('cast-character-history').click();

  await page.reload();
  await page.getByText('Bible', { exact: true }).first().click();
  await expect(page.getByTestId('cast-character-wants')).toHaveValue('To be taken seriously.', {
    timeout: 30_000,
  });
  await expect(page.getByTestId('cast-character-line-0')).toHaveValue('Not now, I am counting.');
  await expect(page.getByTestId('cast-character-never')).toHaveValue('Lie to a child.');

  await page.getByTestId('cast-character-clear').click();
  await expect(page.getByTestId('cast-character-clear-list')).toContainText(
    'To be taken seriously.'
  );
  await page.getByTestId('confirm-dialog-cancel').click();
  await expect(page.getByTestId('cast-character-wants')).toHaveValue('To be taken seriously.');
  await page.getByTestId('cast-character-clear').click();
  await page.getByTestId('confirm-dialog-confirm').click();
  await expect(page.getByTestId('cast-character-wants')).toHaveValue('');
  await expect(page.getByTestId('cast-character-line-0')).toHaveValue('');
  // The personality is the bible's: it stays.
  await expect(page.getByTestId('cast-character-personality')).toHaveValue(personality);
  await page.reload();
  await page.getByText('Bible', { exact: true }).first().click();
  await expect(page.getByTestId('cast-character-never')).toHaveValue('', { timeout: 30_000 });
});

test('Character: Suggest fills empty parts and asks before replacing the personality', async ({
  page,
}) => {
  await page.route('**/api/roleplay', async route => {
    const body = route.request().postDataJSON() as { action?: string };
    if (body.action !== 'character') return route.continue();
    await route.fulfill({
      json: {
        provider: 'llm',
        character: {
          personality: 'Warm and loud.',
          manner: 'talks fast',
          sampleLines: ['Right, who wants tea?'],
          history: 'Raised by her aunt.',
          wants: 'A quiet year.',
          never: 'Leaves a friend behind.',
        },
      },
    });
  });
  await openBible(page);
  await expect(async () => {
    await page.getByTestId('cast-character-suggest').click();
    await expect(page.getByTestId('cast-character-replace-list')).toBeVisible({ timeout: 2_000 });
  }).toPass({ timeout: 30_000 });
  await expect(page.getByTestId('cast-character-replace-list')).toContainText(personality);
  await page.getByTestId('confirm-dialog-cancel').click();
  await expect(page.getByTestId('cast-character-status')).toContainText('yours are kept');
  await expect(page.getByTestId('cast-character-personality')).toHaveValue(personality);
  await expect(page.getByTestId('cast-character-history')).toHaveValue('Raised by her aunt.');
  await expect(page.getByTestId('cast-character-manner')).toHaveValue('talks fast');
  await expect(page.getByTestId('cast-character-line-0')).toHaveValue('Right, who wants tea?');
});

test('Character: Suggest with no writer changes nothing and says so', async ({ page }) => {
  await openBible(page, { characterProfile: { wants: 'A quiet year.' } });
  await expect(page.getByTestId('cast-character-wants')).toHaveValue('A quiet year.');
  await expect(async () => {
    await page.getByTestId('cast-character-suggest').click();
    await expect(page.getByTestId('cast-character-error')).toBeVisible({ timeout: 5_000 });
  }).toPass({ timeout: 60_000 });
  await expect(page.getByTestId('cast-character-wants')).toHaveValue('A quiet year.');
  await expect(page.getByTestId('cast-character-personality')).toHaveValue(personality);
});

test('Clear bible asks first, quoting the personality it would delete', async ({ page }) => {
  await openBible(page);
  await expect(page.getByTestId('cast-bible-preview')).toContainText(personality);
  await expect(async () => {
    await page.getByTestId('cast-bible-clear').click();
    await expect(page.getByTestId('cast-bible-clear-personality')).toBeVisible({ timeout: 2_000 });
  }).toPass({ timeout: 30_000 });
  await expect(page.getByTestId('cast-bible-clear-personality')).toContainText(personality);
  await page.getByTestId('confirm-dialog-cancel').click();
  await expect(page.getByTestId('cast-bible-preview')).toContainText(personality);
  await page.getByTestId('cast-bible-clear').click();
  await page.getByTestId('confirm-dialog-confirm').click();
  await expect(page.getByTestId('cast-bible-status')).toContainText('Bible cleared');
  await expect(page.getByTestId('cast-character-personality')).toHaveValue('');
});

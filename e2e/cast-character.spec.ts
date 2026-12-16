import { test, expect, type Page } from '@playwright/test';
import { ensureAuthenticated } from './helpers/auth';
import { gotoStable } from './helpers/navigation';
import { seedSettingsCacheOnNextLoad } from './helpers/idb';
import { dismissBlockingOverlays } from './helpers/overlays';
import { isolateServerStorage } from './helpers/storage';

/**
 * Cast item 1 (2026-12-15): Bible → Who they are — for the writers. Each part saves on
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

test('Who they are: parts save on leaving them, survive a reload, and Clear names what goes', async ({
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

test('Who they are: Suggest fills empty parts and asks before replacing the personality', async ({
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
  await expect(page.getByTestId('cast-character-line-0')).toHaveValue('Right, who wants tea?');
  // The manner is How they talk's: Suggest reads it, never writes it, and has no row here.
  await expect(page.getByTestId('cast-character-manner')).toHaveCount(0);
  await expect(page.getByTestId('cast-speech-manner')).toHaveValue('');
});

// Review, 2026-12-15 (the Suggest race): typing while the writer works is never overwritten.
test('Who they are: what you type while Suggest waits is kept, and asked about', async ({
  page,
}) => {
  let release!: () => void;
  const answered = new Promise<void>(resolve => (release = resolve));
  await page.route('**/api/roleplay', async route => {
    const body = route.request().postDataJSON() as { action?: string };
    if (body.action !== 'character') return route.continue();
    await answered;
    await route.fulfill({
      json: {
        provider: 'llm',
        character: { personality: 'Warm and loud.', wants: 'A quiet year.', history: 'Raised by her aunt.' },
      },
    });
  });
  await openBible(page, { bio: { name: 'Wren', look: 'an ink coat', personality: '' } });
  await expect(page.getByTestId('cast-character-personality')).toHaveValue('');
  await expect(async () => {
    await page.getByTestId('cast-character-suggest').click();
    await expect(page.getByTestId('cast-character-suggest')).toBeDisabled({ timeout: 2_000 });
  }).toPass({ timeout: 30_000 });
  // Typed during the wait.
  await page.getByTestId('cast-character-wants').fill('My own wants.');
  await page.getByTestId('cast-character-personality').fill('Typed while waiting.');
  await page.getByTestId('cast-character-history').click();
  await expect(page.getByTestId('cast-bible-preview')).toContainText('Typed while waiting.');
  release();
  // Both are the user's now: Suggest asks, and Keep mine keeps them; the empty history fills.
  await expect(page.getByTestId('cast-character-replace-list')).toContainText('My own wants.');
  await expect(page.getByTestId('cast-character-replace-list')).toContainText('Typed while waiting.');
  await page.getByTestId('confirm-dialog-cancel').click();
  await expect(page.getByTestId('cast-character-wants')).toHaveValue('My own wants.');
  await expect(page.getByTestId('cast-character-personality')).toHaveValue('Typed while waiting.');
  await expect(page.getByTestId('cast-character-history')).toHaveValue('Raised by her aunt.');
  await expect(page.getByTestId('cast-bible-preview')).toContainText('Typed while waiting.');
});

test('Who they are: Suggest with no writer changes nothing and says so', async ({ page }) => {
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

// Owner, 2026-12-15: the personality has one home (the Character bible's bio.personality) and the
// manner one (How they talk's speech.manner, edited only there). Who they are shows and edits
// the same personality.
test('Who they are: the personality is the bible’s own; the manner stays on How they talk', async ({
  page,
}) => {
  await openBible(page);
  const section = page.getByTestId('cast-character-section');
  await expect(section.getByRole('heading', { name: 'Who they are' })).toBeVisible();
  // Edited here: the Character bible card shows it.
  await expect(async () => {
    await page.getByTestId('cast-character-personality').fill('Quiet now, still loyal.');
    await page.getByTestId('cast-character-wants').click();
    await expect(page.getByTestId('cast-bible-preview')).toContainText('Quiet now, still loyal.', {
      timeout: 2_000,
    });
  }).toPass({ timeout: 30_000 });
  await expect(page.getByTestId('cast-bible-preview')).not.toContainText(personality);
  // Edited in the bible card: this section shows it.
  const bible = page.getByTestId('cast-bible-section');
  await page.getByTestId('cast-bible-edit').click();
  const field = bible.locator('label', { hasText: 'Personality' }).locator('textarea');
  await expect(field).toHaveValue('Quiet now, still loyal.');
  await field.fill('Edited in the bible.');
  await bible.getByRole('button', { name: 'Update bible' }).click();
  await expect(page.getByTestId('cast-character-personality')).toHaveValue('Edited in the bible.');
  // The manner has no row here (review, 2026-12-15): How they talk keeps it.
  await expect(page.getByTestId('cast-character-manner')).toHaveCount(0);
  await page.reload();
  await page.getByText('Bible', { exact: true }).first().click();
  await expect(page.getByTestId('cast-character-personality')).toHaveValue('Edited in the bible.', {
    timeout: 30_000,
  });
  await expect(page.getByTestId('cast-bible-preview')).toContainText('Edited in the bible.');
});

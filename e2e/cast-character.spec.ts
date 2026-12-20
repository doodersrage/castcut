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
  await page.getByRole('tab', { name: 'Character bible' }).click();
  // The Character bible section opens folded (UI2 item 4): Who they are's jump opens it.
  await expect(async () => {
    await page.getByTestId('cast-bible-jump-character').click();
    await expect(page.getByTestId('cast-character-section')).toBeVisible({ timeout: 2_000 });
  }).toPass({ timeout: 30_000 });
  await expect(page.getByTestId('cast-character-section')).toBeVisible({ timeout: 30_000 });
}

test('Who they are: parts save on leaving them, survive a reload, and Clear names what goes', async ({
  page,
}) => {
  await openBible(page);
  await expect(page.getByTestId('cast-bible-preview')).toContainText(personality);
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
  await page.getByRole('tab', { name: 'Character bible' }).click();
  // The Character bible section opens folded (UI2 item 4): Who they are's jump opens it.
  await expect(async () => {
    await page.getByTestId('cast-bible-jump-character').click();
    await expect(page.getByTestId('cast-character-section')).toBeVisible({ timeout: 2_000 });
  }).toPass({ timeout: 30_000 });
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
  await expect(page.getByTestId('cast-bible-preview')).toContainText(personality);
  await page.reload();
  await page.getByRole('tab', { name: 'Character bible' }).click();
  // The Character bible section opens folded (UI2 item 4): Who they are's jump opens it.
  await expect(async () => {
    await page.getByTestId('cast-bible-jump-character').click();
    await expect(page.getByTestId('cast-character-section')).toBeVisible({ timeout: 2_000 });
  }).toPass({ timeout: 30_000 });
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
  await expect(page.getByTestId('cast-bible-preview')).toContainText(personality);
  await expect(page.getByTestId('cast-bible-preview')).not.toContainText('Warm and loud.');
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
  await expect(async () => {
    await page.getByTestId('cast-character-suggest').click();
    await expect(page.getByTestId('cast-character-suggest')).toBeDisabled({ timeout: 2_000 });
  }).toPass({ timeout: 30_000 });
  // Typed during the wait.
  await page.getByTestId('cast-character-wants').fill('My own wants.');
  await page.getByTestId('cast-character-history').click();
  release();
  // The wants are the user's now: Suggest asks, and Keep mine keeps them; the empty history and
  // the bible's empty personality fill.
  await expect(page.getByTestId('cast-character-replace-list')).toContainText('My own wants.');
  await page.getByTestId('confirm-dialog-cancel').click();
  await expect(page.getByTestId('cast-character-wants')).toHaveValue('My own wants.');
  await expect(page.getByTestId('cast-character-history')).toHaveValue('Raised by her aunt.');
  await expect(page.getByTestId('cast-bible-preview')).toContainText('Warm and loud.');
});

test('Who they are: Suggest with no writer changes nothing and says so', async ({ page }) => {
  await openBible(page, { characterProfile: { wants: 'A quiet year.' } });
  await expect(page.getByTestId('cast-character-wants')).toHaveValue('A quiet year.');
  await expect(async () => {
    await page.getByTestId('cast-character-suggest').click();
    await expect(page.getByTestId('cast-character-error')).toBeVisible({ timeout: 5_000 });
  }).toPass({ timeout: 60_000 });
  await expect(page.getByTestId('cast-character-wants')).toHaveValue('A quiet year.');
  await expect(page.getByTestId('cast-bible-preview')).toContainText(personality);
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
  await expect(page.getByTestId('cast-bible-status')).toContainText('Character bible cleared');
  await expect(page.getByTestId('cast-bible-preview')).toHaveCount(0);
  // Who they are stays in the card with no bible.
  await expect(
    page.getByTestId('cast-bible-section').getByTestId('cast-character-section')
  ).toBeVisible();
});

// The jump lands on the part itself, not on the top of the Character bible section it opens:
// on a desk and on a phone.
for (const [device, viewport] of [
  ['desk', { width: 1440, height: 900 }],
  ['phone', { width: 390, height: 844 }],
] as const) {
  test(`Who they are: the jump lands on the part (${device})`, async ({ page }) => {
    await page.setViewportSize(viewport);
    // Guards behaviour that already works, not a fail-first test: the jump is a link to
    // #cast-bible-character, and Chromium opens the folded section's <details> on the fragment
    // jump and lands on the part (measured 2026-12-20). A long bible text above the part keeps
    // the top of the section from passing for it. openBible's own check is toBeVisible, which
    // never scrolls: nothing here moves the page but the jump.
    const look = Array.from(
      { length: 40 },
      (_, line) => `Line ${line + 1} of the look: an ink coat, a grey scarf and worn boots.`
    ).join(' ');
    await openBible(page, { bio: { name: 'Wren', look, personality } });
    await expect(page.locator('#cast-bible-character')).toBeInViewport();
  });
}

// Owner, 2026-12-15: the personality has one home (the Character bible's bio.personality) and the
// manner one (How they talk's speech.manner). Layout A (owner, 2026-12-15): Who they are sits in
// the Character bible card, under the bible text; the personality shows once, in that text, and
// changes with Edit bible.
test('Who they are: in the bible card, under its text; the personality shows once', async ({
  page,
}) => {
  await openBible(page);
  const bible = page.getByTestId('cast-bible-section');
  const section = bible.getByTestId('cast-character-section');
  await expect(section.getByRole('heading', { name: 'Who they are' })).toBeVisible();
  // One card: no Who they are card of its own, and no personality or manner field in it.
  await expect(page.getByTestId('cast-character-section')).toHaveCount(1);
  await expect(page.getByTestId('cast-character-personality')).toHaveCount(0);
  await expect(page.getByTestId('cast-character-manner')).toHaveCount(0);
  // Under the bible text, and its Suggest row above the bible's own buttons.
  const top = async (id: string) => (await page.getByTestId(id).first().boundingBox())!.y;
  expect(await top('cast-bible-preview')).toBeLessThan(await top('cast-character-section'));
  expect(await top('cast-character-suggest')).toBeLessThan(await top('cast-bible-actions'));
  await expect(page.getByTestId('cast-bible-actions').getByTestId('cast-bible-edit')).toBeVisible();
  // The chip still finds it.
  await expect(page.locator('#cast-bible-character')).toHaveCount(1);
  // Changed with Edit bible: the bible text shows it, once.
  await expect(async () => {
    await page.getByTestId('cast-bible-edit').click();
    await expect(bible.getByRole('button', { name: 'Update bible' })).toBeVisible({ timeout: 2_000 });
  }).toPass({ timeout: 30_000 });
  const field = bible.locator('label', { hasText: 'Personality' }).locator('textarea');
  await expect(field).toHaveValue(personality);
  await field.fill('Edited in the bible.');
  await bible.getByRole('button', { name: 'Update bible' }).click();
  await expect(page.getByTestId('cast-bible-preview')).toContainText('Edited in the bible.');
  // Once in the card (the folded section's one-line summary above it quotes it too).
  await expect(bible.getByText('Edited in the bible.')).toHaveCount(1);
  await page.reload();
  await page.getByRole('tab', { name: 'Character bible' }).click();
  // The Character bible section opens folded (UI2 item 4): Who they are's jump opens it.
  await expect(async () => {
    await page.getByTestId('cast-bible-jump-character').click();
    await expect(page.getByTestId('cast-character-section')).toBeVisible({ timeout: 2_000 });
  }).toPass({ timeout: 30_000 });
  await expect(page.getByTestId('cast-bible-preview')).toContainText('Edited in the bible.', {
    timeout: 30_000,
  });
});

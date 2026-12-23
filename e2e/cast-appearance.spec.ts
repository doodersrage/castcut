import { expect, test, type Page } from '@playwright/test';
import { ensureAuthenticated } from './helpers/auth';
import { pickTrait } from './helpers/cast-appearance';
import { seedSettingsCacheOnNextLoad } from './helpers/idb';
import { gotoStable } from './helpers/navigation';
import { dismissBlockingOverlays } from './helpers/overlays';
import { isolateServerStorage } from './helpers/storage';

/**
 * Cast → Character bible → Appearance as a sentence (2026-12-23): words and chips open one picker
 * at a time, the keyboard reaches all of it and comes back to where it was, a pick is a draft
 * until Save appearance, and the plate sits beside the sentence (above it on a phone).
 */

const CAST = 'e2e-appearance';
const WORDS = 'a woman in her thirties with green eyes and long auburn hair';

test.beforeEach(async ({ page }) => {
  await isolateServerStorage(page);
  await ensureAuthenticated(page);
  await seedSettingsCacheOnNextLoad(
    page,
    {
      shared: { activeCharacterId: CAST },
      characters: {
        version: 1,
        characters: [
          {
            id: CAST,
            name: 'Wren Example',
            version: 1,
            updatedAt: Date.now(),
            descriptor: WORDS,
            traits: {
              sex: 'woman',
              ageBand: '30s',
              eyeColor: 'green',
              hairColor: 'auburn',
              hairLength: 'long',
            },
            ipAdapter: { imageFilename: 'e2e-face.png', imageUrl: '/icon.svg' },
          },
        ],
        removedIds: [],
      },
    },
    { once: true }
  );
});

async function openAppearance(page: Page): Promise<void> {
  await gotoStable(page, `/characters/${CAST}`);
  await dismissBlockingOverlays(page);
  const tab = page.getByRole('tab', { name: 'Character bible' });
  await tab.click();
  await expect(tab).toHaveAttribute('aria-selected', 'true');
  await page.getByTestId('cast-bible-jump-appearance').click();
  await expect(page.getByTestId('cast-appearance-sentence')).toBeVisible({ timeout: 30_000 });
}

test('words and chips open one picker at a time; a pick is a draft until it is saved', async ({
  page,
}) => {
  await openAppearance(page);
  const sentence = page.getByTestId('cast-appearance-sentence');
  const picker = page.getByTestId('cast-appearance-picker');
  const now = page.getByTestId('cast-appearance-description');
  const after = page.getByTestId('cast-appearance-after-save');
  await expect(sentence).toHaveText('A woman in her 30s with green eyes and long auburn hair.');
  await expect(now).toContainText(WORDS);
  await expect(after).toHaveCount(0);
  await expect(page.getByTestId('cast-appearance-save')).toBeDisabled();

  await page.getByTestId('cast-trait-eyeColor').click();
  await expect(page.getByRole('group', { name: 'Eye colour', exact: true })).toBeVisible();
  await page.getByTestId('cast-trait-height').click();
  await expect(picker).toHaveCount(1);
  await expect(page.getByRole('group', { name: 'Height', exact: true })).toBeVisible();

  await pickTrait(page, 'height', 'tall');
  await expect(sentence).toHaveText(
    'A woman in her 30s, tall, with green eyes and long auburn hair.'
  );
  await expect(now).toContainText(WORDS);
  await expect(after).toContainText('a woman in her thirties, tall, with green eyes');
  const promised = (await after.innerText()).split('(not in use yet): ')[1]!.trim();

  await page.getByTestId('cast-appearance-save').click();
  await expect(after).toHaveCount(0);
  await expect(now).toContainText(promised);

  await pickTrait(page, 'height', 'unset');
  await expect(page.getByTestId('cast-appearance-unset')).toContainText('+ Height');
});

test('the keyboard opens a picker, moves through it and comes back to the trait', async ({
  page,
}) => {
  await openAppearance(page);
  const picker = page.getByTestId('cast-appearance-picker');
  const eyes = page.getByTestId('cast-trait-eyeColor');
  await eyes.focus();
  await page.keyboard.press('Enter');
  await expect(page.getByTestId('cast-trait-eyeColor-green')).toBeFocused();
  await page.keyboard.press('ArrowRight');
  await expect(page.getByTestId('cast-trait-eyeColor-blue')).toBeFocused();
  await expect(eyes).toHaveText('blue eyes');
  await page.keyboard.press('Escape');
  await expect(picker).toHaveCount(0);
  await expect(eyes).toBeFocused();

  // A chip becomes a word once it is set: focus follows the trait, not the button that opened it.
  await page.getByTestId('cast-trait-makeup').focus();
  await page.keyboard.press('Enter');
  await expect(page.getByTestId('cast-trait-makeup-unset')).toBeFocused();
  await page.keyboard.press('Tab');
  await page.keyboard.press('Space');
  await page.getByTestId('cast-appearance-picker-done').click();
  await expect(page.getByTestId('cast-trait-makeup')).toHaveText('no makeup');
  await expect(page.getByTestId('cast-trait-makeup')).toBeFocused();

  // The arrow keys go round the hair swatches without passing Bald, which drops the length.
  await page.getByTestId('cast-trait-hairColor').click();
  await page.keyboard.press('Home');
  await page.keyboard.press('ArrowLeft');
  await expect(page.getByTestId('cast-trait-hairColor-silver')).toBeFocused();
  await expect(page.getByTestId('cast-trait-hairLength')).toHaveText('long');
  await pickTrait(page, 'hairColor', 'bald');
  await expect(page.getByTestId('cast-trait-hairLength')).toHaveCount(0);
});

for (const [name, width, height] of [
  ['beside the sentence on a wide screen', 1440, 900],
  ['above it on a narrow one', 390, 844],
] as const) {
  test(`the plate is ${name}`, async ({ page }) => {
    await page.setViewportSize({ width, height });
    await openAppearance(page);
    const plate = (await page.getByTestId('cast-appearance-plate').boundingBox())!;
    const sentence = (await page.getByTestId('cast-appearance-sentence').boundingBox())!;
    if (width > 1000) {
      expect(plate.x + plate.width).toBeLessThanOrEqual(sentence.x);
      expect(sentence.y).toBeLessThan(plate.y + plate.height);
    } else expect(plate.y + plate.height).toBeLessThanOrEqual(sentence.y);
    // The longest picker stays inside the page.
    await page.getByTestId('cast-trait-hairColor').click();
    const picker = (await page.getByTestId('cast-appearance-picker').boundingBox())!;
    expect(picker.x).toBeGreaterThanOrEqual(0);
    expect(picker.x + picker.width).toBeLessThanOrEqual(width);
  });
}

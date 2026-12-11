import { test, expect } from '@playwright/test';
import { ensureAuthenticated } from './helpers/auth';
import { gotoStable } from './helpers/navigation';
import { seedSettingsCacheOnNextLoad } from './helpers/idb';
import { dismissBlockingOverlays } from './helpers/overlays';
import { isolateServerStorage } from './helpers/storage';

// Cut's picked-shot toolbar: an action that can't apply stays focusable, greyed, and says why
// in a tooltip (cut-picked-actions.ts, CutActionButton). The seed is a copy of cut-room.spec's,
// cut down to one Day still and the title card on (so at 0:00 the playhead is on no shot).

test.beforeEach(async ({ page }) => {
  await isolateServerStorage(page);
  await ensureAuthenticated(page);
});

const CAST = 'e2e-cut-picked';
const thumb = '/wardrobe-thumbs/outfit-cropped-sage-slip-dress.webp';

async function seed(page: import('@playwright/test').Page) {
  await seedSettingsCacheOnNextLoad(page, {
    shared: { activeCharacterId: CAST },
    characters: {
      version: 1,
      characters: [{ id: CAST, name: 'Rae', version: 1, updatedAt: Date.now() }],
      removedIds: [],
    },
    tools: {
      day: {
        stillsCharacterId: CAST,
        slots: [
          { id: 'morning', label: 'Morning', location: 'kitchen', sceneHints: 'pours coffee' },
        ],
        stills: [{ slotId: 'morning', status: 'completed', imageUrl: thumb, promptId: 'cp-m' }],
      },
      cut: { options: { titles: true } },
    },
  });
  await gotoStable(page, '/cut');
  await dismissBlockingOverlays(page);
  await expect(page.getByTestId('cut-film').first()).toContainText('1 shot', { timeout: 30_000 });
  await expect(page.getByTestId('cut-preview-building')).toHaveCount(0, { timeout: 15_000 });
}

test('with no shot picked, a greyed action reached by Tab says why, and Esc hides it', async ({
  page,
}) => {
  await seed(page);
  const tools = page.getByTestId('cut-picked-tools');
  await expect(tools).toHaveAttribute('role', 'group');
  await expect(page.getByTestId('cut-picked-hint')).toHaveCount(0);

  // From + Text card, Tab lands on the toolbar's first action: greyed but focusable.
  await page.getByTestId('cut-add-text').focus();
  await page.keyboard.press('Tab');
  const tryTakes = page.getByTestId('cut-try-takes');
  await expect(tryTakes).toBeFocused();
  await expect(tryTakes).toHaveAttribute('aria-disabled', 'true');
  await expect(tryTakes).toBeDisabled();
  await expect(tryTakes).not.toHaveAttribute('title', /.*/);

  const reason = page.getByTestId('cut-try-takes-reason');
  await expect(reason).toBeVisible();
  await expect(reason).toHaveText('Pick a shot in the list or on the timeline to use these.');
  await expect(reason).toHaveRole('tooltip');
  const tipId = await reason.getAttribute('id');
  await expect(tryTakes).toHaveAttribute('aria-describedby', tipId!);

  // Enter does nothing (no audition starts); Escape hides the reason, focus stays.
  await page.keyboard.press('Enter');
  await expect(page.getByTestId('cut-audition')).toHaveCount(0);
  await page.keyboard.press('Escape');
  await expect(reason).toBeHidden();
  await expect(tryTakes).toBeFocused();

  // Generate a shot still applies with no pick (the shot goes at the end).
  await expect(page.getByTestId('cut-generate')).toBeEnabled();
});

test('with a still picked, Split says it works on a clip', async ({ page }) => {
  await seed(page);
  await page.getByTestId('cut-shot-pick-day:morning').click();
  const split = page.getByTestId('cut-split');
  await expect(split).toHaveAttribute('aria-disabled', 'true');
  // The pick-a-shot reason gave way: a shot is picked now.
  await expect(page.getByTestId('cut-duplicate')).toBeEnabled();
  await split.hover();
  const reason = page.getByTestId('cut-split-reason');
  await expect(reason).toBeVisible();
  await expect(reason).toHaveText(
    'Split, speed, freeze and longer work on a clip — this shot is a still.'
  );
  // Speed and Make longer are greyed for the same reason.
  await expect(page.getByTestId('cut-ramp')).toHaveAttribute('aria-disabled', 'true');
  await expect(page.getByTestId('cut-extend')).toHaveAttribute('aria-disabled', 'true');
});

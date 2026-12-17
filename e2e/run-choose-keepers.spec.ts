import { test, expect, type Page } from '@playwright/test';
import { ensureAuthenticated } from './helpers/auth';
import { seedSettingsCacheOnNextLoad } from './helpers/idb';
import { gotoStable } from './helpers/navigation';
import { dismissBlockingOverlays } from './helpers/overlays';
import { isolateServerStorage } from './helpers/storage';
import { FAKE_COMFY_URL } from './helpers/fake-comfyui';

/**
 * A run that never keeps ("it never keeps a take: you choose") ends with takes to choose. The V5
 * walkthrough (2026-12-16) found the finished run on Script with no way on to them: its rows aren't
 * links. **Choose the keepers (N)** opens the first shot without a kept take on Shot. Seeded as a
 * run leaves it, with no ComfyUI asked.
 */

test.beforeEach(async ({ page }) => {
  await isolateServerStorage(page);
  await ensureAuthenticated(page);
});

const CAST = 'e2e-choose';
const take = (id: string) => ({
  id,
  promptId: id,
  imageUrl: `/api/comfyui/view?filename=${id}.png&subfolder=&type=output`,
  at: 2,
});
const shot = (id: string, name: string, kept?: string) => ({
  id,
  castId: CAST,
  name,
  slot: { id: 'morning', label: name, location: 'small kitchen', sceneHints: 'pours coffee' },
  dayMood: 'everyday',
  takes: [take(`${id}-t1`)],
  ...(kept ? { keptTakeId: kept } : {}),
  createdAt: 1,
  updatedAt: 1,
});

async function seedFinishedRun(page: Page, keepAll: boolean) {
  await seedSettingsCacheOnNextLoad(
    page,
    {
      shared: { activeCharacterId: CAST },
      characters: {
        version: 1,
        characters: [{ id: CAST, name: 'Chooser', version: 1, updatedAt: Date.now() }],
        removedIds: [],
      },
      comfyUi: { apiUrl: FAKE_COMFY_URL },
      tools: {
        scene: {
          isolateSubject: false,
          scenes: [
            shot('e2e-choose-a', '1A KITCHEN · Establishing', 'e2e-choose-a-t1'),
            shot('e2e-choose-b', '1B KITCHEN · Dialogue', keepAll ? 'e2e-choose-b-t1' : undefined),
            shot('e2e-choose-c', '1C KITCHEN · Reaction', keepAll ? 'e2e-choose-c-t1' : undefined),
          ],
          activeSceneId: 'e2e-choose-a',
          stillsCharacterId: CAST,
          dayMood: 'everyday',
          run: {
            id: `run-choose-${Date.now()}`,
            castId: CAST,
            label: 'Choose run',
            items: ['a', 'b', 'c'].map(key => ({ sceneId: `e2e-choose-${key}`, include: true })),
            maxTakes: 4,
            maxMinutes: 60,
            skipKept: true,
            state: 'done',
            position: 3,
            outcomes: {
              'e2e-choose-a': 'landed',
              'e2e-choose-b': 'landed',
              'e2e-choose-c': 'landed',
            },
            createdAt: 1,
            updatedAt: 3,
          },
        },
      },
    },
    { once: true }
  );
}

test('a finished run that never keeps: Choose the keepers opens the first shot without one', async ({
  page,
}) => {
  await seedFinishedRun(page, false);
  await gotoStable(page, `/script?character=${CAST}`);
  await dismissBlockingOverlays(page);
  const choose = page.getByTestId('scene-run-choose');
  await expect(choose).toHaveText('Choose the keepers (2)', { timeout: 60_000 });
  // Never the page's solid button: Start the run's place stays its own.
  await expect(choose).not.toHaveClass(/ui-btn-primary/);
  // Keyboard: focused and pressed.
  await choose.focus();
  await page.keyboard.press('Enter');
  await expect(page).toHaveURL(/\/scene\?.*scene=e2e-choose-b/, { timeout: 30_000 });
});

test('a finished run with every shot kept offers no Choose the keepers', async ({ page }) => {
  await seedFinishedRun(page, true);
  await gotoStable(page, `/script?character=${CAST}`);
  await dismissBlockingOverlays(page);
  await expect(page.getByTestId('scene-run-discard')).toBeVisible({ timeout: 60_000 });
  await expect(page.getByTestId('scene-run-choose')).toHaveCount(0);
});

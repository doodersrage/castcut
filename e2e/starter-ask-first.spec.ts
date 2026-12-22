import { test, expect, type Page } from '@playwright/test';
import { ensureAuthenticated } from './helpers/auth';
import { seedSettingsCacheOnNextLoad } from './helpers/idb';
import { gotoStable } from './helpers/navigation';
import { dismissBlockingOverlays } from './helpers/overlays';
import { isolateServerStorage } from './helpers/storage';

/**
 * A starter film asks before it replaces work (report 2026-12-10; the owner's choice A,
 * 2026-12-11): the mid-film "Starter short" on Film names what would go, Cancel keeps the board,
 * and confirming replaces it.
 */

const CAST = 'e2e-starter-ask';
const OWN_NOTES = 'My own short, keep it';

test.beforeEach(async ({ page }) => {
  await isolateServerStorage(page);
  await ensureAuthenticated(page);
});

/** The stored Short board's notes, as the app last saved them. */
async function storedDayNotes(page: Page): Promise<string> {
  return page.evaluate(
    () =>
      new Promise<string>(resolve => {
        const request = indexedDB.open('comfy-prompt-studio-v1');
        request.onerror = () => resolve('');
        request.onsuccess = () => {
          const db = request.result;
          if (!db.objectStoreNames.contains('kv')) {
            db.close();
            resolve('');
            return;
          }
          const get = db
            .transaction('kv', 'readonly')
            .objectStore('kv')
            .get('comfy-prompt-tool-settings-tools-v1');
          get.onsuccess = () => {
            db.close();
            resolve(String(get.result?.value?.tools?.day?.notes ?? ''));
          };
          get.onerror = () => {
            db.close();
            resolve('');
          };
        };
      })
  );
}

test('Starter short asks before replacing a Short with work on it; Cancel keeps it', async ({
  page,
}) => {
  const now = Date.now();
  await seedSettingsCacheOnNextLoad(page, {
    shared: { activeCharacterId: CAST },
    characters: {
      version: 1,
      characters: [{ id: CAST, name: 'Ask First', version: 1, updatedAt: now }],
      removedIds: [],
    },
    tools: {
      day: {
        notes: OWN_NOTES,
        stillsCharacterId: CAST,
        slots: [
          { id: 'morning', label: 'Morning', location: 'kitchen', sceneHints: 'makes coffee' },
          { id: 'midday', label: 'Midday', location: 'park', sceneHints: 'reads' },
          { id: 'evening', label: 'Evening', location: 'bar', sceneHints: 'laughs' },
          { id: 'night', label: 'Night', location: 'home', sceneHints: 'sleeps' },
        ],
        stills: [
          { slotId: 'morning', promptId: 'e2e-ask-1', status: 'completed', imageUrl: '/icon.svg' },
          { slotId: 'midday', promptId: 'e2e-ask-2', status: 'completed', imageUrl: '/icon.svg' },
        ],
      },
      // No notes on Scene: the board's own are the ones in use, and the starter would replace them.
      // (Set here, or the seed helper copies the board's; a note Scene has too isn't lost.)
      scene: { notes: '' },
      moodboard: {
        tiles: [{ id: 'tile-1', role: 'mood', label: 'warm' }],
        instruction: 'soft morning light',
      },
    },
  });
  await page.addInitScript(
    ({ cast }) => {
      window.sessionStorage.setItem(
        'play-campaign-v1',
        JSON.stringify({ version: 1, characterId: cast, stepIndex: 2, updatedAt: Date.now() })
      );
    },
    { cast: CAST }
  );

  await gotoStable(page, `/play?character=${CAST}`);
  await dismissBlockingOverlays(page);
  const starter = page.getByTestId('play-campaign-jump-starter');
  await expect(starter).toBeVisible({ timeout: 30_000 });
  expect(await storedDayNotes(page)).toBe(OWN_NOTES);

  // Keyboard: the button opens the question, which names what would go.
  await starter.focus();
  await page.keyboard.press('Enter');
  const question = page.getByTestId('starter-replace-confirm');
  await expect(question).toBeVisible({ timeout: 10_000 });
  await expect(question).toContainText(
    'Replace your Short (4 moments, 2 stills, your notes) and clear the mood board?'
  );
  await expect(question).toContainText('The mood board’s 1 picture and its instruction are cleared.');
  // A danger question: Cancel has the focus, so Enter is never a slip into replacing.
  await expect(question.getByTestId('confirm-dialog-cancel')).toBeFocused();
  await expect(question.getByTestId('confirm-dialog-confirm')).toHaveText('Replace and start');

  // Escape is Cancel: nothing changes, and the page stays.
  await page.keyboard.press('Escape');
  await expect(question).toHaveCount(0);
  await expect(page).toHaveURL(/\/play\?/);
  expect(await storedDayNotes(page)).toBe(OWN_NOTES);

  // Cancel the same.
  await starter.click();
  await expect(question).toBeVisible({ timeout: 10_000 });
  await question.getByTestId('confirm-dialog-cancel').click();
  await expect(question).toHaveCount(0);
  await expect(page).toHaveURL(/\/play\?/);
  expect(await storedDayNotes(page)).toBe(OWN_NOTES);

  // Confirm: the starter board replaces it.
  await starter.click();
  await expect(question).toBeVisible({ timeout: 10_000 });
  await question.getByTestId('confirm-dialog-confirm').click();
  await expect(page).toHaveURL(/\/day\?.*starter=1/, { timeout: 30_000 });
  await expect.poll(() => storedDayNotes(page), { timeout: 15_000 }).toMatch(/^Starter day/);
});

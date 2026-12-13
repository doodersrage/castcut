import { test, expect, type Page } from '@playwright/test';
import { ensureAuthenticated } from './helpers/auth';
import { gotoStable } from './helpers/navigation';
import { seedSettingsCacheOnNextLoad } from './helpers/idb';
import { dismissBlockingOverlays } from './helpers/overlays';
import { isolateServerStorage } from './helpers/storage';

/**
 * Story (2026-11-05): the Cast as a chip with its sheet, one composer (progress, Roll, Still or
 * Still + clip, the cut), the filmstrip's quick actions, keys.
 */

test.beforeEach(async ({ page }) => {
  await isolateServerStorage(page);
  await ensureAuthenticated(page);
});

const CAST = 'e2e-story-layout';
const still = '/wardrobe-thumbs/outfit-cropped-sage-slip-dress.webp';

async function seed(page: Page, story: Array<Record<string, unknown>>) {
  await page.addInitScript(castId => {
    window.localStorage.setItem(
      'comfy-prompt-characters-v1',
      JSON.stringify({
        version: 1,
        characters: [{ id: castId, name: 'Lio', version: 1, updatedAt: Date.now() }],
        removedIds: [],
      })
    );
    window.localStorage.setItem(
      'comfy-play-metrics-v1',
      JSON.stringify({ version: 1, firstFilmCutAt: Date.now() })
    );
  }, CAST);
  await seedSettingsCacheOnNextLoad(page, {
    shared: { activeCharacterId: CAST },
    characters: {
      version: 1,
      characters: [{ id: CAST, name: 'Lio', version: 1, updatedAt: Date.now() }],
      removedIds: [],
    },
    tools: {
      roleplay: {
        activeSessionId: `cast-${CAST}`,
        characterName: 'Lio',
        bio: { name: 'Lio', look: 'yellow raincoat', personality: 'curious' },
        story,
      },
    },
  });
}

const beat = (id: string, title: string, extra: Record<string, unknown> = {}) => ({
  id,
  at: Date.now(),
  kind: 'plot',
  title,
  blurb: `${title}.`,
  stillStatus: 'completed',
  imageUrl: still,
  ...extra,
});

test('the composer: progress, one Roll, Still or Still + clip, the cut', async ({ page }) => {
  await seed(page, [beat('b1', 'The letter'), beat('b2', 'The station')]);
  await gotoStable(page, `/story?character=${CAST}`);
  await dismissBlockingOverlays(page);
  const picker = page.getByTestId('story-beat-picker');
  await expect(picker).toBeVisible({ timeout: 30_000 });
  await expect(picker.getByTestId('story-progress')).toContainText('Scene 3 of 10');
  await expect(page.getByTestId('story-roll-scenes')).toHaveCount(1);
  await expect(picker.getByRole('button', { name: 'Still + clip', exact: true })).toBeVisible();
  // The cut sits in the composer once there are scenes (not also under the reel).
  await expect(picker.getByTestId('story-open-cut')).toBeVisible();
  await expect(page.getByTestId('story-open-cut')).toHaveCount(1);
  // The manual-queue choice is a Story setting now.
  await picker.getByTestId('story-settings').locator('summary').click();
  await expect(picker.getByTestId('story-manual-queue')).toBeVisible();
});

test('the Cast chip opens who, the photo and the outfit in a sheet', async ({ page }) => {
  await seed(page, [beat('b1', 'The letter')]);
  await gotoStable(page, `/story?character=${CAST}`);
  await dismissBlockingOverlays(page);
  const chip = page.getByTestId('story-cast-chip');
  await expect(chip).toContainText('Lio', { timeout: 30_000 });
  await expect(page.getByTestId('story-wardrobe')).toHaveCount(0);
  await chip.click();
  const sheet = page.getByTestId('story-cast-sheet');
  await expect(sheet.getByTestId('story-wardrobe')).toBeVisible();
});

test('filmstrip: quick actions on a scene; ← → step through the scenes', async ({ page }) => {
  await seed(page, [beat('b1', 'The letter'), beat('b2', 'The station'), beat('b3', 'The pier')]);
  await gotoStable(page, `/story?character=${CAST}`);
  await dismissBlockingOverlays(page);
  const thumbs = page.getByTestId('story-stage-thumb');
  await expect(thumbs).toHaveCount(3, { timeout: 30_000 });
  await expect(thumbs.nth(2)).toHaveAttribute('aria-pressed', 'true');
  await thumbs.nth(0).hover();
  await expect(page.getByTestId('story-stage-thumb-redo').first()).toBeVisible();
  await page.locator('body').click({ position: { x: 5, y: 5 } });
  await page.keyboard.press('ArrowLeft');
  await expect(thumbs.nth(1)).toHaveAttribute('aria-pressed', 'true');
});

test('Outline: scenes with screen time and acts; Branch from here keeps scenes up to it', async ({
  page,
}) => {
  await seed(page, [
    beat('a', 'Harbour'),
    beat('b', 'Market'),
    beat('c', 'Lighthouse'),
    beat('d', 'Storm'),
  ]);
  await gotoStable(page, `/story?character=${CAST}`);
  await dismissBlockingOverlays(page);
  await page.getByTestId('story-outline-open').click();
  const outline = page.getByTestId('story-outline');
  await expect(outline.getByTestId('story-outline-scenes').locator('li')).toHaveCount(4);
  await expect(outline.getByTestId('story-outline-act-1')).toBeVisible();
  await expect(outline.getByTestId('story-outline-act-3')).toBeVisible();
  await outline.getByTestId('story-outline-branch-1').click();
  await outline.getByTestId('story-outline-branch-confirm-1').click();
  // The new version carries on from scene 2: two scenes in the reel.
  await page.getByTestId('story-outline-open').click();
  await expect(page.getByTestId('story-outline-scenes').locator('li')).toHaveCount(2);
});

// Story's "Share cut" only ever shared the old Story cut, so it only said "Cut a film first";
// it is gone. Sharing a film is on Cast → Films → "Share for review".
test('desk Story: no Share cut after Save poster', async ({ page }) => {
  await seed(page, [beat('b1', 'The letter'), beat('b2', 'The station')]);
  await gotoStable(page, `/story?character=${CAST}`);
  await dismissBlockingOverlays(page);
  const poster = page.getByTestId('roleplay-save-poster');
  await expect(poster).toBeEnabled({ timeout: 30_000 });
  await poster.click();
  await expect(page.getByText(/(Saved|Downloaded) .+\(\d+×\d+\)/)).toBeVisible({
    timeout: 30_000,
  });
  await expect(page.getByTestId('story-open-cut')).toBeVisible();
  await expect(page.getByTestId('roleplay-share-cut')).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Share cut' })).toHaveCount(0);
  await expectNoStoryCastLinks(page);
});

test('phone Story: no Share cut in the Film card', async ({ page }) => {
  await seed(page, [beat('b1', 'The letter'), beat('b2', 'The station')]);
  await page.setViewportSize({ width: 390, height: 844 });
  await gotoStable(page, `/m/story?character=${CAST}`);
  await dismissBlockingOverlays(page);
  await expect(page.getByTestId('mobile-play-cut')).toBeVisible({ timeout: 30_000 });
  await expect(page.getByTestId('roleplay-share-cut')).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Share cut' })).toHaveCount(0);
  await expectNoStoryCastLinks(page);
});

// Story's "Save to Cast", "Open on Cast", "Open in Gallery" and "Same look, new short" only showed
// after Story's own cut, which is gone (Cut cuts the film). Story saves its lead to Cast by itself,
// desk and phone; "Same look, new short" stays on Cast → Films, the Film page and the reminder.
async function expectNoStoryCastLinks(page: Page) {
  for (const id of [
    'roleplay-save-film-cast',
    'roleplay-open-cast-film',
    'roleplay-open-gallery',
    'roleplay-remix-day',
  ]) {
    await expect(page.getByTestId(id)).toHaveCount(0);
  }
  for (const name of ['Save to Cast', 'Open on Cast', 'Open in Gallery', 'Same look, new short']) {
    await expect(page.getByRole('button', { name })).toHaveCount(0);
    await expect(page.getByRole('link', { name })).toHaveCount(0);
  }
}

// The Cast store is IndexedDB-authoritative (the localStorage seed is only read on first load).
async function castRecordLook(page: Page): Promise<string | null> {
  return page.evaluate(
    castId =>
      new Promise<string | null>((resolve, reject) => {
        const request = indexedDB.open('comfy-prompt-studio-v1');
        request.onerror = () => reject(request.error ?? new Error('idb open failed'));
        request.onsuccess = () => {
          const db = request.result;
          if (!db.objectStoreNames.contains('kv')) {
            db.close();
            resolve(null);
            return;
          }
          const get = db
            .transaction('kv', 'readonly')
            .objectStore('kv')
            .get('comfy-prompt-characters-v1');
          get.onsuccess = () => {
            db.close();
            const store = (get.result as { value?: { characters?: unknown[] } } | undefined)
              ?.value;
            const record = (store?.characters ?? []).find(
              entry => (entry as { id?: string }).id === castId
            ) as { bio?: { look?: string } } | undefined;
            resolve(record?.bio?.look ?? null);
          };
          get.onerror = () => reject(get.error ?? new Error('idb get failed'));
        };
      }),
    CAST
  );
}

for (const [where, path] of [
  ['desk', '/story'],
  ['phone', '/m/story'],
] as const) {
  test(`${where} Story saves its lead to Cast by itself`, async ({ page }) => {
    await seed(page, [beat('b1', 'The letter')]);
    if (where === 'phone') {
      await page.setViewportSize({ width: 390, height: 844 });
    }
    await gotoStable(page, `${path}?character=${CAST}`);
    await dismissBlockingOverlays(page);
    // The seeded Cast record has no look; Story's bible says "yellow raincoat".
    await expect.poll(() => castRecordLook(page), { timeout: 30_000 }).toBe('yellow raincoat');
  });
}

import { expect, test, type Page } from '@playwright/test';
import { NORA, SETTINGS } from './helpers/demo-install';
import { seedSettingsCacheOnNextLoad } from './helpers/idb';
import { dismissBlockingOverlays } from './helpers/overlays';
import { isolateServerStorage } from './helpers/storage';

/**
 * Short's quality switches live in Scene's settings (settings-parity B2). Set differently on the
 * two, Short asks which to keep (no silent winner); a pick writes Scene's settings, and the ask
 * goes. On the demo install (e2e/helpers/demo-install.ts), with Auto-review stills seeded on for
 * Short and off for Scene.
 */

async function openShort(
  page: Page,
  path = '/day',
  differ: { day: Record<string, unknown>; scene: Record<string, unknown> } = {
    day: { autoReviewStills: true },
    scene: { autoReviewStills: false },
  }
): Promise<void> {
  const baseURL = test.info().project.use.baseURL ?? 'http://127.0.0.1:47832';
  await page
    .context()
    .addCookies([{ name: 'comfy-workspace-mode-v1', value: 'play', url: new URL(baseURL).origin }]);
  await page.addInitScript(characterId => {
    try {
      localStorage.setItem('comfy-workspace-mode-v1', 'play');
      localStorage.setItem('comfy-workspace-mode-chosen-v1', '1');
      localStorage.setItem(
        'comfy-play-metrics-v1',
        JSON.stringify({ version: 1, firstFilmCutAt: Date.now() })
      );
      sessionStorage.setItem(
        'play-campaign-v1',
        JSON.stringify({ version: 1, characterId, stepIndex: 3, updatedAt: Date.now() })
      );
    } catch {
      /* storage unavailable */
    }
  }, NORA);
  await isolateServerStorage(page);
  await page.goto('/manifest.json');
  await seedSettingsCacheOnNextLoad(
    page,
    {
      ...SETTINGS,
      tools: {
        ...SETTINGS.tools,
        day: { ...(SETTINGS.tools.day as Record<string, unknown>), ...differ.day },
        scene: { ...(SETTINGS.tools.scene as Record<string, unknown>), ...differ.scene },
      },
    },
    { once: true }
  );
  await page.goto(`${path}?character=${NORA}`, { waitUntil: 'domcontentloaded' });
  await dismissBlockingOverlays(page);
}

/** Scene's stored settings, as the run reads them. */
async function storedScene(page: Page): Promise<Record<string, unknown>> {
  const json = await page.evaluate(
    () =>
      new Promise<string>(resolve => {
        const request = indexedDB.open('comfy-prompt-studio-v1');
        request.onerror = () => resolve('');
        request.onsuccess = () => {
          const db = request.result;
          const get = db
            .transaction('kv', 'readonly')
            .objectStore('kv')
            .get('comfy-prompt-tool-settings-tools-v1');
          get.onsuccess = () => {
            db.close();
            resolve(JSON.stringify(get.result?.value?.tools?.scene ?? {}));
          };
          get.onerror = () => {
            db.close();
            resolve('');
          };
        };
      })
  );
  return JSON.parse(json || '{}') as Record<string, unknown>;
}

for (const [where, path, viewport] of [
  ['desk', '/day', { width: 1440, height: 900 }],
  ['phone', '/m/day', { width: 390, height: 844 }],
] as const) {
  test(`${where}: set differently, Short asks; Keep Short's writes it to Scene's settings and the ask goes`, async ({
    page,
  }) => {
    await page.setViewportSize(viewport);
    await openShort(page, path);
    const ask = page.getByTestId('short-scene-switches-ask');
    await expect(ask).toBeVisible({ timeout: 60_000 });
    await expect(ask).toContainText('Short and Scene now share these settings');
    const row = page.getByTestId('short-scene-switch-autoReviewStills');
    await expect(row).toContainText('Auto-review stills: Short on, Scene off');
    // Only the switch set differently is asked about.
    await expect(ask.locator('li')).toHaveCount(1);
    await expect(page.getByTestId('short-scene-switches-all')).toHaveCount(0);
    // The actions sit on their own line under the row's text.
    const text = await row.locator('p').boundingBox();
    const action = await page.getByTestId('short-scene-switch-autoReviewStills-keep-short').boundingBox();
    expect(action!.y + action!.height / 2).toBeGreaterThan(text!.y + text!.height);
    await page.getByTestId('short-scene-switch-autoReviewStills-keep-short').click();
    await expect(ask).toHaveCount(0, { timeout: 15_000 });
    await expect
      .poll(async () => {
        const scene = await storedScene(page);
        return [scene.autoReviewStills, scene.shortSwitchesChosen];
      })
      .toEqual([true, ['autoReviewStills']]);
    // Asked no more after a reload.
    await page.reload({ waitUntil: 'domcontentloaded' });
    await dismissBlockingOverlays(page);
    // The Short's stills are drawn from the same settings the ask reads: loaded by then.
    await expect(page.locator('img[src*="day-night"]').first()).toBeVisible({ timeout: 60_000 });
    await expect(page.getByTestId('short-scene-switches-ask')).toHaveCount(0);
  });
}

const SHORT_NOTES =
  'Golden hour through the café window, warm light on her face, and the notebook open on the table in every moment of the morning.';
const SCENE_NOTES =
  'Keep the kitchen in every shot, the same blue mug on the counter, and never a second person in frame unless the beat says so.';

for (const [where, path, viewport] of [
  ['desk', '/day', { width: 1440, height: 900 }],
  ['phone', '/m/day', { width: 390, height: 844 }],
] as const) {
  test(`${where}: the notes row shows both notes in full, each wrapping on its own line`, async ({
    page,
  }) => {
    await page.setViewportSize(viewport);
    await openShort(page, path, { day: { notes: SHORT_NOTES }, scene: { notes: SCENE_NOTES } });
    const row = page.getByTestId('short-scene-switch-notes');
    await expect(row).toBeVisible({ timeout: 60_000 });
    await expect(row).toContainText(`Short: “${SHORT_NOTES}”`);
    await expect(row).toContainText(`Scene: “${SCENE_NOTES}”`);
    // Nothing cut: the row is no wider than the ask, its text wraps.
    const ask = await page.getByTestId('short-scene-switches-ask').boundingBox();
    const box = await row.boundingBox();
    expect(box!.x + box!.width).toBeLessThanOrEqual(ask!.x + ask!.width + 1);
  });
}

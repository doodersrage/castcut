import { expect, test, type Page } from '@playwright/test';
import { ensureAuthenticated } from './helpers/auth';
import { seedSettingsCacheOnNextLoad } from './helpers/idb';
import { gotoStable } from './helpers/navigation';
import { dismissBlockingOverlays } from './helpers/overlays';
import { isolateServerStorage } from './helpers/storage';

/**
 * Settings → ComfyUI "Reset to server defaults" puts the address, workflow, models and switches
 * back, and keeps the libraries the user built: the LoRA library and its saved stacks, custom
 * tokens and negative profiles (reviewer, 2026-12-16; it used to empty them without saying so).
 */

const LORA = {
  id: 'realism',
  label: 'Realism',
  triggerPhrase: '',
  tokenValue: 'realism_v2.safetensors',
  strengthModel: 0.8,
  strengthClip: 1,
  enabled: true,
};
const STACKS = [{ id: 'p1', name: 'Soft', family: 'qwen', loraIds: ['realism'] }];
const TOKENS = [{ token: '{{CHECKPOINT}}', value: 'model.safetensors' }];
const PROFILES = [{ id: 'mine', label: 'Mine', extra: 'blurry' }];

/** The stored ComfyUI settings (app kv `comfyui-settings-v4`). */
async function storedComfySettings(page: Page): Promise<Record<string, unknown> | null> {
  return page.evaluate(
    () =>
      new Promise<Record<string, unknown> | null>((resolve, reject) => {
        const request = indexedDB.open('comfy-prompt-studio-v1');
        request.onerror = () => reject(request.error);
        request.onsuccess = () => {
          const db = request.result;
          if (!db.objectStoreNames.contains('kv')) {
            db.close();
            resolve(null);
            return;
          }
          const get = db.transaction('kv').objectStore('kv').get('comfyui-settings-v4');
          get.onsuccess = () => {
            db.close();
            resolve((get.result?.value as Record<string, unknown>) ?? null);
          };
          get.onerror = () => reject(get.error);
        };
      })
  );
}

test('Reset to server defaults keeps the LoRA library, saved stacks, custom tokens and negative profiles', async ({
  page,
}) => {
  await isolateServerStorage(page);
  await ensureAuthenticated(page);
  await seedSettingsCacheOnNextLoad(page, {
    comfyUi: {
      useServerDefaults: false,
      apiUrl: 'http://127.0.0.1:1',
      workflowJson: '',
      autoVisionTags: false,
      loraLibrary: [LORA],
      loraStackPresets: STACKS,
      customTokens: TOKENS,
      negativeProfiles: PROFILES,
    },
  });
  await gotoStable(page, '/settings?tab=comfyui');
  await dismissBlockingOverlays(page);

  // On a slow machine a click can land before the page listens, and the button then moves as the
  // page fills. Save is greyed out until the settings have loaded.
  await expect(page.getByRole('button', { name: 'Save ComfyUI settings' })).not.toHaveAttribute(
    'aria-disabled',
    'true',
    { timeout: 30_000 }
  );
  await page.getByRole('button', { name: 'Reset to server defaults' }).click({ timeout: 30_000 });
  const dialog = page.getByRole('alertdialog');
  await expect(dialog).toBeVisible();
  const asked = await dialog.innerText();
  await page.getByTestId('confirm-dialog-confirm').click();

  // Back to the defaults: the server's address and workflow, the switches.
  await expect
    .poll(async () => (await storedComfySettings(page))?.useServerDefaults, { timeout: 15_000 })
    .toBe(true);
  const stored = (await storedComfySettings(page))!;
  expect(stored.apiUrl).toBe('');
  expect(stored.autoVisionTags).toBe(true);
  // Kept as they were.
  expect(stored.loraLibrary).toMatchObject([LORA]);
  expect(stored.loraStackPresets).toMatchObject(STACKS);
  expect(stored.customTokens).toMatchObject(TOKENS);
  expect(stored.negativeProfiles).toMatchObject(PROFILES);
  // The question said what stays.
  expect(asked).toContain(
    'Your LoRA library, saved stacks, custom tokens and negative profiles stay.'
  );
});

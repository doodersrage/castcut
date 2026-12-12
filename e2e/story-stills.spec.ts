import { test, expect, type Page } from '@playwright/test';
import { ensureAuthenticated } from './helpers/auth';
import { gotoStable } from './helpers/navigation';
import { replaceGalleryIdb, seedSettingsCacheOnNextLoad } from './helpers/idb';
import { dismissBlockingOverlays } from './helpers/overlays';
import { isolateServerStorage } from './helpers/storage';
import { FAKE_COMFY_URL } from './helpers/fake-comfyui';

// Story stills with no Gallery entry (Story brief item 1, the owner's option 1): taken to Script,
// such a still stays a Story still beside its shot — badged, open when the shot has nothing else
// — and Check and keep asks first, adds a new Gallery entry held for the adult check, and the
// shot doesn't keep it before the check passes.

test.beforeEach(async ({ page }) => {
  await isolateServerStorage(page);
  await ensureAuthenticated(page);
});

const CAST = 'e2e-story-stills';
const thumb = '/wardrobe-thumbs/outfit-cropped-sage-slip-dress.webp';
// A ComfyUI file the Gallery has no entry for.
const orphan = `/api/comfyui/view?comfyUrl=${encodeURIComponent(FAKE_COMFY_URL)}&filename=story-orphan.png&subfolder=&type=output`;

function beat(n: number, title: string, blurb: string, imageUrl: string) {
  return {
    id: `beat-${n}`,
    at: 1000 + n,
    kind: 'plot',
    title,
    blurb,
    castId: CAST,
    promptId: `story-p${n}`,
    imageUrl,
    stillStatus: 'completed',
  };
}

async function seed(page: Page) {
  await seedSettingsCacheOnNextLoad(
    page,
    {
      shared: { activeCharacterId: CAST },
      characters: {
        version: 1,
        characters: [{ id: CAST, name: 'Rae', version: 1, updatedAt: Date.now() }],
        removedIds: [],
      },
      tools: {
        roleplay: {
          bio: { name: 'Rae', look: 'a woman in a red coat', personality: 'dry' },
          content: 'pg13',
          story: [
            beat(1, 'The knock', 'Someone knocks at the door of her flat at night.', thumb),
            beat(2, 'The pier', 'She walks along the pier at dusk.', orphan),
          ],
        },
      },
    },
    { once: true }
  );
}

type Saved = {
  scenes: Array<{
    id: string;
    keptTakeId?: string;
    takes: unknown[];
    storyStills?: Array<{ url: string; checkingId?: string }>;
    fromScript?: { scriptId?: string };
  }>;
  held: Array<{ promptId?: string; state?: string }>;
};

function readSaved(page: Page): Promise<Saved> {
  return page.evaluate(
    () =>
      new Promise<Saved>(resolve => {
        const empty: Saved = { scenes: [], held: [] };
        const request = indexedDB.open('comfy-prompt-studio-v1');
        request.onerror = () => resolve(empty);
        request.onsuccess = () => {
          const db = request.result;
          if (!db.objectStoreNames.contains('kv')) {
            db.close();
            resolve(empty);
            return;
          }
          const store = db.transaction('kv', 'readonly').objectStore('kv');
          const tools = store.get('comfy-prompt-tool-settings-tools-v1');
          const all = store.getAll();
          all.onsuccess = () => {
            db.close();
            const scenes = (tools.result?.value?.tools?.scene?.scenes ?? []) as Saved['scenes'];
            // Every Gallery entry made for a Story still, wherever the Gallery keeps it.
            const held: Saved['held'] = [];
            const walk = (value: unknown) => {
              if (Array.isArray(value)) value.forEach(walk);
              else if (value && typeof value === 'object') {
                const entry = value as {
                  promptId?: unknown;
                  adultCheck?: { state?: string };
                };
                if (typeof entry.promptId === 'string' && entry.promptId.startsWith('story-still-')) {
                  held.push({ promptId: entry.promptId, state: entry.adultCheck?.state });
                  return;
                }
                Object.values(value).forEach(walk);
              }
            };
            walk(all.result);
            resolve({ scenes, held });
          };
          all.onerror = () => {
            db.close();
            resolve(empty);
          };
        };
      })
  );
}

async function takeAndKeep(page: Page, storyPath: string) {
  await seed(page);
  await gotoStable(page, storyPath);
  // Only the first still has a Gallery entry.
  const now = Date.now();
  await replaceGalleryIdb(page, [
    {
      id: 'e2e-story-stills-1',
      promptId: 'story-p1',
      prompt: 'Story still',
      tool: 'roleplay',
      characterId: CAST,
      comfyUrl: FAKE_COMFY_URL,
      status: 'completed',
      queuedAt: now,
      completedAt: now,
      images: [{ filename: 'story-1.png', subfolder: '', type: 'output' }],
    },
  ]);
  await page.reload();
  await dismissBlockingOverlays(page);
  const take = page.getByTestId('story-take-to-script').first();
  await expect(take).toBeEnabled({ timeout: 30_000 });
  await take.click();
  // One still was left out: Story says so, and links to the script.
  await expect(page.getByTestId('story-to-script-note').first()).toBeVisible({ timeout: 30_000 });
  await page.getByTestId('story-open-script').first().click();
  await dismissBlockingOverlays(page);

  // The left-out still is beside its own shot, with its badge; the count is above the shots.
  await expect(page.getByTestId('story-stills-count').first()).toHaveText(
    "1 Story still here isn't in your Gallery.",
    { timeout: 30_000 }
  );
  const fold = page.getByTestId('story-stills').first();
  await expect(fold).toBeVisible();
  // Its shot has no still of its own: shown open.
  await expect(fold).toHaveAttribute('open', '');
  await expect(fold.getByTestId('story-still-badge')).toHaveText('Not in your Gallery');
  await expect(page.getByTestId('story-stills')).toHaveCount(1);

  // Check and keep: asks first.
  await fold.getByTestId('story-still-keep').click();
  const confirm = page.getByTestId('story-still-keep-confirm');
  await expect(confirm).toContainText('It will be checked first');
  await confirm.getByRole('button', { name: 'Check and keep' }).click();
  await expect(fold.getByTestId('story-still-checking')).toBeVisible({ timeout: 15_000 });

  // A new Gallery entry held for the check; the shot doesn't keep it yet.
  await expect
    .poll(async () => (await readSaved(page)).held.map(entry => entry.state), { timeout: 15_000 })
    .toContain('pending');
  const saved = await readSaved(page);
  const shot = saved.scenes.find(scene => scene.storyStills?.length);
  expect(shot?.keptTakeId).toBeUndefined();
  expect(shot?.takes).toEqual([]);
  expect(shot?.storyStills?.[0]?.checkingId).toMatch(/^story-still-/);
  expect(saved.held.every(entry => entry.state === 'pending')).toBe(true);
}

test('Story stills not in the Gallery: badged beside their shot, kept only after the check (desk)', async ({
  page,
}) => {
  await takeAndKeep(page, '/story');
});

test('Story stills on the phone', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await takeAndKeep(page, '/m/story');
});

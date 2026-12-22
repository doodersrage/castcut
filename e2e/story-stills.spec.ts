import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import path from 'node:path';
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

function beat(
  n: number,
  title: string,
  blurb: string,
  imageUrl: string,
  extra: Record<string, unknown> = {}
) {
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
    ...extra,
  };
}

/**
 * A kept copy on the server whose Gallery entry is gone: the picture saved under an entry id that
 * no Gallery entry has (as a removed entry leaves it).
 */
async function seedRemovedCopy(page: Page): Promise<string> {
  const id = randomUUID();
  const response = await page.request.post('/api/gallery/media/persist', {
    multipart: {
      kind: 'original',
      galleryEntryId: id,
      filename: 'story-old.webp',
      file: {
        name: 'story-old.webp',
        mimeType: 'image/webp',
        buffer: readFileSync(path.join(process.cwd(), 'public', thumb)),
      },
    },
  });
  expect(response.ok()).toBe(true);
  // Written, not skipped: its kept copy is on the server.
  expect(((await response.json()) as { originalUrl?: string }).originalUrl).toContain(id);
  return `/api/gallery/media/${id}?variant=original`;
}

async function seed(page: Page, removed: string) {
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
            // Shown: a still in the Gallery. An older take: a removed one.
            beat(1, 'The knock', 'Someone knocks at the door of her flat at night.', thumb, {
              stillTakes: [
                { promptId: 'story-p1-old', imageUrl: removed, stillStatus: 'completed' },
                { promptId: 'story-p1', imageUrl: thumb, stillStatus: 'completed' },
              ],
              stillTakeIndex: 1,
            }),
            // Shown: a ComfyUI file with no Gallery entry, and nothing else.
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
          const stores = ['kv', 'galleryEntries'].filter(name => db.objectStoreNames.contains(name));
          const tx = db.transaction(stores, 'readonly');
          const tools = tx.objectStore('kv').get('comfy-prompt-tool-settings-tools-v1');
          // The Gallery's entries (and anything else kept as kv, for safety).
          const all = stores.includes('galleryEntries')
            ? tx.objectStore('galleryEntries').getAll()
            : tx.objectStore('kv').getAll();
          all.onsuccess = () => {
            db.close();
            const scenes = (tools.result?.value?.tools?.scene?.scenes ?? []) as Saved['scenes'];
            // Every Gallery entry made for a Story still.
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
  await gotoStable(page, storyPath);
  const removed = await seedRemovedCopy(page);
  const oldId = removed.split('/').pop()!.split('?')[0]!;
  // The seed helper writes from a static page when one is open: back to Story after it.
  await seed(page, removed);
  await gotoStable(page, storyPath);
  // Only the first scene's shown still has a Gallery entry.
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
  // Some stills were left out: Story says so, and links to the script.
  await expect(page.getByTestId('story-to-script-note').first()).toBeVisible({ timeout: 30_000 });
  await page.getByTestId('story-open-script').first().click();
  await dismissBlockingOverlays(page);

  // The count above the shots.
  await expect(page.getByTestId('story-stills-count').first()).toHaveText(
    "1 Story still here was removed from your Gallery; 1 isn't in it.",
    { timeout: 30_000 }
  );
  // Each shot's own fold, in story order, inside its script scene (folded until opened).
  const scenes = page.locator('details[data-testid^="script-scene-"]');
  await expect(scenes).toHaveCount(2);
  for (const index of [0, 1]) await scenes.nth(index).locator('summary').first().click();
  const folds = page.locator('[data-testid^="script-shot-"] [data-testid="story-stills"]');
  await expect(folds).toHaveCount(2);
  const first = folds.nth(0);
  const second = folds.nth(1);
  // Shot 1 has its own take: its removed still is folded under the line.
  await expect(first.locator('summary')).toHaveText('1 removed from your Gallery');
  await expect(first).not.toHaveAttribute('open', '');
  // Shot 2 has no still of its own: shown open.
  await expect(second).toHaveAttribute('open', '');
  await expect(second.getByTestId('story-still-badge')).toHaveText('Not in your Gallery');

  // Check and keep the removed one: asks first, in its own words.
  await first.locator('summary').click();
  await expect(first.getByTestId('story-still-badge')).toHaveText('Removed from your Gallery');
  await first.getByTestId('story-still-keep').click();
  const confirm = page.getByTestId('story-still-keep-confirm');
  await expect(confirm).toContainText('This was removed from your Gallery');
  await expect(confirm).toContainText('It will be checked first');
  await confirm.getByRole('button', { name: 'Check and keep' }).click();
  await expect(first.getByTestId('story-still-checking')).toBeVisible({ timeout: 15_000 });

  // The ComfyUI one: its file isn't on the stand-in ComfyUI, so it says so and can't be kept.
  await expect(second.getByTestId('story-still-missing')).toBeVisible({ timeout: 15_000 });
  await expect(second.getByTestId('story-still-keep')).toHaveCount(0);

  // One new Gallery entry, held for the check; it isn't the removed entry back.
  await expect
    .poll(async () => (await readSaved(page)).held.length, { timeout: 15_000 })
    .toBe(1);
  const saved = await readSaved(page);
  expect(saved.held[0]?.state).toBe('pending');
  expect(saved.held[0]?.promptId).not.toContain(oldId);
  // No shot keeps it before its check passes.
  const shots = saved.scenes.filter(scene => scene.storyStills?.length);
  expect(shots).toHaveLength(2);
  const waiting = shots.find(scene => scene.storyStills?.some(still => still.checkingId));
  expect(waiting?.storyStills?.[0]?.checkingId).toMatch(/^story-still-/);
  for (const shot of shots) {
    expect(shot.keptTakeId ?? '').not.toMatch(/^story-still-/);
    expect(
      shot.takes.some(entry => String((entry as { id?: string }).id).startsWith('story-still-'))
    ).toBe(false);
  }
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

import { test, expect, type Page } from '@playwright/test';
import { ensureAuthenticated } from './helpers/auth';
import { gotoStable } from './helpers/navigation';
import { editStoredTools, replaceGalleryIdb, seedSettingsCacheOnNextLoad } from './helpers/idb';
import { dismissBlockingOverlays } from './helpers/overlays';
import { isolateServerStorage } from './helpers/storage';
import { FAKE_COMFY_URL } from './helpers/fake-comfyui';

// "Take this to Script" (Story brief item 1): the Story as a script, each scene's still the kept
// take of its shot — nothing re-rendered — and the Story keeps a link to it.

test.beforeEach(async ({ page }) => {
  await isolateServerStorage(page);
  await ensureAuthenticated(page);
});

const CAST = 'e2e-story-script';
const thumb = '/wardrobe-thumbs/outfit-cropped-sage-slip-dress.webp';

function beat(n: number, title: string, blurb: string) {
  return {
    id: `beat-${n}`,
    at: 1000 + n,
    kind: 'plot',
    title,
    blurb,
    castId: CAST,
    promptId: `story-p${n}`,
    imageUrl: thumb,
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
            beat(1, 'The knock', 'Someone knocks at the door of her flat at night.'),
            beat(2, 'The pier', 'She walks along the pier at dusk.'),
          ],
        },
      },
    },
    { once: true }
  );
}

/** The stills' Gallery entries, as Story's renders left them (no adult mark: not adult). */
async function seedGallery(page: Page) {
  const now = Date.now();
  await replaceGalleryIdb(
    page,
    [1, 2].map(n => ({
      id: `e2e-story-still-${n}`,
      promptId: `story-p${n}`,
      prompt: 'Story still',
      tool: 'roleplay',
      characterId: CAST,
      comfyUrl: FAKE_COMFY_URL,
      status: 'completed',
      queuedAt: now,
      completedAt: now,
      images: [{ filename: `story-${n}.png`, subfolder: '', type: 'output' }],
    }))
  );
}

async function takeAndCheck(page: Page, storyPath: string, scriptPath: RegExp): Promise<string> {
  await seed(page);
  await gotoStable(page, storyPath);
  await seedGallery(page);
  await page.reload();
  await dismissBlockingOverlays(page);
  const take = page.getByTestId('story-take-to-script').first();
  await expect(take).toBeEnabled({ timeout: 30_000 });
  await take.click();
  // Nothing left out: straight to the new script.
  await expect(page).toHaveURL(scriptPath, { timeout: 30_000 });
  const url = new URL(page.url());
  expect(url.searchParams.get('character')).toBe(CAST);
  const scriptId = url.searchParams.get('script');
  expect(scriptId).toBeTruthy();
  // The script and its Shots are saved: each Story still the kept take of its shot.
  const read = () =>
    page.evaluate(
      id =>
        new Promise<{ kept: unknown[]; link: unknown; beats: number }>(resolve => {
          const empty = { kept: [], link: null, beats: -1 };
          const request = indexedDB.open('comfy-prompt-studio-v1');
          request.onerror = () => resolve(empty);
          request.onsuccess = () => {
            const db = request.result;
            if (!db.objectStoreNames.contains('kv')) {
              db.close();
              resolve(empty);
              return;
            }
            const get = db
              .transaction('kv', 'readonly')
              .objectStore('kv')
              .get('comfy-prompt-tool-settings-tools-v1');
            get.onsuccess = () => {
              db.close();
              const tools = get.result?.value?.tools ?? {};
              const scenes = (tools.scene?.scenes ?? []) as Array<{
                keptTakeId?: string;
                fromScript?: { scriptId?: string };
              }>;
              resolve({
                kept: scenes
                  .filter(scene => scene.fromScript?.scriptId === id)
                  .map(scene => scene.keptTakeId),
                link: tools.roleplay?.scriptLink ?? null,
                beats: (tools.roleplay?.story ?? []).length,
              });
            };
            get.onerror = () => {
              db.close();
              resolve(empty);
            };
          };
        }),
      scriptId
    );
  await expect.poll(async () => (await read()).kept, { timeout: 15_000 }).toEqual([
    'story-p1',
    'story-p2',
  ]);
  await expect
    .poll(async () => (await read()).link, { timeout: 15_000 })
    .toMatchObject({ castId: CAST, scriptId, beats: ['beat-1@1001', 'beat-2@1002'] });
  const saved = await read();
  // The story is left as it is.
  expect(saved.beats).toBe(2);
  // Back on Story: it opens its script, never makes a second one.
  await gotoStable(page, storyPath);
  await dismissBlockingOverlays(page);
  const open = page.getByTestId('story-open-script').first();
  await expect(open).toBeVisible({ timeout: 30_000 });
  await expect(open).toHaveAttribute('href', new RegExp(`script=${scriptId}`));
  await expect(page.getByTestId('story-take-to-script')).toHaveCount(0);
  return scriptId!;
}

test('Take this to Script: the story as a script, its stills kept, linked back (desk)', async ({
  page,
}) => {
  const scriptId = await takeAndCheck(page, '/story', /\/script\?/);
  // Cut plays it once (the owner's answer B): its two scenes as the script's shots, not again
  // as Story.
  await gotoStable(page, '/cut');
  await dismissBlockingOverlays(page);
  await expect(page.getByTestId('cut-film').first()).toContainText('2 shots', { timeout: 30_000 });
  // A scene played since plays as Story, after the script: never left out, and said on Story.
  await editStoredTools(page, tools => {
    const roleplay = tools.roleplay as { story: Array<Record<string, unknown>> };
    roleplay.story = [
      ...roleplay.story,
      {
        id: 'beat-3',
        at: 1003,
        kind: 'plot',
        title: 'The station',
        blurb: 'She waits on the platform.',
        castId: 'e2e-story-script',
        promptId: 'story-p3',
        imageUrl: '/wardrobe-thumbs/outfit-cropped-sage-slip-dress.webp',
        stillStatus: 'completed',
      },
    ];
  });
  await gotoStable(page, '/cut');
  await dismissBlockingOverlays(page);
  await expect(page.getByTestId('cut-film').first()).toContainText('3 shots', { timeout: 30_000 });
  await expect(page.getByTestId('cut-source-story')).toContainText('1 shot');
  // With its script left out, every scene plays as Story.
  const script = page.getByTestId(`cut-script-${scriptId}`);
  await expect(script).toHaveAttribute('aria-checked', 'true');
  await script.click();
  await expect(page.getByTestId('cut-source-story')).toContainText('3 shots', { timeout: 15_000 });
  // Arriving from Story's Cut link picks its script and the Story together: each picture once.
  await gotoStable(page, '/cut?from=story');
  await dismissBlockingOverlays(page);
  await expect(page.getByTestId(`cut-script-${scriptId}`)).toHaveAttribute('aria-checked', 'true', {
    timeout: 30_000,
  });
  await expect(page.getByTestId('cut-source-scenes')).toHaveAttribute('aria-checked', 'true');
  await expect(page.getByTestId('cut-source-story')).toHaveAttribute('aria-checked', 'true');
  await expect(page.getByTestId('cut-source-story')).toContainText('1 shot');
  await expect(page.getByTestId('cut-film').first()).toContainText('3 shots');
  await gotoStable(page, '/story');
  await dismissBlockingOverlays(page);
  await expect(page.getByTestId('story-scenes-not-in-script').first()).toContainText(
    '1 scene isn’t in its script yet',
    { timeout: 30_000 }
  );
});

test('Take this to Script on the phone', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await takeAndCheck(page, '/m/story', /\/m\/scene\?/);
});

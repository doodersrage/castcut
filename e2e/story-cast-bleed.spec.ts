import { test, expect, type Page } from '@playwright/test';
import { ensureAuthenticated } from './helpers/auth';
import { seedSettingsCacheOnNextLoad } from './helpers/idb';
import { gotoStable } from './helpers/navigation';
import { dismissBlockingOverlays } from './helpers/overlays';
import { isolateServerStorage } from './helpers/storage';

/**
 * One Cast's Story must never land in another Cast's session. Seen on a demo install: Mateo's
 * Story session held Nora's scenes (same ids and times), with Mateo's bible and settings.
 */

const NORA = 'e2e-bleed-nora';
const MATEO = 'e2e-bleed-mateo';
const LIBRARY_KEY = 'comfy-prompt-roleplay-library-v1';
const TOOLS_KEY = 'comfy-prompt-tool-settings-tools-v1';

test.beforeEach(async ({ page }) => {
  await isolateServerStorage(page);
  await ensureAuthenticated(page);
});

async function readKv(page: Page, key: string): Promise<unknown> {
  return page.evaluate(
    async storeKey =>
      new Promise<unknown>((resolve, reject) => {
        const request = indexedDB.open('comfy-prompt-studio-v1');
        request.onerror = () => reject(request.error ?? new Error('idb open failed'));
        request.onsuccess = () => {
          const db = request.result;
          const tx = db.transaction('kv', 'readonly');
          const get = tx.objectStore('kv').get(storeKey);
          get.onsuccess = () => {
            db.close();
            resolve((get.result as { value?: unknown } | undefined)?.value ?? null);
          };
          get.onerror = () => reject(get.error ?? new Error('idb get failed'));
        };
      }),
    key
  );
}

type Beat = { id: string; title: string };
type Session = { id: string; snapshot: { story?: Beat[] } };

async function sessionTitles(page: Page, sessionId: string): Promise<string[]> {
  const library = ((await readKv(page, LIBRARY_KEY)) ?? []) as Session[];
  const session = library.find(entry => entry.id === sessionId);
  return (session?.snapshot.story ?? []).map(beat => beat.title);
}

async function liveStory(page: Page): Promise<{ sessionId?: string; titles: string[] }> {
  const tools = (await readKv(page, TOOLS_KEY)) as {
    tools?: { roleplay?: { activeSessionId?: string; story?: Beat[] } };
  } | null;
  const roleplay = tools?.tools?.roleplay;
  return {
    sessionId: roleplay?.activeSessionId,
    titles: (roleplay?.story ?? []).map(beat => beat.title),
  };
}

function castRecord(id: string, name: string, look: string, now: number) {
  return {
    id,
    name,
    characterName: name,
    version: 1,
    updatedAt: now,
    bio: { name, look, personality: 'calm' },
    tone: 'cozy',
    content: 'pg13',
  };
}

/**
 * Nora's Story is live (her second scene still rendering); Mateo was made the active Cast on
 * another page while it rendered, and the render has finished since.
 */
async function seedNoraReelMateoActive(page: Page, options: { noraSessionId?: string } = {}) {
  const now = Date.now();
  const characters = {
    version: 1,
    characters: [
      castRecord(NORA, 'Nora', 'denim jacket, brown hair', now),
      castRecord(MATEO, 'Mateo', 'grey tee, short dark hair', now),
    ],
    removedIds: [],
  };
  await page.addInitScript(
    ({ cast, at }) => {
      window.localStorage.setItem('comfy-prompt-characters-v1', JSON.stringify(cast));
      window.localStorage.setItem(
        'comfy-play-metrics-v1',
        JSON.stringify({ version: 1, firstFilmCutAt: at })
      );
      window.localStorage.setItem(
        'comfyui-gallery-v1',
        JSON.stringify([
          {
            id: 'g-nora-2',
            promptId: 'p-nora-2',
            prompt: 'Nora wardrobe change',
            model: 'qwen-image-2512',
            tool: 'roleplay',
            comfyUrl: 'http://127.0.0.1:27942' /* the stand-in ComfyUI (FAKE_COMFY_URL) */,
            status: 'completed',
            queuedAt: at - 60_000,
            completedAt: at - 1_000,
            characterId: 'e2e-bleed-nora',
            images: [{ filename: 'nora-2.png', subfolder: '', type: 'output' }],
          },
        ])
      );
    },
    { cast: characters, at: now }
  );
  await seedSettingsCacheOnNextLoad(page, {
    shared: { activeCharacterId: MATEO },
    characters,
    tools: {
      roleplay: {
        activeSessionId: options.noraSessionId ?? `cast-${NORA}`,
        characterName: 'Nora',
        bio: { name: 'Nora', look: 'denim jacket, brown hair', personality: 'calm' },
        tone: 'melancholy',
        content: 'suggestive',
        playAs: 'bio',
        story: [
          {
            id: 'a-door-appears-1',
            at: now - 120_000,
            kind: 'plot',
            title: 'A door appears',
            blurb: 'Nora finds a door on the pier.',
            stillStatus: 'completed',
            imageUrl: '/wardrobe-thumbs/outfit-cropped-sage-slip-dress.webp',
          },
          {
            id: 'wardrobe-change-3',
            at: now - 60_000,
            kind: 'plot',
            title: 'Wardrobe change',
            blurb: 'Nora changes on the pier.',
            stillStatus: 'running',
            promptId: 'p-nora-2',
          },
        ],
      },
    },
  });
}

test('story: a Cast switched on another page never inherits the previous lead’s scenes', async ({
  page,
}) => {
  await seedNoraReelMateoActive(page);
  await gotoStable(page, '/story');
  await dismissBlockingOverlays(page);
  // Who the Story follows is named on its Cast chip (the Continue panel is in the chip's sheet).
  await expect(page.getByTestId('story-cast-chip')).toContainText('Mateo', {
    timeout: 30_000,
  });
  // The library save runs on a short debounce.
  await page.waitForTimeout(2_500);
  expect(await sessionTitles(page, `cast-${MATEO}`)).not.toContain('Wardrobe change');
  const live = await liveStory(page);
  expect(live.sessionId).toBe(`cast-${MATEO}`);
  expect(live.titles).not.toContain('Wardrobe change');
  // Nora's reel is kept under her own session.
  expect(await sessionTitles(page, `cast-${NORA}`)).toEqual(['A door appears', 'Wardrobe change']);
  await expect(page.getByText('Wardrobe change')).toHaveCount(0);

  await page.reload();
  await dismissBlockingOverlays(page);
  // Who the Story follows is named on its Cast chip (the Continue panel is in the chip's sheet).
  await expect(page.getByTestId('story-cast-chip')).toContainText('Mateo', {
    timeout: 30_000,
  });
  await page.waitForTimeout(2_000);
  expect(await sessionTitles(page, `cast-${MATEO}`)).not.toContain('Wardrobe change');
  await expect(page.getByText('Wardrobe change')).toHaveCount(0);
});

/**
 * An import whose name was taken is "Wren (imported)", its bible still "Wren" (2026-12-22): Story
 * saves its lead under the bible's name, and that removed the original Wren from the Cast.
 */
test.describe('an imported Cast whose bible has the original’s name', () => {
  const WREN = 'e2e-name-wren';
  const IMPORT = 'e2e-name-import';

  const castNames = async (page: Page) => {
    const store = (await readKv(page, 'comfy-prompt-characters-v1')) as {
      characters?: { id: string; name: string }[];
    } | null;
    return (store?.characters ?? []).map(entry => `${entry.id}: ${entry.name}`).sort();
  };
  const both = [`${IMPORT}: Wren (imported)`, `${WREN}: Wren`];

  test.beforeEach(async ({ page }) => {
    const now = Date.now();
    await seedSettingsCacheOnNextLoad(
      page,
      {
        shared: { activeCharacterId: IMPORT },
        characters: {
          version: 1,
          characters: [
            {
              ...castRecord(IMPORT, 'Wren', 'ink coat, short hair', now),
              name: 'Wren (imported)',
              characterName: 'Wren (imported)',
              ipAdapter: {
                imageFilename: 'e2e-face.png',
                imageUrl: '/wardrobe-thumbs/outfit-cropped-sage-slip-dress.webp',
              },
            },
            castRecord(WREN, 'Wren', 'ink coat, short hair', now - 1000),
          ],
          removedIds: [],
        },
      },
      { once: true }
    );
  });

  test('opening it in Story keeps both', async ({ page }) => {
    await gotoStable(page, '/story');
    await dismissBlockingOverlays(page);
    // Story saved itself: its session is in the library, and the Cast is saved right after it.
    await expect
      .poll(
        async () =>
          (((await readKv(page, LIBRARY_KEY)) ?? []) as Session[]).some(
            entry => entry.id === `cast-${IMPORT}`
          ),
        { timeout: 30_000 }
      )
      .toBe(true);
    await page.waitForTimeout(2_500);
    expect(await castNames(page)).toEqual(both);
  });

  test('Update bible on Cast keeps both, and saves the bible', async ({ page }) => {
    await gotoStable(page, `/characters/${IMPORT}`);
    await dismissBlockingOverlays(page);
    await page.getByRole('tab', { name: 'Character bible' }).click();
    await page.getByTestId('cast-bible-jump-bible').click();
    await page.getByTestId('cast-bible-edit').click();
    const section = page.getByTestId('cast-bible-section');
    await section.getByLabel('Personality').fill('calm, and early for once');
    await section.getByRole('button', { name: 'Update bible' }).click();
    await expect(page.getByTestId('cast-bible-preview')).toContainText('early for once');
    await page.waitForTimeout(1_500);
    expect(await castNames(page)).toEqual(both);
  });

  // The name it keeps is said, after each way the bible is saved from Cast (2026-12-22).
  test('Update bible, Rewrite and Describe say the Cast kept its name', async ({ page }) => {
    const kept =
      ' “Wren” is another Cast’s name, so this Cast is still called “Wren (imported)”.';
    await page.route('**/api/roleplay', route =>
      route.fulfill({
        json: { provider: 'llm', bio: { name: 'Wren', look: 'grey coat', personality: 'calm' } },
      })
    );
    await page.route('**/api/vision-scan', route =>
      route.fulfill({ json: { prompt: 'green slip dress' } })
    );
    await gotoStable(page, `/characters/${IMPORT}`);
    await dismissBlockingOverlays(page);
    await page.getByRole('tab', { name: 'Character bible' }).click();
    await page.getByTestId('cast-bible-jump-bible').click();
    const status = page.getByTestId('cast-bible-status');

    await page.getByTestId('cast-bible-edit').click();
    const section = page.getByTestId('cast-bible-section');
    await section.getByLabel('Personality').fill('calm, and early for once');
    await section.getByRole('button', { name: 'Update bible' }).click();
    await expect(status).toHaveText(
      `Character bible saved on Cast — Story will continue from this.${kept}`
    );

    await page.getByTestId('cast-bible-describe-photo').click();
    await expect(status).toHaveText(
      `Look described from the photo — Story uses it from now on.${kept}`
    );

    // A personality like the rewrite's own, so nothing of the user’s would be replaced.
    await page.getByTestId('cast-bible-edit').click();
    await section.getByLabel('Personality').fill('calm');
    await section.getByRole('button', { name: 'Update bible' }).click();
    await page.getByTestId('cast-bible-rewrite').click();
    await expect(status).toHaveText(
      `Character bible rewritten on Cast — Story will continue from this.${kept}`
    );
    expect(await castNames(page)).toEqual(both);
  });

  test('Rewrite asks about the personality, then says the Cast kept its name', async ({ page }) => {
    await page.route('**/api/roleplay', route =>
      route.fulfill({
        json: { provider: 'llm', bio: { name: 'Wren', look: 'grey coat', personality: 'loud' } },
      })
    );
    await gotoStable(page, `/characters/${IMPORT}`);
    await dismissBlockingOverlays(page);
    await page.getByRole('tab', { name: 'Character bible' }).click();
    await page.getByTestId('cast-bible-jump-bible').click();
    const status = page.getByTestId('cast-bible-status');
    const rewritten =
      'Character bible rewritten on Cast — Story will continue from this. “Wren” is another Cast’s name, so this Cast is still called “Wren (imported)”.';

    await page.getByTestId('cast-bible-rewrite').click();
    await expect(page.getByTestId('cast-bible-rewrite-personality')).toHaveText('“calm”');
    // Nothing is saved, or said to be, until the question is answered.
    await expect(status).toHaveCount(0);
    await page.getByRole('button', { name: 'Keep mine' }).click();
    await expect(status).toHaveText(rewritten);
    await expect(page.getByTestId('cast-bible-preview')).toContainText('grey coat');
    await expect(page.getByTestId('cast-bible-preview')).toContainText('calm');

    await page.getByTestId('cast-bible-rewrite').click();
    await expect(page.getByTestId('cast-bible-rewrite-personality')).toHaveText('“calm”');
    await page.getByRole('button', { name: 'Replace', exact: true }).click();
    await expect(status).toHaveText(rewritten);
    await expect(page.getByTestId('cast-bible-preview')).toContainText('loud');
    expect(await castNames(page)).toEqual(both);
  });
});

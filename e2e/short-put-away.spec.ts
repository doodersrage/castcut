import { test, expect, type Page } from '@playwright/test';
import { ensureAuthenticated } from './helpers/auth';
import { openDaySetup } from './helpers/day';
import { seedSettingsCacheOnNextLoad } from './helpers/idb';
import { gotoStable } from './helpers/navigation';
import { dismissBlockingOverlays } from './helpers/overlays';
import { isolateServerStorage } from './helpers/storage';

/**
 * Issue #690: opening another Cast kept only the six newest Shorts put away and dropped the oldest
 * without a word. Nine Casts with a Short each (every other one linked to a saved short), then
 * three of them opened from the Cast page, by a link to Story, and on Short.
 */
const TOOLS_KEY = 'comfy-prompt-tool-settings-tools-v1';
const CASTS = Array.from({ length: 9 }, (_, index) => `e2e-away-${index}`);
const beatOf = (index: number) => `beat number ${index}`;
const still = {
  slotId: 'morning',
  promptId: 'e2e-away-still',
  status: 'completed',
  imageUrl:
    'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
};

const shortOf = (index: number) => ({
  slots: [{ id: 'morning', label: 'Morning', location: 'kitchen', sceneHints: beatOf(index) }],
  stills: [still],
  ...(index % 2
    ? { shortLink: { castId: CASTS[index], scriptId: `e2e-away-script-${index}`, fingerprint: 'f', syncedAt: 1 } }
    : {}),
});

test.beforeEach(async ({ page }) => {
  await isolateServerStorage(page);
  await ensureAuthenticated(page);
  const now = Date.now();
  await seedSettingsCacheOnNextLoad(
    page,
    {
      shared: { activeCharacterId: CASTS[0] },
      characters: {
        version: 1,
        characters: CASTS.map((id, index) => ({
          id,
          name: `Away ${index}`,
          version: 1,
          updatedAt: now - index,
          descriptor: 'a person',
        })),
        removedIds: [],
      },
      tools: {
        day: {
          ...shortOf(0),
          stillsCharacterId: CASTS[0],
          // The higher the number, the longer it has been away.
          parkedDays: Object.fromEntries(
            CASTS.slice(1).map((id, index) => [id, { ...shortOf(index + 1), at: 100 - index }])
          ),
        },
      },
    },
    { once: true }
  );
});

type Board = { slots?: Array<{ sceneHints?: string }>; stillsCharacterId?: string };

/** Each Cast's Short as stored: the one on the board, and those put away. */
async function shorts(page: Page): Promise<{ live: string; beats: Record<string, string> }> {
  const day = await page.evaluate(
    key =>
      new Promise<unknown>((resolve, reject) => {
        const request = indexedDB.open('comfy-prompt-studio-v1');
        request.onerror = () => reject(request.error);
        request.onsuccess = () => {
          const db = request.result;
          const get = db.transaction('kv', 'readonly').objectStore('kv').get(key);
          get.onsuccess = () => {
            db.close();
            resolve(get.result?.value?.tools?.day ?? {});
          };
          get.onerror = () => reject(get.error);
        };
      }),
    TOOLS_KEY
  );
  const { parkedDays = {}, ...board } = day as Board & { parkedDays?: Record<string, Board> };
  const live = board.stillsCharacterId ?? '';
  const beats: Record<string, string> = {};
  for (const [id, short] of Object.entries({ ...parkedDays, ...(live ? { [live]: board } : {}) }))
    beats[id] = short.slots?.[0]?.sceneHints ?? '';
  return { live, beats };
}

const ALL = Object.fromEntries(CASTS.map((id, index) => [id, beatOf(index)]));

async function expectAllKept(page: Page, live: string) {
  await expect.poll(() => shorts(page), { timeout: 30_000 }).toEqual({ live, beats: ALL });
}

test('from the Cast page: every Short put away is kept', async ({ page }) => {
  for (const id of [CASTS[1]!, CASTS[2]!, CASTS[8]!]) {
    await gotoStable(page, `/characters/${id}`);
    await expectAllKept(page, id);
  }
});

test('by a link to Story: every Short put away is kept', async ({ page }) => {
  for (const id of [CASTS[1]!, CASTS[2]!, CASTS[8]!]) {
    await gotoStable(page, `/story?character=${id}`);
    await expect(page.getByTestId('story-cast-chip')).toBeVisible({ timeout: 30_000 });
    // As stored once the page has settled: its settings are saved a moment after it opens. Which
    // Cast Story then stays on isn't asked here: the Cast changes on the way either way.
    await page.waitForTimeout(1500);
    expect((await shorts(page)).beats).toEqual(ALL);
  }
});

test('on Short: every Short put away is kept', async ({ page }) => {
  await gotoStable(page, '/day');
  await dismissBlockingOverlays(page);
  await openDaySetup(page);
  for (const id of [CASTS[1]!, CASTS[2]!, CASTS[8]!]) {
    await page.getByTestId(`cast-picker-character-${id}`).click();
    await expectAllKept(page, id);
  }
});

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
 * three of them opened from the Cast page, Story, Short, and after a Cast file came in.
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

async function expectAllKept(page: Page, live: string, more: Record<string, string> = {}) {
  await expect.poll(() => shorts(page), { timeout: 30_000 }).toEqual({ live, beats: { ...ALL, ...more } });
}

test('from the Cast page: every Short put away is kept', async ({ page }) => {
  for (const id of [CASTS[1]!, CASTS[2]!, CASTS[8]!]) {
    await gotoStable(page, `/characters/${id}`);
    await expectAllKept(page, id);
  }
});

for (const [name, path, open] of [
  ['Story', '/story', (page: Page) => page.getByTestId('story-cast-chip').click()],
  ['Short', '/day', openDaySetup],
] as const) {
  test(`from ${name}: every Short put away is kept`, async ({ page }) => {
    await gotoStable(page, path);
    await dismissBlockingOverlays(page);
    await open(page);
    for (const id of [CASTS[1]!, CASTS[2]!, CASTS[8]!]) {
      await page.getByTestId(`cast-picker-character-${id}`).click();
      await expectAllKept(page, id);
    }
  });
}

test('after a Cast file: its plan and every Short put away are kept', async ({ page }) => {
  const id = 'e2e-away-imported';
  const file = {
    kind: 'castcut-cast',
    version: 1,
    exportedAt: 1,
    character: { id, name: 'Away Imported', version: 1, updatedAt: 1, descriptor: 'a person' },
    stories: [],
    day: { slots: [{ id: 'morning', label: 'Morning', sceneHints: 'imported beat' }] },
  };
  await gotoStable(page, '/characters');
  await dismissBlockingOverlays(page);
  // The file input only reacts once the page has hydrated.
  await expect(async () => {
    await page.getByTestId('cast-import-input').setInputFiles({
      name: 'away.castcut-cast.json',
      mimeType: 'application/json',
      buffer: Buffer.from(JSON.stringify(file)),
    });
    await page.waitForURL(new RegExp(`/characters/${id}`), { timeout: 5_000, waitUntil: 'commit' });
  }).toPass({ timeout: 45_000 });
  await expectAllKept(page, id, { [id]: 'imported beat' });
  // Its plan has no still and no short: put away all the same when another Cast is opened.
  await gotoStable(page, `/characters/${CASTS[8]}`);
  await expectAllKept(page, CASTS[8]!, { [id]: 'imported beat' });
});

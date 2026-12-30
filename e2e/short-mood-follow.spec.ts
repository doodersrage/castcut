import { test, expect, type Page } from '@playwright/test';
import { ensureAuthenticated } from './helpers/auth';
import { openShortSetup } from './helpers/day';
import { seedSettingsCacheOnNextLoad } from './helpers/idb';
import { gotoStable } from './helpers/navigation';
import { dismissBlockingOverlays } from './helpers/overlays';
import { routeFetchRead } from './helpers/read-retry';
import { isolateServerStorage } from './helpers/storage';

/**
 * Mood plan step 3b: changing the Short's mood on the Short page reaches its Shots. A Shot that
 * had the Short's old mood follows; one set by hand keeps its own; one with its own mood and no
 * record is asked about once. Desk and phone.
 */
const CAST = 'e2e-short-follow';
const SCRIPT = 'e2e-short-follow-script';

test.beforeEach(async ({ page }) => {
  await isolateServerStorage(page);
  await ensureAuthenticated(page);
});

test.afterEach(async ({ page }) => {
  await page.unrouteAll({ behavior: 'ignoreErrors' });
});

/** The server reports adult content on (as play-campaign.spec.ts reportIntimateOn). */
async function intimateOn(page: Page) {
  await page.route('**/api/health', async route => {
    const response = await routeFetchRead(route).catch(() => null);
    const body = (response ? await response.json().catch(() => ({})) : {}) as Record<
      string,
      unknown
    >;
    await route.fulfill({
      json: {
        ...body,
        serverEnv: {
          groups: [{ fields: [{ key: 'PROMPT_NSFW_GENERATOR_ENABLED', value: 'true' }] }],
        },
      },
    });
  });
}

const slot = { id: 'evening', label: 'Evening', location: 'sofa', sceneHints: 'reads' };
const shot = (id: string, extra: Record<string, unknown>) => ({
  id,
  castId: CAST,
  name: id,
  slot,
  takes: [],
  createdAt: 1,
  updatedAt: 2,
  fromScript: { scriptId: SCRIPT, sceneId: 'scene-1', shotId: id },
  ...extra,
});

async function seed(page: Page) {
  await seedSettingsCacheOnNextLoad(page, {
    shared: { activeCharacterId: CAST },
    characters: {
      version: 1,
      characters: [
        { id: CAST, name: 'Ana', version: 1, updatedAt: Date.now(), descriptor: 'a woman' },
      ],
      removedIds: [],
    },
    tools: {
      day: {
        stillsCharacterId: CAST,
        dayMood: 'intimate',
        slots: [slot],
        shortLink: { castId: CAST, scriptId: SCRIPT, fingerprint: '', syncedAt: 0 },
      },
      scene: {
        scenes: [
          shot('e2e-follow-copy', { dayMood: 'intimate' }),
          shot('e2e-follow-own', { dayMood: 'suggestive' }),
          shot('e2e-follow-hand', { dayMood: 'sport', moodByHand: ['dayMood', 'intimatePlayful'] }),
        ],
      },
    },
  });
}

for (const where of [
  { name: 'desk', path: `/day?character=${CAST}` },
  { name: 'phone', path: `/m/day?character=${CAST}`, phone: true },
]) {
  test(`${where.name}: the Short’s mood reaches its Shots; the one with its own is asked about once`, async ({
    page,
  }) => {
    if (where.phone) await page.setViewportSize({ width: 390, height: 844 });
    await intimateOn(page);
    await seed(page);
    await gotoStable(page, where.path);
    await dismissBlockingOverlays(page);
    await openShortSetup(page);
    await expect(page.getByTestId('day-rating-adult').first()).toBeVisible({ timeout: 30_000 });
    await expect(page.getByTestId('short-follow')).toHaveCount(0);
    await page.getByTestId('day-rating-general').first().click();
    const line = page.getByTestId('short-follow-line');
    await expect(line).toHaveText(
      'The Short’s change: 1 Shot follows it, 1 Shot keeps its own (set by hand), 1 Shot keeps its own (not known who set it).'
    );
    await expect(page.getByTestId('short-follow-ask')).toHaveText(
      '1 Shot has its own mood. Keep its own, or change it to the Short’s?'
    );
    await expect(page.getByTestId('short-follow-keep')).toHaveText('Keep its own');
    await expect(page.getByTestId('short-follow-follow')).toHaveText('Use the Short’s');
    await page.getByTestId('short-follow-keep').click();
    await expect(page.getByTestId('short-follow-ask')).toHaveCount(0);
    await expect(line).toHaveText(
      'The Short’s change: 1 Shot follows it, 2 Shots keep their own (set by hand).'
    );
    // Asked once: back to Intimate, the kept Shot is set by hand now.
    await page.getByTestId('short-follow-dismiss').click();
    await page.getByTestId('day-rating-adult').first().click();
    await expect(line).toHaveText(
      'The Short’s change: 1 Shot follows it, 2 Shots keep their own (set by hand).'
    );
    await expect(page.getByTestId('short-follow-ask')).toHaveCount(0);
  });
}

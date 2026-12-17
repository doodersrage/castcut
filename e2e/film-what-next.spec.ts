import { test, expect, type Page } from '@playwright/test';
import { ensureAuthenticated } from './helpers/auth';
import { gotoStable } from './helpers/navigation';
import { putAppKv, replaceGalleryIdb, seedSettingsCacheOnNextLoad } from './helpers/idb';
import { dismissBlockingOverlays } from './helpers/overlays';
import { isolateServerStorage } from './helpers/storage';
import { FAKE_COMFY_URL } from './helpers/fake-comfyui';

/**
 * Film item 2: the Film page's "What next" (it was "Waiting for you") — the top three of Film
 * Director's next actions, running clip jobs and open review notes among them, then Show all
 * opens Film Director, which keeps the full list. Later is the same on both pages.
 */

test.beforeEach(async ({ page }) => {
  await isolateServerStorage(page);
  await ensureAuthenticated(page);
});

const CAST = 'e2e-what-next';
const thumb = '/wardrobe-thumbs/outfit-cropped-sage-slip-dress.webp';
const take = (id: string) => ({ id, promptId: id, imageUrl: thumb, at: 1 });
const FILM = 'e2e-what-next-film';
const JOB = 'e2e-what-next-job';

const reviews = {
  reviews: [
    {
      token: 'e2e-what-next-token-000000000000000000',
      entryId: FILM,
      ownerId: null,
      title: 'Nora — a film',
      createdAt: 1,
      expiresAt: Date.now() + 86_400_000,
      comments: [{ id: 'c1', at: 2, name: 'Ana', text: 'The kitchen looks too dark' }],
    },
  ],
};

/** The review comments' answer: the comments, or a server error. */
async function routeReviews(page: Page, mode: { fail: boolean }) {
  await page.route('**/api/film/review**', route =>
    mode.fail
      ? route.fulfill({ status: 500, json: { error: 'Review store unavailable.' } })
      : route.fulfill({ json: reviews })
  );
}

/** A Cast with no reference picture, a shot with takes to review and one with none. */
async function seed(page: Page, { clipJob, film }: { clipJob: boolean; film: boolean }) {
  // The clip job is still running on the server (as the jobs tray asks).
  await page.route('**/api/clip/jobs**', route =>
    route.fulfill({
      json: {
        job: {
          id: JOB,
          tool: 'realism',
          status: 'running',
          done: 1,
          total: 4,
          note: 'Re-rendering part 2 of 4',
          startedAt: Date.now() - 60_000,
        },
      },
    })
  );
  await seedSettingsCacheOnNextLoad(page, {
    shared: { activeCharacterId: CAST },
    characters: {
      version: 1,
      characters: [{ id: CAST, name: 'Nora', version: 1, updatedAt: Date.now() }],
      removedIds: [],
    },
    tools: {
      scene: {
        scenes: [
          { id: 'wn-review', castId: CAST, name: 'Kitchen', slot: { id: 'morning', label: 'Morning' }, takes: [take('wn-r1'), take('wn-r2')], createdAt: 1, updatedAt: 1 },
          { id: 'wn-new', castId: CAST, name: 'Hallway', slot: { id: 'night', label: 'Night' }, takes: [], createdAt: 2, updatedAt: 2 },
        ],
      },
    },
  });
  if (clipJob) {
    // Written from a static same-origin page, before the app boots (as the settings seed does).
    await page.goto('/manifest.json');
    await putAppKv(page, {
      'castcut-clip-jobs-v1': [
        {
          jobId: JOB,
          tool: 'realism',
          label: 'Make more realistic · Morning',
          body: null,
          keep: { media: 'clip' },
          state: 'running',
          at: Date.now(),
          job: {
            id: JOB,
            tool: 'realism',
            status: 'running',
            done: 1,
            total: 4,
            note: 'Re-rendering part 2 of 4',
            startedAt: Date.now() - 60_000,
          },
        },
      ],
    });
  }
  if (film) {
    const now = Date.now();
    await gotoStable(page, '/production');
    await replaceGalleryIdb(page, [
      {
        id: FILM,
        promptId: `film-${FILM}`,
        prompt: 'Assembled film · Nora',
        tool: 'day',
        derivedKind: 'film',
        characterId: CAST,
        comfyUrl: FAKE_COMFY_URL,
        status: 'completed',
        queuedAt: now,
        completedAt: now,
        images: [{ filename: 'nora.mp4', subfolder: '', type: 'output', format: 'video/mp4' }],
      },
    ]);
  }
}

for (const desk of [true, false]) {
  const film = desk ? '/play' : '/m/film';
  const director = desk ? '/production' : '/m/production';

  test(`${desk ? 'desk' : 'phone'}: the top three, Show all opens Film Director, Later on both`, async ({
    page,
  }) => {
    await routeReviews(page, { fail: false });
    await seed(page, { clipJob: true, film: true });
    await gotoStable(page, `${film}?character=${CAST}`);
    await dismissBlockingOverlays(page);

    const next = page.getByTestId('play-film-next');
    await expect(next.getByRole('heading', { name: 'What next' })).toBeVisible({ timeout: 30_000 });
    await expect(page.getByTestId('play-film-waiting')).toHaveCount(0);
    // Ranked as on Film Director: the reference first, then the running clip job, then the takes.
    const items = next.locator('li');
    await expect(items).toHaveCount(3, { timeout: 30_000 });
    await expect(items.nth(0)).toHaveAttribute('data-testid', 'play-film-next-cast-reference');
    await expect(items.nth(1)).toHaveAttribute('data-testid', 'play-film-next-clip-running');
    await expect(items.nth(1)).toContainText('“Make more realistic · Morning” is still rendering');
    await expect(items.nth(1)).toContainText('Re-rendering part 2 of 4');
    await expect(items.nth(2)).toHaveAttribute('data-testid', 'play-film-next-review-takes');
    // Five in all: the review note and the shot with no take wait behind Show all.
    const all = page.getByTestId('play-film-next-all');
    await expect(all).toHaveText('Show all 5 in Film Director');
    await expect(all).toHaveAttribute('href', director);

    // Later by keyboard: the item goes, focus stays in the list, and the next one moves up.
    await page.getByTestId('play-film-next-later-clip-running').focus();
    await page.keyboard.press('Enter');
    await expect(page.getByTestId('play-film-next-clip-running')).toHaveCount(0);
    await expect(page.getByTestId('play-film-next-list')).toBeFocused();
    await expect(page.getByTestId('play-film-next-snoozed')).toHaveText('1 put off until later');
    await expect(items.nth(2)).toHaveAttribute('data-testid', 'play-film-next-review-notes');
    await expect(items.nth(2)).toContainText('1 review note to look at');

    // Show all: Film Director, the full list — and the job put off there too.
    await all.focus();
    await page.keyboard.press('Enter');
    await expect(page).toHaveURL(new RegExp(`${director}$`), { timeout: 30_000 });
    await dismissBlockingOverlays(page);
    const full = page.getByTestId('director-next');
    await expect(full.locator('li')).toHaveCount(4, { timeout: 30_000 });
    await expect(page.getByTestId('director-next-review-notes')).toContainText('Ana: “The kitchen looks too dark”');
    await expect(page.getByTestId('director-next-first-take')).toBeVisible();
    await expect(page.getByTestId('director-next-clip-running')).toHaveCount(0);
    await expect(page.getByTestId('director-next-snoozed')).toHaveText('1 put off until later');
    // Later here, and Film shows it put off as well.
    await page.getByTestId('director-next-later-review-notes').click();
    await expect(page.getByTestId('director-next-snoozed')).toHaveText('2 put off until later');
    await gotoStable(page, `${film}?character=${CAST}`);
    await dismissBlockingOverlays(page);
    await expect(page.getByTestId('play-film-next-snoozed')).toHaveText('2 put off until later', {
      timeout: 30_000,
    });
    await expect(page.getByTestId('play-film-next-review-notes')).toHaveCount(0);
    // Show them brings both back on the Film page.
    await page.getByTestId('play-film-next-unsnooze').click();
    await expect(page.getByTestId('play-film-next-clip-running')).toBeVisible();
    await expect(page.getByTestId('play-film-next-snoozed')).toHaveCount(0);
  });
}

test('review notes that could not be checked say so, and Try again asks once more', async ({
  page,
}) => {
  const mode = { fail: true };
  await routeReviews(page, mode);
  await seed(page, { clipJob: false, film: true });
  await gotoStable(page, `/play?character=${CAST}`);
  await dismissBlockingOverlays(page);
  const error = page.getByTestId('play-film-next-notes-error');
  await expect(error).toContainText('Couldn’t check the review notes', { timeout: 30_000 });
  await expect(page.getByTestId('play-film-next-review-notes')).toHaveCount(0);
  mode.fail = false;
  await page.getByTestId('play-film-next-notes-retry').click();
  await expect(error).toHaveCount(0);
  await expect(page.getByTestId('play-film-next-all')).toHaveText('Show all 4 in Film Director', {
    timeout: 30_000,
  });
});

test('nothing waiting: one line says so', async ({ page }) => {
  await seedSettingsCacheOnNextLoad(page, {
    shared: { activeCharacterId: CAST },
    characters: {
      version: 1,
      characters: [
        {
          id: CAST,
          name: 'Nora',
          version: 1,
          updatedAt: Date.now(),
          reference: { originalUrl: thumb },
        },
      ],
      removedIds: [],
    },
  });
  await gotoStable(page, `/play?character=${CAST}`);
  await dismissBlockingOverlays(page);
  await expect(page.getByTestId('play-film-next-none')).toContainText('nothing waiting on you', {
    timeout: 30_000,
  });
  // A Cast with no shots: never "every shot has a kept take" (V5 walkthrough, 2026-12-16).
  await expect(page.getByTestId('play-film-next-none')).toContainText('no shots yet');
  await expect(page.getByTestId('play-film-next-none')).not.toContainText('every shot has a kept take');
  await expect(page.getByTestId('play-film-next').locator('li')).toHaveCount(0);
  await expect(page.getByTestId('play-film-next-all')).toHaveCount(0);
});

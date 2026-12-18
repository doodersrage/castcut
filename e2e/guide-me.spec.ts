import { test, expect, type Page } from '@playwright/test';
import { ensureAuthenticated } from './helpers/auth';
import { putAppKv, seedSettingsCacheOnNextLoad } from './helpers/idb';
import { gotoStable } from './helpers/navigation';
import { dismissBlockingOverlays } from './helpers/overlays';
import { isolateServerStorage } from './helpers/storage';
import { ensureFilmWorkspace } from './helpers/gallery';

/**
 * "Guide me through the steps" (Film brief item 5): on by default — the habit nudge, the
 * countdown between steps, the first-cut celebrate screen, and after three films a note that
 * offers once to turn it off. Off: none of those, and the next step is still a button.
 * Desk and phone.
 */

test.beforeEach(async ({ page }) => {
  await isolateServerStorage(page);
  await ensureAuthenticated(page);
});

const CAST = 'e2e-guide-me';
const LOOK = 'e2e-guide-me-look';
const PNG =
  'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';

type Surface = { name: string; phone: boolean; film: string; fitting: string; day: string };
const SURFACES: Surface[] = [
  { name: 'desk', phone: false, film: '/play', fitting: '/fitting', day: '/day' },
  { name: 'phone', phone: true, film: '/m/film', fitting: '/m/fitting', day: '/m/day' },
];

function castSeed(tools: Record<string, unknown> = {}) {
  return {
    shared: { activeCharacterId: CAST, activeLookId: LOOK },
    characters: {
      version: 1,
      characters: [
        {
          id: CAST,
          name: 'Guide Lead',
          version: 1,
          updatedAt: Date.now(),
          descriptor: 'a woman',
          activeLookId: LOOK,
          looks: [{ id: LOOK, name: 'Main', createdAt: Date.now() }],
        },
      ],
      removedIds: [],
    },
    tools,
  };
}

/** Three films cut, the last a day ago: the habit nudge is due and the off note is offered. */
async function seedThreeFilms(page: Page, tools: Record<string, unknown> = {}) {
  const dayAgo = Date.now() - 1000 * 60 * 60 * 25;
  await ensureFilmWorkspace(page);
  await seedSettingsCacheOnNextLoad(page, castSeed(tools), { once: true });
  // Metrics / campaign are IndexedDB-authoritative: written now, from the static page the seed
  // left us on, so they are committed before the app boots.
  await putAppKv(page, {
    'comfy-play-metrics-v1': {
      version: 1,
      firstFilmCutAt: dayAgo - 2000,
      lastFilmCutAt: dayAgo,
      filmCutHistory: [dayAgo - 2000, dayAgo - 1000, dayAgo],
    },
    'play-campaign-v1': {
      version: 1,
      characterId: CAST,
      stepIndex: 3,
      completedAt: dayAgo,
      updatedAt: dayAgo,
    },
  });
}

async function openOn(page: Page, surface: Surface, path: string) {
  if (surface.phone) await page.setViewportSize({ width: 390, height: 844 });
  await gotoStable(page, path);
  await dismissBlockingOverlays(page);
}

for (const surface of SURFACES) {
  test.describe(`Guide me (${surface.name})`, () => {
    test('on by default: the habit nudge, and after three films the off note; Keep it on closes it for good', async ({
      page,
    }) => {
      await seedThreeFilms(page);
      await openOn(page, surface, `${surface.film}?character=${CAST}`);
      await expect(page.getByTestId('play-habit-nudge').first()).toBeVisible({ timeout: 30_000 });
      const note = page.getByTestId('play-guide-me-off-note');
      await expect(note).toBeVisible({ timeout: 30_000 });
      await expect(note).toContainText('3 films cut');
      await note.getByTestId('play-guide-me-off-note-keep').click();
      await expect(note).toHaveCount(0);
      // The guide stays on.
      await expect(page.getByTestId('play-habit-nudge').first()).toBeVisible();
      // Answered once: not offered again after a reload.
      await page.reload();
      await dismissBlockingOverlays(page);
      await expect(page.getByTestId('play-habit-nudge').first()).toBeVisible({ timeout: 30_000 });
      await expect(page.getByTestId('play-guide-me-off-note')).toHaveCount(0);
    });

    test('Turn it off: the nudge goes, and stays off after a reload and in Profile', async ({
      page,
    }) => {
      // (The test server has no server storage, so nothing is pushed here; the synced copy is
      // covered by guide-me.test.ts, which saves the settings cache as pushed on a fresh install.)
      await seedThreeFilms(page);
      await openOn(page, surface, `${surface.film}?character=${CAST}`);
      const note = page.getByTestId('play-guide-me-off-note');
      await expect(note).toBeVisible({ timeout: 30_000 });
      await note.getByTestId('play-guide-me-off-note-turn-off').click();
      await expect(note).toHaveCount(0);
      await expect(page.getByTestId('play-habit-nudge')).toHaveCount(0);
      await page.reload();
      await dismissBlockingOverlays(page);
      await expect(page.getByTestId('play-campaign')).toBeVisible({ timeout: 30_000 });
      await expect(page.getByTestId('play-habit-nudge')).toHaveCount(0);
      await expect(page.getByTestId('play-guide-me-off-note')).toHaveCount(0);
      await openOn(page, surface, '/profile');
      await expect(page.getByTestId('play-guide-me-toggle')).not.toBeChecked({ timeout: 30_000 });
    });

    test('off: no nudge, no note; turned back on in Profile, the nudge returns', async ({
      page,
    }) => {
      await seedThreeFilms(page, { filmGuide: { guideMe: false } });
      await openOn(page, surface, `${surface.film}?character=${CAST}`);
      await expect(page.getByTestId('play-campaign')).toBeVisible({ timeout: 30_000 });
      // The hub's own next step is still there.
      await expect(page.getByTestId('play-campaign-steps')).toBeVisible();
      await expect(page.getByTestId('play-habit-nudge')).toHaveCount(0);
      await expect(page.getByTestId('play-guide-me-off-note')).toHaveCount(0);
      await openOn(page, surface, '/profile');
      const toggle = page.getByTestId('play-guide-me-toggle');
      await expect(toggle).not.toBeChecked({ timeout: 30_000 });
      await toggle.check();
      await expect(toggle).toBeChecked();
      await openOn(page, surface, `${surface.film}?character=${CAST}`);
      await expect(page.getByTestId('play-habit-nudge').first()).toBeVisible({ timeout: 30_000 });
    });

    for (const guided of [true, false]) {
      test(`Keep on Outfit: ${guided ? 'counts down to Short' : 'waits with a Go to Short button'}`, async ({
        page,
      }) => {
        await ensureFilmWorkspace(page);
        await seedSettingsCacheOnNextLoad(
          page,
          castSeed({
            ...(guided ? {} : { filmGuide: { guideMe: false } }),
            fitting: {
              compareTryOns: [
                {
                  promptId: 'e2e-guide-tryon',
                  galleryEntryId: 'e2e-guide-entry',
                  wardrobeId: 'custom-garment',
                  wardrobeLabel: 'Red dress',
                  imageUrl: PNG,
                },
              ],
            },
          })
        );
        await openOn(page, surface, `${surface.fitting}?character=${CAST}`);
        const keep = page.getByTestId('fitting-keep').first();
        await expect(keep).toBeVisible({ timeout: 30_000 });
        await keep.click();
        const banner = page.getByTestId('play-soft-advance');
        await expect(banner).toBeVisible({ timeout: 15_000 });
        await expect(banner).toHaveAttribute('data-guided', String(guided));
        if (guided) {
          await expect(banner).toContainText(/in \ds/);
          // The countdown moves on by itself.
          await expect(page).toHaveURL(/\/day/, { timeout: 15_000 });
        } else {
          await expect(banner).toContainText('Next: Short');
          await expect(banner).not.toContainText(/in \ds/);
          // Well past the guided countdown (3 s): still here, waiting for the click.
          await page.waitForTimeout(4_500);
          await expect(page).toHaveURL(/\/fitting/);
          await banner.getByTestId('play-soft-advance-go').click();
          await expect(page).toHaveURL(/\/day/, { timeout: 15_000 });
        }
      });

      test(`first cut on Short: ${guided ? 'the celebrate screen' : 'no celebrate screen, the next steps as buttons'}`, async ({
        page,
      }) => {
        test.setTimeout(120_000);
        await page.addInitScript(() => {
          class FakeMediaRecorder {
            state = 'inactive';
            ondataavailable: ((event: { data: Blob }) => void) | null = null;
            onstop: (() => void) | null = null;
            onerror: (() => void) | null = null;
            static isTypeSupported() {
              return true;
            }
            start() {
              this.state = 'recording';
              queueMicrotask(() =>
                this.ondataavailable?.({ data: new Blob([new Uint8Array([0, 0, 0, 1])], { type: 'video/webm' }) })
              );
            }
            stop() {
              this.state = 'inactive';
              queueMicrotask(() => this.onstop?.());
            }
            requestData() {}
          }
          // @ts-expect-error test shim
          window.MediaRecorder = FakeMediaRecorder;
          HTMLCanvasElement.prototype.captureStream = function captureStream() {
            return { getTracks: () => [{ stop() {}, kind: 'video', enabled: true }] } as unknown as MediaStream;
          };
        });
        page.on('download', download => void download.cancel().catch(() => undefined));
        const slots = ['morning', 'afternoon', 'evening', 'night'];
        await ensureFilmWorkspace(page);
        await seedSettingsCacheOnNextLoad(
          page,
          castSeed({
            ...(guided ? {} : { filmGuide: { guideMe: false } }),
            day: {
              stillsCharacterId: CAST,
              slots: slots.map(id => ({ id, label: id, location: 'kitchen', sceneHints: 'pours coffee' })),
              stills: slots.map(slotId => ({ slotId, status: 'completed', imageUrl: PNG })),
            },
          })
        );
        // Every still done and autocut asked for: Short cuts the film by itself (the starter path).
        await openOn(page, surface, `${surface.day}?character=${CAST}&autocut=1`);
        const celebrate = page.getByTestId('day-first-cut-celebrate');
        if (guided) {
          await expect(celebrate).toBeVisible({ timeout: 60_000 });
        } else {
          await expect(page.getByTestId('day-after-cut').first()).toBeVisible({ timeout: 60_000 });
          await expect(celebrate).toHaveCount(0);
        }
      });
    }
  });
}

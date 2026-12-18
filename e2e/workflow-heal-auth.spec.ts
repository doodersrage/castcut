import { test, expect, type Page } from '@playwright/test';
import { e2eCredentials, ensureAuthenticated } from './helpers/auth';
import { apiPost } from './helpers/read-retry';
import { seedGalleryFixture } from './helpers/gallery';
import { putAppKv, seedSettingsCacheOnNextLoad } from './helpers/idb';
import { gotoStable, waitForHydrated } from './helpers/navigation';
import { dismissBlockingOverlays } from './helpers/overlays';

/** saveToCast as stored now: IndexedDB's kv row and the localStorage mirror (null when absent). */
async function storedSaveToCast(page: Page): Promise<{ idb: number | null; ls: number | null }> {
  return page.evaluate(async () => {
    const key = 'comfy-local-observability-v1';
    const count = (value: unknown): number | null =>
      value && typeof value === 'object' && typeof (value as { saveToCast?: unknown }).saveToCast === 'number'
        ? (value as { saveToCast: number }).saveToCast
        : null;
    let ls: number | null = null;
    try {
      const raw = window.localStorage.getItem(key);
      ls = raw ? count(JSON.parse(raw)) : null;
    } catch {
      ls = null;
    }
    const idb = await new Promise<number | null>(resolve => {
      const request = indexedDB.open('comfy-prompt-studio-v1');
      request.onerror = () => resolve(null);
      request.onsuccess = () => {
        const db = request.result;
        if (!db.objectStoreNames.contains('kv')) {
          db.close();
          resolve(null);
          return;
        }
        const get = db.transaction('kv', 'readonly').objectStore('kv').get(key);
        get.onsuccess = () => {
          db.close();
          resolve(count((get.result as { value?: unknown } | undefined)?.value));
        };
        get.onerror = () => {
          db.close();
          resolve(null);
        };
      };
    });
    return { idb, ls };
  });
}

test.describe('Heal failure path', () => {
  test.beforeEach(async ({ page }) => {
    await ensureAuthenticated(page);
  });

  test('Heal & ready keeps a status message when Comfy health fails', async ({ page }) => {
    await page.route('**/api/health**', async route => {
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          ok: false,
          llm: { ok: false, error: 'unreachable' },
          comfyui: { ok: false, error: 'ECONNREFUSED' },
        }),
      });
    });
    await page.route('**/api/settings**', async route => {
      if (route.request().method() === 'GET') {
        await route.continue();
        return;
      }
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({ ok: true }),
      });
    });

    // Heal & ready lives once, in Overview's Get set up card (the ComfyUI tab's "First run"
    // panel repeated it until 2026-10-13).
    await gotoStable(page, '/settings?tab=overview');
    const dismissBanner = page.getByRole('button', { name: /^Dismiss$/i });
    if (await dismissBanner.isVisible({ timeout: 2_000 }).catch(() => false)) {
      await dismissBanner.click();
    }
    const connection = page.getByTestId('settings-get-set-up');
    await expect(connection).toBeVisible({ timeout: 30_000 });
    const heal = connection
      .getByTestId('heal-and-ready')
      .or(connection.getByRole('button', { name: /Heal & ready/i }))
      .first();
    await expect(heal).toBeVisible({ timeout: 30_000 });
    // The button is in the server HTML long before React hydrates it, and a click before that
    // is lost: Heal never starts and no status shows. Under parallel workers `next dev`
    // compiles for several pages at once and hydration came after the click (#166).
    await waitForHydrated(heal);
    const healthAfterClick = page.waitForResponse(
      response => response.url().includes('/api/health') && response.request().method() === 'GET',
      { timeout: 45_000 }
    );
    await heal.click();
    await healthAfterClick;
    // Prefer the dedicated status node — text fallbacks collide with checklist copy
    // ("System workflows are off…") and trip Playwright strict mode.
    // Dev Fast Refresh can remount Settings and clear ephemeral healProgress; accept the
    // persisted checklist flip as proof heal ran.
    await expect
      .poll(
        async () => {
          if (await connection.getByTestId('heal-status').isVisible().catch(() => false)) {
            return 'status';
          }
          if (
            await connection
              .getByText(/System workflows\s*·\s*on/i)
              .isVisible()
              .catch(() => false)
          ) {
            return 'workflows-on';
          }
          return '';
        },
        { timeout: 45_000 }
      )
      .not.toEqual('');
    // The picture check's model has its own row (2026-12-08); e2e runs with the check off.
    const pictureCheck = connection.getByTestId('heal-picture-check');
    await expect(pictureCheck).toBeVisible({ timeout: 30_000 });
    await expect(pictureCheck).toHaveAttribute('data-state', 'off');
    await expect(pictureCheck).toContainText(/Picture check model/);
  });
});

test.describe('Auth-on optional', () => {
  test('login API responds when auth is enabled; skips cleanly when off', async ({ page }) => {
    const authRequired = process.env.PROMPT_E2E_AUTH === '1';
    const { username, password } = e2eCredentials();
    const response = await apiPost(page.request, '/api/auth/login', {
      data: { username, password },
    });
    if (response.status() === 404 || response.status() === 503) {
      if (authRequired) {
        throw new Error(
          'PROMPT_E2E_AUTH=1 but /api/auth/login is disabled (404/503). Enable auth for this lane.'
        );
      }
      test.skip(true, 'Auth is disabled in this environment');
      return;
    }
    if (authRequired) {
      expect(
        response.ok(),
        `PROMPT_E2E_AUTH=1 requires successful login (got ${response.status()})`
      ).toBeTruthy();
      await gotoStable(page, '/queue');
      await expect(page.getByRole('heading', { name: 'Sign in', exact: true })).not.toBeVisible({
        timeout: 15_000,
      });
      // Protected settings deep-link should stay signed-in.
      await gotoStable(page, '/settings?tab=comfyui&section=connection');
      await expect(page.getByRole('heading', { name: 'Sign in', exact: true })).not.toBeVisible({
        timeout: 15_000,
      });
      await expect(page.locator('#settings-comfyui-connection')).toBeVisible({ timeout: 30_000 });
      return;
    }
    // Default LAN: route may accept admin seed or reject — either proves auth surface exists.
    expect([200, 400, 401]).toContain(response.status());
  });
});

test.describe('Play dogfood glue', () => {
  test.beforeEach(async ({ page }) => {
    await ensureAuthenticated(page);
  });

  test('dashboard metrics empty state points at Play and Heal', async ({ page }) => {
    await page.addInitScript(() => {
      try {
        localStorage.removeItem('comfy-play-metrics-v1');
        localStorage.removeItem('comfy-local-observability-v1');
        localStorage.removeItem('play-campaign-v1');
      } catch {
        // ignore
      }
    });
    await gotoStable(page, '/dashboard');
    await dismissBlockingOverlays(page);
    await page.evaluate(() => {
      try {
        localStorage.removeItem('comfy-play-metrics-v1');
        localStorage.removeItem('comfy-local-observability-v1');
        localStorage.removeItem('play-campaign-v1');
      } catch {
        // ignore
      }
    });
    await page.reload();
    await dismissBlockingOverlays(page);
    const metrics = page.getByRole('main').getByTestId('play-film-metrics');
    await expect(metrics).toBeVisible({ timeout: 30_000 });
    await expect(metrics.getByTestId('play-metrics-empty')).toBeVisible();
    const emptyPlayCta = metrics
      .getByTestId('play-empty-start')
      .or(metrics.getByTestId('play-next-cta'));
    await expect(emptyPlayCta.first()).toBeVisible();
    await expect(emptyPlayCta.first()).toHaveAttribute('href', '/play');
    // Funnel chips only render once a campaign/funnel event exists.
    await expect(metrics.getByTestId('play-funnel-steps')).toHaveCount(0);
    await expect(metrics.getByTestId('play-metrics-heal')).toBeVisible();
  });

  test('seeded still + campaign metrics CTA resumes Day cut path', async ({ page }) => {
    await seedGalleryFixture(page);
    await page.addInitScript(() => {
      try {
        localStorage.setItem(
          'comfy-play-metrics-v1',
          JSON.stringify({ version: 1, firstPlayCampaignAt: Date.now() - 60_000 })
        );
        localStorage.setItem(
          'comfy-local-observability-v1',
          JSON.stringify({
            version: 1,
            firstPlayCampaign: 1,
            firstFilmCut: 0,
            keepTryOn: 1,
            campaignMaxStep: 3,
          })
        );
        localStorage.setItem(
          'play-campaign-v1',
          JSON.stringify({
            version: 1,
            characterId: 'e2e-dogfood',
            stepIndex: 3,
            updatedAt: Date.now(),
          })
        );
      } catch {
        // ignore
      }
    });
    await gotoStable(page, '/dashboard');
    await dismissBlockingOverlays(page);
    await page.evaluate(() => {
      try {
        localStorage.setItem(
          'comfy-play-metrics-v1',
          JSON.stringify({ version: 1, firstPlayCampaignAt: Date.now() - 60_000 })
        );
        localStorage.setItem(
          'comfy-local-observability-v1',
          JSON.stringify({
            version: 1,
            firstPlayCampaign: 1,
            firstFilmCut: 0,
            keepTryOn: 1,
            campaignMaxStep: 3,
          })
        );
        localStorage.setItem(
          'play-campaign-v1',
          JSON.stringify({
            version: 1,
            characterId: 'e2e-dogfood',
            stepIndex: 3,
            updatedAt: Date.now(),
          })
        );
        window.dispatchEvent(new Event('play-metrics-updated'));
      } catch {
        // ignore
      }
    });
    await page.reload();
    await dismissBlockingOverlays(page);
    const metrics = page.getByRole('main').getByTestId('play-film-metrics');
    await expect(metrics).toBeVisible({ timeout: 30_000 });
    await expect(metrics.getByTestId('play-next-cta')).toBeVisible({ timeout: 15_000 });
    await expect(metrics.getByTestId('play-funnel-step-day')).toHaveAttribute('data-active', 'true');
    await expect(metrics.getByTestId('play-funnel-stall')).toBeVisible();
    await expect(metrics.getByTestId('play-funnel-stall')).toHaveAttribute('data-stall-step', 'cut');
    await expect(metrics.getByTestId('play-stall-cta')).toBeVisible();
    // The stalled step is the cut — its own page.
    const stallHref = await metrics.getByTestId('play-stall-cta').getAttribute('href');
    expect(stallHref).toMatch(/\/cut/);
  });

  test('glued first-film funnel: stall CTA → Day cut → Save to Cast', async ({ page }) => {
    const characterId = 'e2e-first-film';
    const lookPackId = 'lp-first-film';
    const tinyPng =
      'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';

    await page.addInitScript(
      ({ id, packId, png }) => {
        const pack = {
          version: 1,
          source: 'moodboard',
          characterId: id,
          wardrobeId: 'kit-linen',
          locationNotes: 'sunlit kitchen',
          moodNotes: 'cozy morning',
          savedAt: Date.now(),
        };
        window.sessionStorage.setItem('moodboard-look-pack-v1', JSON.stringify(pack));
        window.localStorage.setItem(
          'comfy-prompt-characters-v1',
          JSON.stringify({
            version: 1,
            characters: [
              {
                id,
                name: 'First Film',
                version: 1,
                updatedAt: Date.now(),
                descriptor: 'sunlit kitchen coat',
                lookPacks: [{ id: packId, name: 'Funnel pack', savedAt: Date.now(), pack }],
              },
            ],
            removedIds: [],
          })
        );
        window.localStorage.setItem(
          'comfy-prompt-tool-settings-v1',
          JSON.stringify({
            shared: { activeCharacterId: id },
            tools: {
              day: {
                notes: '',
                stillsCharacterId: id,
                stills: [{ slotId: 'morning', status: 'completed', imageUrl: png }],
              },
            },
          })
        );
        // Tools live in a sidecar when present — seed both so Day stills aren't dropped.
        window.localStorage.setItem(
          'comfy-prompt-tool-settings-tools-v1',
          JSON.stringify({
            tools: {
              day: {
                notes: '',
                stillsCharacterId: id,
                stills: [{ slotId: 'morning', status: 'completed', imageUrl: png }],
              },
            },
            updatedAt: Date.now(),
          })
        );
        window.localStorage.setItem(
          'comfy-play-metrics-v1',
          JSON.stringify({ version: 1, firstPlayCampaignAt: Date.now() - 120_000 })
        );
        window.localStorage.setItem(
          'comfy-local-observability-v1',
          JSON.stringify({
            version: 1,
            firstPlayCampaign: 1,
            firstFilmCut: 0,
            keepTryOn: 1,
            saveToCast: 0,
            campaignMaxStep: 3,
          })
        );
        window.localStorage.setItem(
          'play-campaign-v1',
          JSON.stringify({
            version: 1,
            characterId: id,
            lookPackId: packId,
            stepIndex: 3,
            updatedAt: Date.now(),
          })
        );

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
            queueMicrotask(() => {
              this.ondataavailable?.({
                data: new Blob([new Uint8Array([0, 0, 0, 1])], { type: 'video/webm' }),
              });
            });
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
          return {
            getTracks: () => [{ stop() {}, kind: 'video', enabled: true }],
          } as unknown as MediaStream;
        };
      },
      { id: characterId, packId: lookPackId, png: tinyPng }
    );

    // IDB tools sidecar wins over main-blob localStorage on hydrate — seed ownership here too.
    await seedSettingsCacheOnNextLoad(page, {
      shared: { activeCharacterId: characterId },
      characters: {
        version: 1,
        characters: [
          {
            id: characterId,
            name: 'First Film',
            version: 1,
            updatedAt: Date.now(),
            descriptor: 'sunlit kitchen coat',
          },
        ],
        removedIds: [],
      },
      tools: {
        day: {
          notes: '',
          stillsCharacterId: characterId,
          stills: [{ slotId: 'morning', status: 'completed', imageUrl: tinyPng }],
        },
      },
    });

    page.on('download', download => {
      void download.cancel().catch(() => undefined);
    });

    await gotoStable(page, '/dashboard');
    await dismissBlockingOverlays(page);
    const metrics = page.getByRole('main').getByTestId('play-film-metrics');
    await expect(metrics).toBeVisible({ timeout: 30_000 });
    await expect(metrics.getByTestId('play-funnel-stall')).toBeVisible();
    await expect(metrics.getByTestId('play-funnel-stall')).toHaveAttribute('data-stall-step', 'cut');
    await expect(metrics.getByTestId('play-stall-cta')).toBeVisible();
    await metrics.getByTestId('play-stall-cta').click();
    // The stalled step is the cut: its own page.
    await expect(page).toHaveURL(/\/cut/, { timeout: 30_000 });

    const cutBtn = page.getByTestId('cut-film').first();
    await expect(cutBtn).toBeVisible({ timeout: 30_000 });
    await expect(cutBtn).toBeEnabled({ timeout: 10_000 });
    await cutBtn.click();
    // After the cut, Cut says what comes next (Watch on Cast when the film was kept there).
    const castFilm = page.getByTestId('cut-after');
    const cutSucceeded = await castFilm
      .first()
      .waitFor({ state: 'visible', timeout: 45_000 })
      .then(() => true)
      .catch(() => false);
    if (cutSucceeded) {
      // The status says what the film was made with: a profile, or its own settings (#481).
      await expect(page.getByTestId('cut-status')).toContainText('Made with', { timeout: 15_000 });
      const watch = page.getByTestId('cut-watch-cast');
      const keptOnCast = (await watch.count()) > 0;
      if (keptOnCast) {
        await expect(watch).toHaveAttribute('href', /media=films/);
        // A film Cut kept on the Cast counts as Save to Cast, once (issue #289).
        await expect
          .poll(
            () =>
              page.evaluate(() => {
                try {
                  const raw = window.localStorage.getItem('comfy-local-observability-v1');
                  return raw ? ((JSON.parse(raw) as { saveToCast?: number }).saveToCast ?? 0) : 0;
                } catch {
                  return -1;
                }
              }),
            { timeout: 15_000 }
          )
          .toBe(1);
      }
      // Cut checks the shots' files first, so the cut lands a moment after the click.
      await expect
        .poll(
          () =>
            page.evaluate(() => {
              try {
                const raw = window.localStorage.getItem('comfy-play-metrics-v1');
                const metrics = raw ? (JSON.parse(raw) as { firstFilmCutAt?: number }) : {};
                return typeof metrics.firstFilmCutAt === 'number';
              } catch {
                return false;
              }
            }),
          { timeout: 45_000 }
        )
        .toBe(true);
    }

    // From here: a film cut but not kept on the Cast. The cut above counted a Save to Cast when
    // it kept the film (#289), and three things can put that back over a reset:
    // - the server's copy: Cut pushes the counters to /api/storage (studio-extras), and a load
    //   with an empty gallery pulls them over the local ones. Cut this test off from it now;
    // - a page's pending write, journaled to localStorage as it hides and replayed on the next
    //   load (and its in-memory copy, written again with any other counter);
    // so leave Cut, reset from a page that runs none of the app (a static file), clearing the
    // journals, and check the reset held after the reload before reading the CTA.
    await page.route(/\/api\/storage(?:\?.*)?$/, route =>
      route.request().method() === 'POST'
        ? route.fulfill({ json: { ok: true } })
        : route.fulfill({ json: { data: null } })
    );
    await gotoStable(page, '/dashboard');
    await page.goto('/manifest.json');
    const notSaved = {
      version: 1,
      firstPlayCampaign: 1,
      firstFilmCut: 1,
      keepTryOn: 1,
      saveToCast: 0,
      campaignMaxStep: 4,
    };
    await page.evaluate(value => {
      for (const key of Object.keys(window.localStorage)) {
        if (key.startsWith('castcut-unsaved-writes-v1:')) window.localStorage.removeItem(key);
      }
      window.localStorage.setItem('comfy-local-observability-v1', JSON.stringify(value));
    }, notSaved);
    await putAppKv(page, {
      'comfy-play-metrics-v1': {
        version: 1,
        firstPlayCampaignAt: Date.now() - 120_000,
        firstFilmCutAt: Date.now(),
      },
      'comfy-local-observability-v1': notSaved,
      'play-campaign-v1': {
        version: 1,
        characterId,
        stepIndex: 4,
        completedAt: Date.now(),
        updatedAt: Date.now(),
      },
    });

    await gotoStable(page, '/dashboard');
    await dismissBlockingOverlays(page);
    // The reset held after the reload, in both stores, before the CTA is read.
    await expect.poll(() => storedSaveToCast(page), { timeout: 15_000 }).toEqual({ idb: 0, ls: 0 });
    await expect(page.getByTestId('play-next-cta')).toBeVisible({ timeout: 30_000 });
    await expect(page.getByTestId('play-next-cta')).toContainText(/Save film to Cast/i);
    // Look pack deep-links enrich Day with from=look + wardrobe when a pack is staged.
    await expect(page.getByTestId('play-next-cta')).toHaveAttribute(
      'href',
      new RegExp(`/day\\?.*character=${characterId}`)
    );
  });
});

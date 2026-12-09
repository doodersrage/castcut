import { test, expect, type Page } from '@playwright/test';
import { ensureAuthenticated } from './helpers/auth';
import { seedSettingsCacheOnNextLoad } from './helpers/idb';
import { gotoStable } from './helpers/navigation';
import { dismissBlockingOverlays } from './helpers/overlays';
import { isolateServerStorage } from './helpers/storage';
import { FAKE_COMFY_URL, isClipJob, allowOnTestServer, startFakeComfyUi } from './helpers/fake-comfyui';

/**
 * A server run animates a talking shot, and the clip lands (2026-12-08). Since a5fa2f82 the server
 * animates a run's kept takes itself (run-animate-server.ts); it imported a helper from a
 * 'use client' file, which Next swaps for a stub on the server ("Attempted to call
 * comfyInputFileOfViewUrl() from the server"), so every talking clip of a server run failed to
 * queue — 10 of 39 on 4–6 Dec — and each shot quietly showed its still. Seeded: a kept take with a
 * line, its Cast with a kept voice, clips on MiniMax-H3 (the path that reads the line first), a
 * stand-in ComfyUI. And a clip that fails is never silent: why in What it did, and its shot marked
 * "Clip failed, showing the still".
 */

test.beforeEach(async ({ page }) => {
  await isolateServerStorage(page);
  await ensureAuthenticated(page);
});

const CAST = 'e2e-run-clip';
const SCENE = 'e2e-run-clip-scene';
const TAKE = 'e2e-run-clip-take';

/** The kept take as the page stored it ("clip|failed" of its clipUrl and clipFailed). */
async function storedKeptTake(page: Page): Promise<string> {
  const tool = await page
    .evaluate(
      () =>
        new Promise<string>(resolve => {
          const request = indexedDB.open('comfy-prompt-studio-v1');
          request.onerror = () => resolve('');
          request.onsuccess = () => {
            const db = request.result;
            if (!db.objectStoreNames.contains('kv')) {
              db.close();
              resolve('');
              return;
            }
            const get = db
              .transaction('kv', 'readonly')
              .objectStore('kv')
              .get('comfy-prompt-tool-settings-tools-v1');
            get.onsuccess = () => {
              db.close();
              resolve(JSON.stringify(get.result?.value?.tools?.scene ?? {}));
            };
            get.onerror = () => {
              db.close();
              resolve('');
            };
          };
        })
    )
    .catch(() => '');
  const scene = (JSON.parse(tool || '{}').scenes ?? []).find(
    (entry: { id: string }) => entry.id === SCENE
  ) as { keptTakeId?: string; takes?: Array<{ id: string; clipUrl?: string; clipFailed?: string }> };
  const kept = scene?.takes?.find(take => take.id === scene.keptTakeId);
  return `${kept?.clipUrl ? 'clip' : 'none'}|${kept?.clipFailed ?? '-'}`;
}

/** The page's Gallery's clips (a video made from a still): "tool/derivedKind/status". */
async function clipEntriesOfTake(page: Page): Promise<string[]> {
  return page
    .evaluate(
      take =>
        new Promise<string[]>(resolve => {
          const request = indexedDB.open('comfy-prompt-studio-v1');
          request.onerror = () => resolve([]);
          request.onsuccess = () => {
            const db = request.result;
            if (!db.objectStoreNames.contains('galleryEntries')) {
              db.close();
              resolve([]);
              return;
            }
            const all = db.transaction('galleryEntries', 'readonly').objectStore('galleryEntries').getAll();
            all.onsuccess = () => {
              db.close();
              const rows = (all.result ?? []) as Array<Record<string, unknown>>;
              resolve(
                rows
                  .filter(row => row.promptId !== take && row.derivedKind === 'i2v')
                  .map(row => `${row.tool}/${row.derivedKind}/${row.status}`)
              );
            };
            all.onerror = () => {
              db.close();
              resolve([]);
            };
          };
        }),
      TAKE
    )
    .catch(() => []);
}

async function seedTalkingRun(page: Page, comfyUrl: string) {
  await seedSettingsCacheOnNextLoad(
    page,
    {
      shared: { activeCharacterId: CAST },
      characters: {
        version: 1,
        characters: [
          {
            id: CAST,
            name: 'Clip Run',
            version: 1,
            updatedAt: Date.now(),
            descriptor: 'a woman in her thirties with short dark hair',
            traits: { sex: 'woman' },
            ipAdapter: { imageFilename: 'e2e-run-clip.png', imageUrl: '/icon.svg' },
            voice: { sample: 'e2e-run-clip-voice.wav' },
          },
        ],
        removedIds: [],
      },
      comfyUi: { apiUrl: comfyUrl },
      tools: {
        video: { dayClips: 'h3' },
        scene: {
          isolateSubject: false,
          scenes: [
            {
              id: SCENE,
              castId: CAST,
              name: 'Kitchen',
              slot: {
                id: 'morning',
                label: 'Kitchen',
                location: 'small kitchen',
                sceneHints: 'pours coffee at the counter',
                line: 'Tea, then.',
              },
              dayMood: 'everyday',
              takes: [
                {
                  id: TAKE,
                  promptId: TAKE,
                  imageUrl: '/api/comfyui/view?filename=kept.png&subfolder=&type=output',
                  at: 2,
                },
              ],
              keptTakeId: TAKE,
              createdAt: 1,
              updatedAt: 1,
            },
          ],
          activeSceneId: SCENE,
          stillsCharacterId: CAST,
          dayMood: 'everyday',
          run: {
            // Its own each time: the server keeps a run's record by its id.
            id: `run-clip-${Date.now()}`,
            castId: CAST,
            label: 'Clip run',
            items: [{ sceneId: SCENE, include: true }],
            maxTakes: 4,
            maxMinutes: 60,
            skipKept: true,
            onServer: true,
            auto: { keep: true, redo: 0, animate: true },
            state: 'prepared',
            position: 0,
            log: [],
            createdAt: 1,
            updatedAt: 1,
          },
        },
      },
    },
    { once: true }
  );
  await gotoStable(page, `/script?character=${CAST}`);
  await dismissBlockingOverlays(page);
  await expect(page.getByTestId('scene-run-state')).toContainText('Ready · 0 of 1 done', {
    timeout: 60_000,
  });
  await page.getByTestId('scene-run-start').click();
  await expect(page.getByTestId('scene-run-state')).toHaveAttribute('data-state', 'done', {
    timeout: 180_000,
  });
}

test('a server run animates a talking shot: the clip lands on its kept take, nothing marked failed', async ({
  page,
}) => {
  const fake = await startFakeComfyUi({ renderMs: 300, port: Number(new URL(FAKE_COMFY_URL).port) });
  await allowOnTestServer(page, fake.url);
  try {
    await seedTalkingRun(page, fake.url);
    // The clip was queued on ComfyUI (the 'use client' stub threw before it ever was).
    expect(fake.jobs.filter(isClipJob)).toHaveLength(1);
    const controls = page.getByTestId('scene-run-controls');
    await expect(controls.locator('[data-event="landed"]')).toContainText('animated');
    // (Flagged only as its drift couldn't be checked: no vision model in a test.)
    await expect(controls).not.toContainText('clip failed');
    await expect(controls.locator('[data-event="clip-failed"]')).toHaveCount(0);
    await expect(controls).not.toContainText('Attempted to call');
    await expect.poll(() => storedKeptTake(page), { timeout: 60_000 }).toBe('clip|-');
    // Filed in the page's Gallery as a page run's clip is (2026-12-08): a video of its still.
    await expect
      .poll(() => clipEntriesOfTake(page), { timeout: 60_000 })
      .toEqual(['video/i2v/completed']);

    // On Shot: its kept take plays the clip, no "Clip failed" mark.
    await gotoStable(page, `/scene?character=${CAST}&scene=${SCENE}`);
    await dismissBlockingOverlays(page);
    const take = page.locator(`[data-testid="scene-take"][data-take="${TAKE}"]`);
    await expect(take).toBeVisible({ timeout: 60_000 });
    await expect(page.getByTestId('scene-take-clip-failed-0')).toHaveCount(0);
  } finally {
    await fake.close();
  }
});

test('a server run whose clip fails: why in What it did, and the shot says "Clip failed, showing the still"', async ({
  page,
}) => {
  const fake = await startFakeComfyUi({ renderMs: 300, port: Number(new URL(FAKE_COMFY_URL).port) });
  await allowOnTestServer(page, fake.url);
  fake.control.failClips = 'SaveVideo 12: encoder gave up';
  try {
    await seedTalkingRun(page, fake.url);
    expect(fake.jobs.filter(isClipJob)).toHaveLength(1);
    const controls = page.getByTestId('scene-run-controls');
    const line = page.getByTestId(`scene-run-clip-failed-${SCENE}`);
    await expect(line).toContainText(
      'Kitchen: clip failed: ComfyUI failed it — SaveVideo 12: encoder gave up; showing the still'
    );
    await expect(controls.locator('[data-event="failed"]')).toContainText('clip failed');
    await expect
      .poll(() => storedKeptTake(page), { timeout: 60_000 })
      .toBe('none|ComfyUI failed it — SaveVideo 12: encoder gave up');

    // On Shot: its kept take is marked, with why in its accessible text.
    await gotoStable(page, `/scene?character=${CAST}&scene=${SCENE}`);
    await dismissBlockingOverlays(page);
    const mark = page.getByTestId('scene-take-clip-failed-0');
    await expect(mark).toContainText('Clip failed, showing the still', { timeout: 60_000 });
    await expect(mark).toHaveAttribute('data-reason', /encoder gave up/);
    await expect(page.getByTestId('scene-take-show-0')).toHaveAttribute(
      'aria-label',
      /clip failed, showing the still: ComfyUI failed it/
    );
  } finally {
    await fake.close();
  }
});

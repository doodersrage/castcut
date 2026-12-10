import { test, expect, type Page } from '@playwright/test';
import { ensureAuthenticated } from './helpers/auth';
import { seedSettingsCacheOnNextLoad } from './helpers/idb';
import { gotoStable } from './helpers/navigation';
import { dismissBlockingOverlays } from './helpers/overlays';
import { isolateServerStorage } from './helpers/storage';
import { FAKE_COMFY_URL, isClipJob, startFakeComfyUi } from './helpers/fake-comfyui';

/**
 * A shot with no line whose clip talked on every try (the user's decision, 2026-12-08): the run
 * set the clip aside on its kept take and shows the still; the shot says "Clip talked on every
 * try — showing the still"; the run's To check lists it as "talked on every try" with one click
 * to use the clip anyway (back as its clip, marked as talking for Cut) or make another (a run of
 * that shot, on the server). Seeded as a run left it — the same record on both paths
 * (src/lib/day/run-record-parity.test.ts) — with a stand-in ComfyUI.
 */

test.beforeEach(async ({ page }) => {
  await isolateServerStorage(page);
  await ensureAuthenticated(page);
});

const CAST = 'e2e-talked';
const SCENE = 'e2e-talked-scene';
const TAKE = 'e2e-talked-take';
const TALKED_CLIP = '/api/comfyui/view?filename=talked.mp4&subfolder=&type=output';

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
  ) as {
    keptTakeId?: string;
    takes?: Array<{
      id: string;
      clipUrl?: string;
      rejectedClip?: { reason?: string };
      clipTalks?: { atSec?: number };
    }>;
  };
  const kept = scene?.takes?.find(take => take.id === scene.keptTakeId);
  return `${kept?.clipUrl ? 'clip' : 'none'}|${kept?.rejectedClip?.reason ?? '-'}|${
    kept?.clipTalks ? (kept.clipTalks.atSec ?? 'talks') : '-'
  }`;
}

async function seedTalkedRun(page: Page, comfyUrl: string) {
  await seedSettingsCacheOnNextLoad(
    page,
    {
      shared: { activeCharacterId: CAST },
      characters: {
        version: 1,
        characters: [
          {
            id: CAST,
            name: 'Talked',
            version: 1,
            updatedAt: Date.now(),
            descriptor: 'a woman in her thirties with short dark hair',
            traits: { sex: 'woman' },
            ipAdapter: { imageFilename: 'e2e-talked.png', imageUrl: '/icon.svg' },
          },
        ],
        removedIds: [],
      },
      comfyUi: { apiUrl: comfyUrl },
      tools: {
        scene: {
          isolateSubject: false,
          scenes: [
            {
              id: SCENE,
              castId: CAST,
              name: 'Window',
              slot: {
                id: 'morning',
                label: 'Window',
                location: 'small kitchen',
                sceneHints: 'looks out of the window',
              },
              dayMood: 'everyday',
              takes: [
                {
                  id: TAKE,
                  promptId: TAKE,
                  imageUrl: '/api/comfyui/view?filename=kept.png&subfolder=&type=output',
                  rejectedClip: {
                    clipUrl: TALKED_CLIP,
                    clipPromptId: 'e2e-talked-clip',
                    reason: 'talked',
                    talksAtSec: 1.5,
                    at: 3,
                  },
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
            id: `run-talked-${Date.now()}`,
            castId: CAST,
            label: 'Talked run',
            items: [{ sceneId: SCENE, include: true }],
            maxTakes: 4,
            maxMinutes: 60,
            skipKept: true,
            onServer: true,
            auto: { keep: true, redo: 0, animate: true },
            state: 'done',
            position: 1,
            outcomes: { [SCENE]: 'landed' },
            flagged: { [SCENE]: 'talked on every try' },
            log: [
              {
                at: 3,
                sceneId: SCENE,
                event: 'flagged',
                detail: 'Window: talked on every try — showing the still; the clip is kept to check',
              },
            ],
            createdAt: 1,
            updatedAt: 3,
          },
        },
      },
    },
    { once: true }
  );
}

test('a clip that talked on every try: the shot shows the still and says so; To check’s Use the clip anyway puts it back', async ({
  page,
}) => {
  await seedTalkedRun(page, FAKE_COMFY_URL);
  await gotoStable(page, `/scene?character=${CAST}&scene=${SCENE}`);
  await dismissBlockingOverlays(page);
  await expect(page.getByTestId('scene-take-clip-talked-0')).toContainText(
    'Clip talked on every try — showing the still',
    { timeout: 60_000 }
  );
  await expect(page.getByTestId('scene-take-show-0')).toHaveAttribute(
    'aria-label',
    /clip talked on every try — showing the still/
  );
  expect(await storedKeptTake(page)).toBe('none|talked|-');

  await gotoStable(page, `/script?character=${CAST}`);
  await dismissBlockingOverlays(page);
  const flagged = page.getByTestId('scene-run-flagged');
  await expect(flagged).toContainText('talked on every try', { timeout: 60_000 });
  const use = page.getByTestId(`scene-run-talked-use-${SCENE}`);
  await expect(page.getByTestId(`scene-run-talked-another-${SCENE}`)).toBeEnabled();
  // Keyboard: focused and pressed.
  await use.focus();
  await page.keyboard.press('Enter');
  await expect.poll(() => storedKeptTake(page), { timeout: 30_000 }).toBe('clip|-|1.5');
  await expect(page.getByTestId('scene-run-flagged')).toHaveCount(0);
});

test('a clip that talked on every try: To check’s Make another animates the shot again on the server', async ({
  page,
}) => {
  const fake = await startFakeComfyUi({ renderMs: 300, port: Number(new URL(FAKE_COMFY_URL).port) });
  try {
    await seedTalkedRun(page, fake.url);
    await gotoStable(page, `/script?character=${CAST}`);
    await dismissBlockingOverlays(page);
    await expect(page.getByTestId('scene-run-flagged')).toContainText('talked on every try', {
      timeout: 60_000,
    });
    await page.getByTestId(`scene-run-talked-another-${SCENE}`).click();
    await expect(page.getByTestId('scene-run-state')).toHaveAttribute('data-state', 'done', {
      timeout: 180_000,
    });
    expect(fake.jobs.filter(isClipJob).length).toBeGreaterThanOrEqual(1);
    // A new clip on the take (the stand-in's clip isn't heard talking); the old one let go.
    await expect.poll(() => storedKeptTake(page), { timeout: 60_000 }).toMatch(/^clip\|-\|/);
  } finally {
    await fake.close();
  }
});

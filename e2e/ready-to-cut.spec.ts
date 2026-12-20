import { test, expect, type Page } from '@playwright/test';
import { ensureAuthenticated } from './helpers/auth';
import { seedSettingsCacheOnNextLoad } from './helpers/idb';
import { gotoStable } from './helpers/navigation';
import { dismissBlockingOverlays } from './helpers/overlays';
import { isolateServerStorage } from './helpers/storage';
import { FAKE_COMFY_URL, allowOnTestServer, startFakeComfyUi } from './helpers/fake-comfyui';
import { routeBaseVoices } from './helpers/fake-narration';
import { apiGet } from './helpers/read-retry';

/**
 * Stage 1 item 4, "Ready to cut" (2026-12-07): voices given before an episode run — heard before
 * it starts when the run makes talking clips, else on the started run — and the Ready to cut
 * banner. READY_TO_CUT_SHOTS=<dir> saves screenshots there.
 */

// The gallery service worker answers /api/comfyui/view itself: the voices' WAVs are routed here.
test.use({ serviceWorkers: 'block' });

test.beforeEach(async ({ page }) => {
  await isolateServerStorage(page);
  await ensureAuthenticated(page);
});

const SHOTS = process.env.READY_TO_CUT_SHOTS;
async function shot(page: Page, name: string, target?: ReturnType<Page['getByTestId']>) {
  if (!SHOTS) return;
  if (target) {
    await target.scrollIntoViewIfNeeded();
    // The page fades sections in: wait for it to settle before the picture.
    await page.waitForTimeout(600);
    await target.screenshot({ path: `${SHOTS}/${name}.png`, animations: 'disabled' });
  }
  else await page.screenshot({ path: `${SHOTS}/${name}.png`, fullPage: true });
}

const LEAD = 'e2e-voices-lead';
const ROB = 'e2e-voices-rob';
const people = () => ({
  version: 1,
  characters: [
    {
      id: LEAD,
      name: 'Mara Quill',
      version: 1,
      updatedAt: Date.now(),
      descriptor: 'a woman in her thirties with short dark hair',
      traits: { sex: 'woman' },
      ipAdapter: { imageFilename: 'e2e-voices.png', imageUrl: '/icon.svg' },
    },
    {
      id: ROB,
      name: 'Rob',
      version: 1,
      updatedAt: Date.now(),
      descriptor: 'a man in his forties',
      traits: { sex: 'man' },
    },
  ],
  removedIds: [],
});

/** A Scene of Mara's with a talking clip made before she had a voice (her Cast note's cause). */
function sceneTool() {
  const slot = { id: 'evening', label: 'Evening', location: 'cafe', line: 'We were never here.' };
  return {
    isolateSubject: false,
    scenes: [
      {
        id: 'e2e-voices-old',
        castId: LEAD,
        name: 'Old clip',
        slot,
        dayMood: 'everyday',
        takes: [
          { id: 't1', promptId: 't1', imageUrl: '/icon.svg?t=1', clipUrl: '/e2e-old.mp4', at: 1 },
        ],
        keptTakeId: 't1',
        createdAt: 1,
        updatedAt: 1,
      },
    ],
  };
}

/** ComfyUI on the page: queued jobs taken, pictures a 1×1 PNG (a WAV route of a spec wins). */
async function stubComfy(page: Page) {
  const png = Buffer.from(
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==',
    'base64'
  );
  let n = 0;
  await page.context().route(/\/api\/comfyui(?:\/|\?|$)/, async route => {
    const request = route.request();
    const path = new URL(request.url()).pathname.replace(/\/$/, '');
    if (request.method() === 'POST' && path === '/api/comfyui') {
      n += 1;
      return route.fulfill({ json: { ok: true, promptId: `e2e-voices-${n}`, comfyUrl: FAKE_COMFY_URL } });
    }
    if (path === '/api/comfyui/upload') {
      return route.fulfill({ json: { name: `e2e-upload-${Date.now()}.png`, subfolder: '', type: 'input' } });
    }
    if (path.startsWith('/api/comfyui/view')) {
      return route.fulfill({ status: 200, contentType: 'image/png', body: png });
    }
    if (path.startsWith('/api/comfyui/object-info')) {
      return route.fulfill({ status: 502, json: { error: 'e2e: no ComfyUI' } });
    }
    return route.continue();
  });
}

const SOURCE = (title: string) => `Title: ${title}

INT. CAFE - NIGHT

Mara Quill wipes the counter.

MARA QUILL
We're closed.

ROB
I know.

EXT. PIER - NIGHT

ROB
Walk with me.
`;

/** The autopilot's steps on the server (no page), then its review point opened from the notice. */
async function autopilotAtReviewPoint(page: Page, animate: 'lines' | 'none'): Promise<string> {
  const started = await page.request.post('/api/script-episode/autopilot', {
    data: {
      action: 'start',
      castId: LEAD,
      source: SOURCE(`The Spare Key ${animate} ${Date.now()}`),
      pilot: { makeCast: false, redo: 0, animate, cutWhenDone: false },
      cast: [
        { id: LEAD, name: 'Mara Quill', sex: 'woman' },
        { id: ROB, name: 'Rob', sex: 'man' },
      ],
      inUse: [],
      adult: false,
      llmEnabled: false,
    },
  });
  expect(started.ok()).toBe(true);
  const { job } = (await started.json()) as { job: { id: string } };
  await expect
    .poll(async () => (await jobOf(page, job.id))?.status, { timeout: 30_000 })
    .toBe('ready');
  await gotoStable(page, `/script?character=${LEAD}&autopilot=${job.id}`);
  await dismissBlockingOverlays(page);
  await expect(page.getByTestId('script-autopilot-review')).toContainText('is ready to render', {
    timeout: 60_000,
  });
  return job.id;
}

async function jobOf(page: Page, id: string) {
  const response = await apiGet(page.request, `/api/script-episode/autopilot?id=${id}`);
  return ((await response.json()) as { job?: { status?: string; voices?: unknown[] } }).job;
}

/** The started run, cancelled: nothing renders on after the test. */
async function cancelRun(page: Page) {
  const runId = await page.evaluate(
    () =>
      new Promise<string>(resolve => {
        const request = indexedDB.open('comfy-prompt-studio-v1');
        request.onerror = () => resolve('');
        request.onsuccess = () => {
          const db = request.result;
          const get = db
            .transaction('kv', 'readonly')
            .objectStore('kv')
            .get('comfy-prompt-tool-settings-tools-v1');
          get.onsuccess = () => {
            db.close();
            resolve(String(get.result?.value?.tools?.scene?.run?.id ?? ''));
          };
          get.onerror = () => {
            db.close();
            resolve('');
          };
        };
      })
  );
  if (runId) await page.request.post('/api/scene-runs/server', { data: { runId, action: 'cancel' } });
}

/** The kept voice plays: its WAV loads and has a length. */
async function voicePlays(page: Page, castId: string): Promise<number> {
  return page.getByTestId(`script-autopilot-voice-${castId}`).locator('audio').evaluate(
    element =>
      new Promise<number>(resolve => {
        const audio = element as HTMLAudioElement;
        const done = () => resolve(Number.isFinite(audio.duration) ? audio.duration : 0);
        audio.addEventListener('loadedmetadata', done, { once: true });
        audio.addEventListener('error', () => resolve(-1), { once: true });
        audio.preload = 'metadata';
        audio.load();
      })
  );
}

test('a run that makes talking clips: the new voices are heard before it starts; Start the run (keyboard) starts it', async ({
  page,
}) => {
  const fake = await startFakeComfyUi({ renderMs: 400 });
  await allowOnTestServer(page, fake.url);
  await stubComfy(page);
  const read = await routeBaseVoices(page);
  await seedSettingsCacheOnNextLoad(page, {
    shared: { activeCharacterId: LEAD },
    characters: people(),
    comfyUi: { apiUrl: fake.url },
    tools: { scene: sceneTool() },
  }, { once: true });
  const jobId = await autopilotAtReviewPoint(page, 'lines');
  await page.getByTestId('script-autopilot-go').click();

  const list = page.getByTestId('script-autopilot-voices');
  await expect(list).toBeVisible({ timeout: 60_000 });
  // Each base voice read once, on its own introduction line.
  expect(read.length).toBe(2);
  for (const [id, name] of [
    [LEAD, 'Mara Quill'],
    [ROB, 'Rob'],
  ] as const) {
    const item = page.getByTestId(`script-autopilot-voice-${id}`);
    await expect(item).toContainText(name);
    await expect(item.getByRole('button', { name: 'Hear other voices' })).toBeVisible();
    await expect(item.getByRole('button', { name: 'Use my own recording' })).toBeVisible();
    expect(await voicePlays(page, id)).toBeGreaterThan(0.1);
  }
  // One Start: the review point's own button is gone while the voices wait.
  await expect(page.getByRole('button', { name: 'Start the run' })).toHaveCount(1);
  await expect(page.getByTestId('script-autopilot-go')).toHaveCount(0);
  await expect(list).toContainText('2 Cast members were given a voice');
  await expect(list).toContainText('then start the run');
  await expect(page.getByTestId('script-autopilot')).toHaveCount(0);
  // Rob has no picture: auditions can't run, and the list says why in words.
  const robAudition = page
    .getByTestId(`script-autopilot-voice-${ROB}`)
    .getByRole('button', { name: 'Hear other voices' });
  await expect(robAudition).toBeDisabled();
  await expect(page.getByTestId(`script-autopilot-voice-${ROB}`).getByTestId('cast-voice-needs-picture')).toHaveText(
    'Needs a picture of them first'
  );
  await expect(
    page.getByTestId(`script-autopilot-voice-${LEAD}`).getByTestId('cast-voice-needs-picture')
  ).toHaveCount(0);
  // The wait reached the server (the notice names them if the page goes).
  await expect.poll(async () => (await jobOf(page, jobId))?.voices?.length).toBe(2);
  await shot(page, 'voices-before-run', page.getByTestId('script-autopilot-panel'));

  // Keyboard: Tab from the last member's controls reaches Start the run; Enter starts it.
  await page
    .getByTestId(`script-autopilot-voice-${ROB}`)
    .getByRole('button', { name: 'Use my own recording' })
    .focus();
  const start = page.getByTestId('script-autopilot-voices-start');
  for (let i = 0; i < 12; i += 1) {
    if (await start.evaluate(element => element === document.activeElement)) break;
    await page.keyboard.press('Tab');
  }
  await expect(start).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(page.getByTestId('script-autopilot')).toContainText('The run has started', {
    timeout: 60_000,
  });
  await expect(list).toHaveCount(0);
  await expect.poll(async () => (await jobOf(page, jobId))?.status).toBe('started');
  await cancelRun(page);

  // Mara had a talking clip made before, without a voice: her Cast page says so.
  await gotoStable(page, `/characters/${LEAD}`);
  await dismissBlockingOverlays(page);
  await page.getByRole('tab', { name: 'Character bible' }).click();
  await page.getByTestId('cast-bible-jump-voice').click();
  const note = page.getByTestId('cast-voice-given-note');
  await expect(note).toContainText(/Voice given on .+ for The Spare Key lines/, { timeout: 30_000 });
  await expect(note).toContainText('Clips made before this may sound different.');
  await shot(page, 'cast-voice-note', page.getByTestId('cast-voice-section'));
  await fake.close();
});

test('a stills-only run starts at once; the new voices are listed on its panel', async ({ page }) => {
  const fake = await startFakeComfyUi({ renderMs: 400 });
  await allowOnTestServer(page, fake.url);
  await stubComfy(page);
  await routeBaseVoices(page);
  await seedSettingsCacheOnNextLoad(page, {
    shared: { activeCharacterId: LEAD },
    characters: people(),
    comfyUi: { apiUrl: fake.url },
    tools: { scene: sceneTool() },
  }, { once: true });
  const jobId = await autopilotAtReviewPoint(page, 'none');
  await page.getByTestId('script-autopilot-go').click();
  await expect(page.getByTestId('script-autopilot')).toContainText('The run has started', {
    timeout: 60_000,
  });
  const list = page.getByTestId('script-autopilot-voices');
  await expect(list).toBeVisible();
  await expect(list).toContainText('The run has started (stills only)');
  await expect(page.getByTestId(`script-autopilot-voice-${LEAD}`)).toContainText('Mara Quill');
  await expect(page.getByTestId(`script-autopilot-voice-${ROB}`)).toContainText('Rob');
  await expect(page.getByTestId('script-autopilot-voices-start')).toHaveCount(0);
  expect(await voicePlays(page, ROB)).toBeGreaterThan(0.1);
  await expect.poll(async () => (await jobOf(page, jobId))?.status).toBe('started');
  // It never waited: the server was never told of voices to choose.
  expect((await jobOf(page, jobId))?.voices).toBeUndefined();
  await shot(page, 'voices-on-run', page.getByTestId('script-autopilot-panel'));
  await page.getByTestId('script-autopilot-voices-done').click();
  await expect(list).toHaveCount(0);
  await cancelRun(page);
  await fake.close();
});

test('Ready to cut: the banner on other pages, Cut it now opens Cut, hidden there, Not now hides it', async ({
  page,
}) => {
  const mark = {
    id: 'e2e-ready-run',
    status: 'ready',
    castId: LEAD,
    scriptId: 'e2e-ready-script',
    label: 'The Spare Key',
    coverage: { total: 12, ahead: 10, left: { noVoice: 1, unbuilt: 1, failed: 0 } },
    estimate: { seconds: 240, filmSec: 90, cues: 2, pageLines: 2 },
    startedAt: Date.now() - 60_000,
    updatedAt: Date.now(),
    readyAt: Date.now(),
  };
  // The server's answer for a run done with "cut when done" (cut-ready-server.ts listCutReadyMarks).
  await page.route(/\/api\/film\/ready-to-cut(?:\?.*)?$/, route =>
    route.request().method() === 'GET'
      ? route.fulfill({ json: { marks: [mark] } })
      : route.fulfill({ json: { cleared: 0 } })
  );
  await seedSettingsCacheOnNextLoad(page, {
    shared: { activeCharacterId: LEAD },
    characters: people(),
  });
  await gotoStable(page, `/script?character=${LEAD}`);
  await dismissBlockingOverlays(page);
  const banner = page.getByTestId('ready-to-cut-banner');
  await expect(banner).toBeVisible({ timeout: 30_000 });
  await expect(banner).toContainText('The Spare Key');
  await expect(page.getByTestId('ready-to-cut-detail')).toContainText(
    'read ahead: 10 of 12 lines; 2 left to the page'
  );
  await shot(page, 'ready-to-cut-banner', banner);

  // Keyboard: Tab from the top of the page reaches Cut it now.
  const now = page.getByTestId('ready-to-cut-now');
  await page.locator('body').focus();
  let reached = false;
  for (let i = 0; i < 60 && !reached; i += 1) {
    await page.keyboard.press('Tab');
    reached = await now.evaluate(element => element === document.activeElement);
  }
  expect(reached).toBe(true);
  await expect(now).toHaveAttribute(
    'href',
    `/cut?from=scenes&character=${LEAD}&script=e2e-ready-script&autocut=1`
  );
  // Cut it now (Enter on the focused link): Cut opens, and offers nothing there.
  await page.keyboard.press('Enter');
  await expect(page).toHaveURL(/\/cut\?.*autocut=1/, { timeout: 30_000 });
  await expect(banner).toHaveCount(0);

  // Back on another page it is offered again; Not now hides it for this session.
  await gotoStable(page, `/script?character=${LEAD}`);
  await dismissBlockingOverlays(page);
  await expect(banner).toBeVisible({ timeout: 30_000 });
  await page.getByTestId('ready-to-cut-dismiss').focus();
  await page.keyboard.press('Enter');
  await expect(banner).toHaveCount(0);
  await page.reload();
  await dismissBlockingOverlays(page);
  await expect(page.getByTestId('script-autopilot-panel').or(page.getByTestId('scene-scripts'))).toBeVisible({
    timeout: 30_000,
  });
  await expect(banner).toHaveCount(0);
});

import { randomUUID } from 'node:crypto';
import sharp from 'sharp';
import { test, expect, type Page } from '@playwright/test';
import { ensureAuthenticated } from './helpers/auth';
import { seedSettingsCacheOnNextLoad } from './helpers/idb';
import { gotoStable } from './helpers/navigation';
import { startRun } from './helpers/scene-run';
import { dismissBlockingOverlays } from './helpers/overlays';
import { isolateServerStorage } from './helpers/storage';
import { FAKE_COMFY_URL, isStillJob, allowOnTestServer, startFakeComfyUi } from './helpers/fake-comfyui';
import { startFakeLuma } from './helpers/fake-luma';
import { apiGet, apiPost } from './helpers/read-retry';

/**
 * The main paths, from pictures kept on the server (/api/gallery/media/…): render a still, a run
 * on Script, Render the short, animate, cut a film, export for an editor. CI runs this file with
 * sign-in off (as every spec) and again with sign-in on (`npm run test:e2e:signin`).
 *
 * Why (2026-12-04, v4.5.1): with sign-in on, the server fetched a kept Cast plate from its own
 * address with no session, was refused, and every take of a run stopped at "Could not load the
 * picture". Every check ran with sign-in off, and the e2e plates were public files (/icon.svg),
 * which never go through that path — so nothing caught it.
 */

test.beforeEach(async ({ page }) => {
  await isolateServerStorage(page);
  await ensureAuthenticated(page);
});

const CAST = 'e2e-signin';
/**
 * Ids new to each attempt: CI runs this file several times on one server (sign-in off, on, and
 * with the token), and a retry must not find its first attempt's run already done.
 */
const fresh = (name: string) => `${name}-${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;

/** A small picture of its own colour: found again, byte for byte, where it was sent. */
async function picture(rgb: [number, number, number]): Promise<Buffer> {
  return sharp({
    create: { width: 96, height: 128, channels: 3, background: { r: rgb[0], g: rgb[1], b: rgb[2] } },
  })
    .png()
    .toBuffer();
}

/** A picture kept on the server, as the signed-in user (or the shared area, sign-in off). */
async function keep(page: Page, bytes: Buffer, name: string): Promise<string> {
  const response = await apiPost(page.request, '/api/gallery/media/persist', {
    multipart: {
      kind: 'original',
      galleryEntryId: randomUUID(),
      filename: `${name}.png`,
      file: { name: `${name}.png`, mimeType: 'image/png', buffer: bytes },
    },
  });
  expect(response.ok(), await response.text()).toBe(true);
  // A picture: `url` is its thumbnail, `originalUrl` the picture as kept.
  const { originalUrl } = (await response.json()) as { originalUrl: string };
  expect(originalUrl).toMatch(/^\/api\/gallery\/media\/[^?]+\?variant=original$/);
  return originalUrl;
}

function castWithPlate(plateUrl: string) {
  return {
    version: 1,
    characters: [
      {
        id: CAST,
        name: 'Sign-in Cast',
        version: 1,
        updatedAt: Date.now(),
        descriptor: 'a woman in her thirties with short dark hair',
        traits: { sex: 'woman' },
        ipAdapter: { imageFilename: 'e2e-signin.png', imageUrl: plateUrl },
      },
    ],
    removedIds: [],
  };
}

const sceneOf = (id: string, name: string, at: number, takes: unknown[] = []) => ({
  id,
  castId: CAST,
  name,
  slot: { id: 'morning', label: 'Morning', location: 'kitchen', sceneHints: 'pours coffee' },
  dayMood: 'everyday',
  takes,
  createdAt: at,
  updatedAt: at,
});

const runOf = (id: string, sceneIds: string[], extra: Record<string, unknown> = {}) => ({
  id,
  castId: CAST,
  label: 'Sign-in run',
  items: sceneIds.map(sceneId => ({ sceneId, include: true })),
  maxTakes: 8,
  maxMinutes: 60,
  skipKept: true,
  onServer: true,
  state: 'prepared',
  position: 0,
  log: [],
  createdAt: 1,
  updatedAt: 1,
  ...extra,
});

/** The run's log, when it stops short: why a take wasn't queued. */
async function runLog(page: Page): Promise<string> {
  return (await page.getByTestId('scene-run-state').textContent().catch(() => '')) ?? '';
}

/**
 * The page's own ComfyUI calls (/api/comfyui…), answered here: a take queued from Shot goes
 * through the app's proxy to the server's ComfyUI (none in a test). Queued jobs and uploads kept.
 */
async function stubPageComfy(page: Page) {
  const queued: string[] = [];
  const uploads: Buffer[] = [];
  const png = Buffer.from(
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==',
    'base64'
  );
  await page.context().route(/\/api\/comfyui(?:\/|\?|$)/, async route => {
    const request = route.request();
    const path = new URL(request.url()).pathname.replace(/\/$/, '');
    if (request.method() === 'POST' && path === '/api/comfyui') {
      queued.push(request.postData() ?? '');
      return route.fulfill({
        json: { ok: true, promptId: `e2e-signin-${queued.length}`, comfyUrl: FAKE_COMFY_URL },
      });
    }
    if (path === '/api/comfyui/upload') {
      uploads.push(request.postDataBuffer() ?? Buffer.alloc(0));
      return route.fulfill({
        json: { name: `e2e-upload-${uploads.length}.png`, subfolder: '', type: 'input' },
      });
    }
    if (path.startsWith('/api/comfyui/view')) {
      return route.fulfill({ status: 200, contentType: 'image/png', body: png });
    }
    // The workflow it is built on (the server's ComfyUI would answer): a one-node graph.
    if (path === '/api/comfyui/preview') {
      return route.fulfill({
        json: {
          ok: true,
          workflowSource: 'minimal',
          replacements: { positive: 1, negative: 0, params: {} },
          workflowJson: JSON.stringify({
            '1': { class_type: 'CheckpointLoaderSimple', inputs: { ckpt_name: 'model.safetensors' } },
          }),
        },
      });
    }
    // Every job finished at once (a dress plate before the take waits on it).
    if (path.startsWith('/api/comfyui/jobs') || path === '/api/comfyui/status') {
      const promptId = new URL(request.url()).searchParams.get('promptId') ?? '';
      const done = {
        promptId,
        status: 'completed',
        images: [{ filename: `${promptId || 'e2e'}.png`, subfolder: '', type: 'output' }],
      };
      return route.fulfill({ json: path.startsWith('/api/comfyui/jobs') ? { status: done } : done });
    }
    if (path.startsWith('/api/comfyui/object-info')) {
      return route.fulfill({ status: 502, json: { error: 'e2e: no ComfyUI' } });
    }
    return route.continue();
  });
  return { queued, uploads };
}

test('render a still: a Shot’s take, from a kept plate', async ({ page }) => {
  test.setTimeout(240_000);
  const comfy = await stubPageComfy(page);
  const plate = await picture([200, 40, 120]);
  const plateUrl = await keep(page, plate, 'plate');
  await seedSettingsCacheOnNextLoad(
    page,
    {
      shared: { activeCharacterId: CAST },
      characters: castWithPlate(plateUrl),
      tools: { scene: { isolateSubject: false } },
    },
    { once: true }
  );
  await gotoStable(page, `/scene?character=${CAST}`);
  await dismissBlockingOverlays(page);
  await expect(page.getByTestId('scene-empty')).toBeVisible({ timeout: 60_000 });
  await page.getByTestId('scene-new').click();
  await expect(page.getByTestId('scene-shot')).toBeVisible();
  await page.getByTestId('day-slot-location').fill('small kitchen');
  await page.getByTestId('day-slot-beat').fill('pours a coffee by the window');
  await expect(async () => {
    await page.getByTestId('scene-queue-take').click({ timeout: 10_000 });
    expect(comfy.queued.length).toBeGreaterThan(0);
  }).toPass({ timeout: 90_000 });
  // The kept plate was read (as the signed-in user, when sign-in is on) and sent as it was kept.
  await expect
    .poll(() => comfy.uploads.some(body => body.includes(plate)), { timeout: 30_000 })
    .toBe(true);
});

test('a run on Script renders its Scenes on the server, from a kept plate', async ({ page }) => {
  test.setTimeout(300_000);
  const fake = await startFakeComfyUi({ renderMs: 300 });
  await allowOnTestServer(page, fake.url);
  try {
    const [a, b] = [fresh('run-a'), fresh('run-b')];
    const plate = await picture([30, 160, 90]);
    const plateUrl = await keep(page, plate, 'plate');
    await seedSettingsCacheOnNextLoad(
      page,
      {
        shared: { activeCharacterId: CAST },
        characters: castWithPlate(plateUrl),
        comfyUi: { apiUrl: fake.url },
        tools: {
          scene: {
            isolateSubject: false,
            scenes: [sceneOf(a, 'Run A', 3), sceneOf(b, 'Run B', 4)],
            activeSceneId: a,
            stillsCharacterId: CAST,
            dayMood: 'everyday',
            run: runOf(fresh('run-signin'), [a, b]),
          },
        },
      },
      { once: true }
    );
    await gotoStable(page, `/script?character=${CAST}`);
    await dismissBlockingOverlays(page);
    await startRun(page, 150_000);
    await expect(page.getByTestId('scene-run-state')).toHaveAttribute('data-state', 'done', {
      timeout: 180_000,
    }).catch(async error => {
      throw new Error(`${error}\nRun: ${await runLog(page)}`);
    });
    expect(fake.jobs.filter(isStillJob).length).toBeGreaterThanOrEqual(2);
    expect(fake.uploaded.some(body => body.includes(plate))).toBe(true);
  } finally {
    await fake.close();
  }
});

test('Render the short renders on the server, from a kept plate', async ({ page }) => {
  test.setTimeout(300_000);
  const fake = await startFakeComfyUi({ renderMs: 300 });
  await allowOnTestServer(page, fake.url);
  try {
    const plate = await picture([60, 60, 200]);
    const plateUrl = await keep(page, plate, 'plate');
    const day = {
      stillsCharacterId: CAST,
      dayMood: 'everyday',
      slots: [
        { id: 'morning', label: 'Morning', location: 'small kitchen', sceneHints: 'making coffee' },
        { id: 'afternoon', label: 'Afternoon', location: 'park', sceneHints: 'reading on a bench' },
      ],
      stills: [],
    };
    await seedSettingsCacheOnNextLoad(
      page,
      {
        shared: { activeCharacterId: CAST },
        characters: castWithPlate(plateUrl),
        comfyUi: { apiUrl: fake.url },
        tools: { day, scene: { isolateSubject: false } },
      },
      { once: true }
    );
    await gotoStable(page, `/day?character=${CAST}`);
    await dismissBlockingOverlays(page);
    await page.getByTestId('day-make-short-animate').first().selectOption('none');
    await expect(async () => {
      await page.getByTestId('day-make-short').first().click({ timeout: 10_000 });
      await expect(page.getByTestId('day-short-run-here').first()).toBeVisible({ timeout: 10_000 });
    }).toPass({ timeout: 90_000 });
    await expect
      .poll(() => fake.jobs.filter(isStillJob).length, { timeout: 180_000, intervals: [2000] })
      .toBeGreaterThanOrEqual(2);
    expect(fake.uploaded.some(body => body.includes(plate))).toBe(true);
  } finally {
    await fake.close();
  }
});

/**
 * An Adult Short on an install with Adult on (PROMPT_NSFW_GENERATOR_ENABLED=true) whose page
 * reads Adult from /api/health (the public flag set at runtime, not built in — the Docker image).
 * Run it with the public flag set empty at build (next.config builds PROMPT_NSFW_GENERATOR_ENABLED
 * in when the public flag is unset, and then nothing loads). Render the short mounts its runner
 * (ShortRun) and starts the run at once; that runner's health
 * read has not answered yet (slow, then a failed answer). Its bundle said Adult off and every
 * take was refused with "turn Adult on" (2026-12-12). Now an adult run waits for the status and,
 * still not known, says so — the server then uses its own setting.
 */
test('Render the short on an Adult Short renders while the page has not read Adult yet', async ({ page }) => {
  test.setTimeout(300_000);
  const health = (await (await apiGet(page.request, '/api/health')).json()) as {
    serverEnv?: { groups?: { fields: { key: string; value: string }[] }[] };
  };
  const adultOn = (health.serverEnv?.groups ?? []).some(group =>
    group.fields.some(field => field.key === 'PROMPT_NSFW_GENERATOR_ENABLED' && field.value === 'true')
  );
  // CI's step for this test sets E2E_EXPECT_ADULT: there it must run, never skip.
  if (process.env.E2E_EXPECT_ADULT === '1') expect(adultOn, 'Adult on on the test server').toBe(true);
  test.skip(!adultOn, 'Adult is off on this test server (PROMPT_NSFW_GENERATOR_ENABLED)');
  // The page's health reads: held 20 s, and the first one then fails. The test's own reads above
  // go through page.request, which page.route does not touch.
  let healthCalls = 0;
  await page.route('**/api/health*', async route => {
    healthCalls += 1;
    const call = healthCalls;
    await new Promise(resolve => setTimeout(resolve, 20_000));
    if (call === 1) {
      await route.fulfill({ status: 502, body: 'Bad gateway' }).catch(() => undefined);
      return;
    }
    await route.continue().catch(() => undefined);
  });
  const fake = await startFakeComfyUi({ renderMs: 300 });
  await allowOnTestServer(page, fake.url);
  try {
    const plate = await picture([200, 60, 120]);
    const plateUrl = await keep(page, plate, 'plate');
    const day = {
      stillsCharacterId: CAST,
      dayMood: 'intimate',
      slots: [{ id: 'evening', label: 'Evening', location: 'steamy bathroom', sceneHints: 'towel at the mirror' }],
      stills: [],
    };
    await seedSettingsCacheOnNextLoad(
      page,
      {
        shared: { activeCharacterId: CAST },
        characters: castWithPlate(plateUrl),
        comfyUi: { apiUrl: fake.url },
        tools: { day, scene: { isolateSubject: false } },
      },
      { once: true }
    );
    await gotoStable(page, `/day?character=${CAST}`);
    await dismissBlockingOverlays(page);
    await page.getByTestId('day-make-short-animate').first().selectOption('none');
    await expect(async () => {
      await page.getByTestId('day-make-short').first().click({ timeout: 10_000 });
      await expect(page.getByTestId('day-short-run-here').first()).toBeVisible({ timeout: 10_000 });
    }).toPass({ timeout: 90_000 });
    // Start waits for the page's Adult status, and says so.
    await expect(page.getByTestId('scene-run-waiting-adult').first()).toContainText(
      'Checking whether Adult is on',
      { timeout: 10_000 }
    );
    // Started before the page's health read answered: a still reaches ComfyUI, and the run is
    // never stopped for "turn Adult on".
    const deadline = Date.now() + 180_000;
    let reason = '';
    while (Date.now() < deadline && fake.jobs.filter(isStillJob).length < 1) {
      reason =
        (await page
          .getByTestId('scene-run-stop-reason')
          .first()
          .textContent({ timeout: 500 })
          .catch(() => '')) ?? '';
      if (reason.includes('turn Adult on')) break;
      await page.waitForTimeout(2000);
    }
    expect(reason).not.toContain('turn Adult on');
    expect(fake.jobs.filter(isStillJob).length).toBeGreaterThanOrEqual(1);
    await expect(page.getByText(/turn Adult on/)).toHaveCount(0);
  } finally {
    await page.unroute('**/api/health*').catch(() => undefined);
    await fake.close();
  }
});

test('animate: kept takes become clips on the server', async ({ page }) => {
  test.setTimeout(300_000);
  const fake = await startFakeComfyUi({ renderMs: 300 });
  await allowOnTestServer(page, fake.url);
  try {
    const plateUrl = await keep(page, await picture([120, 120, 120]), 'plate');
    const stillA = await picture([210, 180, 40]);
    const stillB = await picture([40, 180, 210]);
    const [animA, animB] = [fresh('anim-a'), fresh('anim-b')];
    const preview = (id: string, url: string, at: number) =>
      sceneOf(id, id, at, [{ id: `${id}-p`, promptId: `${id}-p`, imageUrl: url, at, tier: 'preview' }]);
    await seedSettingsCacheOnNextLoad(
      page,
      {
        shared: { activeCharacterId: CAST },
        characters: castWithPlate(plateUrl),
        comfyUi: { apiUrl: fake.url },
        tools: {
          video: { dayClips: 'h3' },
          scene: {
            isolateSubject: false,
            scenes: [
              preview(animA, await keep(page, stillA, 'a'), 3),
              preview(animB, await keep(page, stillB, 'b'), 4),
            ],
            activeSceneId: animA,
            run: runOf(fresh('run-anim'), [animA, animB], {
              skipKept: false,
              tier: 'preview',
              state: 'done',
              position: 2,
              outcomes: { [animA]: 'landed', [animB]: 'landed' },
            }),
          },
        },
      },
      { once: true }
    );
    await gotoStable(page, `/script?character=${CAST}`);
    await dismissBlockingOverlays(page);
    const animate = page.getByTestId('scene-run-animate-previews');
    await expect(animate).toContainText('(2)', { timeout: 60_000 });
    await animate.click();
    await startRun(page, 150_000);
    await expect(page.getByTestId('scene-run-state')).toHaveAttribute('data-state', 'done', {
      timeout: 180_000,
    }).catch(async error => {
      throw new Error(`${error}\nRun: ${await runLog(page)}`);
    });
    // Each clip job was sent its kept still.
    expect(fake.jobs.length).toBe(2);
    expect(fake.uploaded.some(body => body.includes(stillA))).toBe(true);
    expect(fake.uploaded.some(body => body.includes(stillB))).toBe(true);
  } finally {
    await fake.close();
  }
});

test('cut a film on the server from kept stills (original and thumbnail)', async ({ page }) => {
  test.setTimeout(240_000);
  const status = (await (await apiGet(page.request, '/api/film/assemble')).json()) as { available?: boolean };
  expect(status.available, 'the server needs ffmpeg to cut a film').toBe(true);
  const a = await keep(page, await picture([220, 90, 60]), 'a');
  const b = await keep(page, await picture([60, 90, 220]), 'b');
  const response = await apiPost(page.request, '/api/film/assemble', {
    data: {
      shots: [
        { key: 'a', title: 'A', url: a, kind: 'still', holdSec: 1 },
        // A kept picture's thumbnail (no variant): read from the store too.
        { key: 'b', title: 'B', url: b.replace('?variant=original', ''), kind: 'still', holdSec: 1 },
      ],
    },
  });
  expect(response.status(), await response.text()).toBe(202);
  const { job } = (await response.json()) as { job: { id: string } };
  let last: { status?: string; error?: string } = {};
  await expect
    .poll(
      async () => {
        last = ((await (await page.request.get(`/api/film/assemble?jobId=${job.id}`)).json()) as {
          job: typeof last;
        }).job;
        return last.status;
      },
      { timeout: 180_000, intervals: [2000] }
    )
    .toMatch(/completed|failed|error/);
  expect(last.status, last.error).toBe('completed');
  const film = await apiGet(page.request, `/api/film/assemble?jobId=${job.id}&download=1`);
  expect(film.ok()).toBe(true);
  expect((await film.body()).byteLength).toBeGreaterThan(1000);
});

test('export for an editor from kept stills', async ({ page }) => {
  test.setTimeout(180_000);
  const a = await keep(page, await picture([200, 200, 60]), 'a');
  const b = await keep(page, await picture([60, 200, 200]), 'b');
  const response = await apiPost(page.request, '/api/film/export', {
    data: {
      name: 'Sign-in film',
      recipe: {
        version: 1,
        shots: [
          { key: 'a', title: 'A', url: a, kind: 'still', holdSec: 1 },
          { key: 'b', title: 'B', url: b, kind: 'still', holdSec: 1 },
        ],
      },
    },
  });
  expect(response.ok(), await response.text()).toBe(true);
  const built = (await response.json()) as { url: string; shots: number; skipped?: number };
  expect(built.shots).toBe(2);
  expect(built.skipped ?? 0).toBe(0);
  const zip = await apiGet(page.request, built.url);
  expect(zip.ok()).toBe(true);
  expect((await zip.body()).subarray(0, 2).toString('latin1')).toBe('PK');
});

// Luma (its Agents API, against a stand-in: the adapter has not been run against the live API).
// The server sends Luma the start picture itself — never a link back into the app, which Luma
// couldn't open with sign-in on (or on a local install).

/** A start picture handed to the app's Luma route, as the page does; its name there. */
async function lumaStartPicture(page: Page, bytes: Buffer): Promise<string> {
  const response = await apiPost(page.request, '/api/luma/upload', {
    multipart: { image: { name: 'start.png', mimeType: 'image/png', buffer: bytes } },
  });
  expect(response.ok(), await response.text()).toBe(true);
  return ((await response.json()) as { name: string }).name;
}

async function queueLuma(page: Page, body: Record<string, unknown>) {
  const response = await apiPost(page.request, '/api/luma', {
    data: { tool: 'video', lumaApiKey: 'luma-api-e2e', params: { width: 1280, height: 720 }, ...body },
  });
  return { status: response.status(), body: (await response.json()) as Record<string, unknown> };
}

test('Luma: a clip from a start picture — the picture itself sent, the clip back', async ({ page }) => {
  test.setTimeout(120_000);
  const luma = await startFakeLuma();
  try {
    const start = await picture([90, 120, 160]);
    const name = await lumaStartPicture(page, start);
    const queued = await queueLuma(page, {
      prompt: 'she turns to the window',
      clipMode: 'i2v',
      hasInputImage: true,
      inputImageFilename: name,
    });
    expect(queued.status, JSON.stringify(queued.body)).toBe(200);
    const sent = luma.generations()[0]!;
    expect(sent.model).toBe('ray-3.2');
    expect((sent.video as { start_frame: unknown }).start_frame).toEqual({
      data: start.toString('base64'),
      media_type: 'image/png',
    });
    expect(JSON.stringify(sent)).not.toMatch(/\/api\/|127\.0\.0\.1|localhost/);
    // Done on Luma: the clip is fetched and served by the app.
    const promptId = String(queued.body.promptId);
    const status = (await (await apiGet(page.request, `/api/luma/status?promptId=${encodeURIComponent(promptId)}`)).json()) as {
      status: string;
      images?: Array<{ filename: string; subfolder: string }>;
    };
    expect(status.status).toBe('completed');
    const clip = status.images![0]!;
    const view = await apiGet(
      page.request,
      `/api/luma/view?filename=${encodeURIComponent(clip.filename)}&subfolder=${encodeURIComponent(clip.subfolder)}&promptId=${encodeURIComponent(promptId)}`
    );
    expect(view.ok()).toBe(true);
    expect((await view.body()).toString()).toBe('fake-luma-mp4');
  } finally {
    await luma.close();
  }
});

test('Luma: text-to-video, and a Luma clip extended by its id', async ({ page }) => {
  test.setTimeout(120_000);
  const luma = await startFakeLuma();
  try {
    const text = await queueLuma(page, { prompt: 'a lighthouse at dusk', clipMode: 't2v' });
    expect(text.status, JSON.stringify(text.body)).toBe(200);
    expect((luma.generations()[0]!.video as { start_frame?: unknown }).start_frame).toBeUndefined();
    const extend = await queueLuma(page, {
      prompt: 'the light sweeps on',
      clipMode: 'extend',
      videoUrl: '/api/luma/view?filename=gen_fake0001.mp4&subfolder=ray-3_dot_2&type=output',
    });
    expect(extend.status, JSON.stringify(extend.body)).toBe(200);
    expect((luma.generations()[1]!.video as { start_frame: unknown }).start_frame).toEqual({
      generation_id: 'gen_fake0001',
    });
    // Another engine's clip can't be extended on Luma: Continue from last frame instead.
    const other = await queueLuma(page, {
      prompt: 'p',
      clipMode: 'extend',
      videoUrl: '/api/comfyui/view?filename=clip.mp4',
    });
    expect(other.status).toBe(400);
    expect(String(other.body.error)).toMatch(/Continue from last frame/);
  } finally {
    await luma.close();
  }
});

test('Luma: a refused key says where a new one comes from; a refused length shows Luma’s words', async ({
  page,
}) => {
  test.setTimeout(120_000);
  const luma = await startFakeLuma({
    refuse: body =>
      (body.video as { duration?: string; start_frame?: unknown })?.duration === '10s' &&
      (body.video as { start_frame?: unknown })?.start_frame
        ? { status: 400, detail: "duration '10s' is not supported with start_frame / end_frame" }
        : null,
  });
  try {
    const old = await queueLuma(page, { prompt: 'p', clipMode: 't2v', lumaApiKey: 'an-old-dream-machine-key' });
    expect(old.status).toBe(401);
    expect(String(old.body.error)).toMatch(/platform\.lumalabs\.ai/);
    // 10 s from a picture: sent as asked, and Luma's own refusal shown.
    const name = await lumaStartPicture(page, await picture([10, 20, 30]));
    const ten = await queueLuma(page, {
      prompt: 'p',
      clipMode: 'i2v',
      hasInputImage: true,
      inputImageFilename: name,
      params: { width: 1280, height: 720, videoFrames: 240, videoFps: 24 },
    });
    expect(ten.status).toBe(400);
    expect(String(ten.body.error)).toBe("duration '10s' is not supported with start_frame / end_frame");
  } finally {
    await luma.close();
  }
});

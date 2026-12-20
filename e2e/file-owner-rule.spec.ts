import { test, expect, request as apiRequest, type Page, type Response } from '@playwright/test';
import { ensureAuthenticated, e2eApiHeaders } from './helpers/auth';
import { replaceGalleryIdb, seedSettingsCacheOnNextLoad } from './helpers/idb';
import { gotoStable } from './helpers/navigation';
import { dismissBlockingOverlays } from './helpers/overlays';
import { isolateServerStorage } from './helpers/storage';
import { FAKE_COMFY_URL, isStillJob, startFakeComfyUi } from './helpers/fake-comfyui';
import { apiPost } from './helpers/read-retry';

/**
 * The owner rule for ComfyUI files (2026-12-08), on a setup like the user's: sign-in on, one
 * account, PROMPT_API_TOKEN set (run with PROMPT_AUTH_ENABLED=true and PROMPT_API_TOKEN). "Nothing
 * I can see today should stop loading": every /api/comfyui/view a page asks for is answered —
 *
 *  1. completed ComfyUI jobs imported into the Gallery (made in ComfyUI: no record);
 *  2. an old output made directly in ComfyUI, opened;
 *  3. the previews in Shot, Short, Story, Cut and the Gallery (the app's own outputs and old ones);
 *  4. a server run's stills while it runs, and after;
 *  5. the phone pages;
 *
 * and a second account is refused (404) what it can't be traced to.
 */

test.skip(
  process.env.PROMPT_AUTH_ENABLED !== 'true',
  'the owner rule matters with sign-in on (PROMPT_AUTH_ENABLED=true)'
);

const CAST = 'e2e-owner';
const view = (name: string) => `/api/comfyui/view?filename=${name}&subfolder=&type=output`;
const fresh = (name: string) => `${name}-${Date.now().toString(36)}`;

/** Every /api/comfyui/view answer the page gets, until stopped. */
function watchViews(page: Page) {
  const seen: Array<{ url: string; status: number; detail?: string }> = [];
  const onResponse = (response: Response) => {
    const url = response.url();
    if (url.includes('/api/comfyui/view'))
      seen.push({
        url,
        status: response.status(),
        detail: `${response.headers()['content-type'] ?? '-'} sw=${response.fromServiceWorker()}`,
      });
  };
  page.on('response', onResponse);
  return {
    seen,
    stop: () => page.off('response', onResponse),
    failed: () => seen.filter(entry => entry.status >= 400),
  };
}

/**
 * Pictures from /api/comfyui/view on the page: how many loaded, and which didn't. A picture whose
 * natural width reads 0 is decoded again on its own: the stand-in's pictures are 1×1, and a 1×1
 * picture chosen for a wide `srcset` slot (768w) has a natural width under one pixel — 0.
 */
async function viewImages(page: Page) {
  return page.evaluate(async () => {
    const images = [...document.querySelectorAll('img')].filter(img =>
      (img.currentSrc || img.src).includes('/api/comfyui/view')
    );
    const zero = images.filter(img => img.complete && img.naturalWidth === 0);
    const broken: string[] = [];
    const brokenDetail: Array<{ html: string; why: string }> = [];
    for (const img of zero) {
      const src = img.currentSrc || img.src;
      const again = new Image();
      again.src = src;
      const why = await again.decode().then(
        () => (again.naturalWidth > 0 ? '' : 'decoded empty'),
        (error: unknown) => String(error)
      );
      if (why) {
        broken.push(src);
        if (brokenDetail.length < 2) brokenDetail.push({ html: img.outerHTML.slice(0, 300), why });
      }
    }
    return {
      total: images.length,
      loaded: images.filter(img => img.complete).length - broken.length,
      broken,
      brokenDetail,
    };
  });
}

/** Wait for the page's pictures to settle (no new view request for a moment). */
async function settle(page: Page, views: ReturnType<typeof watchViews>) {
  // Lazy pictures off screen load too (the question is whether they would, not when).
  await page
    .evaluate(() => {
      for (const img of document.querySelectorAll('img')) img.loading = 'eager';
    })
    .catch(() => {});
  // The first picture asked for (a page still loading its saved data has none yet)…
  await expect
    .poll(() => views.seen.length, { timeout: 20_000 })
    .toBeGreaterThan(0)
    .catch(() => {});
  let count = -1;
  for (let i = 0; i < 20 && count !== views.seen.length; i += 1) {
    count = views.seen.length;
    await page.waitForTimeout(1500);
  }
  // …and every picture asked for has arrived.
  await expect
    .poll(
      () =>
        page.evaluate(() =>
          [...document.querySelectorAll('img')]
            .filter(img => (img.currentSrc || img.src).includes('/api/comfyui/view'))
            .every(img => img.complete)
        ),
      { timeout: 20_000 }
    )
    .toBe(true)
    .catch(() => {});
}

const report: string[] = [];
test.afterAll(() => {
  console.log(`\n[file-owner-rule] results\n${report.join('\n')}\n`);
});

test.beforeEach(async ({ page }) => {
  await isolateServerStorage(page);
  await ensureAuthenticated(page);
});

let fake: Awaited<ReturnType<typeof startFakeComfyUi>>;
test.beforeAll(async () => {
  fake = await startFakeComfyUi({ renderMs: 300, port: Number(new URL(FAKE_COMFY_URL).port) });
  // Two jobs made in ComfyUI itself (never queued by the app): no record of who made them.
  for (const id of ['comfy-made-1', 'comfy-made-2']) {
    fake.jobs.push({ id, prompt: { '1': { class_type: 'SaveImage', inputs: {} } }, at: 0, text: '' });
  }
});
test.afterAll(async () => {
  await fake?.close();
});

/**
 * Queue a job through the app, as a page does, and read its status until it is done. On a fresh
 * connection, signed in as the page is: the page's own request context may reuse a keep-alive
 * connection the server has just closed after a long settle (ECONNRESET, issue #75's cause).
 */
async function queueThroughApp(page: Page, prompt: string): Promise<string> {
  const fresh = await apiRequest.newContext({
    baseURL: test.info().project.use.baseURL,
    storageState: await page.context().storageState(),
    extraHTTPHeaders: e2eApiHeaders(),
  });
  try {
    return await queueThroughAppAs(fresh, prompt);
  } finally {
    await fresh.dispose();
  }
}

test('1. completed ComfyUI jobs import into the Gallery, and their pictures load', async ({
  page,
}) => {
  test.setTimeout(180_000);
  await queueThroughApp(page, 'an app-made picture for the gallery');
  await page.addInitScript(() => window.localStorage.setItem('comfy-gallery-manage-v1', '1'));
  const views = watchViews(page);
  await gotoStable(page, '/gallery');
  await dismissBlockingOverlays(page);
  await page.getByText('Import & queue tools').click();
  const importButton = page.getByRole('button', { name: 'Import completed host jobs' });
  await expect(importButton).toBeVisible({ timeout: 60_000 });
  await importButton.click();
  const status = page.getByText(/Imported \d+, upgraded \d+, skipped \d+ completed host jobs/);
  await expect(status).toBeVisible({ timeout: 60_000 });
  const said = (await status.textContent()) ?? '';
  await settle(page, views);
  const images = await viewImages(page);
  const checking = await page.getByText('Checking…').count();
  if (images.broken.length) report.push(`  broken detail: ${JSON.stringify(images.brokenDetail)}`);
  views.stop();
  const madeInComfy = views.seen.filter(entry => entry.url.includes('comfy-made-'));
  report.push(
    `1 import: "${said}"; view answers ${views.seen.length} (failed ${views.failed().length}); ` +
      `ComfyUI-made pictures asked ${madeInComfy.length}; images loaded ${images.loaded}/${images.total}; ` +
      `"Checking…" badges ${checking}`
  );
  expect(said).toMatch(/Imported [1-9]/);
  expect(views.failed(), JSON.stringify(views.failed())).toEqual([]);
  expect(madeInComfy.length).toBeGreaterThan(0);
  expect(images.broken).toEqual([]);
});

test('2. an old output made directly in ComfyUI opens', async ({ page }) => {
  const response = await page.goto(view('made-in-comfy-long-ago.png'));
  expect(response?.status()).toBe(200);
  const loaded = await page.evaluate(() => {
    const img = document.querySelector('img');
    return img ? img.naturalWidth : -1;
  });
  report.push(
    `2 old output: HTTP ${response?.status()} ${response?.headers()['content-type']}; ` +
      `cache-control "${response?.headers()['cache-control']}"; shown ${loaded > 0 ? 'yes' : 'no'}`
  );
  expect(loaded).toBeGreaterThan(0);
});

/** One Cast with previews in Shot (Scenes), Short (Day), Story and so Cut: app-made and old. */
async function seedPreviews(page: Page, appMade: string[], old: string[]) {
  await seedSettingsCacheOnNextLoad(page, {
    shared: { activeCharacterId: CAST },
    characters: {
      version: 1,
      characters: [{ id: CAST, name: 'Owner', version: 1, updatedAt: Date.now() }],
      removedIds: [],
    },
    tools: {
      scene: {
        scenes: [
          {
            id: 'owner-scene',
            castId: CAST,
            name: 'Kitchen',
            slot: { id: 'morning', label: 'Morning', location: 'kitchen', sceneHints: 'coffee' },
            dayMood: 'everyday',
            takes: [
              { id: 'o-t1', promptId: 'o-t1', imageUrl: view(appMade[0]!), at: 1 },
              { id: 'o-t2', promptId: 'o-t2', imageUrl: view(old[0]!), at: 2 },
            ],
            createdAt: 1,
            updatedAt: 1,
          },
        ],
        activeSceneId: 'owner-scene',
        stillsCharacterId: CAST,
      },
      day: {
        stillsCharacterId: CAST,
        slots: [
          { id: 'morning', label: 'Morning', location: 'kitchen', sceneHints: 'pours coffee' },
          { id: 'afternoon', label: 'Afternoon', location: 'park', sceneHints: 'reads' },
        ],
        stills: [
          { slotId: 'morning', status: 'completed', imageUrl: view(appMade[1]!), promptId: 'o-m' },
          { slotId: 'afternoon', status: 'completed', imageUrl: view(old[1]!), promptId: 'o-a' },
        ],
      },
      roleplay: {
        activeSessionId: `cast-${CAST}`,
        characterName: 'Owner',
        story: [
          {
            id: 'o-b1',
            at: 1,
            kind: 'plot',
            title: 'The knock',
            blurb: 'Someone knocks.',
            stillStatus: 'completed',
            imageUrl: view(appMade[2]!),
          },
          {
            id: 'o-b2',
            at: 2,
            kind: 'plot',
            title: 'The door',
            blurb: 'She opens it.',
            stillStatus: 'completed',
            imageUrl: view(old[2]!),
          },
        ],
      },
    },
  });
}

const PAGES: Array<[string, string]> = [
  ['Shot', `/scene?character=${CAST}&scene=owner-scene`],
  ['Short', `/day?character=${CAST}`],
  ['Story', `/story?character=${CAST}`],
  ['Cut', '/cut'],
  ['Gallery', '/gallery'],
];

async function visitAll(page: Page, pages: Array<[string, string]>, label: string) {
  const appMade = [
    await queueThroughApp(page, 'shot take'),
    await queueThroughApp(page, 'short still'),
    await queueThroughApp(page, 'story still'),
  ];
  const old = [fresh('old-shot') + '.png', fresh('old-short') + '.png', fresh('old-story') + '.png'];
  const problems: string[] = [];
  for (const [name, path] of pages) {
    await seedPreviews(page, appMade, old);
    const views = watchViews(page);
    await gotoStable(page, path);
    await dismissBlockingOverlays(page);
    if (path.includes('gallery')) {
      // The Gallery's entries: an app-made picture and an old one each.
      const at = Date.now();
      await replaceGalleryIdb(
        page,
        [...appMade, ...old].map((filename, index) => ({
          id: `owner-gallery-${index}`,
          promptId: `owner-gallery-${index}`,
          prompt: 'owner rule',
          model: 'qwen-image-2512',
          tool: 'generate',
          comfyUrl: FAKE_COMFY_URL,
          status: 'completed',
          queuedAt: at - index,
          completedAt: at - index,
          images: [{ filename, subfolder: '', type: 'output' }],
        }))
      );
      await page.reload();
      await dismissBlockingOverlays(page);
    }
    await settle(page, views);
    const images = await viewImages(page);
    views.stop();
    report.push(
      `${label} ${name} (${path}): view answers ${views.seen.length}, failed ${views.failed().length}` +
        `; images loaded ${images.loaded}/${images.total}` +
        (views.failed().length ? ` — ${JSON.stringify(views.failed())}` : '')
    );
    if (images.broken.length) report.push(`  broken detail: ${JSON.stringify(images.brokenDetail)}`);
    if (views.failed().length || images.broken.length) {
      problems.push(`${name}: ${JSON.stringify({ failed: views.failed(), broken: images.broken })}`);
    }
  }
  expect(problems, problems.join('\n')).toEqual([]);
}

test('3. previews in Shot, Short, Story, Cut and the Gallery load', async ({ page }) => {
  test.setTimeout(300_000);
  await visitAll(page, PAGES, '3 desk');
});

test('4. a server run’s stills load while it runs and after', async ({ page }) => {
  test.setTimeout(300_000);
  const sceneIds = [fresh('run-a'), fresh('run-b')];
  await seedSettingsCacheOnNextLoad(
    page,
    {
      shared: { activeCharacterId: CAST },
      characters: {
        version: 1,
        characters: [
          {
            id: CAST,
            name: 'Owner',
            version: 1,
            updatedAt: Date.now(),
            descriptor: 'a woman in her thirties with short dark hair',
            traits: { sex: 'woman' },
            ipAdapter: { imageFilename: 'e2e-owner.png', imageUrl: '/icon.svg' },
          },
        ],
        removedIds: [],
      },
      comfyUi: { apiUrl: fake.url },
      tools: {
        scene: {
          isolateSubject: false,
          scenes: sceneIds.map((id, index) => ({
            id,
            castId: CAST,
            name: `Run ${index}`,
            slot: { id: 'morning', label: 'Morning', location: 'kitchen', sceneHints: 'coffee' },
            dayMood: 'everyday',
            takes: [],
            createdAt: index + 3,
            updatedAt: index + 3,
          })),
          activeSceneId: sceneIds[0],
          stillsCharacterId: CAST,
          dayMood: 'everyday',
          run: {
            id: fresh('run-owner'),
            castId: CAST,
            label: 'Owner run',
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
          },
        },
      },
    },
    { once: true }
  );
  const before = fake.jobs.filter(isStillJob).length;
  const views = watchViews(page);
  await gotoStable(page, `/script?character=${CAST}`);
  await dismissBlockingOverlays(page);
  const state = page.getByTestId('scene-run-state');
  await expect(state).toBeVisible({ timeout: 60_000 });
  const startState = await state.getAttribute('data-state');
  await expect
    .poll(
      async () => {
        const now = await state.getAttribute('data-state');
        // The run can start between the read and the click, and Start is gone then: a click that
        // waits for it would use up the whole poll. The next read decides.
        if (now === startState)
          await page
            .getByTestId('scene-run-start')
            .click({ timeout: 4000 })
            .catch(() => undefined);
        return now;
      },
      { timeout: 150_000, intervals: [5000] }
    )
    .not.toBe(startState);
  const duringRun: number[] = [];
  await expect
    .poll(
      async () => {
        duringRun.push(views.seen.length);
        return state.getAttribute('data-state');
      },
      { timeout: 180_000, intervals: [2000] }
    )
    .toBe('done');
  const whileRunning = views.seen.length;
  await settle(page, views);
  // The run's takes, in their Shot.
  await gotoStable(page, `/scene?character=${CAST}&scene=${sceneIds[0]}`);
  await dismissBlockingOverlays(page);
  await settle(page, views);
  const images = await viewImages(page);
  views.stop();
  report.push(
    `4 server run: still jobs ${fake.jobs.filter(isStillJob).length - before}; view answers while ` +
      `running ${whileRunning}, in all ${views.seen.length}, failed ${views.failed().length}; ` +
      `images loaded ${images.loaded}/${images.total}`
  );
  expect(views.failed(), JSON.stringify(views.failed())).toEqual([]);
  expect(images.broken).toEqual([]);
});

test('5. the phone pages load their previews', async ({ page }) => {
  test.setTimeout(300_000);
  await page.setViewportSize({ width: 390, height: 844 });
  await visitAll(
    page,
    [
      ['phone Shot', `/m/scene?character=${CAST}&scene=owner-scene`],
      ['phone Short', `/m/day?character=${CAST}`],
      ['phone Story', `/m/story?character=${CAST}`],
      ['phone Cut', '/m/cut'],
      ['phone Gallery', '/m/gallery'],
    ],
    '5'
  );
});

test('6. a second account is refused what it can’t be traced to (404)', async ({ page, playwright }) => {
  test.setTimeout(120_000);
  const mine = await queueThroughApp(page, 'the admin’s own picture');
  const password = `second-account-${Date.now()}`;
  const created = await apiPost(page.request, '/api/auth/users', {
    data: { username: `second${Date.now().toString(36)}`, password, role: 'user', enabled: true },
  });
  expect(created.ok(), await created.text()).toBe(true);
  const { user } = (await created.json()) as { user: { username: string } };
  const second = await playwright.request.newContext({
    baseURL: test.info().project.use.baseURL,
    storageState: { cookies: [], origins: [] },
    extraHTTPHeaders: {},
  });
  try {
    const login = await apiPost(second, '/api/auth/login', {
      data: { username: user.username, password },
      headers: { origin: test.info().project.use.baseURL! },
    });
    expect(login.ok(), await login.text()).toBe(true);
    // The service token alone (no session): the operator, served everything.
    const tokenOnly = async (path: string) => {
      if (!Object.keys(e2eApiHeaders()).length) return 'no token set';
      const bare = await playwright.request.newContext({
        baseURL: test.info().project.use.baseURL,
        storageState: { cookies: [], origins: [] },
        extraHTTPHeaders: e2eApiHeaders(),
      });
      try {
        return (await bare.get(path)).status();
      } finally {
        await bare.dispose();
      }
    };
    const asSecond = async (path: string) =>
      (await second.get(path, { headers: { origin: test.info().project.use.baseURL! } })).status();
    // The proxy's account list is re-read every few seconds: wait for the new account.
    // (A job's status is its owner's now: the history list answers any signed-in account.)
    await expect
      .poll(async () => asSecond('/api/comfyui/history?limit=1'), { timeout: 30_000 })
      .toBe(200);
    const theirs = await queueThroughAppAs(second, 'the second account’s picture');
    const results = {
      adminsOwn: await asSecond(view(mine)),
      untraced: await asSecond(view('made-in-comfy-long-ago.png')),
      comfyMadeJob: await asSecond(view('comfy-made-1.png')),
      ownPicture: await asSecond(view(theirs)),
      adminSeesSecondsPicture: (await page.request.get(view(theirs))).status(),
      historyItems: (
        ((await (
          await second.get('/api/comfyui/history?limit=40', {
            headers: { origin: test.info().project.use.baseURL! },
          })
        ).json()) as { items: Array<{ promptId: string }> }).items ?? []
      ).map(item => item.promptId),
      tokenSeesUntraced: await tokenOnly(view('made-in-comfy-long-ago.png')),
    };
    report.push(`6 second account: ${JSON.stringify(results)}`);
    expect(results.adminsOwn).toBe(404);
    expect(results.untraced).toBe(404);
    expect(results.comfyMadeJob).toBe(404);
    expect(results.ownPicture).toBe(200);
    expect(results.adminSeesSecondsPicture).toBe(404);
    expect(results.historyItems.every(id => !id.startsWith('comfy-made-'))).toBe(true);
    if (results.tokenSeesUntraced !== 'no token set') expect(results.tokenSeesUntraced).toBe(200);
  } finally {
    await second.dispose();
  }
});

test('7. the second account is refused the server’s other readers and the job controls', async ({
  page,
  playwright,
}) => {
  test.setTimeout(150_000);
  const origin = test.info().project.use.baseURL!;
  const mine = await queueThroughApp(page, 'the admin’s picture the second account names');
  const myPrompt = mine.replace(/\.png$/, '');
  const password = `second-account-${Date.now()}`;
  const created = await apiPost(page.request, '/api/auth/users', {
    data: { username: `reader${Date.now().toString(36)}`, password, role: 'user', enabled: true },
  });
  expect(created.ok(), await created.text()).toBe(true);
  const { user } = (await created.json()) as { user: { username: string } };
  const second = await playwright.request.newContext({
    baseURL: origin,
    storageState: { cookies: [], origins: [] },
    extraHTTPHeaders: {},
  });
  try {
    const login = await apiPost(second, '/api/auth/login', {
      data: { username: user.username, password },
      headers: { origin },
    });
    expect(login.ok(), await login.text()).toBe(true);
    const get = async (path: string) => (await second.get(path, { headers: { origin } })).status();
    const post = async (path: string, data: unknown) =>
      (await apiPost(second, path, { data, headers: { origin } })).status();
    await expect.poll(async () => get('/api/comfyui/history?limit=1'), { timeout: 30_000 }).toBe(200);
    const theirs = await queueThroughAppAs(second, 'the second account’s own picture');
    /** The Pictures backup as `who` asks for it: does the tar hold `name`? */
    const backupHolds = async (who: import('@playwright/test').APIRequestContext, name: string) => {
      const started = await apiPost(who, '/api/storage/media-backup', {
        data: { comfyFiles: [{ filename: name, subfolder: '', type: 'output' }] },
        headers: { origin },
      });
      expect(started.ok(), await started.text()).toBe(true);
      const { url } = (await started.json()) as { url: string };
      const tar = await who.get(url, { headers: { origin } });
      expect(tar.ok()).toBe(true);
      return (await tar.body()).toString('latin1').includes(`comfy/output/${name}`);
    };
    const playable = (name: string) => `/api/cut/playable?url=${encodeURIComponent(view(name))}`;
    const results = {
      playable: await get(playable(mine)),
      frame: await post('/api/clip/frame', { clipUrl: view(mine) }),
      status: await get(`/api/comfyui/status?promptId=${myPrompt}`),
      cancel: await post('/api/comfyui/cancel', { promptId: myPrompt }),
      queueDelete: await post('/api/comfyui/queue/delete', { promptId: myPrompt }),
      clear: await post('/api/comfyui/queue/delete', { clear: true }),
      interrupt: await post('/api/comfyui/interrupt', {}),
      interruptById: await post('/api/comfyui/interrupt', { promptId: myPrompt }),
      upscale: await post('/api/still/upscale', { stillUrl: view(mine) }),
      extend: await post('/api/clip/extend', { clipUrl: view(mine), plan: true }),
      assemble: await post('/api/film/assemble', { shots: [{ url: view(mine), kind: 'still' }] }),
      backupHasMine: await backupHolds(second, mine),
      ownPlayable: await get(playable(theirs)),
      ownStatus: await get(`/api/comfyui/status?promptId=${theirs.replace(/\.png$/, '')}`),
      adminPlayable: (await page.request.get(playable(mine))).status(),
      adminBackupHasMine: await backupHolds(page.request, mine),
    };
    report.push(`7 second account, other readers: ${JSON.stringify(results)}`);
    expect(results).toEqual({
      playable: 404,
      frame: 404,
      status: 404,
      cancel: 404,
      queueDelete: 404,
      clear: 403,
      interrupt: 403,
      interruptById: 404,
      upscale: 404,
      extend: 404,
      assemble: 404,
      backupHasMine: false,
      ownPlayable: 200,
      ownStatus: 200,
      adminPlayable: 200,
      adminBackupHasMine: true,
    });
  } finally {
    await second.dispose();
  }
});

async function queueThroughAppAs(
  request: import('@playwright/test').APIRequestContext,
  prompt: string
): Promise<string> {
  const origin = test.info().project.use.baseURL!;
  const response = await apiPost(request, '/api/comfyui', {
    headers: { origin },
    data: {
      prompt,
      model: 'qwen-image-edit-2511',
      comfy: {
        workflowJson: JSON.stringify({
          '1': { class_type: 'CheckpointLoaderSimple', inputs: { ckpt_name: 'm.safetensors' } },
          '3': { class_type: 'SaveImage', inputs: { images: ['1', 0], filename_prefix: 'castcut' } },
        }),
      },
    },
  });
  expect(response.ok(), await response.text()).toBe(true);
  const { promptId } = (await response.json()) as { promptId: string };
  await expect
    .poll(
      async () =>
        ((await (
          await request.get(`/api/comfyui/status?promptId=${promptId}`, { headers: { origin } })
        ).json()) as { status?: string }).status,
      { timeout: 30_000 }
    )
    .toBe('completed');
  return `${promptId}.png`;
}

test('8. a second account: no graph loads the admin’s file, no live id or disk space of theirs', async ({
  page,
  playwright,
}) => {
  test.setTimeout(120_000);
  const origin = test.info().project.use.baseURL!;
  const mine = await queueThroughApp(page, 'the admin’s picture a graph must not load');
  const password = `third-account-${Date.now()}`;
  const created = await apiPost(page.request, '/api/auth/users', {
    data: { username: `third${Date.now().toString(36)}`, password, role: 'user', enabled: true },
  });
  expect(created.ok(), await created.text()).toBe(true);
  const { user } = (await created.json()) as { user: { username: string } };
  const second = await playwright.request.newContext({
    baseURL: origin,
    storageState: { cookies: [], origins: [] },
    extraHTTPHeaders: {},
  });
  try {
    const login = await apiPost(second, '/api/auth/login', {
      data: { username: user.username, password },
      headers: { origin },
    });
    expect(login.ok(), await login.text()).toBe(true);
    // Signed in and past the proxy: the status route answers it itself. A job that isn't this
    // account's (here: none) is "Not found." (404) under the owner rule; not signed in is a 401.
    await expect
      .poll(
        async () =>
          [200, 404].includes(
            (await second.get('/api/comfyui/status?promptId=none', { headers: { origin } })).status()
          ),
        { timeout: 30_000 }
      )
      .toBe(true);
    const loads = (image: string) =>
      JSON.stringify({
        '1': { class_type: 'LoadImage', inputs: { image } },
        '3': { class_type: 'SaveImage', inputs: { images: ['1', 0], filename_prefix: 'castcut' } },
      });
    const queueAs = async (
      request: import('@playwright/test').APIRequestContext,
      workflowJson: string,
      clientId?: string
    ) => {
      const response = await apiPost(request, '/api/comfyui', {
        headers: { origin },
        data: {
          prompt: 'a copy',
          model: 'qwen-image-edit-2511',
          ...(clientId ? { clientId } : {}),
          // A finished graph, queued as it is (a replay): its file names reach ComfyUI unchanged.
          comfy: { workflowJson, workflowFinal: true },
        },
      });
      if (response.status() >= 500) report.push(`  7 queue ${response.status()}: ${await response.text()}`);
      return response.status();
    };
    const plain = JSON.stringify({
      '1': { class_type: 'CheckpointLoaderSimple', inputs: { ckpt_name: 'm.safetensors' } },
      '3': { class_type: 'SaveImage', inputs: { images: ['1', 0], filename_prefix: 'castcut' } },
    });
    const adminsTab = `e2e-admin-tab-${Date.now().toString(36)}`;
    const results = {
      loadsAdminsOutput: await queueAs(second, loads(`${mine} [output]`)),
      loadsUntraced: await queueAs(second, loads('made-in-comfy-long-ago.png [output]')),
      adminQueuesOnItsTab: await queueAs(page.request, plain, adminsTab),
      secondOpensAdminsTab: (
        await second.get(`/api/comfyui/live?clientId=${adminsTab}`, { headers: { origin } })
      ).status(),
      secondQueuesOnAdminsTab: await queueAs(second, plain, adminsTab),
      secondOpensServerStream: (
        await second.get('/api/comfyui/live?clientId=castcut-run-watch', { headers: { origin } })
      ).status(),
      secondFreeBytes: (
        (await (await second.get('/api/film/assemble', { headers: { origin } })).json()) as {
          freeBytes: number | null;
        }
      ).freeBytes,
      adminFreeBytes: typeof (
        (await (await page.request.get('/api/film/assemble')).json()) as {
          freeBytes: number | null;
        }
      ).freeBytes,
    };
    report.push(`7 second account, graphs and live ids: ${JSON.stringify(results)}`);
    expect(results.loadsAdminsOutput).toBe(404);
    expect(results.loadsUntraced).toBe(404);
    expect(results.adminQueuesOnItsTab).toBe(200);
    expect(results.secondOpensAdminsTab).toBe(404);
    expect(results.secondQueuesOnAdminsTab).toBe(403);
    expect(results.secondOpensServerStream).toBe(404);
    expect(results.secondFreeBytes).toBeNull();
    expect(results.adminFreeBytes).toBe('number');
    // Its own picture, loaded by its own graph, is queued.
    const theirs = await queueThroughAppAs(second, 'the third account’s own picture');
    expect(await queueAs(second, loads(`${theirs} [output]`))).toBe(200);
  } finally {
    await second.dispose();
  }
});


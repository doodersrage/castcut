import { randomUUID } from 'node:crypto';
import { test, expect, type Page } from '@playwright/test';
import { e2eApiHeaders, ensureAuthenticated } from './helpers/auth';
import { seedSettingsCacheOnNextLoad } from './helpers/idb';
import { gotoStable } from './helpers/navigation';
import { dismissBlockingOverlays } from './helpers/overlays';
import { apiPost, apiPut } from './helpers/read-retry';

/**
 * Issue #643: with one Cast active, opening /story?character=<another Cast> wrote the active
 * Cast's name, bible and look onto the linked one, and saved that to the server. Opening a link is
 * not an edit: every Cast record is compared whole, in the browser and on the server.
 *
 * Uses the test server's real storage (no isolateServerStorage); what it changes is put back.
 */

const CHARACTERS_KEY = 'comfy-prompt-characters-v1';
const TOOLS_KEY = 'comfy-prompt-tool-settings-tools-v1';
const SETTINGS_KEY = 'comfy-prompt-tool-settings-v1';
const HISTORY_KEY = 'comfy-prompt-tool-history-v1';
/** Turns the startup sync on, as in a normal build (AutoStorageSyncInit). */
const STARTUP_SYNC_KEY = 'castcut-e2e-startup-sync';

type CastRecord = Record<string, unknown> & { id: string; name: string };
type StudioExtras = Record<string, unknown> & {
  characters?: CastRecord[];
  roleplayLibrary?: { id: string }[];
};

async function readAppKv<T>(page: Page, key: string): Promise<T | null> {
  return page.evaluate(
    storeKey =>
      new Promise<unknown>((resolve, reject) => {
        const request = indexedDB.open('comfy-prompt-studio-v1');
        request.onerror = () => reject(request.error ?? new Error('idb open failed'));
        request.onsuccess = () => {
          const db = request.result;
          const get = db.transaction('kv', 'readonly').objectStore('kv').get(storeKey);
          get.onsuccess = () => {
            db.close();
            resolve((get.result as { value?: unknown } | undefined)?.value ?? null);
          };
          get.onerror = () => reject(get.error ?? new Error('idb get failed'));
        };
      }),
    key
  ) as Promise<T | null>;
}

async function readServer<T>(page: Page, namespace: string): Promise<T | null> {
  const response = await apiPut(page.request, `/api/storage?namespace=${namespace}`, {
    headers: e2eApiHeaders(),
  });
  expect(response.ok(), `read ${namespace}`).toBe(true);
  return ((await response.json()) as { data?: T | null }).data ?? null;
}

async function writeServer(page: Page, namespace: string, data: unknown): Promise<void> {
  const response = await apiPost(page.request, '/api/storage', {
    headers: { ...e2eApiHeaders(), 'Content-Type': 'application/json' },
    data: { namespace, data },
  });
  expect(response.ok(), `write ${namespace}`).toBe(true);
}

/** A finished picture, cut out already. The files need not exist: Story only holds their names. */
const plateOf = (castId: string) => ({
  originalFilename: `plate-${castId}.png`,
  originalUrl: `/plates/plate-${castId}.png`,
  isolatedFilename: `plate-${castId}.png`,
  isolatedUrl: `/plates/plate-${castId}.png`,
  isolated: true,
  isolateSubject: true,
});

/** A Cast as the app stores one: one look, a look pack, and every field Story also holds. */
function castRecord(
  id: string,
  name: string,
  words: { look: string; personality: string; catchphrase: string; setting: string },
  options: { bible: boolean; plate?: boolean }
): CastRecord {
  const at = Date.now() - 60_000;
  const descriptor = `${words.look}, seen in daylight`;
  const hints = `${name} stands very straight`;
  const reference = options.plate ? { reference: plateOf(id) } : {};
  return {
    id,
    name,
    characterName: name,
    version: 1,
    updatedAt: at,
    descriptor,
    hints,
    ...reference,
    activeLookId: `look-${id}`,
    looks: [{ id: `look-${id}`, name: 'Everyday', createdAt: at, descriptor, hints, ...reference }],
    lookPacks: [
      {
        id: `pack-${id}`,
        name: 'Harbour',
        savedAt: at,
        pack: {
          version: 1,
          source: 'saved',
          characterId: id,
          locationNotes: 'a harbour wall at dusk',
          moodNotes: 'melancholy, quiet',
          savedAt: at,
        },
      },
    ],
    ...(options.bible
      ? {
          bio: {
            name,
            look: words.look,
            personality: words.personality,
            catchphrase: words.catchphrase,
          },
          personaId: 'custom',
          customPersona: `${name}, who mends clocks`,
          setting: words.setting,
          tone: 'cozy',
          content: 'pg13',
          playAs: 'text',
        }
      : {}),
  };
}

type Setup = {
  active: CastRecord;
  linked: CastRecord;
  /** Every Cast record, as stored before the link was opened. */
  before: Record<string, CastRecord>;
};

const byId = (records: CastRecord[] | undefined, ids: string[]) =>
  Object.fromEntries((records ?? []).filter(r => ids.includes(r.id)).map(r => [r.id, r]));

const browserCasts = async (page: Page, ids: string[]) =>
  byId(
    (await readAppKv<{ characters?: CastRecord[] }>(page, CHARACTERS_KEY))?.characters,
    ids
  );

const serverCasts = async (page: Page, ids: string[]) =>
  byId((await readServer<StudioExtras>(page, 'studio-extras'))?.characters, ids);

async function setUp(
  page: Page,
  options: {
    idPrefix: string;
    bible: boolean;
    activeBible?: boolean;
    storyOpen?: boolean;
    /** More for the draft Story holds: the active Cast's story. */
    draft?: Record<string, unknown>;
    /** Which Casts have a picture: neither unless said. */
    plates?: { linked: boolean };
    onServerOnly?: boolean;
  }
): Promise<Setup> {
  const run = randomUUID().slice(0, 8);
  const active = castRecord(
    `${options.idPrefix}e2e-643-a-${run}`,
    `Aldous ${run}`,
    {
      look: 'a tall man in a green raincoat',
      personality: 'talks too fast',
      catchphrase: 'Mind the step.',
      setting: 'a lighthouse kitchen',
    },
    { bible: options.activeBible ?? true, plate: Boolean(options.plates) }
  );
  const linked = castRecord(
    `${options.idPrefix}e2e-643-b-${run}`,
    `Briony ${run}`,
    {
      look: 'a short woman with a silver plait',
      personality: 'patient, counts everything twice',
      catchphrase: 'Twice is once.',
      setting: 'a clock repair shop',
    },
    { bible: options.bible, plate: options.plates?.linked }
  );
  const characters = [active, linked];

  const extras = await readServer<StudioExtras>(page, 'studio-extras');
  await writeServer(page, 'studio-extras', {
    ...(extras ?? {}),
    updatedAt: Date.now(),
    characters: [...characters, ...(extras?.characters ?? [])],
  });
  const storyDraft = {
    activeSessionId: sessionOf(active.id),
    characterName: active.name,
    // As Story fills it in for a Cast with no bible.
    bio: active.bio ?? {
      name: active.name,
      look: active.descriptor,
      personality: 'to be discovered',
    },
    tone: 'cozy',
    content: 'pg13',
    playAs: 'text',
    story: [],
    ...options.draft,
  };
  const before = byId(
    characters,
    characters.map(entry => entry.id)
  );
  const tools = options.storyOpen === false ? {} : { roleplay: storyDraft };
  // The server holds the same as this browser, and the startup sync is on, as in a normal build:
  // with it off a page sends the server nothing, and its copy would prove nothing.
  await writeServer(page, 'settings-cache', {
    updatedAt: Date.now(),
    shared: { activeCharacterId: active.id },
    tools,
  });
  await page.addInitScript(key => window.localStorage.setItem(key, '1'), STARTUP_SYNC_KEY);
  if (options.onServerOnly) return { active, linked, before };
  // A browser that has been used: with no pictures and no prompts it counts as a new device, and
  // takes the server's active Cast over the link's. The entry stays out of the shared test server.
  await page.route('**/api/storage', async route => {
    const request = route.request();
    const sent = request.method() === 'POST' ? (request.postDataJSON() as { namespace?: string }) : null;
    if (sent?.namespace === 'prompt-history') await route.fulfill({ json: { ok: true } });
    else await route.fallback();
  });
  await seedSettingsCacheOnNextLoad(
    page,
    {
      shared: { activeCharacterId: active.id },
      characters: { version: 1, migratedFromBundles: true, characters, removedIds: [] },
      tools,
      kv: {
        [HISTORY_KEY]: [
          {
            id: `history-${run}`,
            tool: 'generate',
            model: 'qwen-image-2512',
            prompt: 'a harbour at dusk',
            timestamp: Date.now() - 60_000,
          },
        ],
      },
    },
    { once: true }
  );
  return { active, linked, before };
}

const sessionOf = (castId: string) =>
  castId.startsWith('char-rp-') ? castId.slice('char-rp-'.length) : `cast-${castId}`;

/** Story saves itself after 0.9 s, and the browser sends its changes 5 s after the last one. */
const LAST_SAVE_AND_PUSH_MS = 7_000;

/**
 * Open the page and touch nothing. This Cast's story reaching the server shows that the browser
 * does send what it saves; then a wait for anything saved after that.
 */
async function openAndWait(page: Page, path: string, opens: CastRecord): Promise<void> {
  await gotoStable(page, path);
  await dismissBlockingOverlays(page);
  await expect
    .poll(
      async () =>
        ((await readServer<StudioExtras>(page, 'studio-extras'))?.roleplayLibrary ?? []).map(
          story => story.id
        ),
      { timeout: 30_000, message: 'the story reached the server' }
    )
    .toContain(sessionOf(opens.id));
  await page.waitForTimeout(LAST_SAVE_AND_PUSH_MS);
}

async function expectCastsUnchanged(page: Page, setup: Setup): Promise<void> {
  const ids = Object.keys(setup.before);
  expect.soft(await browserCasts(page, ids), 'the Casts in the browser').toEqual(setup.before);
  expect.soft(await serverCasts(page, ids), 'the Casts on the server').toEqual(setup.before);
}

/** Story is on this Cast: its session, its name and its look. */
async function expectStoryOn(page: Page, cast: CastRecord): Promise<void> {
  const settings = await readAppKv<{ shared?: { activeCharacterId?: string } }>(page, SETTINGS_KEY);
  expect.soft(settings?.shared?.activeCharacterId, 'the active Cast').toBe(cast.id);
  const tools = await readAppKv<{
    tools?: {
      roleplay?: {
        activeSessionId?: string;
        characterName?: string;
        bio?: { name?: string; look?: string };
      };
    };
  }>(page, TOOLS_KEY);
  const story = tools?.tools?.roleplay;
  expect.soft(story?.activeSessionId).toBe(sessionOf(cast.id));
  expect.soft(story?.characterName).toBe(cast.name);
  const bible = cast.bio as { name: string; look: string } | undefined;
  expect.soft(story?.bio?.name).toBe(cast.name);
  expect.soft(story?.bio?.look).toBe(bible?.look ?? cast.descriptor);
}

/** A scene whose clip Story makes by itself as it opens. */
const WAITING_CLIP = {
  autoQueue: true,
  beatOutput: 'clip',
  story: [
    {
      id: 'e2e-742-scene',
      at: 1_700_000_000_000,
      title: 'At the window',
      blurb: 'A walk to the window.',
      prompt: 'A person in a coat walks to a window.',
    },
  ],
};

/** The clip writer takes 3 s, no render leaves the page, and each clip queued is kept here. */
async function standInClips(page: Page): Promise<() => Promise<(string | undefined)[]>> {
  await page.addInitScript(() => {
    (window as unknown as { __castcutQueueCalls: unknown[] }).__castcutQueueCalls = [];
  });
  await page.route('**/api/comfyui/**', route =>
    route.fulfill({ status: 503, json: { error: 'no renders in this test' } })
  );
  await page.route('**/api/video-prompt', async route => {
    await new Promise(resolve => setTimeout(resolve, 3_000));
    await route.fulfill({ json: { prompt: 'She turns to the window.' } }).catch(() => undefined);
  });
  return () =>
    page.evaluate(() =>
      (
        window as unknown as { __castcutQueueCalls: { options?: { characterId?: string } }[] }
      ).__castcutQueueCalls.map(call => call.options?.characterId)
    );
}

let serverBefore: { extras: StudioExtras | null; settings: unknown };

test.beforeEach(async ({ page }) => {
  serverBefore = {
    extras: await readServer<StudioExtras>(page, 'studio-extras'),
    settings: await readServer<unknown>(page, 'settings-cache'),
  };
  await ensureAuthenticated(page);
});

test.afterEach(async ({ page }) => {
  // Leave for a page that runs none of the app, then put the shared test server back.
  const mine = (await readServer<StudioExtras>(page, 'studio-extras'))?.characters ?? [];
  await page.goto('/manifest.json');
  const had = new Set((serverBefore.extras?.characters ?? []).map(entry => entry.id));
  await writeServer(page, 'studio-extras', {
    ...(serverBefore.extras ?? {}),
    updatedAt: Date.now(),
    characterRemovedIds: [
      ...((serverBefore.extras?.characterRemovedIds as string[] | undefined) ?? []),
      ...mine.map(entry => entry.id).filter(id => !had.has(id)),
    ],
  });
  await writeServer(page, 'settings-cache', serverBefore.settings ?? { shared: {}, tools: {} });
});

for (const path of ['/story', '/m/story']) {
  test.describe(path, () => {
    for (const idPrefix of ['', 'char-rp-']) {
      const ids = idPrefix ? 'Story-made ids' : 'ordinary ids';
      for (const bible of [true, false]) {
        test(`a link to another Cast ${bible ? 'with' : 'without'} a bible, ${ids}`, async ({
          page,
        }) => {
          const setup = await setUp(page, { idPrefix, bible });
          await openAndWait(page, `${path}?character=${setup.linked.id}`, setup.linked);
          await expectCastsUnchanged(page, setup);
          await expectStoryOn(page, setup.linked);
          if (path === '/story') {
            await expect(page.getByTestId('story-cast-chip')).toContainText(setup.linked.name);
          }
        });
      }
    }

    test('a link with a look pack changes the story, not the Cast', async ({ page }) => {
      const setup = await setUp(page, { idPrefix: 'char-rp-', bible: true });
      await openAndWait(
        page,
        `${path}?character=${setup.linked.id}&lookPack=pack-${setup.linked.id}`,
        setup.linked
      );
      await expectCastsUnchanged(page, setup);
      await expectStoryOn(page, setup.linked);
      const tools = await readAppKv<{ tools?: { roleplay?: { setting?: string } } }>(
        page,
        TOOLS_KEY
      );
      expect(tools?.tools?.roleplay?.setting).toBe('a harbour wall at dusk');
    });

    // The active Cast has a picture and Story holds none: it went into the linked Cast's story, so
    // a still would have started from it.
    for (const linkedPlate of [true, false]) {
      for (const storyOpen of [true, false]) {
        const holds = storyOpen ? 'the active Cast’s story, no photo' : 'nothing';
        test(`the picture: linked Cast ${linkedPlate ? 'with' : 'without'} one, Story holds ${holds}`, async ({
          page,
        }) => {
          const setup = await setUp(page, {
            idPrefix: '',
            bible: true,
            storyOpen,
            plates: { linked: linkedPlate },
          });
          await openAndWait(page, `${path}?character=${setup.linked.id}`, setup.linked);
          await expectCastsUnchanged(page, setup);
          await expectStoryOn(page, setup.linked);
          const tools = await readAppKv<{
            tools?: { roleplay?: { referenceImageFilename?: string } };
          }>(page, TOOLS_KEY);
          const story = tools?.tools?.roleplay;
          expect(story?.referenceImageFilename || '').toBe(
            linkedPlate ? `plate-${setup.linked.id}.png` : ''
          );
          expect(JSON.stringify(story)).not.toContain(`plate-${setup.active.id}.png`);
        });
      }
    }

    // #742: the clip was sent when its writer answered, and made the story before the link's active
    // again, with that story's older copy of the bible saved over the Cast's.
    test('a link while a scene of the active Cast’s story waits for its clip', async ({ page }) => {
      const clips = await standInClips(page);
      const setup = await setUp(page, { idPrefix: '', bible: true, draft: WAITING_CLIP });
      await openAndWait(page, `${path}?character=${setup.linked.id}`, setup.linked);
      await expectCastsUnchanged(page, setup);
      await expectStoryOn(page, setup.linked);
      expect(await clips()).toEqual([]);
    });

    test('a clip sent for a story that holds an older bible', async ({ page }) => {
      const clips = await standInClips(page);
      const older = {
        name: 'An older name',
        look: 'an older coat',
        personality: 'an older text',
        catchphrase: 'An older line.',
      };
      const setup = await setUp(page, {
        idPrefix: '',
        bible: true,
        draft: { ...WAITING_CLIP, bio: older, setting: 'an older place' },
      });
      await openAndWait(page, `${path}?character=${setup.active.id}`, setup.active);
      await expect.poll(clips, { timeout: 20_000 }).toEqual([setup.active.id]);
      await expectCastsUnchanged(page, setup);
      await expectStoryOn(page, setup.active);
    });

    test('a link to a Cast that does not exist', async ({ page }) => {
      const setup = await setUp(page, { idPrefix: '', bible: true });
      await openAndWait(page, `${path}?character=e2e-643-nobody`, setup.active);
      await expectCastsUnchanged(page, setup);
      await expectStoryOn(page, setup.active);
    });

    for (const activeBible of [true, false]) {
      test(`a link to the active Cast, ${activeBible ? 'with' : 'without'} a bible`, async ({
        page,
      }) => {
        const setup = await setUp(page, { idPrefix: '', bible: true, activeBible });
        await openAndWait(page, `${path}?character=${setup.active.id}`, setup.active);
        await expectCastsUnchanged(page, setup);
        await expectStoryOn(page, setup.active);
      });
    }

    test('a link when Story has never been opened', async ({ page }) => {
      const setup = await setUp(page, { idPrefix: '', bible: true, storyOpen: false });
      await openAndWait(page, `${path}?character=${setup.linked.id}`, setup.linked);
      await expectCastsUnchanged(page, setup);
      await expectStoryOn(page, setup.linked);
    });

    // A new device: the Casts and the active one arrive from the server while the page is open.
    test('a link in a browser that has nothing yet', async ({ page }) => {
      const setup = await setUp(page, { idPrefix: 'char-rp-', bible: true, onServerOnly: true });
      await openAndWait(page, `${path}?character=${setup.linked.id}`, setup.linked);
      await expectCastsUnchanged(page, setup);
      await expectStoryOn(page, setup.linked);
    });
  });
}

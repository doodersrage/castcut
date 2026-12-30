/**
 * A still that waits for ComfyUI to be idle (queue/held-max-queue.ts) keeps what the page asked for:
 * an Adult generator batch, a Story or Short still, a Gallery variation; taken through to a
 * film, and to a cloud engine. Text and made-up answers only.
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, it, mock } from 'node:test';

mock.module('server-only', { defaultExport: {}, namedExports: {} });
mock.module('next/headers', { namedExports: { headers: async () => new Headers() } });

import { adultFileKey, galleryEntriesForSync } from '../gallery/adult-check';
import type { ComfyGalleryEntry } from '../gallery/comfyui-gallery-entry';
import { loadComfyGallery, saveComfyGallery } from '../gallery/comfyui-gallery';
import { registerComfyGalleryJob } from '../gallery/comfyui-gallery-client';
import * as parked from '../queue/held-max-queue';
import { servicesAbsent } from '../server/absent-services-test-helper';
import { resetBrowserStorageCache } from '../storage/browser-storage';

servicesAbsent();

const load = async () => ({
  db: await import('../sqlite/studio-db'),
  gallery: await import('../sqlite/gallery'),
  held: await import('../sqlite/adult-held'),
  heldServer: await import('../gallery/adult-held-server'),
  graphs: await import('../sqlite/submitted-graphs'),
  verdicts: await import('./server-verdict-server'),
  release: await import('./adult-release-server'),
  classifier: await import('./nudity-classifier-server'),
  untraced: await import('./untraced-file-check-server'),
  egress: await import('./untraced-egress-server'),
  owners: await import('../sqlite/comfy-file-owners'),
  cloud: await import('../../app/api/fal/upload/route'),
  auth: await import('../auth/store'),
  session: await import('../auth/session'),
});
let m: Awaited<ReturnType<typeof load>>;
let tempDir = '';
let owner = '';
/** Questions put to the vision model. */
let asked = 0;
const realFetch = globalThis.fetch;
const realWindow = Object.getOwnPropertyDescriptor(globalThis, 'window');
const KEYS = [
  'PROMPT_DATA_DIR',
  'PROMPT_AUTH_ENABLED',
  'PROMPT_SESSION_SECRET',
  'COMFYUI_API_URL',
  'CASTCUT_NUDITY_CLASSIFIER',
] as const;
const saved = KEYS.map(key => [key, process.env[key]] as const);

const PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==',
  'base64'
);
let cookie = '';
const headersOf = () => (cookie ? { cookie } : undefined);
function signInAlice() {
  process.env.PROMPT_AUTH_ENABLED = 'true';
  m.auth.invalidateAuthStoreCache();
  const users = ['admin', 'alice'].map(name =>
    m.auth.upsertUser({
      id: name,
      username: name,
      password: `${name}-password-long-enough`,
      role: name === 'admin' ? 'admin' : 'user',
      groupIds: [],
      blockedFeatures: [],
      enabled: true,
    })
  );
  const { id, username, role } = users[1]!;
  cookie = `prompt-studio-session=${m.session.createSessionToken({ userId: id, username, role })}`;
  owner = 'alice';
}
const PROMPT = 'two people on a sofa at dusk';
const file = { filename: 'made.png', subfolder: '', type: 'output' };
const url = '/api/comfyui/view?filename=made.png&subfolder=&type=output';
const graph = {
  '1': { class_type: 'CLIPTextEncode', inputs: { text: PROMPT } },
  '3': { class_type: 'KSampler', inputs: { positive: ['1', 0], latent_image: ['4', 0] } },
};

beforeEach(async () => {
  tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'castcut-parked-'));
  process.env.PROMPT_DATA_DIR = tempDir;
  process.env.COMFYUI_API_URL = 'http://127.0.0.1:8188';
  delete process.env.PROMPT_AUTH_ENABLED;
  delete process.env.CASTCUT_NUDITY_CLASSIFIER;
  owner = '';
  cookie = '';
  process.env.PROMPT_SESSION_SECRET = 'a-test-secret-that-is-long-enough-0123456789';
  asked = 0;
  m = await load();
  m.db.closeStudioDb();
  m.owners.resetComfyOwnerBackfillMemo();
  m.auth.invalidateAuthStoreCache();
  m.held.resetAdultHeldRegisterCache();
  m.release.resetAdultReleasesForTests();
  globalThis.fetch = (async (input: string | URL | Request) =>
    new URL(input instanceof Request ? input.url : String(input)).pathname === '/view'
      ? new Response('bytes of the picture', { headers: { 'content-type': 'image/png' } })
      : new Response('no', { status: 404 })) as typeof fetch;
  // The made-up answers of both checks.
  const says = async () => {
    asked += 1;
    return {
      available: true,
      reply: { answer: 'no', confidence: 95, people: 2, youngestAge: 15 },
    } as never;
  };
  m.verdicts.setServerGateAskForTests(says);
  m.classifier.setNudityClassifierForTests({
    scorer: async () => async () => 0.01,
    openSource: async () => ({
      kind: 'still',
      rgb: async () => ({ data: new Uint8Array(3), width: 1, height: 1 }),
    }),
  } as never);
  m.untraced.setUntracedCheckDepsForTests({
    classify: async () =>
      (process.env.CASTCUT_NUDITY_CLASSIFIER === 'off'
        ? { flag: 'unknown', why: 'off' }
        : { flag: 'clean', score: 0.01 }) as never,
    ask: says,
    askClip: async () => null,
    log: () => undefined,
  });
  const store = new Map<string, string>();
  Object.defineProperty(globalThis, 'window', {
    configurable: true,
    value: {
      localStorage: {
        getItem: (key: string) => store.get(key) ?? null,
        setItem: (key: string, value: string) => void store.set(key, value),
        removeItem: (key: string) => void store.delete(key),
      },
      dispatchEvent: () => true,
      addEventListener: () => undefined,
      removeEventListener: () => undefined,
    },
  });
  resetBrowserStorageCache();
});
afterEach(async () => {
  resetBrowserStorageCache();
  if (realWindow) Object.defineProperty(globalThis, 'window', realWindow);
  else delete (globalThis as { window?: unknown }).window;
  await m.release.adultReleasesIdle();
  await m.untraced.untracedChecksIdle();
  m.verdicts.setServerGateAskForTests(null);
  m.classifier.setNudityClassifierForTests(null);
  m.untraced.setUntracedCheckDepsForTests(null);
  globalThis.fetch = realFetch;
  m.db.closeStudioDb();
  m.held.resetAdultHeldRegisterCache();
  for (const [key, value] of saved) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
  fs.rmSync(tempDir, { recursive: true, force: true });
});

type Registered = Omit<Parameters<typeof registerComfyGalleryJob>[0], 'promptId' | 'comfyUrl'>;
/** What a waiting job is registered with once it is sent (QueueOrchestrationPanel.tsx). */
const whenSent = (job: parked.HeldMaxJob): Registered =>
  parked.heldJobRegistration(job as parked.HeldMaxGenerateJob, id =>
    loadComfyGallery().some(entry => entry.id === id)
  );
const waiting = () => parked.listHeldMaxJobs();
type Held = Partial<Parameters<typeof parked.holdMaxGenerateJob>[0]>;
const park = (extra: Held) =>
  parked.holdMaxGenerateJob({
    prompt: PROMPT,
    model: 'qwen-image-2512',
    qualityProfile: 'max',
    ...extra,
  });
/** As a version of the app before this one held it. */
function parkBefore(tool: string) {
  park({ tool });
  parked.replaceHeldMaxJobs(
    waiting().map(({ rating: _rating, ...job }: parked.HeldMaxJob & { rating?: string }) => job)
  );
}

/** The take a variation is made from, let go by its own check. */
const SOURCE = 'src';
function source() {
  saveComfyGallery([
    {
      id: SOURCE,
      promptId: 'job-src',
      prompt: PROMPT,
      tool: 'image-prompt',
      comfyUrl: 'http://127.0.0.1:8188',
      status: 'completed',
      queuedAt: 500,
      completedAt: 600,
      images: [{ filename: 'src.png', subfolder: '', type: 'output' }],
      adultCheck: { state: 'passed', at: 1 },
    } as unknown as ComfyGalleryEntry,
  ]);
}

const PENDING = { state: 'pending' as const, at: 1 };
/** What is made, how it is registered when it is sent at once, and what it waits with. */
const MADE: { name: string; direct: Registered; held: Held }[] = [
  {
    name: 'an Adult generator batch',
    direct: { prompt: PROMPT, tool: 'scheduled-batch', adultTarget: true },
    held: { tool: 'scheduled-batch', fullCheck: true, adultGenerator: true },
  },
  {
    name: 'an Adult generator batch, known by that alone',
    direct: { prompt: PROMPT, tool: 'scheduled-batch', adultTarget: true },
    held: { tool: 'scheduled-batch', adultGenerator: true },
  },
  {
    name: 'a clean scene held for its words',
    direct: { prompt: PROMPT, tool: 'roleplay', adultCheck: PENDING },
    held: { tool: 'roleplay', rating: 'clean', fullCheck: true },
  },
  ...['suggestive', 'sultry', 'explicit', 'raunchy'].map(rating => ({
    name: `a Story still (${rating})`,
    direct: { prompt: PROMPT, tool: 'roleplay', adultCheck: PENDING },
    held: { tool: 'roleplay', rating },
  })),
  ...['suggestive', 'intimate', 'raunchy'].map(rating => ({
    name: `a Short still (${rating})`,
    direct: { prompt: PROMPT, tool: 'image-prompt', adultCheck: PENDING },
    held: { tool: 'image-prompt', rating },
  })),
  {
    name: 'a Gallery variation of an adult take',
    direct: {
      prompt: PROMPT,
      tool: 'image-prompt',
      parentGalleryEntryId: SOURCE,
      derivedKind: 'variation',
    },
    held: {
      tool: 'image-prompt',
      parentGalleryEntryId: SOURCE,
      derivedKind: 'variation',
      repeatOf: 'job-of-the-source',
    },
  },
];

/** The job is registered, its picture lands and the page's own checks are done. */
async function lands(input: Registered) {
  m.graphs.recordSubmittedGraph({ promptId: 'job-1', graph });
  m.db
    .getStudioDb()
    .prepare(
      `INSERT INTO comfy_owned_files (file_key, owner, origin, prompt_id, at) VALUES (?, ?, 'job', 'job-1', 1)`
    )
    .run(adultFileKey(file)!, owner);
  const registered = registerComfyGalleryJob({
    ...input,
    promptId: 'job-1',
    comfyUrl: 'http://127.0.0.1:8188',
  });
  const push = (mark: ComfyGalleryEntry['adultCheck']) =>
    m.gallery.upsertGalleryEntries(
      owner,
      galleryEntriesForSync([
        {
          ...registered,
          id: 'e1',
          status: 'completed',
          queuedAt: 1000,
          completedAt: 2000,
          images: [file],
          adultCheck: mark,
        } as ComfyGalleryEntry,
      ]) as never
    );
  push(registered.adultCheck);
  if (registered.adultCheck) push({ ...registered.adultCheck, state: 'passed' });
  await m.release.adultReleasesIdle();
}
async function settle() {
  await m.untraced.untracedChecksIdle();
  await m.release.adultReleasesIdle();
  m.held.resetAdultHeldRegisterCache();
}
async function intoAFilm(input: Registered) {
  await lands(input);
  const film = async () => {
    m.held.resetAdultHeldRegisterCache();
    return (
      (await m.heldServer.refuseHeldShotsFor(owner || null, [{ url, entryId: 'e1' }])) ??
      (await m.egress.refuseUntracedWaitingShots([{ url, entryId: 'e1' }], {
        userId: owner || null,
      }))
    );
  };
  await film();
  await settle();
  return { fullCheck: asked > 0, leaves: (await film()) === null };
}
async function toACloudEngine(input: Registered) {
  await lands(input);
  const send = async () => {
    m.held.resetAdultHeldRegisterCache();
    const form = new FormData();
    form.set('file', new File([PNG], 'made.png', { type: 'image/png' }));
    form.set('sourceUrl', url);
    const response = await m.cloud.POST(
      new Request('http://castcut.test/api/fal/upload', {
        method: 'POST',
        body: form,
        headers: headersOf(),
      })
    );
    return response.status === 200;
  };
  await send();
  await settle();
  return { fullCheck: asked > 0, leaves: await send() };
}

const STAYS = { fullCheck: true, leaves: false };

for (const signIn of [false, true]) {
  for (const reading of [true, false]) {
    describe(`sign-in ${signIn ? 'on' : 'off'}, picture reading ${reading ? 'on' : 'off'}`, () => {
      beforeEach(() => {
        if (!reading) process.env.CASTCUT_NUDITY_CLASSIFIER = 'off';
        source();
        if (!signIn) return;
        signInAlice();
      });
      for (const { name, direct, held } of MADE) {
        it(`${name}, sent at once: the full check, and it stays`, async () => {
          assert.deepEqual(await intoAFilm(direct), STAYS);
        });
        it(`${name}, sent after waiting: the full check, and it stays`, async () => {
          park(held);
          assert.deepEqual(await intoAFilm(whenSent(waiting()[0]!)), STAYS);
        });
      }
      it('to a cloud engine, sent at once: the full check, and it stays', async () => {
        assert.deepEqual(await toACloudEngine(MADE[1]!.direct), STAYS);
      });
      it('to a cloud engine, sent after waiting: the full check, and it stays', async () => {
        park(MADE[1]!.held);
        assert.deepEqual(await toACloudEngine(whenSent(waiting()[0]!)), STAYS);
      });
      for (const tool of ['scheduled-batch', 'roleplay']) {
        it(`${tool}, waiting from an earlier version: the full check, and it stays`, async () => {
          parkBefore(tool);
          assert.deepEqual(await intoAFilm(whenSent(waiting()[0]!)), STAYS);
        });
      }
      it('a variation whose source is gone by then: the full check, and it stays', async () => {
        park(MADE.at(-1)!.held);
        saveComfyGallery([]);
        assert.deepEqual(await intoAFilm(whenSent(waiting()[0]!)), STAYS);
      });
    });
  }
}

describe('what a waiting job keeps', () => {
  const full = (input: Registered) =>
    registerComfyGalleryJob({ ...input, promptId: 'p', comfyUrl: 'http://127.0.0.1:8188' })
      .adultCheck?.classify !== true;
  it('an everyday scene, an ordinary batch, a job with no scene: not the full check', () => {
    park({ tool: 'roleplay', rating: 'clean' });
    park({ tool: 'image-prompt', rating: 'everyday' });
    park({ tool: 'scheduled-batch' });
    park({ tool: 'seed-experiment' });
    assert.deepEqual(waiting().map(whenSent).map(full), [false, false, false, false]);
  });
  it('stays through Clear and Undo, and through the sync of the list', async () => {
    for (const { held } of MADE) park(held);
    const before = JSON.stringify(waiting());
    assert.deepEqual(
      waiting().map(job => (job as parked.HeldMaxGenerateJob).rating),
      MADE.map(({ held }) => held.rating ?? '')
    );
    assert.deepEqual(
      waiting().map(job => (job as parked.HeldMaxGenerateJob).fullCheck === true),
      MADE.map(({ held }) => held.fullCheck === true)
    );
    assert.deepEqual(
      waiting().map(job => (job as parked.HeldMaxGenerateJob).adultGenerator === true),
      MADE.map(({ held }) => held.adultGenerator === true)
    );
    assert.deepEqual(
      waiting().map(job => (job as parked.HeldMaxGenerateJob).repeatOf),
      MADE.map(({ held }) => held.repeatOf)
    );
    const cleared = waiting();
    parked.clearHeldMaxJobs();
    assert.equal(waiting().length, 0);
    assert.equal(parked.restoreClearedHeldMaxJobs(cleared), 'restored');
    assert.equal(JSON.stringify(waiting()), before);
    const extras = await import('../app/studio-extras');
    const sent = JSON.parse(JSON.stringify({ heldMaxJobs: extras.collectStudioExtras().heldMaxJobs }));
    parked.clearHeldMaxJobs();
    extras.applyStudioExtras(sent);
    assert.equal(JSON.stringify(waiting()), before);
  });
});

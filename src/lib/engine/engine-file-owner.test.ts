/**
 * The owner rule for Diffusers' and the cloud engines' files (engine-file-owner-server.ts), as
 * ComfyUI's files have it: a job's outputs are its owner's; work made with sign-in off is shared;
 * work no one can be traced to is the install administrator's; anyone else gets not found —
 * before anything is read or a provider asked.
 */

import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, afterEach, before, beforeEach, describe, it, mock } from 'node:test';
import { servicesAbsent } from '../server/absent-services-test-helper';

mock.module('server-only', { defaultExport: {}, namedExports: {} });
servicesAbsent();
/** The request a route is answering, as next/headers gives it (currentComfyOwner reads it). */
let requestHeaders = new Headers();
mock.module('next/headers', {
  namedExports: { headers: async () => requestHeaders },
});

type Mods = {
  db: typeof import('../sqlite/studio-db');
  owners: typeof import('../sqlite/comfy-file-owners');
  auth: typeof import('../auth/store');
  session: typeof import('../auth/session');
  ownerCtx: typeof import('../comfyui/file-owner-server');
  access: typeof import('../comfyui/file-access-server');
  readServer: typeof import('../comfyui/file-read-server');
  engine: typeof import('./engine-file-owner-server');
  diffusers: typeof import('./diffusers-client');
  outputFetch: typeof import('./output-fetch');
  shotFetch: typeof import('../video/shot-fetch');
  diffusersView: typeof import('../../app/api/diffusers/view/route');
  diffusersStatus: typeof import('../../app/api/diffusers/status/route');
  falView: typeof import('../../app/api/fal/view/route');
  falStatus: typeof import('../../app/api/fal/status/route');
  replicateView: typeof import('../../app/api/replicate/view/route');
  lumaView: typeof import('../../app/api/luma/view/route');
  runwayView: typeof import('../../app/api/runway/view/route');
  replicateStatus: typeof import('../../app/api/replicate/status/route');
  lumaStatus: typeof import('../../app/api/luma/status/route');
  runwayStatus: typeof import('../../app/api/runway/status/route');
  openaiView: typeof import('../../app/api/openai/view/route');
  openaiStatus: typeof import('../../app/api/openai/status/route');
  falQueue: typeof import('../../app/api/fal/route');
  diffusersQueue: typeof import('../../app/api/diffusers/route');
  luma: typeof import('../cloud/luma-client');
  llmCache: typeof import('../llm/image-cache');
  held: typeof import('../sqlite/adult-held');
  seal: typeof import('../gallery/adult-seal-server');
};
let m: Mods;

before(async () => {
  m = {
    db: await import('../sqlite/studio-db'),
    owners: await import('../sqlite/comfy-file-owners'),
    auth: await import('../auth/store'),
    session: await import('../auth/session'),
    ownerCtx: await import('../comfyui/file-owner-server'),
    access: await import('../comfyui/file-access-server'),
    readServer: await import('../comfyui/file-read-server'),
    engine: await import('./engine-file-owner-server'),
    diffusers: await import('./diffusers-client'),
    outputFetch: await import('./output-fetch'),
    shotFetch: await import('../video/shot-fetch'),
    diffusersView: await import('../../app/api/diffusers/view/route'),
    diffusersStatus: await import('../../app/api/diffusers/status/route'),
    falView: await import('../../app/api/fal/view/route'),
    falStatus: await import('../../app/api/fal/status/route'),
    replicateView: await import('../../app/api/replicate/view/route'),
    lumaView: await import('../../app/api/luma/view/route'),
    runwayView: await import('../../app/api/runway/view/route'),
    replicateStatus: await import('../../app/api/replicate/status/route'),
    lumaStatus: await import('../../app/api/luma/status/route'),
    runwayStatus: await import('../../app/api/runway/status/route'),
    openaiView: await import('../../app/api/openai/view/route'),
    openaiStatus: await import('../../app/api/openai/status/route'),
    falQueue: await import('../../app/api/fal/route'),
    diffusersQueue: await import('../../app/api/diffusers/route'),
    luma: await import('../cloud/luma-client'),
    llmCache: await import('../llm/image-cache'),
    held: await import('../sqlite/adult-held'),
    seal: await import('../gallery/adult-seal-server'),
  };
});

const DIFFUSERS = 'http://127.0.0.1:7861';
const JOB_ID_FOR_QUEUE = 'aaaaaaaa-1111-4222-8333-444444444444';
const ENV_KEYS = [
  'PROMPT_DATA_DIR',
  'PROMPT_AUTH_ENABLED',
  'PROMPT_SESSION_SECRET',
  'PROMPT_API_TOKEN',
  'PROMPT_ADMIN_PASSWORD',
  'DIFFUSERS_API_URL',
  'FAL_KEY',
  'LUMA_API_KEY',
  'REPLICATE_API_TOKEN',
  'RUNWAY_API_KEY',
  'OPENAI_API_KEY',
  'PROMPT_NSFW_GENERATOR_ENABLED',
] as const;
const savedEnv: Partial<Record<(typeof ENV_KEYS)[number], string | undefined>> = {};
const realFetch = globalThis.fetch;
let tempDir = '';
/** Every address the stand-in engines were asked. */
let asked: string[] = [];
/** The stand-in Diffusers engine's files, by name. */
let engineFiles: Record<string, string> = {};

function resetStores() {
  m.db.closeStudioDb();
  m.owners.resetComfyOwnerBackfillMemo();
  m.access.resetComfyFileAccessMemo();
  m.auth.invalidateAuthStoreCache();
  m.held.resetAdultHeldRegisterCache();
  m.seal.resetAdultSealCaches();
}

beforeEach(() => {
  for (const key of ENV_KEYS) savedEnv[key] = process.env[key];
  tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'castcut-engine-owner-'));
  process.env.PROMPT_DATA_DIR = tempDir;
  process.env.DIFFUSERS_API_URL = DIFFUSERS;
  process.env.FAL_KEY = 'test-fal-key';
  process.env.LUMA_API_KEY = 'test-luma-key';
  process.env.REPLICATE_API_TOKEN = 'test-replicate-key';
  process.env.RUNWAY_API_KEY = 'test-runway-key';
  process.env.OPENAI_API_KEY = 'test-openai-key';
  requestHeaders = new Headers();
  delete process.env.PROMPT_AUTH_ENABLED;
  delete process.env.PROMPT_API_TOKEN;
  delete process.env.PROMPT_ADMIN_PASSWORD;
  delete process.env.PROMPT_NSFW_GENERATOR_ENABLED;
  process.env.PROMPT_SESSION_SECRET = 'a-test-secret-that-is-long-enough-0123456789';
  resetStores();
  asked = [];
  engineFiles = {};
  globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(typeof input === 'string' ? input : input.toString());
    asked.push(`${init?.method ?? 'GET'} ${url.host}${url.pathname}`);
    if (url.pathname === '/v1/view') {
      const body = engineFiles[url.searchParams.get('filename') ?? ''];
      if (body === undefined) return new Response('nope', { status: 404 });
      return new Response(body, { status: 200, headers: { 'content-type': 'image/png' } });
    }
    if (url.pathname === '/v1/txt2img' || url.pathname === '/v1/workflow') {
      return Response.json({ prompt_id: 'aaaaaaaa-1111-4222-8333-444444444444' });
    }
    if (url.pathname === '/v1/health') {
      return Response.json({ status: 'ok', device: 'cpu', model: 'test' });
    }
    if (url.pathname.startsWith('/v1/jobs/')) {
      return Response.json({ status: 'running' });
    }
    // A provider taking a job (Fal's queue): its id.
    if (init?.method === 'POST') return Response.json({ request_id: JOB_ID_FOR_QUEUE });
    // A provider asked about a job: nothing to give.
    return new Response('nope', { status: 404 });
  }) as typeof fetch;
});

afterEach(() => {
  globalThis.fetch = realFetch;
  resetStores();
  for (const key of ENV_KEYS) {
    if (savedEnv[key] === undefined) delete process.env[key];
    else process.env[key] = savedEnv[key];
  }
  fs.rmSync(tempDir, { recursive: true, force: true });
});

after(() => {
  m.db.closeStudioDb();
});

/** Sign-in on with these accounts (the first is the admin); their session cookies. */
function signIn(...names: string[]): Record<string, string> {
  process.env.PROMPT_AUTH_ENABLED = 'true';
  m.auth.invalidateAuthStoreCache();
  const cookies: Record<string, string> = {};
  names.forEach((name, index) => {
    const user = m.auth.upsertUser({
      id: name,
      username: name,
      password: `${name}-password-long-enough`,
      role: index === 0 ? 'admin' : 'user',
      groupIds: [],
      blockedFeatures: [],
      enabled: true,
    });
    const token = m.session.createSessionToken({
      userId: user.id,
      username: user.username,
      role: user.role,
    });
    cookies[name] = `prompt-studio-session=${token}`;
  });
  return cookies;
}

const JOB = 'aaaaaaaa-1111-4222-8333-444444444444';
const OTHER_JOB = 'bbbbbbbb-1111-4222-8333-555555555555';
const FAL_MODEL = 'fal-ai/flux/dev';
const FAL_SUB = 'fal-ai--flux--dev';
const FAL_PROMPT = `${FAL_MODEL}::${JOB}`;

const req = (url: string, headers: Record<string, string> = {}) =>
  new Request(`http://castcut.test${url}`, { headers });

async function diffusersView(name: string, headers: Record<string, string> = {}, type = 'output') {
  return m.diffusersView.GET(
    req(`/api/diffusers/view?filename=${encodeURIComponent(name)}&subfolder=&type=${type}`, headers)
  );
}

async function errorOf(response: Response): Promise<string | undefined> {
  const body = (await response.clone().json().catch(() => null)) as { error?: string } | null;
  return body?.error;
}

describe('what a file and a prompt id name', () => {
  it('the job: `<model>::<job>`, `<job>.<ext>`, a later output `<job>-<n>.<ext>`', () => {
    assert.equal(m.engine.engineJobIdOfPromptId(FAL_PROMPT), JOB);
    assert.equal(m.engine.engineJobIdOfPromptId(JOB), JOB);
    assert.equal(m.engine.engineJobIdOfFilename(`${JOB}.png`), JOB);
    assert.equal(m.engine.engineJobIdOfFilename(`${JOB}-1.mp4`), JOB);
    // A job id whose last group is all digits keeps it: only a one- or two-digit index is cut.
    const digits = 'cccccccc-1111-4222-8333-123456789012';
    assert.equal(m.engine.engineJobIdOfFilename(`${digits}.png`), digits);
    assert.equal(m.engine.engineJobIdOfFilename('no-extension'), null);
    assert.equal(m.engine.engineJobIdOfPromptId('bad id with spaces'), null);
    assert.equal(m.engine.engineJobKey('fal', JOB), `engine:fal:${JOB}`);
  });

  it('an engine record is never ComfyUI work in flight, nor a job ComfyUI is asked about', async () => {
    await m.engine.recordEngineJobOwner('fal', FAL_PROMPT, 'bob');
    await m.engine.recordEngineJobOwner('diffusers', JOB, 'bob');
    assert.deepEqual(m.owners.comfyJobsInFlight(), []);
    assert.deepEqual(m.owners.unlandedComfyJobs('bob'), []);
    assert.deepEqual(m.owners.comfyJobOwners(`engine:fal:${JOB}`), ['bob']);
  });

  it('a Diffusers upload is named by the app: random, never the browser’s name', () => {
    const one = m.engine.diffusersUploadName('holiday photo of us.jpg', 'image/jpeg');
    const two = m.engine.diffusersUploadName('holiday photo of us.jpg', 'image/jpeg');
    assert.match(one, /^castcut-[0-9a-f-]{36}\.jpg$/);
    assert.notEqual(one, two);
    assert.match(m.engine.diffusersUploadName('x.exe', undefined), /\.png$/);
  });
});

describe('the reader: Diffusers', () => {
  it('sign-in off: served to the local user, recorded or not', async () => {
    engineFiles[`${JOB}.png`] = 'a picture';
    assert.equal((await diffusersView(`${JOB}.png`)).status, 200);
  });

  it('sign-in on: the owner is served; anyone else, the admin too, gets 404 and the engine is never asked', async () => {
    const cookie = signIn('alice', 'bob', 'carol');
    engineFiles[`${JOB}.png`] = 'bob picture';
    await m.engine.recordEngineJobOwner('diffusers', JOB, 'bob');
    assert.equal((await diffusersView(`${JOB}.png`, { cookie: cookie.bob! })).status, 200);
    asked = [];
    for (const who of ['alice', 'carol']) {
      const refused = await diffusersView(`${JOB}.png`, { cookie: cookie[who]! });
      assert.equal(refused.status, 404, who);
      assert.equal(await errorOf(refused), 'Not found.');
    }
    assert.deepEqual(asked, [], 'the engine is never asked for a refused file');
  });

  it('untraced: the install administrator’s alone; shared (sign-in off work): everyone’s', async () => {
    const cookie = signIn('alice', 'bob');
    engineFiles[`${JOB}.png`] = 'old picture';
    engineFiles[`${OTHER_JOB}.png`] = 'shared picture';
    assert.equal((await diffusersView(`${JOB}.png`, { cookie: cookie.alice! })).status, 200);
    assert.equal((await diffusersView(`${JOB}.png`, { cookie: cookie.bob! })).status, 404);
    await m.engine.recordEngineJobOwner('diffusers', OTHER_JOB, '');
    assert.equal((await diffusersView(`${OTHER_JOB}.png`, { cookie: cookie.bob! })).status, 200);
  });

  it('the operator’s token reads everything; no user and no token reads nothing', async () => {
    signIn('alice', 'bob');
    process.env.PROMPT_API_TOKEN = 'operator-token-long-enough-0123456789';
    engineFiles[`${JOB}.png`] = 'bob picture';
    await m.engine.recordEngineJobOwner('diffusers', JOB, 'bob');
    const withToken = await diffusersView(`${JOB}.png`, {
      authorization: `Bearer ${process.env.PROMPT_API_TOKEN}`,
    });
    assert.equal(withToken.status, 200);
    assert.equal((await diffusersView(`${JOB}.png`)).status, 404);
  });

  it('older Diffusers work keeps its owner: a workflow job queued through ComfyUI’s client, a back-filled file', async () => {
    const cookie = signIn('alice', 'bob', 'carol');
    engineFiles[`${JOB}.png`] = 'workflow picture';
    engineFiles[`${OTHER_JOB}.png`] = 'older picture';
    m.owners.recordComfyJobOwner(JOB, 'bob');
    m.owners.recordComfyFileOwner(
      { filename: `${OTHER_JOB}.png`, subfolder: '', type: 'output' },
      'carol',
      'before'
    );
    assert.equal((await diffusersView(`${JOB}.png`, { cookie: cookie.bob! })).status, 200);
    assert.equal((await diffusersView(`${JOB}.png`, { cookie: cookie.carol! })).status, 404);
    assert.equal((await diffusersView(`${OTHER_JOB}.png`, { cookie: cookie.carol! })).status, 200);
    assert.equal((await diffusersView(`${OTHER_JOB}.png`, { cookie: cookie.bob! })).status, 404);
  });

  it('a Diffusers workflow job’s output follows what its graph loaded, or gets its own check', () => {
    signIn('alice');
    const output = (job: string) => ({ filename: `${job}.png`, subfolder: '', type: 'output' });
    // As the ComfyUI client keeps them when Diffusers takes the job (graph-job-sources-server.ts).
    m.owners.recordComfyJobOwner(JOB, 'alice');
    m.held.recordAdultJobSources(JOB, 'alice', [], { ownCheck: true });
    assert.equal(m.engine.engineFileUntraced('diffusers', output(JOB)), true, 'own check');
    m.owners.recordComfyJobOwner(OTHER_JOB, 'alice');
    m.held.recordAdultJobSources(OTHER_JOB, 'alice', [
      { url: '/api/comfyui/view?filename=up.png&subfolder=&type=input' },
    ]);
    m.held.recordAdultHeldFile(
      'alice',
      'entry-source',
      { file: { filename: 'up.png', subfolder: '', type: 'input' } },
      'withheld'
    );
    const address = `/api/diffusers/view?filename=${OTHER_JOB}.png&subfolder=&type=output`;
    assert.equal(m.held.adultFileLinkedInAny(['alice'], output(OTHER_JOB)), false);
    assert.equal(m.engine.engineFileUntraced('diffusers', output(OTHER_JOB)), false, 'traced');
    assert.equal(m.held.adultFileLinkedInAny(['alice'], output(OTHER_JOB)), true, 'linked');
    m.held.resetAdultHeldRegisterCache();
    assert.equal(m.held.adultHeldIndexForUser('alice').held({ url: address }), true, 'held');
  });

  it('an input: its uploader’s; an input no upload recorded: the administrator’s', async () => {
    const cookie = signIn('alice', 'bob');
    const name = m.engine.diffusersUploadName('face.png', 'image/png');
    engineFiles[name] = 'bob reference';
    engineFiles['face.png'] = 'an older upload';
    await m.engine.recordEngineInputOwner('diffusers', name, 'bob');
    assert.equal((await diffusersView(name, { cookie: cookie.bob! }, 'input')).status, 200);
    assert.equal((await diffusersView(name, { cookie: cookie.alice! }, 'input')).status, 404);
    assert.equal((await diffusersView('face.png', { cookie: cookie.bob! }, 'input')).status, 404);
    assert.equal((await diffusersView('face.png', { cookie: cookie.alice! }, 'input')).status, 200);
    // An own upload: its owner reads it, and it gets the picture check before it leaves.
    assert.equal(
      m.engine.engineFileUntraced('diffusers', { filename: name, subfolder: '', type: 'input' }),
      true
    );
  });

  it('a job queued through the Diffusers client is its owner’s (a server job’s, too)', async () => {
    const cookie = signIn('alice', 'bob');
    await m.ownerCtx.runAsComfyOwner('bob', () =>
      m.diffusers.queueDiffusersTxt2Img({ prompt: 'a test' } as never, DIFFUSERS)
    );
    engineFiles[`${JOB}.png`] = 'bob picture';
    assert.equal((await diffusersView(`${JOB}.png`, { cookie: cookie.bob! })).status, 200);
    assert.equal((await diffusersView(`${JOB}.png`, { cookie: cookie.alice! })).status, 404);
  });

  it('the status route: another account’s job is not found, and the engine is never asked', async () => {
    const cookie = signIn('alice', 'bob');
    await m.engine.recordEngineJobOwner('diffusers', JOB, 'bob');
    const status = (who: string) =>
      m.diffusersStatus.GET(req(`/api/diffusers/status?promptId=${JOB}`, { cookie: cookie[who]! }));
    asked = [];
    const refused = await status('alice');
    assert.equal(refused.status, 404);
    assert.deepEqual(asked, []);
    assert.notEqual((await status('bob')).status, 404);
    assert.ok((asked as string[]).some(line => line.includes(`/v1/jobs/${JOB}`)));
  });
});

describe('the reader: the cloud engines', () => {
  const falViewPath = (promptId?: string) =>
    `/api/fal/view?filename=${JOB}.png&subfolder=${FAL_SUB}${promptId ? `&promptId=${encodeURIComponent(promptId)}` : ''}`;

  it('another account’s Fal output is not found, and Fal is never asked about it', async () => {
    const cookie = signIn('alice', 'bob');
    await m.engine.recordEngineJobOwner('fal', FAL_PROMPT, 'bob');
    asked = [];
    const refused = await m.falView.GET(req(falViewPath(), { cookie: cookie.alice! }));
    assert.equal(refused.status, 404);
    assert.equal(await errorOf(refused), 'Not found.');
    assert.deepEqual(asked, [], 'no provider fetch for a file the asker does not own');
    // The owner passes the rule: Fal is asked (the stand-in has nothing, so not available yet).
    const own = await m.falView.GET(req(falViewPath(), { cookie: cookie.bob! }));
    assert.notEqual(await errorOf(own), 'Not found.');
    assert.ok(asked.length > 0);
  });

  it('a prompt id that names another job than the file’s is refused, though the asker owns that job', async () => {
    const cookie = signIn('alice', 'bob');
    await m.engine.recordEngineJobOwner('fal', FAL_PROMPT, 'bob');
    await m.engine.recordEngineJobOwner('fal', `${FAL_MODEL}::${OTHER_JOB}`, 'alice');
    asked = [];
    const mixed = await m.falView.GET(
      req(falViewPath(`${FAL_MODEL}::${OTHER_JOB}`), { cookie: cookie.alice! })
    );
    assert.equal(mixed.status, 404);
    assert.deepEqual(asked, []);
  });

  it('Replicate, Luma and Runway outputs follow the same rule', async () => {
    const cookie = signIn('alice', 'bob');
    for (const [engine, route] of [
      ['replicate', m.replicateView],
      ['luma', m.lumaView],
      ['runway', m.runwayView],
    ] as const) {
      await m.engine.recordEngineJobOwner(engine, `some-model::${JOB}`, 'bob');
      asked = [];
      const refused = await route.GET(
        req(`/api/${engine}/view?filename=${JOB}.mp4&subfolder=some-model`, {
          cookie: cookie.alice!,
        })
      );
      assert.equal(refused.status, 404, engine);
      assert.equal(await errorOf(refused), 'Not found.', engine);
      assert.deepEqual(asked, [], engine);
    }
  });

  it('the status route: another account’s Fal job is not found, and Fal is never asked', async () => {
    const cookie = signIn('alice', 'bob');
    await m.engine.recordEngineJobOwner('fal', FAL_PROMPT, 'bob');
    asked = [];
    const refused = await m.falStatus.GET(
      req(`/api/fal/status?promptId=${encodeURIComponent(FAL_PROMPT)}`, { cookie: cookie.alice! })
    );
    assert.equal(refused.status, 404);
    assert.deepEqual(asked, []);
  });

  it('every cloud queue records whose job it is', () => {
    for (const file of [
      'src/lib/cloud/fal-client.ts',
      'src/lib/cloud/replicate-client.ts',
      'src/lib/cloud/luma-client.ts',
      'src/lib/cloud/runway-client.ts',
      'src/lib/cloud/cloud-video-client.ts',
      'src/lib/llm/image-client.ts',
    ]) {
      const source = fs.readFileSync(path.join(process.cwd(), file), 'utf8');
      assert.match(source, /await recordEngineJobOwner\(/, file);
      // Reference uploads are named at random by crypto, never Math.random.
      assert.doesNotMatch(source, /Math\.random\(\)/, file);
    }
    assert.doesNotMatch(
      fs.readFileSync(path.join(process.cwd(), 'src/lib/llm/image-cache.ts'), 'utf8'),
      /Math\.random\(\)/
    );
  });

  it('every engine view and status route checks the owner', () => {
    const api = path.join(process.cwd(), 'src', 'app', 'api');
    for (const engine of ['diffusers', 'fal', 'replicate', 'luma', 'runway']) {
      assert.match(
        fs.readFileSync(path.join(api, engine, 'view', 'route.ts'), 'utf8'),
        /engineFileAllowedFor\(request, '/,
        `${engine} view`
      );
      assert.match(
        fs.readFileSync(path.join(api, engine, 'status', 'route.ts'), 'utf8'),
        /engineJobAllowedFor\(request, '/,
        `${engine} status`
      );
    }
    const llm = fs.readFileSync(path.join(process.cwd(), 'src/lib/llm/image-routes.ts'), 'utf8');
    assert.match(llm, /engineFileAllowedFor\(request, engineId/);
    assert.match(llm, /engineJobAllowedFor\(request, engineId/);
  });
});

describe('in-process reads: a Gallery copy and a film’s shot', () => {
  it('fetchEngineOutputBuffer (Gallery persist, archive jobs): another account’s file is refused before the engine is asked', async () => {
    signIn('alice', 'bob');
    engineFiles[`${JOB}.png`] = 'bob picture';
    await m.engine.recordEngineJobOwner('diffusers', JOB, 'bob');
    asked = [];
    await assert.rejects(
      m.outputFetch.fetchEngineOutputBuffer({
        engineId: 'diffusers',
        engineUrl: DIFFUSERS,
        filename: `${JOB}.png`,
        subfolder: '',
        type: 'output',
        reader: { kind: 'user', id: 'alice' },
      }),
      (error: unknown) => m.readServer.isComfyFileRefused(error)
    );
    assert.deepEqual(asked, []);
    const own = await m.outputFetch.fetchEngineOutputBuffer({
      engineId: 'diffusers',
      engineUrl: DIFFUSERS,
      filename: `${JOB}.png`,
      subfolder: '',
      type: 'output',
      reader: { kind: 'user', id: 'bob' },
    });
    assert.equal(own?.buffer.toString(), 'bob picture');
  });

  it('a film’s shot by its engine view address: refused for another account, never fetched another way', async () => {
    signIn('alice', 'bob');
    engineFiles[`${JOB}.png`] = 'bob picture';
    await m.engine.recordEngineJobOwner('diffusers', JOB, 'bob');
    await m.engine.recordEngineJobOwner('fal', FAL_PROMPT, 'bob');
    const shot = (url: string, id: string) =>
      m.shotFetch.fetchFilmShotBytes({ url, reader: { kind: 'user', id } });
    asked = [];
    for (const url of [
      `/api/diffusers/view?filename=${JOB}.png&subfolder=&type=output`,
      `/api/fal/view?filename=${JOB}.png&subfolder=${FAL_SUB}`,
    ]) {
      await assert.rejects(shot(url, 'alice'), (error: unknown) =>
        m.readServer.isComfyFileRefused(error)
      );
    }
    assert.deepEqual(asked, []);
    // The owner's Diffusers shot is read in-process (no self-fetch that a signed-in server can't make).
    const own = await shot(`/api/diffusers/view?filename=${JOB}.png&subfolder=&type=output`, 'bob');
    assert.equal(own.buffer.toString(), 'bob picture');
  });
});

describe('more of the rule (review, 2026-12-14)', () => {
  it('a ComfyUI file’s owner never opens a Diffusers file of the same name', async () => {
    const cookie = signIn('alice', 'bob');
    engineFiles['ComfyUI_00001_.png'] = 'a diffusers picture';
    m.owners.recordComfyJobOwner('p-bob', 'bob');
    m.owners.recordComfyJobOutputs('p-bob', [
      { filename: 'ComfyUI_00001_.png', subfolder: '', type: 'output' },
    ]);
    const refused = await diffusersView('ComfyUI_00001_.png', { cookie: cookie.bob! });
    assert.equal(refused.status, 404);
  });

  it('Luma extend: another account’s clip is not found, and Luma is never asked', async () => {
    signIn('alice', 'bob');
    const clip = `/api/luma/view?filename=${JOB}.mp4&subfolder=ray-3_dot_2`;
    await m.engine.recordEngineJobOwner('luma', `ray-3.2::${JOB}`, 'bob');
    asked = [];
    const refused = await m.ownerCtx.runAsComfyOwner('alice', () =>
      m.luma.queueLumaImage({ prompt: 'go on', tool: 'video', clipMode: 'extend', videoUrl: clip })
    );
    assert.equal(refused.ok, false);
    assert.equal(refused.status, 404);
    assert.deepEqual(asked, []);
  });

  it('Luma extend: a clip the adult check holds never goes to Luma, its owner’s too', async () => {
    signIn('alice', 'bob');
    const clip = `/api/luma/view?filename=${JOB}.mp4&subfolder=ray-3_dot_2`;
    await m.engine.recordEngineJobOwner('luma', `ray-3.2::${JOB}`, 'bob');
    m.held.recordAdultHeldFile(
      'bob',
      'held-luma',
      { file: { filename: `${JOB}.mp4`, subfolder: 'ray-3_dot_2', type: 'output' } },
      'pending'
    );
    asked = [];
    const refused = await m.ownerCtx.runAsComfyOwner('bob', () =>
      m.luma.queueLumaImage({ prompt: 'go on', tool: 'video', clipMode: 'extend', videoUrl: clip })
    );
    assert.equal(refused.ok, false);
    assert.match(refused.error ?? '', /adult check/);
    assert.deepEqual(asked, []);
  });

  it('a film’s shot the adult check withheld (Diffusers, OpenAI) is refused in-process, never fetched another way', async () => {
    signIn('alice', 'bob');
    engineFiles[`${JOB}.png`] = 'bob picture';
    await m.engine.recordEngineJobOwner('diffusers', JOB, 'bob');
    await m.engine.recordEngineJobOwner('openai', `gpt-image::${OTHER_JOB}`, 'bob');
    m.llmCache.putLlmImageOutput({
      engineId: 'openai',
      subfolder: 'gpt-image',
      filename: `${OTHER_JOB}.png`,
      bytes: Buffer.from('bob openai picture'),
      mimeType: 'image/png',
    });
    m.held.recordAdultHeldFile(
      'bob',
      'held-diffusers',
      { file: { filename: `${JOB}.png`, subfolder: '', type: 'output' } },
      'withheld'
    );
    m.held.recordAdultHeldFile(
      'bob',
      'held-openai',
      { file: { filename: `${OTHER_JOB}.png`, subfolder: 'gpt-image', type: 'output' } },
      'withheld'
    );
    for (const url of [
      `/api/diffusers/view?filename=${JOB}.png&subfolder=&type=output`,
      `/api/openai/view?filename=${OTHER_JOB}.png&subfolder=gpt-image`,
    ]) {
      asked = [];
      await assert.rejects(
        m.shotFetch.fetchFilmShotBytes({ url, reader: { kind: 'user', id: 'bob' } }),
        (error: unknown) => m.readServer.isComfyFileRefused(error),
        url
      );
      // Only the engine itself was read (Diffusers), never this app's own view route over HTTP.
      assert.ok(
        (asked as string[]).every(line => !line.includes('/api/')),
        `${url}: ${asked.join(', ')}`
      );
    }
  });

  it('recorded from a real request: the signed-in user who queued (Fal, Diffusers) is the owner', async () => {
    const cookie = signIn('alice', 'bob');
    requestHeaders = new Headers({ cookie: cookie.bob! });
    const fal = await m.falQueue.POST(
      new Request('http://castcut.test/api/fal', {
        method: 'POST',
        headers: { cookie: cookie.bob!, 'content-type': 'application/json' },
        body: JSON.stringify({ prompt: 'a test', model: FAL_MODEL }),
      })
    );
    assert.equal(fal.status, 200, await fal.clone().text());
    const { promptId } = (await fal.json()) as { promptId: string };
    const diffusers = await m.diffusersQueue.POST(
      new Request('http://castcut.test/api/diffusers', {
        method: 'POST',
        headers: { cookie: cookie.bob!, 'content-type': 'application/json' },
        body: JSON.stringify({ prompt: 'a test', engineUrl: DIFFUSERS }),
      })
    );
    assert.equal(diffusers.status, 200, await diffusers.clone().text());
    requestHeaders = new Headers();
    const falStatus = (who: string) =>
      m.falStatus.GET(
        req(`/api/fal/status?promptId=${encodeURIComponent(promptId)}`, { cookie: cookie[who]! })
      );
    assert.equal((await falStatus('alice')).status, 404);
    assert.notEqual((await falStatus('bob')).status, 404);
    engineFiles[`${JOB}.png`] = 'bob picture';
    assert.equal((await diffusersView(`${JOB}.png`, { cookie: cookie.bob! })).status, 200);
    assert.equal((await diffusersView(`${JOB}.png`, { cookie: cookie.alice! })).status, 404);
  });

  it('the other status routes and the OpenAI/Gemini/Grok handlers: another account gets 404 and the provider is never asked', async () => {
    const cookie = signIn('alice', 'bob');
    const cases = [
      ['replicate', m.replicateStatus.GET],
      ['luma', m.lumaStatus.GET],
      ['runway', m.runwayStatus.GET],
      ['openai', m.openaiStatus.GET],
    ] as const;
    for (const [engine, GET] of cases) {
      const promptId = `some-model::${JOB}`;
      await m.engine.recordEngineJobOwner(engine, promptId, 'bob');
      asked = [];
      const refused = await GET(
        req(`/api/${engine}/status?promptId=${encodeURIComponent(promptId)}`, {
          cookie: cookie.alice!,
        })
      );
      assert.equal(refused.status, 404, engine);
      assert.deepEqual(asked, [], engine);
    }
    m.llmCache.putLlmImageOutput({
      engineId: 'openai',
      subfolder: 'gpt-image',
      filename: `${JOB}.png`,
      bytes: Buffer.from('bob openai picture'),
      mimeType: 'image/png',
    });
    const openaiView = (who: string) =>
      m.openaiView.GET(
        req(`/api/openai/view?filename=${JOB}.png&subfolder=gpt-image`, { cookie: cookie[who]! })
      );
    assert.equal((await openaiView('alice')).status, 404);
    assert.equal((await openaiView('bob')).status, 200);
  });

  it('Replicate, Luma and Runway views let the owner through to the provider', async () => {
    const cookie = signIn('alice', 'bob');
    for (const [engine, route] of [
      ['replicate', m.replicateView],
      ['luma', m.lumaView],
      ['runway', m.runwayView],
    ] as const) {
      await m.engine.recordEngineJobOwner(engine, `some-model::${JOB}`, 'bob');
      const own = await route.GET(
        req(`/api/${engine}/view?filename=${JOB}.mp4&subfolder=some-model`, { cookie: cookie.bob! })
      );
      assert.notEqual(await errorOf(own), 'Not found.', engine);
    }
  });
});

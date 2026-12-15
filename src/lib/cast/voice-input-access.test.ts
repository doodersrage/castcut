/**
 * Voice files named by a request (a kept voice sample, a voice clip: ComfyUI input names) are
 * pitched, transcribed or read aloud only for an account the ComfyUI owner rule lets have them
 * (voice-input-access-server.ts): another account's voice is not found, before anything is read.
 */

import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, afterEach, before, beforeEach, describe, it, mock } from 'node:test';

mock.module('server-only', { defaultExport: {}, namedExports: {} });

type Mods = {
  db: typeof import('../sqlite/studio-db');
  owners: typeof import('../sqlite/comfy-file-owners');
  auth: typeof import('../auth/store');
  session: typeof import('../auth/session');
  access: typeof import('../comfyui/file-access-server');
  voice: typeof import('../../app/api/cast-voice/route');
  narration: typeof import('../../app/api/film/narration/route');
  lineRead: typeof import('../film/line-read-job-server');
  voiceAccess: typeof import('./voice-input-access-server');
  ownerCtx: typeof import('../comfyui/file-owner-server');
};
let m: Mods;

before(async () => {
  m = {
    db: await import('../sqlite/studio-db'),
    owners: await import('../sqlite/comfy-file-owners'),
    auth: await import('../auth/store'),
    session: await import('../auth/session'),
    access: await import('../comfyui/file-access-server'),
    voice: await import('../../app/api/cast-voice/route'),
    narration: await import('../../app/api/film/narration/route'),
    lineRead: await import('../film/line-read-job-server'),
    voiceAccess: await import('./voice-input-access-server'),
    ownerCtx: await import('../comfyui/file-owner-server'),
  };
});

const COMFY = 'http://127.0.0.1:8188';
const ENV_KEYS = [
  'PROMPT_DATA_DIR',
  'PROMPT_AUTH_ENABLED',
  'PROMPT_SESSION_SECRET',
  'PROMPT_API_TOKEN',
  'PROMPT_ADMIN_PASSWORD',
  'COMFYUI_API_URL',
] as const;
const savedEnv: Partial<Record<(typeof ENV_KEYS)[number], string | undefined>> = {};
const realFetch = globalThis.fetch;
let tempDir = '';
/** Every ComfyUI address asked. */
let asked: string[] = [];

function resetStores() {
  m.db.closeStudioDb();
  m.owners.resetComfyOwnerBackfillMemo();
  m.access.resetComfyFileAccessMemo();
  m.auth.invalidateAuthStoreCache();
}

beforeEach(() => {
  for (const key of ENV_KEYS) savedEnv[key] = process.env[key];
  tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'castcut-voice-access-'));
  process.env.PROMPT_DATA_DIR = tempDir;
  process.env.COMFYUI_API_URL = COMFY;
  delete process.env.PROMPT_AUTH_ENABLED;
  delete process.env.PROMPT_API_TOKEN;
  delete process.env.PROMPT_ADMIN_PASSWORD;
  process.env.PROMPT_SESSION_SECRET = 'a-test-secret-that-is-long-enough-0123456789';
  resetStores();
  m.lineRead.resetLineReadJobsForTest();
  asked = [];
  globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(typeof input === 'string' ? input : input.toString());
    asked.push(`${init?.method ?? 'GET'} ${url.pathname}?${url.searchParams.get('filename') ?? ''}`);
    if (url.pathname === '/queue') return Response.json({ queue_running: [], queue_pending: [] });
    if (url.pathname.startsWith('/history')) return Response.json({});
    return new Response('nope', { status: 404 });
  }) as typeof fetch;
});

afterEach(() => {
  globalThis.fetch = realFetch;
  m.lineRead.setLineReaderForTest(null);
  m.lineRead.resetLineReadJobsForTest();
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

const SAMPLE = 'castcut-voice_00001_.wav';
const CLIP = 'castcut-voice-clip_00001_.mp4';

function bobsVoice() {
  m.owners.recordComfyFileOwner({ filename: SAMPLE, subfolder: '', type: 'input' }, 'bob', 'upload');
  m.owners.recordComfyFileOwner({ filename: CLIP, subfolder: '', type: 'input' }, 'bob', 'upload');
}

const post = (route: { POST: (request: Request) => Promise<Response> }, url: string) =>
  (cookie: string, body: Record<string, unknown>) =>
    route.POST(
      new Request(`http://castcut.test${url}`, {
        method: 'POST',
        headers: { cookie, 'content-type': 'application/json' },
        body: JSON.stringify(body),
      })
    );

async function errorOf(response: Response): Promise<string | undefined> {
  const body = (await response.clone().json().catch(() => null)) as { error?: string } | null;
  return body?.error;
}

describe('a voice file named by a request', () => {
  it('cast-voice: another account’s sample and clip are not found, never read from ComfyUI', async () => {
    const cookie = signIn('alice', 'bob', 'carol');
    bobsVoice();
    const voice = post(m.voice, '/api/cast-voice');
    for (const body of [
      { sample: SAMPLE, shift: 'deeper' },
      { sample: SAMPLE, shift: 'higher', clip: CLIP },
      { clip: CLIP, wordsOnly: true },
    ]) {
      for (const who of ['alice', 'carol']) {
        asked = [];
        const refused = await voice(cookie[who]!, body);
        assert.equal(refused.status, 404, `${who} ${JSON.stringify(body)}`);
        assert.equal(await errorOf(refused), 'Not found.');
        assert.ok(
          (asked as string[]).every(line => !line.includes(SAMPLE) && !line.includes(CLIP)),
          asked.join(', ')
        );
      }
    }
    // Their owner passes the rule (what follows may fail here for want of the file, not as 404).
    const own = await voice(cookie.bob!, { clip: CLIP, wordsOnly: true });
    assert.notEqual(own.status, 404);
  });

  it('narration: another account’s voice sample is not read aloud', async () => {
    const cookie = signIn('alice', 'bob');
    bobsVoice();
    const narration = post(m.narration, '/api/film/narration');
    const refused = await narration(cookie.alice!, { line: 'Hello there.', voiceSample: SAMPLE });
    assert.equal(refused.status, 404);
    assert.equal(await errorOf(refused), 'Not found.');
    // Their owner passes the rule (the read itself may fail here, not as 404).
    const own = await narration(cookie.bob!, { line: 'Hello there.', voiceSample: SAMPLE });
    assert.notEqual(own.status, 404);
  });

  it('a name with a folder or a ComfyUI folder suffix is refused, the administrator’s too', async () => {
    const cookie = signIn('alice', 'bob');
    bobsVoice();
    const voice = post(m.voice, '/api/cast-voice');
    for (const body of [
      { sample: `${SAMPLE} [output]`, shift: 'deeper' },
      { sample: `x/${SAMPLE}`, shift: 'higher', clip: `${CLIP} [output]` },
      { sample: `${SAMPLE} [temp]`, shift: 'deeper' },
    ]) {
      asked = [];
      const refused = await voice(cookie.alice!, body);
      assert.equal(refused.status, 404, JSON.stringify(body));
      assert.ok(
        (asked as string[]).every(line => !line.includes(SAMPLE) && !line.includes(CLIP)),
        asked.join(', ')
      );
    }
  });

  it('a server Short run reads a Cast’s voice only if the run’s owner may have it', async () => {
    signIn('alice', 'bob');
    bobsVoice();
    const now = (owner: string) =>
      m.ownerCtx.runAsComfyOwner(owner, () => m.voiceAccess.voiceInputReadableNow(SAMPLE, COMFY));
    assert.equal(await now('alice'), false);
    assert.equal(await now('bob'), true);
    // The run's line reader asks before it reads (run-animate-server.ts).
    const source = fs.readFileSync(
      path.join(process.cwd(), 'src/lib/day/run-animate-server.ts'),
      'utf8'
    );
    const readLine = source.slice(source.indexOf('readLine: async input =>'));
    assert.ok(
      readLine.indexOf('voiceInputReadableNow(voice.sample') > 0 &&
        readLine.indexOf('voiceInputReadableNow(voice.sample') < readLine.indexOf('renderNarration('),
      'the voice is checked before it is read'
    );
  });

  it('a line-read job: a line in another account’s voice is not read', async () => {
    signIn('alice', 'bob');
    bobsVoice();
    const reads: string[] = [];
    m.lineRead.setLineReaderForTest(async input => {
      reads.push(input.voiceSample ?? '');
      return { url: '/api/x.wav' };
    });
    const line = (voiceSample: string) => ({
      key: `line-${voiceSample}`,
      input: { line: 'Hello there.', speaker: 'woman' as const, voiceSample },
    });
    const alices = m.lineRead.startLineReadJob({
      lines: [line(SAMPLE)],
      label: 'a test',
      owner: 'alice',
      quiet: true,
    });
    const done = await m.lineRead.lineReadJobSettled(alices.id);
    assert.equal(done?.failed, 1);
    assert.equal(done?.error, 'That voice sample is gone from ComfyUI — keep a voice again.');
    assert.deepEqual(reads, []);
    const bobs = m.lineRead.startLineReadJob({
      lines: [line(SAMPLE)],
      label: 'a test',
      owner: 'bob',
      quiet: true,
    });
    assert.equal((await m.lineRead.lineReadJobSettled(bobs.id))?.failed, 0);
    assert.deepEqual(reads, [SAMPLE]);
  });

  it('sign-in off: unchanged, any voice is used', async () => {
    bobsVoice();
    const narration = post(m.narration, '/api/film/narration');
    const response = await narration('', { line: 'Hello there.', voiceSample: SAMPLE });
    assert.notEqual(response.status, 404);
  });
});

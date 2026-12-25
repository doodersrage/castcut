/**
 * #171: the server's work resumes at start in-process. With a public PROMPT_API_URL and a token
 * set, Play's real resume functions (instrumentation-play.ts) make no outgoing request at all; and
 * a header an earlier design used for the server's own calls opens nothing.
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, it, mock } from 'node:test';

mock.module('server-only', { defaultExport: {}, namedExports: {} });

const KEYS = [
  'PROMPT_DATA_DIR',
  'PROMPT_API_URL',
  'PROMPT_API_TOKEN',
  'PROMPT_AUTH_ENABLED',
  'PROMPT_SESSION_SECRET',
  'CASTCUT_SERVER_RUNS',
] as const;
const SAVED = Object.fromEntries(KEYS.map(key => [key, process.env[key]]));

let tempDir = '';

describe('start-up resume wiring', async () => {
  const { closeStudioDb } = await import('@/lib/sqlite/studio-db');
  const { invalidateAuthStoreCache } = await import('@/lib/auth/store');

  beforeEach(() => {
    tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'castcut-startup-resume-'));
    process.env.PROMPT_DATA_DIR = tempDir;
    process.env.PROMPT_SESSION_SECRET = 'test-session-secret-0123456789abcdef';
    delete process.env.CASTCUT_SERVER_RUNS;
    closeStudioDb();
    invalidateAuthStoreCache();
  });

  afterEach(() => {
    mock.restoreAll();
    closeStudioDb();
    invalidateAuthStoreCache();
    for (const key of KEYS) {
      if (SAVED[key] === undefined) delete process.env[key];
      else process.env[key] = SAVED[key];
    }
    fs.rmSync(tempDir, { recursive: true, force: true });
  });

  it('resumes every Play job in-process: no outgoing fetch, with a public PROMPT_API_URL and a token', async () => {
    process.env.PROMPT_API_URL = 'https://castcut.example.com';
    process.env.PROMPT_API_TOKEN = 'operator-token-123';
    process.env.PROMPT_AUTH_ENABLED = 'true';
    const fetched: string[] = [];
    mock.method(globalThis, 'fetch', async (input: unknown) => {
      fetched.push(String(input instanceof Request ? input.url : input));
      return new Response('{}');
    });
    const { resetStartupResumesForTest, runStartupResumes, startupResumeNames } = await import(
      './startup-resume-registry'
    );
    resetStartupResumesForTest();
    // The wiring registers at import; a module is evaluated once, so register through a fresh
    // copy of it.
    await import(`../../instrumentation-play.ts?fresh=${Date.now()}`);
    assert.deepEqual(startupResumeNames().sort(), [
      'autopilot',
      'cut-ready',
      'cut-renders',
      'read-lines',
      'scene-runs',
      'writer',
    ]);
    const said: string[] = [];
    const result = await runStartupResumes({ notice: input => void said.push(input.title) });
    await new Promise(resolve => setTimeout(resolve, 50));
    assert.deepEqual(result.failed, [], said.join('\n'));
    assert.equal(result.resumed.length, 6);
    assert.deepEqual(fetched, []);
    resetStartupResumesForTest();
  });

  it('a resumed writer asks only its LLM: nothing to PROMPT_API_URL, nothing with the token', async () => {
    process.env.PROMPT_API_URL = 'https://castcut.example.com';
    process.env.PROMPT_API_TOKEN = 'operator-token-123';
    const writer = await import('@/lib/day/writer-job-server');
    const { restartServerJobsForTest } = await import('@/lib/sqlite/server-jobs');
    // A writer cut short after its first scene (the writer test's pattern).
    let release = () => {};
    const until = new Promise<void>(resolve => (release = resolve));
    writer.setWriterPostForTest(async <T>(body: Record<string, unknown>): Promise<T> => {
      if (body.step === 'scene' && Number(body.index) === 1) await until;
      return (body.step === 'scene' ? { text: 'INT. CAFÉ - DAY\n\nA line.' } : { text: 'Noted.', open: '' }) as T;
    });
    const started = writer.startWriterJob({
      input: {
        base: { lead: 'Mara', cast: [], llmEnabled: true },
        outline: {
          title: 'The Letter',
          logline: 'A letter brings her home.',
          scenes: [1, 2, 3].map(n => ({ heading: 'INT. CAFÉ - DAY', summary: `Beat ${n}`, who: ['Mara'] })),
        },
        written: [],
        notes: [],
        bible: { people: 'Mara: quiet.', happened: [], open: 'The letter.' },
        seriesHappened: 0,
        checkScenes: false,
        editScenes: false,
        bestOfTwo: false,
      },
      castId: 'mara',
      sheet: {},
      owner: 'u1',
    })!;
    const deadline = Date.now() + 3000;
    while ((writer.getWriterJob(started.id)?.written.length ?? 0) < 1) {
      if (Date.now() > deadline) throw new Error('timed out');
      await new Promise(resolve => setTimeout(resolve, 5));
    }
    writer.resetWriterJobsForTest();
    restartServerJobsForTest();
    release();
    // From here the writer's real steps: in-process, asking the LLM (fetch, recorded here).
    writer.setWriterPostForTest(null);
    const fetched: Array<{ url: string; auth: string }> = [];
    mock.method(globalThis, 'fetch', async (input: unknown, init?: RequestInit) => {
      const url = String(input instanceof Request ? input.url : input);
      const headers = new Headers(init?.headers ?? (input instanceof Request ? input.headers : {}));
      fetched.push({ url, auth: headers.get('authorization') ?? '' });
      // An LLM's answer in both shapes the client reads (Ollama's and OpenAI's).
      const content = 'INT. CAFÉ - DAY\n\nMara reads the letter.';
      return new Response(
        JSON.stringify({
          message: { role: 'assistant', content },
          done: true,
          choices: [{ message: { role: 'assistant', content } }],
        }),
        { status: 200, headers: { 'content-type': 'application/json' } }
      );
    });
    const { resetStartupResumesForTest, runStartupResumes } = await import('./startup-resume-registry');
    resetStartupResumesForTest();
    await import(`../../instrumentation-play.ts?fresh=${Date.now()}`);
    const result = await runStartupResumes({ notice: () => {} });
    assert.deepEqual(result.failed, []);
    // Once it has asked, stopped; the stand-in fetch stays until it has ended (no late request).
    const asked = Date.now() + 5000;
    while (fetched.length === 0 && Date.now() < asked) {
      await new Promise(resolve => setTimeout(resolve, 10));
    }
    writer.stopWriterJob(started.id);
    const settled = Date.now() + 10_000;
    while (writer.getWriterJob(started.id)?.status === 'running' && Date.now() < settled) {
      await new Promise(resolve => setTimeout(resolve, 10));
    }
    assert.notEqual(writer.getWriterJob(started.id)?.status, 'running');
    assert.ok(fetched.length > 0, 'the resumed writer asked its LLM');
    for (const call of fetched) {
      assert.notEqual(new URL(call.url).origin, 'https://castcut.example.com', call.url);
      assert.ok(!call.auth.includes('operator-token-123'), call.url);
    }
    writer.resetWriterJobsForTest();
    resetStartupResumesForTest();
  });
});

/**
 * A run's checks with a hosted LLM picked (settings-parity audit B7, the security session's
 * decision of 2026-12-16): a run keeps no key, so its checks ask the server's own LLM, never the
 * hosted provider; What it did says so once; Start refuses only when the server's LLM can't
 * check. The adult check's path (serverLlmOnly) is unchanged.
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, describe, it, mock } from 'node:test';

mock.module('server-only', { defaultExport: {}, namedExports: {} });
const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'castcut-run-check-llm-'));
process.env.PROMPT_DATA_DIR = scratch;
process.env.LLM_API_BASE_URL = 'http://127.0.0.1:9/v1';

const KEY = 'sk-or-never-kept-1234';
/** A run's settings with OpenRouter picked, as a run's bundle has them (no key: sharedWithoutSecrets). */
const hosted = {
  sessionLlmProvider: 'openrouter',
  sessionLlmModel: 'openai/gpt-4o-mini',
  sessionLlmVisionModel: 'openai/gpt-4o',
  sessionLlmTemperature: 0.4,
} as const;
const server = {
  sessionLlmProvider: 'server',
  sessionLlmModel: 'qwen3:8b',
  sessionLlmVisionModel: 'qwen2.5vl:7b',
  sessionLlmTemperature: 0.4,
} as const;

const report = (extra: Record<string, unknown> = {}) =>
  ({
    prompt: 'she wears a black romper',
    drawnPeople: 1,
    slot: { id: 'evening', label: 'Evening', sceneHints: 'stirring a pot' },
    toolSettings: { dayMood: 'everyday' },
    character: { id: 'c', name: 'Mara', marks: [{ id: 'm1', what: 'round glasses', where: 'face' }] },
    leadNoun: 'woman',
    wardrobeLabel: () => 'Black romper',
    ...extra,
  }) as never;
const io = { loadBlob: async () => new Blob([new Uint8Array([1, 2, 3])], { type: 'image/png' }) };

/** The options a run's marks check asked with. */
async function marksAskedWith(shared: Record<string, unknown>) {
  const { readServerMarks } = await import('./run-checks-server');
  let asked: Record<string, unknown> | undefined;
  await readServerMarks({
    imageUrl: '/api/comfyui/view?filename=t.png&type=output',
    report: report(),
    shared: shared as never,
    io,
    readMarks: async input => {
      asked = input.llm as Record<string, unknown>;
      return { glasses: true, tattoos: [] } as never;
    },
  });
  return asked;
}

describe('a run’s checks with a hosted LLM picked (audit B7)', () => {
  after(async () => {
    (await import('../sqlite/studio-db')).closeStudioDb();
    fs.rmSync(scratch, { recursive: true, force: true });
  });

  it('hosted, no key: the check asks the server’s own LLM — no provider, model names or key', async () => {
    const asked = await marksAskedWith(hosted);
    assert.ok(asked, 'checked');
    assert.equal(asked.llmProvider, undefined, 'not OpenRouter');
    assert.equal(asked.llmApiKey, undefined);
    assert.equal(asked.llmModel, undefined, 'not a hosted model id sent to the server');
    assert.equal(asked.llmVisionModel, undefined);
    assert.equal(asked.temperature, 0.4, 'the rest of the run’s settings kept');
    // Even a bundle that did carry a key (an older or hand-made one): never used.
    const keyed = await marksAskedWith({ ...hosted, sessionLlmApiKey: KEY });
    assert.ok(!JSON.stringify(keyed).includes(KEY));
  });

  it('the server’s LLM picked: the options are as before', async () => {
    const { parseLlmRequestOptions, sharedLlmRequestBody } = await import('../llm/request-options');
    const { runCheckLlmOptions } = await import('./run-check-llm-server');
    const before = parseLlmRequestOptions(sharedLlmRequestBody(server as never));
    assert.deepEqual(runCheckLlmOptions(server as never), before);
    assert.deepEqual(await marksAskedWith(server), before);
    assert.equal(before.llmVisionModel, 'qwen2.5vl:7b');
  });

  it('every check of a run reads through the one helper (run-checks, run-review, run-recheck)', () => {
    const src = (file: string) => fs.readFileSync(new URL(file, import.meta.url), 'utf8');
    for (const file of ['./run-checks-server.ts', './run-review-server.ts', './run-recheck-server.ts']) {
      const text = src(file);
      assert.doesNotMatch(
        text.replace(/serverLlmOnly \? serverOwnLlmOptions\(pageLlm\)/, ''),
        /llm: parseLlmRequestOptions\(|const llm = parseLlmRequestOptions\(/,
        `${file}: no check reads the page's LLM options directly`
      );
      assert.match(text, /runCheckLlmOptions\(/, file);
    }
  });

  it('run-service-server: the page’s options only for the adult look and the classifier’s trigger', () => {
    const text = fs.readFileSync(new URL('./run-service-server.ts', import.meta.url), 'utf8');
    const reads = [...text.matchAll(/parseLlmRequestOptions\(sharedLlmRequestBody\(bundle\.queue!\.shared\)\)/g)];
    // Two askAdultAppearanceVision calls and the usesPageLlmProvider trigger — nothing else.
    assert.equal(reads.length, 3);
    for (const read of reads) {
      const before = text.slice(Math.max(0, read.index! - 260), read.index!);
      assert.match(before, /askAdultAppearanceVision\(|usesPageLlmProvider\(\s*$/);
    }
    assert.match(text, /llm: runCheckLlmOptions\(bundle\.queue!\.shared\)/, 'the clip’s drift look');
  });

  it('the run’s first look at a clip (drift), hosted: asks the server’s LLM', async () => {
    const { runClipDrift } = await import('./run-service-server');
    const asked: Array<Record<string, unknown>> = [];
    const drift = async (input: { llm?: unknown }) => {
      asked.push(input.llm as Record<string, unknown>);
      return { drifted: false, reasons: [] };
    };
    for (const shared of [hosted, { ...hosted, sessionLlmApiKey: KEY }]) {
      await runClipDrift(
        { queue: { shared } } as never,
        { clipUrl: '/api/comfyui/view?filename=c.mp4&type=output' },
        { appOrigin: 'http://app', userId: null, drift: drift as never }
      );
    }
    assert.equal(asked.length, 2);
    for (const llm of asked) {
      assert.equal(llm.llmProvider, undefined, 'not OpenRouter');
      assert.equal(llm.llmApiKey, undefined);
      assert.equal(llm.llmVisionModel, undefined);
    }
    // The server picked: as before.
    const { parseLlmRequestOptions, sharedLlmRequestBody } = await import('../llm/request-options');
    await runClipDrift(
      { queue: { shared: server } } as never,
      { clipUrl: '/c.mp4' },
      { appOrigin: 'http://app', userId: null, drift: drift as never }
    );
    assert.deepEqual(asked[2], parseLlmRequestOptions(sharedLlmRequestBody(server as never)));
  });

  it('the adult check is untouched: a held take still reads on the server’s own LLM', async () => {
    const { repairServerMarks } = await import('./run-checks-server');
    const { parseLlmRequestOptions, serverOwnLlmOptions, sharedLlmRequestBody } = await import(
      '../llm/request-options'
    );
    for (const shared of [hosted, server, { ...hosted, sessionLlmApiKey: KEY }]) {
      let asked: unknown;
      await repairServerMarks({
        imageUrl: '/api/comfyui/view?filename=t.png&type=output',
        report: report(),
        shared: shared as never,
        io,
        serverLlmOnly: true,
        readMarks: async (input: { llm?: unknown }) => {
          asked = input.llm;
          return { glasses: true, tattoos: [] } as never;
        },
      } as never);
      // As main computes it for a held take.
      const expected = serverOwnLlmOptions(parseLlmRequestOptions(sharedLlmRequestBody(shared as never)));
      assert.deepEqual(asked, expected, shared.sessionLlmProvider);
      assert.equal((asked as { llmProvider?: string }).llmProvider, undefined);
    }
    // Its files aren't changed by this PR (held-picture-llm-server.ts uses serverOwnLlmOptions).
    const held = fs.readFileSync(new URL('../adult/held-picture-llm-server.ts', import.meta.url), 'utf8');
    assert.match(held, /serverOwnLlmOptions/);
    assert.doesNotMatch(held, /run-check-llm/);
  });

  it('What it did’s line: the provider’s name only', async () => {
    const { runCheckLlmNote } = await import('./run-check-llm-server');
    assert.equal(runCheckLlmNote(hosted as never), "Checks used the server's LLM, not OpenRouter.");
    assert.equal(runCheckLlmNote({ sessionLlmProvider: 'groq' } as never), "Checks used the server's LLM, not Groq.");
    assert.equal(runCheckLlmNote(server as never), '');
    assert.equal(runCheckLlmNote({} as never), '');
    // The run record: run-loop-server.test.ts (a run with OpenRouter picked).
  });

  it('Start: refused only for a hosted provider with checks on and no vision model on the server', async () => {
    const { runCheckLlmRefusal } = await import('./run-check-llm-server');
    const none = { visionModel: async () => undefined };
    const ready = { visionModel: async () => 'qwen2.5vl:7b' };
    assert.match(
      (await runCheckLlmRefusal(hosted as never, none)) ?? '',
      /^This run's checks use the server's LLM, and it has no vision model ready\. Set one up in Settings → LLM/
    );
    assert.equal(await runCheckLlmRefusal(hosted as never, ready), null, 'the server can check');
    assert.equal(await runCheckLlmRefusal(server as never, none), null, 'the server picked: as before');
    assert.equal(
      await runCheckLlmRefusal({ ...hosted, sessionLlmEnabled: false } as never, none),
      null,
      'the LLM off by choice: checks off, nothing to refuse'
    );
    // Only the server decides: a vision model named by the page doesn't count.
    let askedWith: unknown;
    await runCheckLlmRefusal(hosted as never, {
      visionModel: async llm => {
        askedWith = llm;
        return undefined;
      },
    });
    assert.equal((askedWith as { llmVisionModel?: string }).llmVisionModel, undefined);
    assert.equal((askedWith as { llmProvider?: string }).llmProvider, undefined);
  });

  it('Start from the page refuses it before anything renders; a resumed run isn’t asked', async () => {
    const { writeRunBundle } = await import('../sqlite/scene-run-bundles');
    const { startServerRunFromPage, serverRunActive } = await import('./run-service-server');
    const { DEFAULT_SHARED_SETTINGS } = await import('../settings/cache');
    const bundle = {
      version: 1,
      runId: 'run-h',
      castId: 'cast-1',
      capturedAt: 1,
      settings: { model: 'qwen-image-2512' },
      cast: [],
      scenes: [],
      queue: {
        shared: { ...DEFAULT_SHARED_SETTINGS, ...hosted },
        comfyUi: {},
        workflowFiles: [],
        queueParams: {},
        samplerMemory: {},
      },
      page: { sceneTool: { scenes: [] }, gallery: [], leanChrome: false, locations: [] },
      metrics: { weakLayouts: [] },
    };
    assert.ok(writeRunBundle('global', 'run-h', bundle));
    const started = await startServerRunFromPage('global', 'run-h', 'http://127.0.0.1:1', {
      visionModel: async () => undefined,
    });
    assert.equal(started.ok, false);
    assert.equal((started as { status?: number }).status, 409);
    assert.match((started as { error?: string }).error ?? '', /no vision model ready/);
    assert.equal(serverRunActive('global', 'run-h'), false);
  });

  it('a run resumed from a hosted bundle stored before this change: its checks ask the server’s LLM', async () => {
    const { writeRunBundle, readRunBundle } = await import('../sqlite/scene-run-bundles');
    const { normalizeRunBundle } = await import('./run-bundle');
    const { DEFAULT_SHARED_SETTINGS } = await import('../settings/cache');
    const stored = {
      version: 1,
      runId: 'run-old',
      castId: 'cast-1',
      capturedAt: 1,
      settings: { model: 'qwen-image-2512' },
      cast: [],
      scenes: [],
      queue: {
        shared: { ...DEFAULT_SHARED_SETTINGS, ...hosted },
        comfyUi: {},
        workflowFiles: [],
      },
      metrics: { weakLayouts: [] },
    };
    writeRunBundle('global', 'run-old', stored);
    const bundle = normalizeRunBundle(readRunBundle('global', 'run-old'))!;
    // Nothing stored was rewritten: the provider is still in the bundle.
    assert.equal(bundle.queue?.shared.sessionLlmProvider, 'openrouter');
    const asked = await marksAskedWith(bundle.queue!.shared as never);
    assert.equal(asked?.llmProvider, undefined);
    assert.equal(asked?.llmVisionModel, undefined);
    // The run's other LLM steps (deliveries, the cut's read-ahead) too.
    const { runLlmOptions } = await import('./run-llm-options');
    const options = runLlmOptions(bundle);
    assert.equal(options.llmModel, undefined);
    assert.equal(options.llmVisionModel, undefined);
    assert.equal(options.temperature, 0.4);
    assert.equal(runLlmOptions({ queue: { shared: server as never } }).llmModel, 'qwen3:8b');
  });
});

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { join } from 'node:path';
import { after, afterEach, before, describe, it, mock } from 'node:test';
import { POST as generatePost } from '@/app/api/generate/route';
import { POST as hookGeneratePost } from '@/app/api/hooks/generate/route';
import { POST as embeddingsPost } from '@/app/api/search/embeddings/route';
import { decideAdultGate } from '@/lib/adult/adult-appearance-gate';
import { STUDIO_ONLY_API_ROUTES } from '@/lib/app/profile';
import { chatCompletion, visionCompletion } from '@/lib/llm/client';
import {
  acquireLlmSlot,
  acquireLlmSlotWaiting,
  getLlmInflightCount,
  resetLlmInflightForTests,
} from '@/lib/llm/backpressure';
import { requestAbortSignal, requestGone, withRequestSignal } from './request-abort';
import { detachedFromPage, stopsWithPage } from './request-abort-server';

/**
 * Issue #142: a page that closes mid-request must not keep the LLM busy. A stand-in LLM holds
 * every chat call until the caller closes it (or HOLD_MS passes); before the fix two abandoned
 * `POST /api/generate` calls held both LLM slots for the whole hold and the next call got 429.
 */

// The stand-in holds far longer than any wait below, so a slot that comes free (or a call that
// stops) inside a wait can only be the abort's doing, never the hold running out.
const HOLD_MS = 60_000;
// How long a test waits for the abort's effects. Generous so a loaded CI runner can't flake it;
// still well under HOLD_MS, so before the fix (slots held for the whole hold) the wait times out.
const RELEASE_WAIT_MS = 15_000;
const PNG_1PX =
  'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';

type Call = { path: string; opened: number; closedByCaller?: number; answered?: number };

function startStandIn() {
  const calls: Call[] = [];
  let hold = true;
  const server: Server = createServer((req, res) => {
    if (req.url?.endsWith('/models')) {
      res.setHeader('content-type', 'application/json');
      res.end(JSON.stringify({ data: [{ id: 'standin' }] }));
      return;
    }
    // Ollama's embeddings route (the base URL without /v1), for /api/search/embeddings.
    const embeddings = req.url === '/api/embeddings';
    if (!req.url?.includes('/chat/completions') && !embeddings) {
      res.statusCode = 404;
      res.end('{}');
      return;
    }
    req.resume();
    const call: Call = { path: req.url ?? '', opened: Date.now() };
    calls.push(call);
    const answer = () => {
      call.answered = Date.now();
      res.setHeader('content-type', 'application/json');
      res.end(
        JSON.stringify(
          embeddings
            ? { embedding: [0.1, 0.2, 0.3] }
            : {
                choices: [
                  { message: { role: 'assistant', content: 'a woman in a sunlit kitchen' } },
                ],
              }
        )
      );
    };
    if (!hold) return answer();
    const timer = setTimeout(answer, HOLD_MS);
    res.on('close', () => {
      if (call.answered) return;
      clearTimeout(timer);
      call.closedByCaller = Date.now();
    });
  });
  return {
    server,
    calls,
    setHold(value: boolean) {
      hold = value;
    },
  };
}

async function until(check: () => boolean, ms = 3000): Promise<void> {
  const deadline = Date.now() + ms;
  while (!check()) {
    if (Date.now() > deadline) throw new Error('timed out waiting');
    await new Promise(resolve => setTimeout(resolve, 10));
  }
}

const generateRequest = (signal?: AbortSignal) =>
  new Request('http://castcut.test/api/generate', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      input: 'a woman in a kitchen',
      mode: 'positive',
      llmEnabled: true,
      allowTemplateFallback: false,
    }),
    signal,
  });

describe('abandoned requests release the LLM (issue #142)', () => {
  const standIn = startStandIn();
  const saved = {
    LLM_API_BASE_URL: process.env.LLM_API_BASE_URL,
    LLM_MODEL: process.env.LLM_MODEL,
    LLM_VISION_MODEL: process.env.LLM_VISION_MODEL,
    LLM_ENABLED: process.env.LLM_ENABLED,
    LLM_MAX_INFLIGHT: process.env.LLM_MAX_INFLIGHT,
  };

  before(async () => {
    await new Promise<void>(resolve => standIn.server.listen(0, '127.0.0.1', resolve));
    const port = (standIn.server.address() as AddressInfo).port;
    process.env.LLM_API_BASE_URL = `http://127.0.0.1:${port}/v1`;
    process.env.LLM_MODEL = 'standin';
    process.env.LLM_VISION_MODEL = 'standin-vl';
    process.env.LLM_ENABLED = 'true';
    process.env.LLM_MAX_INFLIGHT = '2';
    resetLlmInflightForTests();
  });

  afterEach(() => {
    standIn.setHold(true);
    standIn.calls.length = 0;
    mock.restoreAll();
  });

  after(() => {
    standIn.server.closeAllConnections();
    standIn.server.close();
    for (const [key, value] of Object.entries(saved)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  });

  it('two abandoned /api/generate calls free both LLM slots at once; the next call is answered, not 429', async () => {
    const errors = mock.method(console, 'error', () => undefined);
    const warnings = mock.method(console, 'warn', () => undefined);
    const pages = [new AbortController(), new AbortController()];
    const replies = pages.map(page => generatePost(generateRequest(page.signal)));
    await until(() => standIn.calls.length === 2);
    assert.equal(getLlmInflightCount(), 2, 'both slots held while the LLM works');

    pages.forEach(page => page.abort());
    // Before the fix both slots stayed held for the stand-in's whole hold (60 s here, up to the
    // LLM timeout live), so this wait timed out and the next call got 429 "LLM is busy". No
    // wall-clock bound: a busy runner may take a while, but only the abort can free them in time.
    await until(() => getLlmInflightCount() === 0, RELEASE_WAIT_MS);
    const abandoned = standIn.calls.slice(0, 2);
    assert.ok(
      abandoned.every(call => call.answered === undefined),
      'the slots came free while the LLM was still holding both calls'
    );
    standIn.setHold(false);
    const next = await generatePost(generateRequest());
    assert.equal(next.status, 200, `the next call is answered (got ${next.status})`);
    const body = (await next.json()) as { provider?: string };
    assert.equal(body.provider, 'llm');

    const statuses = await Promise.all(replies.map(reply => reply.then(r => r.status)));
    // Both LLM calls stopped: the caller closed them, the stand-in never answered them.
    await until(() => abandoned.every(call => call.closedByCaller !== undefined), RELEASE_WAIT_MS);
    assert.ok(abandoned.every(call => call.answered === undefined), 'neither call ran to its answer');
    // Nobody reads the answer; it is not an error either.
    assert.deepEqual(statuses, [499, 499]);
    assert.equal(errors.mock.callCount(), 0, 'nothing logged as an error');
    assert.equal(warnings.mock.callCount(), 0, 'nothing logged as a warning');
  });

  it('with the template fallback on, an abandoned call stops the LLM and logs no fallback warning', async () => {
    const warnings = mock.method(console, 'warn', () => undefined);
    const errors = mock.method(console, 'error', () => undefined);
    const page = new AbortController();
    const request = new Request('http://castcut.test/api/generate', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ input: 'a woman in a kitchen', allowTemplateFallback: true }),
      signal: page.signal,
    });
    const reply = generatePost(request);
    await until(() => standIn.calls.length === 1);
    page.abort();
    await reply;
    await until(() => standIn.calls[0]!.closedByCaller !== undefined, RELEASE_WAIT_MS);
    assert.equal(getLlmInflightCount(), 0);
    assert.equal(warnings.mock.callCount(), 0);
    assert.equal(errors.mock.callCount(), 0);
  });

  it('an outside tool that hangs up on /api/hooks/generate frees its LLM slot too', async () => {
    const savedSecret = process.env.INBOUND_WEBHOOK_SECRET;
    process.env.INBOUND_WEBHOOK_SECRET = 'hook-secret';
    const warnings = mock.method(console, 'warn', () => undefined);
    const errors = mock.method(console, 'error', () => undefined);
    try {
      const caller = new AbortController();
      const reply = hookGeneratePost(
        new Request('http://castcut.test/api/hooks/generate', {
          method: 'POST',
          headers: { 'content-type': 'application/json', 'x-prompt-hook-secret': 'hook-secret' },
          body: JSON.stringify({ input: 'a woman in a kitchen' }),
          signal: caller.signal,
        })
      );
      await until(() => standIn.calls.length === 1);
      assert.equal(getLlmInflightCount(), 1);
      caller.abort();
      assert.equal((await reply).status, 499);
      await until(() => standIn.calls[0]!.closedByCaller !== undefined);
      assert.equal(getLlmInflightCount(), 0);
      assert.equal(warnings.mock.callCount(), 0);
      assert.equal(errors.mock.callCount(), 0);
    } finally {
      if (savedSecret === undefined) delete process.env.INBOUND_WEBHOOK_SECRET;
      else process.env.INBOUND_WEBHOOK_SECRET = savedSecret;
    }
  });

  it('an abandoned adult check frees its slot and gives no answer: the picture stays held', async () => {
    // The adult check's modules are server-only (that guard throws outside a server build).
    mock.module('server-only', { defaultExport: {}, namedExports: {} });
    const { POST: adultCheckPost } = await import('@/app/api/adult-check/route');
    const page = new AbortController();
    const reply = adultCheckPost(
      new Request('http://castcut.test/api/adult-check', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ image: PNG_1PX.split(',')[1], mimeType: 'image/png' }),
        signal: page.signal,
      })
    );
    await until(() => standIn.calls.length === 1);
    page.abort();
    const response = await reply;
    await until(() => standIn.calls[0]!.closedByCaller !== undefined, RELEASE_WAIT_MS);
    assert.equal(getLlmInflightCount(), 0);
    // No verdict leaves the route: an empty 499, never `{ available, reply }`.
    assert.equal(response.status, 499);
    assert.equal(await response.text(), '');
    // What the page (if still there) makes of no answer: held (adult-appearance-gate-client.ts
    // keeps reply null on a failed or non-ok fetch), never passed.
    const decision = decideAdultGate({ visionAvailable: true, reply: null, strongTake: false });
    assert.notEqual(decision.verdict, 'pass');
  });

  // The routes #142's audit found still holding the LLM after their page went (2026-12-13).
  const LATER_ROUTES: { route: string; body: Record<string, unknown> }[] = [
    { route: 'format', body: { input: 'a woman in a kitchen', smartFormat: true } },
    {
      route: 'script-episode',
      body: { step: 'outline', premise: 'Two friends open a bakery.', lead: 'Lead', minutes: 5 },
    },
    { route: 'pet', body: { input: 'a dog in a garden', llmEnabled: true } },
    { route: 'background', body: { input: 'a quiet harbour', llmEnabled: true } },
  ];
  for (const { route, body } of LATER_ROUTES) {
    it(`an abandoned /api/${route} call frees its LLM slot, answers 499 and logs nothing`, async () => {
      // Pet and Background answer only in Prompt Studio: asked here as it runs them.
      mock.module('./studio-only-route', {
        namedExports: { studioOnlyRoute: <T>(handler: T) => handler },
      });
      const warnings = mock.method(console, 'warn', () => undefined);
      const errors = mock.method(console, 'error', () => undefined);
      const { POST } = (await import(`@/app/api/${route}/route`)) as {
        POST: (request: Request) => Promise<Response>;
      };
      const page = new AbortController();
      const reply = POST(
        new Request(`http://castcut.test/api/${route}`, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify(body),
          signal: page.signal,
        })
      );
      await until(() => standIn.calls.length === 1);
      assert.equal(getLlmInflightCount(), 1, 'the slot is held while the LLM works');
      page.abort();
      // Before the fix the route held its slot for the stand-in's whole hold (60 s).
      await until(() => getLlmInflightCount() === 0, RELEASE_WAIT_MS);
      const response = await reply;
      assert.equal(response.status, 499);
      assert.equal(await response.text(), '');
      await until(() => standIn.calls[0]!.closedByCaller !== undefined, RELEASE_WAIT_MS);
      assert.equal(standIn.calls.length, 1, 'no second LLM call (no retry, no next attempt)');
      assert.equal(standIn.calls[0]!.answered, undefined);
      assert.equal(warnings.mock.callCount(), 0, 'nothing logged as a warning');
      assert.equal(errors.mock.callCount(), 0, 'nothing logged as an error');
    });
  }

  it('a vision call inside a wrapped route stops with the page too', async () => {
    const page = new AbortController();
    const handler = stopsWithPage(async (_request: Request) => {
      await visionCompletion({
        systemPrompt: 'Describe.',
        textPrompt: 'What is shown?',
        imageDataUrl: PNG_1PX,
        maxTokens: 50,
      });
      return new Response('done');
    });
    const reply = handler(new Request('http://castcut.test/x', { method: 'POST', signal: page.signal }));
    await until(() => standIn.calls.length === 1);
    page.abort();
    assert.equal((await reply).status, 499);
    await until(() => standIn.calls[0]!.closedByCaller !== undefined, RELEASE_WAIT_MS);
    assert.equal(getLlmInflightCount(), 0);
  });

  it('an abandoned /api/search/embeddings call stops its Ollama call before its own 15 s limit', async () => {
    const errors = mock.method(console, 'error', () => undefined);
    const warnings = mock.method(console, 'warn', () => undefined);
    const page = new AbortController();
    const reply = embeddingsPost(
      new Request('http://castcut.test/api/search/embeddings', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        // Text no earlier test embedded: embedText caches what it has embedded.
        body: JSON.stringify({
          query: 'abandoned embeddings query',
          items: [
            { id: 'a', text: 'abandoned embeddings item one' },
            { id: 'b', text: 'abandoned embeddings item two' },
          ],
        }),
        signal: page.signal,
      })
    );
    await until(() => standIn.calls.length === 1);
    assert.equal(standIn.calls[0]!.path, '/api/embeddings');
    page.abort();
    assert.equal((await reply).status, 499);
    // Before the fix the call ran to its own 15 s limit, then the route carried on to embed each
    // item; this wait is well under that limit, so only the page's abort can close the call.
    await until(() => standIn.calls[0]!.closedByCaller !== undefined, 5_000);
    assert.equal(standIn.calls[0]!.answered, undefined);
    await new Promise(resolve => setTimeout(resolve, 200));
    assert.equal(standIn.calls.length, 1, 'no call for the items after the abort');
    assert.equal(errors.mock.callCount(), 0, 'nothing logged as an error');
    assert.equal(warnings.mock.callCount(), 0, 'nothing logged as a warning');
  });

  it('work started outside the page (a background job) is not stopped when the page goes', async () => {
    standIn.setHold(false);
    const page = new AbortController();
    let job: Promise<string> | null = null;
    const handler = stopsWithPage(async (_request: Request) => {
      job = detachedFromPage(() =>
        chatCompletion({ messages: [{ role: 'user', content: 'hi' }], maxTokens: 10 })
      );
      return new Response('started');
    });
    page.abort();
    await handler(new Request('http://castcut.test/x', { method: 'POST', signal: page.signal }));
    assert.match(await job!, /kitchen/);
  });

  it('an abandoned wait for a busy slot stops waiting and takes no slot', async () => {
    const held = [acquireLlmSlot(), acquireLlmSlot()];
    try {
      const page = new AbortController();
      const waiting = acquireLlmSlotWaiting(60_000, page.signal);
      setTimeout(() => page.abort(), 50);
      const started = Date.now();
      await assert.rejects(waiting);
      assert.ok(Date.now() - started < 1000);
      assert.equal(getLlmInflightCount(), 2);
    } finally {
      held.forEach(release => release());
    }
  });

  it('outside a wrapped route there is no page signal, and nothing reads as gone', () => {
    assert.equal(requestAbortSignal(), undefined);
    assert.equal(requestGone(), false);
    const own = new AbortController();
    assert.equal(withRequestSignal(own.signal), own.signal);
  });
});

/** #142's "LLM, inline" list and three more inline LLM routes: each POST stops with the page. */
const INLINE_LLM_ROUTES = [
  'generate',
  'refine',
  'image-prompt',
  'video-prompt',
  'controlnet',
  'character',
  'compose',
  'fantasy',
  'logo',
  'topics',
  'topics/batch',
  'roleplay',
  'day-event',
  'day-premise',
  'story/notes',
  'pose-gesture',
  'play-slot-review',
  'footwear-check',
  'vision-scan',
  'adult-check',
  'outfit-check',
  'room-check',
  'marks-check',
  'gallery/vision-review',
  'gallery/caption',
  'best-of-n/rank',
  'best-of-n/rank-images',
  'script-shots',
  'dub-lines',
  'duo',
  'random-scene',
  'clip/drift',
  'film/line-delivery',
  'spoken-line',
  'clip/extend',
  // Not on #142's list, but also inline LLM calls.
  'nsfw-generate',
  'hooks/generate',
  'compose/transfer-scan',
  // Found by the 2026-12-13 audit of routes still without the page's signal.
  'format',
  'pet',
  'background',
  'batch',
  'aesthetic/score',
  'script-episode',
  // An Ollama embeddings call (no LLM slot) with its own 15 s limit, joined to the page's signal.
  'search/embeddings',
];

describe('the inline LLM routes are wrapped (issue #142)', () => {
  for (const route of INLINE_LLM_ROUTES) {
    it(`/api/${route}`, () => {
      const source = readFileSync(
        join(process.cwd(), 'src', 'app', 'api', ...route.split('/'), 'route.ts'),
        'utf8'
      );
      assert.match(
        source,
        STUDIO_ONLY_API_ROUTES.includes(`/api/${route}`)
          ? /^export const POST = studioOnlyRoute\(stopsWithPage\(handlePost\)\);$/m
          : /^export const POST = stopsWithPage\(handlePost\);$/m
      );
      assert.doesNotMatch(source, /export async function POST\b/);
    });
  }
});

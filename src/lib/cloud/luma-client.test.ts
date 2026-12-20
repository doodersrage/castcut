/**
 * The Luma adapter on the Agents API (luma-client.ts), against a mocked Luma: what each kind of
 * clip sends, the Files upload for a large start frame, extend, and that nothing sent ever links
 * back into the app.
 */
import assert from 'node:assert/strict';
import { after, afterEach, before, beforeEach, describe, it, mock } from 'node:test';

mock.module('server-only', { defaultExport: {}, namedExports: {} });

// Result hosts are looked up before a download; answer with a public address, without DNS.
// Results are fetched over a connection pinned to the checked address: through the stub here.
let safety: typeof import('../server/url-safety-server');
before(async () => {
  safety = await import('../server/url-safety-server');
  safety.setHostLookupForTests(async () => ['93.184.215.14']);
  safety.setPinnedTransportForTests((url, _address, init) =>
    globalThis.fetch(url.toString(), { ...init, redirect: 'manual' })
  );
});
after(() => {
  safety.setHostLookupForTests(null);
  safety.setPinnedTransportForTests(null);
});

type Call = { url: string; method: string; body: string | null; headers: Record<string, string> };
let calls: Call[] = [];
let answer: (call: Call) => Response;

const realFetch = globalThis.fetch;
const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

beforeEach(() => {
  calls = [];
  answer = () => json({ id: 'gen_0001aaaa', state: 'queued', output: [] }, 201);
  // Follows redirects as the real fetch does unless asked not to (redirect: 'manual'), so a
  // download that leaves redirects to fetch is seen reaching where they point.
  const stub = async (input: string | URL | Request, init?: RequestInit, hops = 0): Promise<Response> => {
    const call: Call = {
      url: String(input),
      method: init?.method ?? 'GET',
      body:
        typeof init?.body === 'string'
          ? init.body
          : init?.body
            ? `<${(init.body as Uint8Array).byteLength} bytes>`
            : null,
      headers: (init?.headers as Record<string, string>) ?? {},
    };
    calls.push(call);
    const response = answer(call);
    const location = response.headers.get('location');
    if (init?.redirect !== 'manual' && location && response.status >= 300 && response.status < 400 && hops < 5) {
      return stub(new URL(location, call.url).toString(), { ...init, method: 'GET', body: undefined }, hops + 1);
    }
    return response;
  };
  globalThis.fetch = stub as typeof fetch;
});
afterEach(() => {
  globalThis.fetch = realFetch;
});

type Sent = {
  video: { start_frame?: unknown; duration?: string };
  aspect_ratio?: string;
  mime_type?: string;
  size_bytes?: number;
  purpose?: string;
} & Record<string, unknown>;
const sent = (i = 0) => JSON.parse(calls[i]!.body ?? '{}') as Sent;

describe('Luma on the Agents API', () => {
  it('text-to-video: ray-3.2, no start frame, 10 s when asked', async () => {
    const { queueLumaImage } = await import('./luma-client');
    const result = await queueLumaImage({
      prompt: 'a lighthouse at dusk',
      tool: 'video',
      clipMode: 't2v',
      durationSec: 10,
      apiKey: 'luma-api-test',
      width: 1280,
      height: 720,
    });
    assert.equal(result.ok, true);
    assert.equal(result.promptId, 'ray-3.2::gen_0001aaaa');
    assert.equal(calls[0]!.url, 'https://agents.lumalabs.ai/v1/generations');
    assert.equal(calls[0]!.headers.Authorization, 'Bearer luma-api-test');
    assert.deepEqual(sent(), {
      model: 'ray-3.2',
      type: 'video',
      prompt: 'a lighthouse at dusk',
      aspect_ratio: '16:9',
      video: { resolution: '720p', duration: '10s' },
    });
  });

  it('image-to-video: the start frame goes inline, never as a link into the app', async () => {
    const { queueLumaImage, storeLumaUpload } = await import('./luma-client');
    const picture = Buffer.from('a-small-png-picture');
    const { name } = storeLumaUpload({ bytes: picture, mimeType: 'image/png' });
    const result = await queueLumaImage({
      prompt: 'she turns to the window',
      tool: 'video',
      clipMode: 'i2v',
      durationSec: 10,
      apiKey: 'luma-api-test',
      imageFilename: name,
    });
    assert.equal(result.ok, true);
    assert.equal(calls.length, 1);
    assert.deepEqual(sent().video.start_frame, {
      data: picture.toString('base64'),
      media_type: 'image/png',
    });
    // Sent as asked: Luma's docs say no 10 s from a picture, but it isn't blocked here on their
    // word alone — Luma's own error is shown if it refuses.
    assert.equal(sent().video.duration, '10s');
    assert.doesNotMatch(calls[0]!.body!, /\/api\/|https?:\/\/(?!agents\.lumalabs)/);
  });

  it('a large start frame goes through Luma’s Files upload and is sent by id', async () => {
    const { queueLumaImage, storeLumaUpload } = await import('./luma-client');
    const { name } = storeLumaUpload({ bytes: Buffer.alloc(5 * 1024 * 1024, 7), mimeType: 'image/jpeg' });
    answer = call => {
      if (call.url.endsWith('/v1/files') && call.method === 'POST')
        return json({
          id: 'file_123',
          state: 'pending',
          upload: { url: 'https://uploads.lumalabs.ai/put/abc', method: 'PUT', headers: { 'content-type': 'image/jpeg' } },
        }, 201);
      if (call.url === 'https://uploads.lumalabs.ai/put/abc') return new Response(null, { status: 200 });
      if (call.url.endsWith('/v1/files/file_123/complete')) return json({ id: 'file_123', state: 'ready' });
      return json({ id: 'gen_0002bbbb', state: 'queued', output: [] }, 201);
    };
    const result = await queueLumaImage({
      prompt: 'p',
      tool: 'video',
      clipMode: 'i2v',
      apiKey: 'luma-api-test',
      imageFilename: name,
    });
    assert.equal(result.ok, true, result.error);
    assert.deepEqual(
      calls.map(call => `${call.method} ${call.url}`),
      [
        'POST https://agents.lumalabs.ai/v1/files',
        'PUT https://uploads.lumalabs.ai/put/abc',
        'POST https://agents.lumalabs.ai/v1/files/file_123/complete',
        'POST https://agents.lumalabs.ai/v1/generations',
      ]
    );
    const file = sent(0);
    assert.equal(file.mime_type, 'image/jpeg');
    assert.equal(file.size_bytes, 5 * 1024 * 1024);
    assert.equal(file.purpose, 'input');
    assert.deepEqual(sent(3).video.start_frame, { file_id: 'file_123' });
  });

  it('extend: a Luma clip carried on by its generation id; any other clip is refused', async () => {
    const { queueLumaImage } = await import('./luma-client');
    // The parent clip's job is on record (as every Luma job queued since owners were recorded is):
    // one no one could be traced to waits for its picture check first (untraced-egress.test.ts).
    const fs = await import('node:fs');
    const os = await import('node:os');
    const path = await import('node:path');
    const previousDataDir = process.env.PROMPT_DATA_DIR;
    const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'castcut-luma-extend-'));
    process.env.PROMPT_DATA_DIR = dataDir;
    const { closeStudioDb } = await import('../sqlite/studio-db');
    closeStudioDb();
    const { recordEngineJobOwner } = await import('../engine/engine-file-owner-server');
    await recordEngineJobOwner('luma', 'ray-3.2::gen_parent01', '');
    calls = [];
    try {
    const ok = await queueLumaImage({
      prompt: 'she keeps walking',
      tool: 'video',
      clipMode: 'extend',
      apiKey: 'luma-api-test',
      videoUrl: '/api/luma/view?filename=gen_parent01.mp4&subfolder=ray-3_dot_2&type=output',
    });
    assert.equal(ok.ok, true);
    assert.deepEqual(sent().video.start_frame, { generation_id: 'gen_parent01' });
    assert.equal(sent().aspect_ratio, undefined);

    calls = [];
    const other = await queueLumaImage({
      prompt: 'p',
      tool: 'video',
      clipMode: 'extend',
      apiKey: 'luma-api-test',
      videoUrl: '/api/comfyui/view?filename=clip.mp4',
    });
    assert.equal(other.ok, false);
    assert.match(other.error ?? '', /only a clip Luma made.*Continue from last frame/);
    assert.equal(calls.length, 0);
    } finally {
      closeStudioDb();
      if (previousDataDir === undefined) delete process.env.PROMPT_DATA_DIR;
      else process.env.PROMPT_DATA_DIR = previousDataDir;
      fs.rmSync(dataDir, { recursive: true, force: true });
    }
  });

  it('a length Luma refuses: its own error is shown', async () => {
    const { queueLumaImage, storeLumaUpload } = await import('./luma-client');
    const { name } = storeLumaUpload({ bytes: Buffer.from('png'), mimeType: 'image/png' });
    answer = () =>
      json({ detail: "duration '10s' is not supported with start_frame / end_frame" }, 400);
    const result = await queueLumaImage({
      prompt: 'p',
      tool: 'video',
      clipMode: 'i2v',
      durationSec: 10,
      apiKey: 'luma-api-test',
      imageFilename: name,
    });
    assert.equal(result.ok, false);
    assert.equal(result.status, 400);
    assert.equal(result.error, "duration '10s' is not supported with start_frame / end_frame");
  });

  it('a key Luma refuses says where a new key comes from', async () => {
    const { queueLumaImage } = await import('./luma-client');
    answer = () => json({ detail: 'Invalid API key' }, 401);
    const result = await queueLumaImage({ prompt: 'p', tool: 'video', apiKey: 'old-dream-machine-key' });
    assert.equal(result.ok, false);
    assert.equal(result.status, 401);
    assert.match(result.error ?? '', /platform\.lumalabs\.ai/);
  });

  it('a finished generation is downloaded from its output link; a failed one says why', async () => {
    const { fetchLumaJobStatus, getLumaOutput } = await import('./luma-client');
    answer = call =>
      call.url.endsWith('/v1/generations/gen_0003cccc')
        ? json({ id: 'gen_0003cccc', state: 'completed', output: [{ type: 'video', url: 'https://cdn.lumalabs.ai/out.mp4' }] })
        : new Response(Buffer.from('mp4-bytes'), { status: 200, headers: { 'content-type': 'video/mp4' } });
    const done = await fetchLumaJobStatus('ray-3.2::gen_0003cccc', 'luma-api-test');
    assert.equal(done?.status, 'completed');
    assert.deepEqual(done?.images, [{ filename: 'gen_0003cccc.mp4', subfolder: 'ray-3_dot_2', type: 'output' }]);
    assert.equal(getLumaOutput('ray-3_dot_2', 'gen_0003cccc.mp4')?.bytes.toString(), 'mp4-bytes');

    answer = () => json({ id: 'gen_0004dddd', state: 'failed', failure_code: 'content_moderated' });
    const failed = await fetchLumaJobStatus('ray-3.2::gen_0004dddd', 'luma-api-test');
    assert.equal(failed?.status, 'error');
    assert.match(failed?.statusMessage ?? '', /moderation/);
  });

  it('a result on a host that is not Luma’s is refused, never downloaded', async () => {
    const { fetchLumaJobStatus } = await import('./luma-client');
    answer = call =>
      call.url.endsWith('/v1/generations/gen_0005eeee')
        ? json({ id: 'gen_0005eeee', state: 'completed', output: [{ type: 'video', url: 'https://files.example.com/out.mp4' }] })
        : new Response(Buffer.from('mp4-bytes'), { status: 200, headers: { 'content-type': 'video/mp4' } });
    const result = await fetchLumaJobStatus('ray-3.2::gen_0005eeee', 'luma-api-test');
    assert.equal(result?.status, 'error');
    assert.match(result?.statusMessage ?? '', /not on a Luma host/);
    assert.ok(!calls.some(call => call.url.includes('files.example.com')));
  });

  it('a Luma-host result that redirects to a private address is refused there', async () => {
    const { fetchLumaJobStatus } = await import('./luma-client');
    answer = call =>
      call.url.endsWith('/v1/generations/gen_0006ffff')
        ? json({ id: 'gen_0006ffff', state: 'completed', output: [{ type: 'video', url: 'https://storage.cdn-luma.com/dream_machine/out.mp4' }] })
        : new Response(null, { status: 302, headers: { location: 'http://127.0.0.1:8188/view' } });
    const result = await fetchLumaJobStatus('ray-3.2::gen_0006ffff', 'luma-api-test');
    assert.equal(result?.status, 'error');
    assert.match(result?.statusMessage ?? '', /private or local address \(127\.0\.0\.1\)/);
    assert.ok(!calls.some(call => call.url.includes('127.0.0.1:8188')));
  });
});

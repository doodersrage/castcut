import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, it, mock } from 'node:test';

// This browser's cache (film-read-lines), held here: the real one needs a window.
let browser: Record<string, string> = {};

/** The page's fetch, answered by the real route and store (a throwaway data folder). */
let serve: (request: Request) => Promise<Response> = async () => new Response('', { status: 404 });
const sent: { method: string; body: Record<string, unknown> }[] = [];
const realFetch = globalThis.fetch;
function serveFromRoute() {
  globalThis.fetch = (async (_url: string, init?: RequestInit) => {
    const body = JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>;
    sent.push({ method: init?.method ?? 'GET', body });
    return serve(
      new Request('http://local/api/film/read-lines', {
        method: init?.method,
        body: init?.body as string,
      })
    );
  }) as typeof fetch;
}
const settle = () => new Promise(resolve => setTimeout(resolve, 20));

describe('Cut’s read lines: the server first, then this browser (stage 1, item 5)', async () => {
  const real = await import('./read-lines');
  mock.module('./read-lines', {
    namedExports: {
      ...real,
      loadReadLines: () => ({ ...browser }),
      rememberReadLine: (key: string, value: string) => {
        browser = { ...browser, [key]: value };
      },
    },
  });
  const { closeStudioDb } = await import('../sqlite/studio-db');
  const { readServerLines, keepServerLines } = await import('../sqlite/read-lines');
  const { browserOnlyReads, keepReadLineEverywhere, readLinesKept } =
    await import('./read-lines-client');
  const route = await import('../../app/api/film/read-lines/route');
  serve = (request: Request) =>
    request.method === 'PUT' ? route.PUT(request) : route.POST(request);

  const previousDataDir = process.env.PROMPT_DATA_DIR;
  let tempDir = '';
  beforeEach(() => {
    closeStudioDb();
    tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cps-read-lines-client-'));
    process.env.PROMPT_DATA_DIR = tempDir;
    browser = {};
    sent.length = 0;
    serveFromRoute();
  });
  afterEach(() => {
    globalThis.fetch = realFetch;
    closeStudioDb();
    if (previousDataDir === undefined) delete process.env.PROMPT_DATA_DIR;
    else process.env.PROMPT_DATA_DIR = previousDataDir;
    fs.rmSync(tempDir, { recursive: true, force: true });
  });

  it('finds the server’s read first, then this browser’s, and leaves out what neither has', async () => {
    keepServerLines(null, { 'sline2:Rae:7:/v.wav:soft:Hi.': '/api/comfyui/view?filename=server.wav' });
    browser = {
      'sline2:Rae:7:/v.wav:soft:Hi.': '/api/comfyui/view?filename=browser.wav',
      'narration:woman:Waves.': '/api/comfyui/view?filename=n.wav',
    };
    const cache = new Map<string, string>();
    const found = await readLinesKept(cache, [
      'sline2:Rae:7:/v.wav:soft:Hi.',
      'narration:woman:Waves.',
      'ad:man:Nobody.',
    ]);
    assert.deepEqual(found, {
      'sline2:Rae:7:/v.wav:soft:Hi.': '/api/comfyui/view?filename=server.wav',
      'narration:woman:Waves.': '/api/comfyui/view?filename=n.wav',
    });
    assert.equal(cache.get('narration:woman:Waves.'), '/api/comfyui/view?filename=n.wav');
  });

  it('a read only in this browser goes to the server when it is used, and nothing else does (no import)', async () => {
    browser = {
      'narration:woman:Used.': '/api/comfyui/view?filename=used.wav',
      'narration:woman:Never asked.': '/api/comfyui/view?filename=other.wav',
      'line-span-v4:/old.mp4': 'none',
    };
    keepServerLines(null, { 'secs:sline2:a': '2.4' });
    await readLinesKept(new Map(), ['narration:woman:Used.', 'secs:sline2:a']);
    await settle();
    // Uploaded as used: the same key, the same value.
    assert.deepEqual(readServerLines(null, ['narration:woman:Used.']), {
      'narration:woman:Used.': '/api/comfyui/view?filename=used.wav',
    });
    // The rest of this browser's cache stays where it is.
    assert.deepEqual(
      readServerLines(null, ['narration:woman:Never asked.', 'line-span-v4:/old.mp4']),
      {}
    );
    const puts = sent.filter(call => call.method === 'PUT');
    assert.deepEqual(
      puts.map(call => Object.keys(call.body.lines as object)),
      [['narration:woman:Used.']]
    );
    // Asked again: now found on the server, nothing more uploaded.
    sent.length = 0;
    await readLinesKept(new Map(), ['narration:woman:Used.']);
    await settle();
    assert.equal(sent.filter(call => call.method === 'PUT').length, 0);
  });

  it('a line just read is kept on the server too, under the key the page built', async () => {
    const cache = new Map<string, string>();
    keepReadLineEverywhere(cache, 'describe:Waves.', '/api/comfyui/view?filename=ad.wav');
    await settle();
    assert.equal(browser['describe:Waves.'], '/api/comfyui/view?filename=ad.wav');
    assert.deepEqual(readServerLines(null, ['describe:Waves.']), {
      'describe:Waves.': '/api/comfyui/view?filename=ad.wav',
    });
  });

  it('films don’t change: a cut reads the same values through the server as from the browser alone', async () => {
    const keys = [
      'sline2:Rae:7:/v.wav:soft:I came back.',
      'secs:sline2:Rae:7:/v.wav:soft:I came back.',
      'narration:woman:The sea was calm.',
      'line-span-v4:/clip.mp4',
    ];
    const reads = {
      [keys[0]!]: '/api/comfyui/view?filename=line_00001_.wav&type=output',
      [keys[1]!]: '2.48',
      [keys[2]!]: '/api/comfyui/view?filename=n_00003_.wav&type=output',
      [keys[3]!]: JSON.stringify({ startSec: 0.4, endSec: 1.9 }),
    };
    // Before: this browser alone (an older server, or none).
    browser = { ...reads };
    globalThis.fetch = (async () => new Response('', { status: 404 })) as typeof fetch;
    const before = await readLinesKept(new Map(), keys);
    // After: uploaded on use, then read from the server with this browser's cache gone.
    serveFromRoute();
    await readLinesKept(new Map(), keys);
    await settle();
    browser = {};
    const after = await readLinesKept(new Map(), keys);
    assert.deepEqual(after, before);
    assert.deepEqual(after, reads);
  });

  it('browserOnlyReads keeps only what the server didn’t have', () => {
    assert.deepEqual(browserOnlyReads({ a: '/a.wav', b: '/b.wav' }, { a: '/a.wav' }), {
      b: '/b.wav',
    });
    assert.deepEqual(browserOnlyReads({}, {}), {});
  });
});

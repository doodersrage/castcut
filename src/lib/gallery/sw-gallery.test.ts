/**
 * public/sw-gallery.js, the Gallery's picture cache in the browser: a held picture (sent
 * 'no-store' while its adult check or an untraced file's picture check is pending) is never kept,
 * so a later verdict reaches the browser; a picture sent cacheable is kept as before.
 */

import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { describe, it } from 'node:test';

type FetchEvent = {
  request: Request;
  respondWith: (answer: Promise<Response>) => void;
};

/** The worker, loaded with a stand-in cache and network; `serve` answers its fetches. */
function loadWorker(serve: () => Response) {
  const handlers: Record<string, (event: FetchEvent) => void> = {};
  const stored = new Map<string, Response>();
  const cache = {
    match: async (request: Request) => stored.get(request.url)?.clone(),
    put: async (request: Request, response: Response) => {
      stored.set(request.url, response);
    },
    keys: async () => [...stored.keys()].map(url => new Request(url)),
    delete: async (request: Request) => stored.delete(request.url),
  };
  const context = {
    self: {
      addEventListener: (type: string, handler: (event: FetchEvent) => void) => {
        handlers[type] = handler;
      },
    },
    caches: { open: async () => cache },
    fetch: async () => serve(),
    URL,
  };
  const source = fs.readFileSync(path.join(process.cwd(), 'public', 'sw-gallery.js'), 'utf8');
  vm.runInNewContext(source, context);
  const get = async (url: string) => {
    let answer: Promise<Response> | null = null;
    handlers.fetch!({ request: new Request(url), respondWith: promise => (answer = promise) });
    assert.ok(answer, 'the worker answered');
    return answer as Promise<Response>;
  };
  return { get, stored };
}

const VIEW = 'http://castcut.test/api/comfyui/view?filename=a.png&subfolder=&type=output';
const picture = (cacheControl: string) =>
  new Response('png', { status: 200, headers: { 'cache-control': cacheControl } });

describe('sw-gallery.js', () => {
  it('a held picture (no-store) is never kept', async () => {
    const worker = loadWorker(() => picture('private, no-store'));
    assert.equal((await worker.get(VIEW)).status, 200);
    assert.equal(worker.stored.size, 0);
  });

  it('a picture sent cacheable is kept, as before', async () => {
    const worker = loadWorker(() => picture('private, max-age=3600'));
    assert.equal((await worker.get(VIEW)).status, 200);
    assert.equal(worker.stored.size, 1);
  });
});

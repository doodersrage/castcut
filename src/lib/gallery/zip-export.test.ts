/**
 * A Gallery ZIP built in the page asks the server about each take before it packs it, as the
 * server's ZIP does (page-export-held.ts): held takes stay out, whole, and the ZIP says how many
 * and why; one that waits for its picture check stays out as waiting; no answer, no ZIP.
 */
import assert from 'node:assert/strict';
import { afterEach, beforeEach, describe, it } from 'node:test';
import { readZipTextEntries } from '../storage/zip-read';
import type { ComfyGalleryEntry } from './comfyui-gallery-entry';
import { PICTURE_CHECK_NOT_READY_NOTE, UNTRACED_WAITING_WHY } from '../adult/untraced-waiting';
import { downloadGalleryZipBundle } from './zip-export';

function entry(id: string, files: string[], overrides: Partial<ComfyGalleryEntry> = {}) {
  return {
    id,
    promptId: `prompt-${id}`,
    prompt: 'a courier',
    comfyUrl: 'http://127.0.0.1:8188',
    status: 'completed',
    queuedAt: 1,
    images: files.map(filename => ({ filename, subfolder: '', type: 'output' })),
    ...overrides,
  } as ComfyGalleryEntry;
}

const realDocument = globalThis.document;
const realCreate = URL.createObjectURL;
let zipped: Blob | null = null;
let fetched: string[] = [];
let asked: string[] = [];

/** A fetch whose held ask answers with `reply`; every other address answers with bytes. */
function fetcher(reply: (urls: string[]) => Response): typeof fetch {
  return (async (input: string | URL | Request, init?: RequestInit) => {
    const url = String(input);
    if (url === '/api/adult-check/held') {
      const urls = (JSON.parse(String(init?.body)) as { urls: string[] }).urls;
      asked.push(...urls);
      return reply(urls);
    }
    fetched.push(url);
    return new Response(new Uint8Array([1, 2, 3]), { status: 200 });
  }) as typeof fetch;
}

const heldWhere = (match: (url: string) => boolean, why?: string) => (urls: string[]) =>
  Response.json({ held: urls.filter(match).map(url => ({ url, ...(why ? { why } : {}) })) });

beforeEach(() => {
  zipped = null;
  fetched = [];
  asked = [];
  Object.defineProperty(globalThis, 'document', {
    configurable: true,
    value: { createElement: () => ({ click: () => {}, href: '', download: '' }) },
  });
  URL.createObjectURL = (blob: Blob) => {
    zipped = blob;
    // The download then keeps its object URL a minute (window.setTimeout): not here.
    Object.defineProperty(globalThis, 'window', {
      configurable: true,
      value: { setTimeout: () => 0 },
    });
    return 'blob:zip';
  };
});

afterEach(() => {
  if (realDocument === undefined) delete (globalThis as { document?: unknown }).document;
  else Object.defineProperty(globalThis, 'document', { configurable: true, value: realDocument });
  URL.createObjectURL = realCreate;
  delete (globalThis as { window?: unknown }).window;
});

async function zipNames(): Promise<Map<string, string>> {
  assert.ok(zipped, 'a ZIP was made');
  const files = await readZipTextEntries(await zipped.arrayBuffer());
  return new Map(files.map(file => [file.filename, file.text]));
}

describe('Gallery ZIP built in the page (zip-export.ts)', () => {
  it('a take the server holds is left out whole (sidecar too), counted with the reason; a clear one goes', async () => {
    const result = await downloadGalleryZipBundle(
      [entry('held', ['h1.png', 'h2.png']), entry('clear', ['c1.png'])],
      { fetcher: fetcher(heldWhere(url => url.includes('h2.png'))) }
    );
    assert.ok(asked.includes('/api/gallery/media/held?variant=original'), 'the take itself is asked');
    assert.equal(fetched.some(url => url.includes('h1.png') || url.includes('h2.png')), false);
    assert.deepEqual(
      { entries: result.entryCount, images: result.imageCount, leftOut: result.leftOut },
      { entries: 1, images: 1, leftOut: 1 }
    );
    assert.equal(result.message, "1 withheld picture left out — the adult check hasn't passed it.");
    const names = await zipNames();
    assert.equal([...names.keys()].some(name => name.includes('prompt-h')), false);
    assert.equal(names.get('left-out.txt')?.trim(), result.message);
  });

  it('says it is checking the pictures while the server is asked, then that it is packing', async () => {
    const said: string[] = [];
    await downloadGalleryZipBundle([entry('a', ['a.png']), entry('b', ['b.png'])], {
      fetcher: fetcher(heldWhere(() => false)),
      onProgress: label => said.push(label),
    });
    assert.deepEqual(said, ['Checking 2 pictures…', 'Building ZIP export…']);
  });

  it('a take waiting for its picture check is left out as a waiting take, with the check’s state', async () => {
    const result = await downloadGalleryZipBundle([entry('w', ['w.png']), entry('c', ['c.png'])], {
      fetcher: fetcher(urls =>
        Response.json({
          held: urls.filter(url => url.includes('w.png')).map(url => ({ url, why: UNTRACED_WAITING_WHY })),
          checkNote: PICTURE_CHECK_NOT_READY_NOTE,
        })
      ),
    });
    assert.equal(result.leftOut, 1);
    assert.match(result.message, /^1 take left out — still waiting for the picture check/);
    assert.match(result.message, /The picture check can’t run yet/);
  });

  it('a take held by its entry alone (no picture named) is left out', async () => {
    const result = await downloadGalleryZipBundle([entry('e', ['e.png'])], {
      fetcher: fetcher(heldWhere(url => url.startsWith('/api/gallery/media/e'))),
    });
    assert.deepEqual([result.entryCount, result.leftOut], [0, 1]);
    assert.equal(zipped, null, 'nothing left to pack: no ZIP');
  });

  it('a take kept in the app is fetched from its kept copy and asked about by its engine file too', async () => {
    const kept = entry('k', ['k.png'], { durableOriginalPath: 'gallery-media/_global/k/original-0.png' });
    await downloadGalleryZipBundle([kept], { fetcher: fetcher(heldWhere(() => false)) });
    assert.ok(asked.some(url => url.startsWith('/api/comfyui/view?') && url.includes('k.png')));
    assert.ok(fetched.every(url => url.startsWith('/api/gallery/media/k')));
  });

  it('a take the page holds is counted with the server’s, without being asked about', async () => {
    const result = await downloadGalleryZipBundle(
      [
        entry('p', ['p.png'], { adultCheck: { state: 'pending', at: 1 } } as Partial<ComfyGalleryEntry>),
        entry('c', ['c.png']),
      ],
      { fetcher: fetcher(heldWhere(() => false)) }
    );
    assert.equal(result.leftOut, 1);
    assert.equal(asked.some(url => url.includes('p.png')), false);
  });

  for (const status of [401, 413, 503]) {
    it(`no answer from the server (${status}): no ZIP, nothing fetched`, async () => {
      await assert.rejects(
        () =>
          downloadGalleryZipBundle([entry('x', ['x.png'])], {
            fetcher: fetcher(() => Response.json({ error: 'no' }, { status })),
          }),
        /This ZIP can't leave the app/
      );
      assert.deepEqual(fetched, []);
      assert.equal(zipped, null);
    });
  }
});

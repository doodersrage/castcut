import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { heldPrintPictures } from './print-held';

const answer = (held: string[]) =>
  (async () => Response.json({ held: held.map(url => ({ url })) })) as unknown as typeof fetch;

describe('pictures a print leaves out (print-held.ts)', () => {
  it('holds what this page’s Gallery holds and what the server’s list holds', async () => {
    const asked: string[][] = [];
    const fetcher = (async (_url: string, init?: RequestInit) => {
      asked.push((JSON.parse(String(init?.body)) as { urls: string[] }).urls);
      return Response.json({ held: [{ url: '/plate.png', why: 'pending' }] });
    }) as unknown as typeof fetch;
    const held = await heldPrintPictures(['/kit.png', '/plate.png', '/gallery.png', '/kit.png'], {
      fetcher,
      heldHere: url => url === '/gallery.png',
    });
    assert.deepEqual([...held].sort(), ['/gallery.png', '/plate.png']);
    // The server is asked about the rest, once each.
    assert.deepEqual(asked, [['/kit.png', '/plate.png']]);
  });

  it('fails closed: no answer, a refusal or a broken answer holds every picture asked about', async () => {
    for (const fetcher of [
      (async () => {
        throw new Error('offline');
      }) as unknown as typeof fetch,
      (async () => new Response('no', { status: 503 })) as unknown as typeof fetch,
      (async () => Response.json({ nothing: true })) as unknown as typeof fetch,
    ]) {
      const held = await heldPrintPictures(['/a.png', '/b.png'], { fetcher, heldHere: () => false });
      assert.deepEqual([...held].sort(), ['/a.png', '/b.png']);
    }
    // This page's Gallery can't be read: every picture held.
    const held = await heldPrintPictures(['/a.png'], {
      fetcher: answer([]),
      heldHere: () => {
        throw new Error('broken');
      },
    });
    assert.deepEqual([...held], ['/a.png']);
  });

  it('a picture made in the page (data:, blob:) is held, never sent or trusted', async () => {
    const asked: string[][] = [];
    const fetcher = (async (_url: string, init?: RequestInit) => {
      asked.push((JSON.parse(String(init?.body)) as { urls: string[] }).urls);
      return Response.json({ held: [] });
    }) as unknown as typeof fetch;
    const held = await heldPrintPictures(
      ['data:image/png;base64,AAAA', 'blob:http://x/1', '/kit.png'],
      { fetcher, heldHere: () => false }
    );
    assert.deepEqual([...held].sort(), ['blob:http://x/1', 'data:image/png;base64,AAAA']);
    assert.deepEqual(asked, [['/kit.png']]);
  });

  it('nothing asked: nothing held, no request', async () => {
    let asked = 0;
    const held = await heldPrintPictures([undefined, ''], {
      fetcher: (async () => {
        asked += 1;
        return Response.json({ held: [] });
      }) as unknown as typeof fetch,
      heldHere: () => false,
    });
    assert.equal(held.size, 0);
    assert.equal(asked, 0);
  });
});

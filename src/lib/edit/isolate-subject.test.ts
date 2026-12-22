import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  collectIsolateSourceUrls,
  compositeRgbaOnFill,
  cutoutFilename,
  cutoutLooksIsolated,
  ISOLATE_FILL_NEUTRAL,
  ISOLATE_FILL_WHITE,
  loadImageBlobFromUrls,
  normalizeIsolateSubject,
  parseIsolateFill,
} from './isolate-subject';

describe('isolate-subject', () => {
  it('keeps opaque pixels and fills fully transparent pixels with white', () => {
    const src = new Uint8ClampedArray([
      10, 20, 30, 255, 40, 50, 60, 0,
    ]);
    const out = compositeRgbaOnFill(src);
    assert.equal(out[0], 10);
    assert.equal(out[1], 20);
    assert.equal(out[2], 30);
    assert.equal(out[3], 255);
    assert.equal(out[4], ISOLATE_FILL_WHITE.r);
    assert.equal(out[5], ISOLATE_FILL_WHITE.g);
    assert.equal(out[6], ISOLATE_FILL_WHITE.b);
    assert.equal(out[7], 255);
  });

  it('parseIsolateFill reads hex and rgb fills', () => {
    assert.deepEqual(parseIsolateFill('#c5d0dc'), ISOLATE_FILL_NEUTRAL);
    assert.deepEqual(parseIsolateFill('197,208,220'), ISOLATE_FILL_NEUTRAL);
    assert.equal(parseIsolateFill('nope'), null);
  });

  it('compositeRgbaOnFill accepts a custom mid-gray fill', () => {
    const src = new Uint8ClampedArray([0, 0, 0, 0]);
    const out = compositeRgbaOnFill(src, ISOLATE_FILL_NEUTRAL);
    assert.equal(out[0], ISOLATE_FILL_NEUTRAL.r);
    assert.equal(out[1], ISOLATE_FILL_NEUTRAL.g);
    assert.equal(out[2], ISOLATE_FILL_NEUTRAL.b);
  });

  it('blends semi-transparent pixels onto white', () => {
    const src = new Uint8ClampedArray([0, 0, 0, 128]);
    const out = compositeRgbaOnFill(src);
    assert.equal(out[0], Math.round(255 * (1 - 128 / 255)));
    assert.equal(out[1], out[0]);
    assert.equal(out[2], out[0]);
    assert.equal(out[3], 255);
  });

  it('treats mostly-opaque pixels as not isolated', () => {
    const src = new Uint8ClampedArray(16);
    src[3] = 255;
    src[7] = 255;
    src[11] = 255;
    src[15] = 255;
    assert.equal(cutoutLooksIsolated(src), false);
  });

  it('treats mixed subject and punched-out background as isolated', () => {
    const src = new Uint8ClampedArray(400);
    for (let i = 3; i < 200; i += 4) {
      src[i] = 0;
    }
    for (let i = 203; i < 400; i += 4) {
      src[i] = 255;
    }
    assert.equal(cutoutLooksIsolated(src), true);
  });

  it('defaults isolate on unless explicitly disabled', () => {
    assert.equal(normalizeIsolateSubject(undefined), true);
    assert.equal(normalizeIsolateSubject(true), true);
    assert.equal(normalizeIsolateSubject(false), false);
    assert.equal(normalizeIsolateSubject('false'), false);
    assert.equal(normalizeIsolateSubject(0), false);
  });

  it('collects the URL and Comfy view URLs for an already-uploaded photo — never the identity lock', () => {
    const urls = collectIsolateSourceUrls({
      imageUrl: 'blob:http://localhost/1',
      filename: 'sam.png',
      comfyUrl: 'http://127.0.0.1:8188',
    });
    assert.deepEqual(urls, [
      'blob:http://localhost/1',
      '/api/comfyui/view?filename=sam.png&subfolder=&type=input&comfyUrl=http%3A%2F%2F127.0.0.1%3A8188',
      '/api/comfyui/view?filename=sam.png&subfolder=&type=output&comfyUrl=http%3A%2F%2F127.0.0.1%3A8188',
    ]);
    // A Day partner's plate by filename alone loads that file, not the identity-lock picture.
    assert.deepEqual(collectIsolateSourceUrls({ filename: 'cast-plate-prepared-1.png' }), [
      '/api/comfyui/view?filename=cast-plate-prepared-1.png&subfolder=&type=input',
      '/api/comfyui/view?filename=cast-plate-prepared-1.png&subfolder=&type=output',
    ]);
    // No file named (Roleplay's lead photo behind a blob URL): the stored identity photo.
    assert.deepEqual(collectIsolateSourceUrls({ imageUrl: 'blob:http://localhost/2' }), [
      'blob:http://localhost/2',
      '/api/gallery/media/identity',
    ]);
  });

  it('never falls back to a same-named file at the root when the URL names its subfolder', () => {
    // A render saved into a subfolder (the test film's castcut-testfilm/, or any filename_prefix
    // with a folder): its bare name at the input or output root is someone else's picture.
    const bare = (urls: string[]) =>
      urls.filter(url => {
        const query = url.split('?')[1];
        if (!query) return false;
        const params = new URLSearchParams(query);
        return params.get('filename') === 'Castcut_00001_.png' && !params.get('subfolder');
      });
    for (const imageUrl of [
      '/api/comfyui/view?filename=Castcut_00001_.png&subfolder=castcut-testfilm&type=output',
      'http://127.0.0.1:8188/view?filename=Castcut_00001_.png&type=output&subfolder=castcut-testfilm',
      'http://127.0.0.1:8188/api/view?filename=Castcut_00001_.png&type=output&subfolder=castcut-testfilm',
    ]) {
      const urls = collectIsolateSourceUrls({
        imageUrl,
        filename: 'Castcut_00001_.png',
        comfyUrl: 'http://127.0.0.1:8188',
      });
      assert.equal(urls[0], imageUrl);
      assert.deepEqual(bare(urls), [], imageUrl);
      // Its own file again, in its folder, is still a fallback.
      assert.ok(
        urls.some(url => {
          const params = new URLSearchParams(url.split('?')[1] ?? '');
          return (
            url.startsWith('/api/comfyui/view?') &&
            params.get('filename') === 'Castcut_00001_.png' &&
            params.get('subfolder') === 'castcut-testfilm' &&
            params.get('type') === 'output'
          );
        }),
        imageUrl
      );
    }
    // Another engine's picture (its subfolder is the model): never a ComfyUI file, so nothing
    // from ComfyUI at all.
    const replicate =
      '/api/replicate/view?filename=Castcut_00001_.png&subfolder=flux-schnell&promptId=x';
    assert.deepEqual(
      collectIsolateSourceUrls({ imageUrl: replicate, filename: 'Castcut_00001_.png' }),
      [replicate]
    );
    // A URL at the root (no subfolder) keeps today's fallbacks: the file as input, then output.
    assert.equal(
      bare(
        collectIsolateSourceUrls({
          imageUrl: '/api/comfyui/view?filename=Castcut_00001_.png&subfolder=&type=output',
          filename: 'Castcut_00001_.png',
        })
      ).length,
      2
    );
  });

  it("fails closed when a subfolder's file is gone, never loading the root's same-named picture", async () => {
    // The owner's own Castcut_00001_.png sits at the output root; the plate's is in
    // castcut-testfilm/ and can't be read (moved, ComfyUI restarted elsewhere…).
    const asked: string[] = [];
    const realFetch = globalThis.fetch;
    globalThis.fetch = (async (input: string | URL | Request) => {
      const url = String(input instanceof Request ? input.url : input);
      asked.push(url);
      const params = new URLSearchParams(url.split('?')[1] ?? '');
      if (params.get('filename') === 'Castcut_00001_.png' && !params.get('subfolder'))
        return new Response(new Blob([new Uint8Array([1, 2, 3])], { type: 'image/png' }));
      return new Response('', { status: 404 });
    }) as typeof fetch;
    try {
      await assert.rejects(
        loadImageBlobFromUrls(
          collectIsolateSourceUrls({
            imageUrl:
              '/api/comfyui/view?filename=Castcut_00001_.png&subfolder=castcut-testfilm&type=output',
            filename: 'Castcut_00001_.png',
          })
        ),
        /Could not load that photo to isolate \(HTTP 404\)/
      );
    } finally {
      globalThis.fetch = realFetch;
    }
    assert.ok(asked.length > 0);
    for (const url of asked) {
      assert.equal(new URLSearchParams(url.split('?')[1] ?? '').get('subfolder'), 'castcut-testfilm', url);
    }
  });

  it('says which address the picture came from', async () => {
    const realFetch = globalThis.fetch;
    globalThis.fetch = (async (url: string) =>
      url === '/api/gallery/media/identity'
        ? new Response('picture')
        : new Response('no', { status: 404 })) as typeof fetch;
    const from: string[] = [];
    try {
      await loadImageBlobFromUrls(['/gone.png', '/api/gallery/media/identity'], url => from.push(url));
    } finally {
      globalThis.fetch = realFetch;
    }
    assert.deepEqual(from, ['/api/gallery/media/identity']);
  });

  it('gives every cut-out its own name (ComfyUI uploads overwrite)', () => {
    const now = 1_790_000_000_000;
    const stamp = now.toString(36);
    assert.equal(cutoutFilename('image.jpg', now), `image-cutout-u${stamp}.png`);
    assert.notEqual(cutoutFilename('image.jpg', now), cutoutFilename('image.jpg', now + 1));
    // A cut-out of a cut-out does not grow "-cutout-cutout".
    assert.equal(cutoutFilename('Nora-umuro9zni-cutout.png', now), `Nora-umuro9zni-cutout-u${stamp}.png`);
    assert.equal(
      cutoutFilename(`nora-cutout-u${(now - 5).toString(36)}.png`, now),
      `nora-cutout-u${stamp}.png`
    );
    assert.equal(cutoutFilename('', now), `roleplay-ref-cutout-u${stamp}.png`);
    // A content-named cut-out (upload route) re-cut stays one "-cutout".
    assert.equal(
      cutoutFilename('nora-cutout-0123456789abcdef.png', now),
      `nora-cutout-u${stamp}.png`
    );
  });
});

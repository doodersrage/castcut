import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import sharp from 'sharp';
import { readComfyInputCopy } from './input-store-server';
import { after, before, beforeEach, describe, it, mock } from 'node:test';
import {
  comfyInputExists,
  forgetKnownComfyInputs,
  sha256Hex,
  uploadComfyInputContent,
} from './comfy-input-upload-server';

// A mask's original is judged on the server before it is copied (mask-original-server.ts): read
// here as the local user (sign-in off), in a throwaway data folder.
mock.module('server-only', { defaultExport: {}, namedExports: {} });
const savedData = { dir: process.env.PROMPT_DATA_DIR, auth: process.env.PROMPT_AUTH_ENABLED };
const dataDir = mkdtempSync(path.join(tmpdir(), 'castcut-upload-data-'));
before(async () => {
  process.env.PROMPT_DATA_DIR = dataDir;
  process.env.PROMPT_AUTH_ENABLED = 'false';
  // The originals are the local user's own uploads. An own upload gets the picture check
  // (adult/tool-output-check.ts), which passes them here; its owner may paint over it meanwhile.
  const { setUntracedCheckDepsForTests } = await import('../adult/untraced-file-check-server');
  setUntracedCheckDepsForTests({
    classify: async () => ({ flag: 'clean', score: 0.01 }) as never,
    ask: async () => ({ available: false }) as never,
    askClip: async () => null,
    passes: () => false,
    log: () => undefined,
  });
  const { recordComfyFileOwner } = await import('../sqlite/comfy-file-owners');
  for (const filename of ['a.png', 'b.png', 'plate.png'])
    recordComfyFileOwner({ filename, subfolder: '', type: 'input' }, '', 'upload');
});
after(async () => {
  const untraced = await import('../adult/untraced-file-check-server');
  await untraced.untracedChecksIdle();
  untraced.setUntracedCheckDepsForTests(null);
  (await import('../sqlite/studio-db')).closeStudioDb();
  if (savedData.dir === undefined) delete process.env.PROMPT_DATA_DIR;
  else process.env.PROMPT_DATA_DIR = savedData.dir;
  if (savedData.auth === undefined) delete process.env.PROMPT_AUTH_ENABLED;
  else process.env.PROMPT_AUTH_ENABLED = savedData.auth;
});
const LOCAL = { maskOriginalReader: { kind: 'local' as const } };

type Call = { url: string; method: string; form?: FormData };

/** Fake ComfyUI input folder: HEAD /view, POST /upload/image and /upload/mask. */
function fakeComfy(initial: Record<string, number> = {}) {
  const files = new Map(Object.entries(initial));
  const calls: Call[] = [];
  const fetchImpl = async (url: string, init?: RequestInit) => {
    const method = init?.method ?? 'GET';
    const parsed = new URL(url);
    calls.push({ url, method, form: init?.body instanceof FormData ? init.body : undefined });
    if (parsed.pathname === '/view' && method === 'HEAD') {
      const size = files.get(parsed.searchParams.get('filename') ?? '');
      return size === undefined
        ? new Response(null, { status: 404 })
        : new Response(null, { status: 200, headers: { 'content-length': String(size) } });
    }
    if (parsed.pathname === '/view' && method === 'GET') {
      // A mask's original, read to judge it before it is copied.
      return new Response(new Uint8Array([1, 2, 3]), { headers: { 'content-type': 'image/png' } });
    }
    if ((parsed.pathname === '/upload/image' || parsed.pathname === '/upload/mask') && method === 'POST') {
      const form = init!.body as FormData;
      const image = form.get('image') as File;
      files.set(image.name, image.size);
      return Response.json({ name: image.name, subfolder: '', type: 'input' });
    }
    return new Response('nope', { status: 500 });
  };
  return { files, calls, fetchImpl };
}

const BASE = 'http://comfy.test:8188';
const bytes = (text: string) => new TextEncoder().encode(text);

describe('comfy-input-upload-server', () => {
  beforeEach(() => forgetKnownComfyInputs());

  it('names the upload by content and keeps the prefix', async () => {
    const comfy = fakeComfy();
    const data = bytes('plate one');
    const result = await uploadComfyInputContent({ madeFrom: "the user's own upload", 
      baseUrl: BASE,
      bytes: data,
      filename: 'cast-plate-1790559828680.png',
      fetchImpl: comfy.fetchImpl,
    });
    assert.equal(result.name, `cast-plate-${sha256Hex(data).slice(0, 16)}.png`);
    assert.equal(result.reused, false);
    const upload = comfy.calls.find(call => call.method === 'POST');
    assert.equal(upload?.form?.get('overwrite'), 'true');
  });

  it('skips the upload when ComfyUI already has the same bytes, and remembers it', async () => {
    const data = bytes('same face crop');
    const name = `day-nude-face-${sha256Hex(data).slice(0, 16)}.png`;
    const comfy = fakeComfy({ [name]: data.byteLength });
    const first = await uploadComfyInputContent({ madeFrom: "the user's own upload", 
      baseUrl: BASE,
      bytes: data,
      filename: 'day-nude-face-1791063803863.png',
      fetchImpl: comfy.fetchImpl,
    });
    assert.deepEqual(first, { name, subfolder: '', type: 'input', reused: true });
    assert.equal(comfy.calls.filter(call => call.method === 'POST').length, 0);

    const headsBefore = comfy.calls.length;
    const second = await uploadComfyInputContent({ madeFrom: "the user's own upload", 
      baseUrl: `${BASE}/`,
      bytes: data,
      filename: 'day-nude-face-1791063809999.png',
      fetchImpl: comfy.fetchImpl,
    });
    assert.equal(second.reused, true);
    assert.equal(comfy.calls.length, headsBefore, 'second hit comes from the cache');
  });

  it('reuses the file when HEAD returns 200 without Content-Length (#471)', async () => {
    const data = bytes('proxy dropped header');
    const name = `x-${sha256Hex(data).slice(0, 16)}.png`;
    const calls: string[] = [];
    const fetchImpl = async (url: string, init?: RequestInit) => {
      const method = init?.method ?? 'GET';
      calls.push(method);
      if (new URL(url).pathname === '/view' && method === 'HEAD') {
        return new Response(null, { status: 200 });
      }
      return new Response('unexpected', { status: 500 });
    };
    const result = await uploadComfyInputContent({ madeFrom: "the user's own upload", 
      baseUrl: BASE,
      bytes: data,
      filename: 'x.png',
      fetchImpl,
    });
    assert.deepEqual(result, { name, subfolder: '', type: 'input', reused: true });
    assert.deepEqual(calls, ['HEAD']);
  });

  it('uploads again when the existing file has a different size', async () => {
    const data = bytes('truncated?');
    const name = `x-${sha256Hex(data).slice(0, 16)}.png`;
    const comfy = fakeComfy({ [name]: 3 });
    const result = await uploadComfyInputContent({ madeFrom: "the user's own upload", 
      baseUrl: BASE,
      bytes: data,
      filename: 'x.png',
      fetchImpl: comfy.fetchImpl,
    });
    assert.equal(result.reused, false);
    assert.equal(comfy.files.get(name), data.byteLength);
  });

  it('gives different pictures different names even under one filename', async () => {
    const comfy = fakeComfy();
    const a = await uploadComfyInputContent({ madeFrom: "the user's own upload", 
      baseUrl: BASE,
      bytes: bytes('nora'),
      filename: 'image-cutout.png',
      fetchImpl: comfy.fetchImpl,
    });
    const b = await uploadComfyInputContent({ madeFrom: "the user's own upload", 
      baseUrl: BASE,
      bytes: bytes('sam'),
      filename: 'image-cutout.png',
      fetchImpl: comfy.fetchImpl,
    });
    assert.notEqual(a.name, b.name);
    assert.equal(comfy.files.size, 2);
  });

it('keepName and a source together are refused', async () => {
    let sent = 0;
    await assert.rejects(() =>
      uploadComfyInputContent({
        baseUrl: 'http://127.0.0.1:8188',
        bytes: new Uint8Array([1, 2, 3]),
        filename: 'fixed.png',
        keepName: true,
        madeFrom: { sources: { bytes: new Uint8Array([4]), readFrom: null } },
        fetchImpl: async () => {
          sent += 1;
          return Response.json({ name: 'fixed.png' });
        },
      })
    );
    assert.equal(sent, 0);
  });

  it('keepName uploads under the given name, overwriting, with no existence check', async () => {
    const comfy = fakeComfy({ 'identity.png': 4 });
    const result = await uploadComfyInputContent({ madeFrom: "the user's own upload", 
      baseUrl: BASE,
      bytes: bytes('new identity'),
      filename: 'identity.png',
      keepName: true,
      fetchImpl: comfy.fetchImpl,
    });
    assert.equal(result.name, 'identity.png');
    assert.equal(result.reused, false);
    assert.equal(comfy.calls.some(call => call.method === 'HEAD'), false);
    assert.equal(comfy.files.get('identity.png'), bytes('new identity').byteLength);
  });

  it('hashes a mask with its original, and posts original_ref to /upload/mask', async () => {
    const comfy = fakeComfy();
    const mask = bytes('mask');
    const onA = await uploadComfyInputContent({ madeFrom: "the user's own upload", 
      baseUrl: BASE,
      bytes: mask,
      filename: 'prompt-studio-inpaint-mask-1.png',
      kind: 'mask',
      originalRef: { filename: 'a.png' },
      fetchImpl: comfy.fetchImpl,
      ...LOCAL,
    });
    const onB = await uploadComfyInputContent({ madeFrom: "the user's own upload", 
      baseUrl: BASE,
      bytes: mask,
      filename: 'prompt-studio-inpaint-mask-1.png',
      kind: 'mask',
      originalRef: { filename: 'b.png' },
      fetchImpl: comfy.fetchImpl,
      ...LOCAL,
    });
    assert.notEqual(onA.name, onB.name);
    const post = comfy.calls.find(call => call.method === 'POST');
    assert.match(post!.url, /\/upload\/mask$/);
    // No one named to judge the original for: refused, nothing sent.
    const before = comfy.calls.length;
    await assert.rejects(
      uploadComfyInputContent({ madeFrom: "the user's own upload", 
        baseUrl: BASE,
        bytes: bytes('other mask'),
        filename: 'm.png',
        kind: 'mask',
        originalRef: { filename: 'a.png' },
        fetchImpl: comfy.fetchImpl,
      })
    );
    assert.equal(comfy.calls.length, before);
    assert.deepEqual(JSON.parse(String(post!.form!.get('original_ref'))), {
      filename: 'a.png',
      type: 'input',
      subfolder: '',
    });
  });

  it('reports upload failures with the HTTP status', async () => {
    const fetchImpl = async () => new Response('disk full', { status: 500 });
    await assert.rejects(
      uploadComfyInputContent({ madeFrom: "the user's own upload",  baseUrl: BASE, bytes: bytes('x'), filename: 'x.png', fetchImpl }),
      (error: Error & { status?: number }) => error.status === 500 && /disk full/.test(error.message)
    );
  });

  it('comfyInputExists answers false on errors', async () => {
    const fetchImpl = async () => {
      throw new Error('offline');
    };
    assert.equal(await comfyInputExists(BASE, 'a.png', 1, fetchImpl), false);
  });

  describe('a picture arriving (arrival-server.ts)', () => {
    const RED = { r: 200, g: 60, b: 40 };
    const posted = async (comfy: ReturnType<typeof fakeComfy>) => {
      const image = comfy.calls.find(call => call.form)!.form!.get('image') as File;
      return Buffer.from(await image.arrayBuffer());
    };

    it('a Display P3 picture reaches ComfyUI in sRGB; the original is kept untouched beside it', async () => {
      const comfy = fakeComfy();
      const root = mkdtempSync(path.join(tmpdir(), 'castcut-arrival-upload-'));
      const p3 = await sharp({ create: { width: 16, height: 16, channels: 3, background: RED } })
        .withIccProfile('p3')
        .png()
        .toBuffer();
      const result = await uploadComfyInputContent({ madeFrom: "the user's own upload", 
        baseUrl: BASE,
        bytes: new Uint8Array(p3),
        filename: 'plate.png',
        fetchImpl: comfy.fetchImpl,
        keepCopy: true,
        storeRoot: root,
      });
      assert.equal(result.arrival?.colourFrom, 'Display P3');
      const sent = await posted(comfy);
      assert.equal((await sharp(sent).metadata()).icc, undefined);
      assert.deepEqual([...(await sharp(sent).raw().toBuffer()).subarray(0, 3)], [200, 60, 40]);
      const kept = readComfyInputCopy({ filename: result.name, subfolder: '', type: 'input' }, root);
      assert.ok(kept && Buffer.from(kept).equals(sent), 'the working copy kept');
      const original = readComfyInputCopy(
        { filename: result.name.replace(/(\.[^.]+)$/, '.original$1'), subfolder: '', type: 'input' },
        root
      );
      assert.ok(original && Buffer.from(original).equals(p3), 'the original kept, byte for byte');
    });

    it('a sideways phone photo reaches ComfyUI upright', async () => {
      const comfy = fakeComfy();
      const photo = await sharp({ create: { width: 30, height: 10, channels: 3, background: RED } })
        .withMetadata({ orientation: 6 })
        .jpeg()
        .toBuffer();
      const result = await uploadComfyInputContent({ madeFrom: "the user's own upload", 
        baseUrl: BASE,
        bytes: new Uint8Array(photo),
        filename: 'photo.jpg',
        fetchImpl: comfy.fetchImpl,
      });
      assert.equal(result.arrival?.turnedUpright, 6);
      const meta = await sharp(await posted(comfy)).metadata();
      assert.deepEqual([meta.width, meta.height], [10, 30]);
    });

    it('a picture with no profile reaches ComfyUI byte-identical', async () => {
      const comfy = fakeComfy();
      const plain = await sharp({ create: { width: 16, height: 16, channels: 3, background: RED } }).png().toBuffer();
      const result = await uploadComfyInputContent({ madeFrom: "the user's own upload", 
        baseUrl: BASE,
        bytes: new Uint8Array(plain),
        filename: 'plain.png',
        fetchImpl: comfy.fetchImpl,
      });
      assert.equal(result.arrival, undefined);
      assert.ok((await posted(comfy)).equals(plain));
    });

    it('a mask is never touched', async () => {
      const comfy = fakeComfy();
      const p3 = await sharp({ create: { width: 16, height: 16, channels: 4, background: { ...RED, alpha: 1 } } })
        .withIccProfile('p3')
        .png()
        .toBuffer();
      await uploadComfyInputContent({ madeFrom: "the user's own upload", 
        baseUrl: BASE,
        bytes: new Uint8Array(p3),
        filename: 'mask.png',
        kind: 'mask',
        originalRef: { filename: 'plate.png', type: 'input', subfolder: '' },
        fetchImpl: comfy.fetchImpl,
        ...LOCAL,
      });
      assert.ok((await posted(comfy)).equals(p3));
    });
  });
});

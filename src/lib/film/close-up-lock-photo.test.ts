/**
 * Close-ups start from the scene's picture. When that is named and can't be loaded, nothing is
 * made from the stored lock photo instead: it stops and says why. With no picture named, the lock
 * photo is used, as before.
 * The page's own step (makeFilmAngles, snapshotPlate); its addresses and the upload stand in.
 */
import assert from 'node:assert/strict';
import { afterEach, describe, it, mock } from 'node:test';

let queued: string[] = [];
mock.module('../best-of-n/vision-queue', { namedExports: { waitForGalleryPromptIds: async () => [] } });

const real = globalThis.fetch;
let uploaded: string[] = [];
afterEach(() => void (globalThis.fetch = real));

/** What ComfyUI's address and the lock photo's address answer. */
function page(answers: { scene: string | number; lock: string | number }) {
  queued = [];
  uploaded = [];
  globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(input instanceof Request ? input.url : String(input), 'http://castcut.test');
    const picture = (answer: string | number) =>
      typeof answer === 'number'
        ? new Response('no', { status: answer })
        : new Response(answer, { headers: { 'content-type': 'image/png' } });
    if (url.pathname === '/api/comfyui/view') return picture(answers.scene);
    if (url.pathname === '/api/gallery/media/identity') return picture(answers.lock);
    if (url.pathname === '/api/comfyui/upload') {
      for (const value of (init!.body as FormData).values()) {
        if (typeof value !== 'string') uploaded.push(await value.text());
      }
      return Response.json({ filename: 'copy.png', name: 'copy.png', subfolder: '', type: 'input' });
    }
    return new Response('none', { status: 404 });
  }) as typeof fetch;
}

const SCENE = '/api/comfyui/view?filename=scene.png&subfolder=&type=output';
async function closeUps(imageUrl = SCENE) {
  const { makeFilmAngles } = await import('./angles-client');
  return makeFilmAngles({
    imageUrl,
    moment: 'waiting',
    model: 'qwen-image-edit-2511',
    sendComfyUi: async (_prompt, _sport, _history, options) => {
      queued.push(options?.inputImageFilename ?? '');
      return `job-${queued.length}`;
    },
  }).then(
    () => 'no error',
    (error: Error) => error.message
  );
}

describe("close-ups start from the scene's picture", () => {
  it('when it loads', async () => {
    page({ scene: 'the scene', lock: 'the lock photo' });
    assert.equal(await closeUps(), 'no error');
    assert.deepEqual(uploaded, ['the scene']);
    assert.equal(queued.length, 2);
  });
  for (const status of [404, 500]) {
    it(`or not at all, when it can't be loaded (${status})`, async () => {
      page({ scene: status, lock: 'the lock photo' });
      const said = await closeUps();
      assert.deepEqual({ uploaded, queued: queued.length }, { uploaded: [], queued: 0 });
      assert.notEqual(said, 'no error');
      assert.ok(said.trim(), 'says why');
    });
  }
  it('no picture named: from the lock photo, as before', async () => {
    page({ scene: 404, lock: 'the lock photo' });
    assert.equal(await closeUps(''), 'no error');
    assert.deepEqual({ uploaded, queued: queued.length }, { uploaded: ['the lock photo'], queued: 2 });
  });
  it('control: with no lock photo either, it stops and says so', async () => {
    page({ scene: 404, lock: 404 });
    assert.notEqual(await closeUps(), 'no error');
    assert.deepEqual(uploaded, []);
  });
});

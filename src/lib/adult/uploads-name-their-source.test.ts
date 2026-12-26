/**
 * What the page uploads names the picture that very file was read from or made from
 * (media/file-source.ts): the server refuses it with that picture, or ties the upload to it. A file
 * picked from disk names nothing. The upload and view routes are the app's own; ComfyUI and the
 * picture check are stand-ins, and the pictures are made up.
 */
import assert from 'node:assert/strict';
import { beforeEach, describe, it } from 'node:test';
import { UploadSourceRefused } from '@/lib/comfyui/image-upload';
import { framedTalkingStill } from '@/lib/clip/talking-clip-framing-client';
import { sampleClipFrames } from '@/lib/clip/frame-sample';
import { isolateSubjectOnWhite, loadPictureFile } from '@/lib/edit/isolate-subject';
import { applyCustomGarmentUpload } from '@/lib/fitting/custom-garment-apply';
import { fetchHandoffImageFile } from '@/lib/gallery/handoff';
import { renderEmptyPlace } from '@/lib/location/picture-client';
import { fileFromPreviewUrl } from '@/lib/prompt/compose-figure-slot';
import { resolveQueueInputImage } from '@/lib/queue/input-image';
import { refreshQueueImageParamsForRequeue } from '@/lib/queue/requeue-images';
import { resolveStoryNudeFaceFilename } from '@/lib/story/nude-face';
import { extractVideoLastFrame } from '@/lib/video/last-frame';
import { clothingPictureFromUrl } from '@/lib/wardrobe/clothing-edit-client';
import { buildFootwearReferenceImage } from '@/lib/wardrobe/footwear-image';
import { appendUploadSources, madeFrom, sourcesOf, uploadSources } from '@/lib/media/file-source';
import {
  MODES,
  TAKE,
  comfyFiles,
  letGo,
  picture,
  pictureCheckAnswers,
  setUpExits,
  userOf,
  view,
  withholdTake,
  type Who,
} from './copies-of-held-harness';

setUpExits();

let page: Who;
/** The sources each upload named, in order. */
let named: string[][];
let reads = 0;
/** The take's address; its own each time, as some steps remember what they uploaded. */
const take = () => `${view(TAKE)}&v=${(reads += 1)}`;
const other = () => `${view('another.png')}&v=${(reads += 1)}`;

beforeEach(async () => {
  named = [];
  await import('@/lib/media/off-page-canvas-server');
  comfyFiles.set('another.png', picture('another picture'));
  const comfy = globalThis.fetch;
  globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(input instanceof Request ? input.url : String(input), 'http://castcut.test');
    const headers = page?.cookie ? { cookie: page.cookie } : undefined;
    if (url.pathname === '/api/comfyui/upload' || url.pathname === '/api/fal/upload') {
      named.push((init!.body as FormData).getAll('sourceUrl').map(String));
      const { POST } =
        url.pathname === '/api/fal/upload'
          ? await import('../../app/api/fal/upload/route')
          : await import('../../app/api/comfyui/upload/route');
      return POST(new Request(url, { method: 'POST', body: init!.body as FormData, headers }));
    }
    if (url.pathname === '/api/comfyui/view') {
      const answer = await comfy(`http://127.0.0.1:8188/view${url.search}`);
      if (url.searchParams.get('as') !== 'clip') return answer;
      return new Response(await answer.arrayBuffer(), { headers: { 'content-type': 'video/mp4' } });
    }
    if (url.pathname === '/api/face-locate')
      return Response.json({ available: true, face: { x: 118, y: 60, width: 12, height: 24 } });
    if (url.pathname === '/api/isolate-subject')
      return new Response(new Uint8Array(picture('a cut-out')), {
        headers: { 'content-type': 'image/png' },
      });
    return comfy(input, init);
  }) as typeof fetch;
});

const garment = {
  model: 'qwen-image-2512',
  sendComfyUi: async () => undefined,
  scanDescription: async () => 'a plain coat',
  onStatus: () => undefined,
  onSoftError: () => undefined,
};
const shoes = { model: 'qwen-image-2512' };

/** Each step that uploads a picture the app has an address for, with the take as that picture. */
const STEPS: Record<string, () => Promise<{ filename?: string } | string | undefined>> = {
  'a Gallery picture handed to an edit tool': async () =>
    resolveQueueInputImage({
      file: await fetchHandoffImageFile({ target: 'refine', imageUrl: take() } as never),
    }),
  'its cut-out': async () => {
    const file = await fileFromPreviewUrl(take(), 'image-1.png');
    return resolveQueueInputImage({ file: await isolateSubjectOnWhite(file, file.name) });
  },
  'clothing from an address, as it is': () =>
    applyCustomGarmentUpload({ imageUrl: take(), asPackshot: true }, garment),
  'clothing from an address, cut out': () =>
    applyCustomGarmentUpload({ imageUrl: take() }, garment),
  'the clothing editor': () => clothingPictureFromUrl(take(), 'clothing-edit.png'),
  'a shoe picture': async () =>
    (await buildFootwearReferenceImage({ ...shoes, footwear: { imageUrl: take() } }))!,
  'a shoe picture under this clothing': async () =>
    (await buildFootwearReferenceImage({
      ...shoes,
      garment: { imageUrl: take() },
      footwear: { imageUrl: other() },
    }))!,
  "a face crop of a reference picture": async () =>
    (await resolveStoryNudeFaceFilename({ referenceUrl: take() })) ?? undefined,
  'a made place': () =>
    renderEmptyPlace({ name: 'a room', look: '', setting: '' } as never, 'place.png', {
      queue: async () => ({ ok: true, promptId: 'p' }) as never,
      waitForPromptIds: async () => [{}] as never,
      resultUrl: () => take(),
    }),
  "a try-on's standing picture, back view or shoe pass": async () =>
    resolveQueueInputImage({ file: await loadPictureFile(take(), 'outfit-back-view.png') }),
  'a talking still, cropped': () =>
    withPageVideo(async () => resolveQueueInputImage({ file: (await framedTalkingStill(take()))! })),
  "a clip's last frame for the face score": () =>
    withPageVideo(async () =>
      resolveQueueInputImage({ file: (await sampleClipFrames(`${take()}&as=clip`)).lastFrame! })
    ),
  "a clip's last frame": () =>
    withPageVideo(async () => {
      const frame = await extractVideoLastFrame(take());
      return resolveQueueInputImage({ file: madeFrom(new File([frame], 'last.jpg'), frame) });
    }),
};

/** A browser's video element and canvas, as far as a frame is read with them. */
async function withPageVideo<T>(work: () => Promise<T>): Promise<T> {
  const g = globalThis as { document?: unknown; createImageBitmap?: unknown };
  const before = g.document;
  g.createImageBitmap = async () => ({ width: 256, height: 512, close: () => undefined });
  g.document = {
    createElement: (tag: string) =>
      tag === 'video'
        ? {
            duration: 1,
            removeAttribute: () => undefined,
            load: () => undefined,
            set src(_: string) {
              queueMicrotask(() => {
                this.onloadedmetadata();
                this.onloadeddata();
                this.onseeked();
              });
            },
            onloadedmetadata: () => undefined,
            onseeked: () => undefined,
            // As frame-sample.ts reads it.
            videoWidth: 64,
            videoHeight: 64,
            addEventListener: (_: string, done: () => void) => queueMicrotask(done),
            removeEventListener: () => undefined,
            onloadeddata: () => undefined,
          }
        : {
            getContext: () => ({
              drawImage: () => undefined,
              getImageData: () => ({ data: new Uint8ClampedArray(4) }),
            }),
            toBlob: (done: (blob: Blob) => void) =>
              done(new Blob([new Uint8Array(picture('a frame'))], { type: 'image/png' })),
          },
  };
  try {
    return await work();
  } finally {
    delete g.createImageBitmap;
    if (before === undefined) delete g.document;
    else g.document = before;
  }
}

const inputs = () => [...comfyFiles.keys()].filter(name => name !== TAKE && name !== 'another.png');
const nameOf = (made: { filename?: string } | string | undefined) =>
  (typeof made === 'string' ? made : made?.filename) ?? '';
async function heldAs(who: Who, filename: string): Promise<string | null> {
  const held = await import('@/lib/sqlite/adult-held');
  held.resetAdultHeldRegisterCache();
  const url = `/api/comfyui/view?${new URLSearchParams({ filename, type: 'input' })}`;
  return held.adultHeldIndexForUser(who.userId).heldBy({ url })?.state ?? null;
}

for (const mode of MODES) {
  for (const [step, run] of Object.entries(STEPS)) {
    describe(`${step} (${mode})`, () => {
      it('its picture is withheld: nothing is uploaded, and the step stops with why', async () => {
        page = userOf(mode);
        await pictureCheckAnswers();
        withholdTake(page, true);
        await assert.rejects(run, (error: Error) => {
          assert.ok(error instanceof UploadSourceRefused, String(error));
          assert.match(error.message, /adult check/);
          return true;
        });
        assert.deepEqual(inputs(), []);
      });

      it('its picture waits: the upload waits with it, and goes when it does', async () => {
        page = userOf(mode);
        await pictureCheckAnswers();
        withholdTake(page, true, [TAKE], 'pending');
        const copy = nameOf(await run());
        assert.ok(copy);
        assert.equal(await heldAs(page, copy), 'pending');
        letGo(page);
        assert.equal(await heldAs(page, copy), null);
      });

      it('its picture is withheld after the upload: the upload is too', async () => {
        page = userOf(mode);
        await pictureCheckAnswers();
        const copy = nameOf(await run());
        assert.equal(await heldAs(page, copy), null);
        withholdTake(page, true);
        assert.equal(await heldAs(page, copy), 'withheld');
      });
    });
  }

  describe(`what is left alone (${mode})`, () => {
    it('another file picked while the old address is still set: the old address is not sent', async () => {
      page = userOf(mode);
      await pictureCheckAnswers();
      const old = take();
      await fetchHandoffImageFile({ target: 'refine', imageUrl: old } as never);
      withholdTake(page, true);
      const picked = new File([new Uint8Array(picture('picked'))], 'mine.png', {
        type: 'image/png',
      });
      const uploaded = await resolveQueueInputImage({ file: picked, imageUrl: old });
      assert.ok(uploaded?.filename);
      assert.deepEqual(named, [[]]);
      assert.equal(await heldAs(page, uploaded.filename), null);
    });

    it('made from many pictures: it follows each of them', async () => {
      page = userOf(mode);
      await pictureCheckAnswers();
      withholdTake(page, true, [TAKE], 'pending');
      const drawn = new File([new Uint8Array(picture('drawn'))], 'drawn.png', { type: 'image/png' });
      const from = [...Array.from({ length: 7 }, other), take()];
      const made = await resolveQueueInputImage({ file: madeFrom(drawn, ...from) });
      assert.equal(await heldAs(page, nameOf(made)), 'pending');
      withholdTake(page, true);
      assert.equal(await heldAs(page, nameOf(made)), 'withheld');
    });

    it('the same picture uploaded again from elsewhere: it still follows the first', async () => {
      page = userOf(mode);
      await pictureCheckAnswers();
      const bytes = () => new File([new Uint8Array(picture('a copy'))], 'a.png', { type: 'image/png' });
      const first = nameOf(await resolveQueueInputImage({ file: madeFrom(bytes(), take()) }));
      const again = nameOf(await resolveQueueInputImage({ file: madeFrom(bytes(), other()) }));
      const itself = nameOf(await resolveQueueInputImage({ file: madeFrom(bytes(), view(first, 'input')) }));
      assert.deepEqual([again, itself], [first, first]);
      withholdTake(page, true);
      assert.equal(await heldAs(page, first), 'withheld');
    });

    it('a picked file for clothing, beside an address: only the file counts', async () => {
      page = userOf(mode);
      await pictureCheckAnswers();
      withholdTake(page, true);
      const file = new File([new Uint8Array(picture('picked'))], 'mine.png', { type: 'image/png' });
      await applyCustomGarmentUpload({ file, imageUrl: take(), asPackshot: true }, garment);
      assert.deepEqual(named, [[]]);
    });

    it('a picture queued again whose source is withheld: refused', async () => {
      page = userOf(mode);
      await pictureCheckAnswers();
      withholdTake(page, true);
      await assert.rejects(
        refreshQueueImageParamsForRequeue({
          model: 'qwen-image-edit-2511',
          queueParams: { inputImageFilename: 'an-older-copy.png' } as never,
          sourceImageUrl: take(),
          forceInputImage: true,
        }),
        UploadSourceRefused
      );
    });

    it('a cloud engine: refused by any picture it was made from, and the step is told', async () => {
      page = userOf(mode);
      await pictureCheckAnswers();
      withholdTake(page, true);
      const { falEngineAdapter } = await import('@/lib/engine/fal-adapter');
      const file = madeFrom(
        new File([new Uint8Array(picture('drawn'))], 'drawn.png', { type: 'image/png' }),
        other(),
        take()
      );
      await assert.rejects(
        falEngineAdapter.uploadInputImage({ file, ...uploadSources(undefined, file) }),
        UploadSourceRefused
      );
      assert.equal(named[0]?.length, 2);
    });
  });
}

describe('what a file is known to come from', () => {
  it('is its own: page-only addresses and other files say nothing', () => {
    const file = new File(['a'], 'a.png');
    assert.deepEqual(sourcesOf(madeFrom(file, 'blob:x', 'data:image/png,x', null, ' ')), []);
    madeFrom(file, '/a', '/b', '/a');
    assert.deepEqual(sourcesOf(file), ['/a', '/b']);
    assert.deepEqual(sourcesOf(new File([file], 'copy.png')), []);
    assert.deepEqual(sourcesOf(madeFrom(new File([file], 'copy.png'), file)), ['/a', '/b']);
    assert.deepEqual(uploadSources('blob:x', file), {});
    assert.deepEqual(uploadSources('/given', file), { sourceUrl: '/given' });
  });

  it('a picture made from many: each is named, and none is left out', async () => {
    const { parseEngineUploadRequest } = await import('@/lib/engine/upload-parse');
    const many = Array.from({ length: 12 }, (_, at) => `/${at}`);
    const file = madeFrom(new File(['a'], 'a.png', { type: 'image/png' }), ...many);
    const form = new FormData();
    form.append('image', file);
    appendUploadSources(form, uploadSources(undefined, file));
    const read = await parseEngineUploadRequest(
      new Request('http://x.test/', { method: 'POST', body: form })
    );
    assert.deepEqual([read.sourceUrl, ...(read.moreSourceUrls ?? [])], many);
  });
});

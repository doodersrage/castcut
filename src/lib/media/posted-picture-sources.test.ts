/** A picture the page sends for a look at it names what the page read it from. */
import assert from 'node:assert/strict';
import { afterEach, beforeEach, it } from 'node:test';
import { isolateSubjectOnWhite } from '@/lib/edit/isolate-subject';
import { clearCastFaceLocateCache, locateFaceOnPlateBlob } from '@/lib/face/locate-client';
import { madeFrom } from './file-source';

const page = globalThis as { createImageBitmap?: unknown };
const [realFetch, realBitmap] = [globalThis.fetch, page.createImageBitmap];
let sent: string[][] = [];
beforeEach(() => {
  sent = [];
  clearCastFaceLocateCache();
  page.createImageBitmap = async () => ({ width: 64, height: 32, close: () => undefined });
  globalThis.fetch = (async (_: unknown, init?: RequestInit) => {
    sent.push((init!.body as FormData).getAll('sourceUrl').map(String));
    return new Response('{"available":true,"face":null}');
  }) as typeof fetch;
});
afterEach(() => {
  globalThis.fetch = realFetch;
  page.createImageBitmap = realBitmap;
});

const ONE = '/api/comfyui/view?filename=one.png&type=output';
const TWO = '/api/gallery/media/two?variant=original';
const ASKS = {
  'the face on it is found': (file: File) => locateFaceOnPlateBlob(file),
  'it is cut out': (file: File) => isolateSubjectOnWhite(file, file.name),
};
for (const [ask, run] of Object.entries(ASKS)) {
  it(`${ask}: every address it was read from is sent`, async () => {
    await run(madeFrom(new File(['a picture'], 'a.png'), ONE, TWO));
    assert.deepEqual(sent, [[ONE, TWO]]);
  });
  it(`${ask}: a file picked from disk names none`, async () => {
    await run(new File(['a picture'], 'a.png'));
    assert.deepEqual(sent, [[]]);
  });
}

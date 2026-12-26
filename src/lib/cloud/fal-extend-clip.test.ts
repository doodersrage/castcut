/**
 * A clip sent to Fal to be extended (/api/fal/media): the server reads the clip the page names and
 * checks a file it posts, before either reaches Fal's storage. Fal, ComfyUI and the picture check
 * are stand-ins. Video and Story send it the same way (fal-extend-upload.ts).
 */
import assert from 'node:assert/strict';
import { after, before, beforeEach, describe, it } from 'node:test';
import {
  MODES,
  comfyFiles,
  picture,
  pictureCheckAnswers,
  setUpExits,
  userOf,
  view,
  type Who,
} from '../adult/copies-of-held-harness';
import { resolveFalExtendParentUrl } from './fal-extend-upload';

setUpExits();

const CLIP = 'a-clip.mp4';
/** What reached Fal. */
let stored: Buffer[] = [];
let page: Who;

const ready = async (value: boolean | null) =>
  (await import('../adult/picture-check-ready-server')).setPictureCheckReadyForTests(value);
before(() => ready(true));
after(() => ready(null));
beforeEach(() => {
  stored = [];
  comfyFiles.set(CLIP, picture('a clip'));
  const comfy = globalThis.fetch;
  globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(input instanceof Request ? input.url : String(input), 'http://castcut.test');
    // The page's own calls.
    if (url.pathname === '/api/fal/media') {
      const { POST } = await import('../../app/api/fal/media/route');
      const headers = page.cookie ? { cookie: page.cookie } : undefined;
      return POST(new Request(url, { method: 'POST', body: init!.body as FormData, headers }));
    }
    // As a clip.
    if (url.pathname === '/api/comfyui/view')
      return new Response(
        await (await comfy(`http://127.0.0.1:8188/view${url.search}`)).arrayBuffer(),
        { headers: { 'content-type': 'video/mp4' } }
      );
    if (url.pathname === '/storage/upload/initiate')
      return Response.json({
        upload_url: 'https://upload.fal.test/put',
        file_url: 'https://v3b.fal.media/files/sent.mp4',
      });
    if (url.host === 'upload.fal.test') {
      stored.push(Buffer.from(init!.body as Uint8Array));
      return new Response('');
    }
    const answer = await comfy(input, init);
    if (!url.searchParams.get('filename')?.endsWith('.mp4') || !answer.ok) return answer;
    return new Response(await answer.arrayBuffer(), { headers: { 'content-type': 'video/mp4' } });
  }) as typeof fetch;
});

const ways = {
  'named by the page': () => ({ parentUrl: view(CLIP) }),
  'posted as a file': () => ({
    file: new File([new Uint8Array(comfyFiles.get(CLIP)!)], CLIP, { type: 'video/mp4' }),
  }),
};
const send = (way: keyof typeof ways) => resolveFalExtendParentUrl({ ...ways[way](), falApiKey: 'k' });

async function clipOf(owner: string | null) {
  const { recordComfyFileOwner } = await import('../sqlite/comfy-file-owners');
  recordComfyFileOwner({ filename: CLIP, subfolder: '', type: 'output' }, owner ?? '', 'output');
}
async function hold(owner: string | null, state: 'pending' | 'withheld') {
  const held = await import('../sqlite/adult-held');
  const { sha256Hex } = await import('../gallery/adult-seal-server');
  const file = { filename: CLIP, subfolder: '', type: 'output' };
  held.recordAdultHeldFile(owner ?? '', 'the-clip', { file, sha256: sha256Hex(comfyFiles.get(CLIP)!) }, state);
  held.resetAdultHeldRegisterCache();
}

for (const mode of MODES) {
  for (const way of Object.keys(ways) as Array<keyof typeof ways>) {
    describe(`a clip for Fal's extend, ${way} (${mode})`, () => {
      it('a clean clip goes', async () => {
        page = userOf(mode);
        await pictureCheckAnswers();
        await clipOf(page.userId);
        // A file no one could be traced to is read in the background first: asked again after it.
        await send(way);
        await pictureCheckAnswers();
        stored = [];
        const sent = await send(way);
        assert.equal(sent.url, 'https://v3b.fal.media/files/sent.mp4', sent.uploadError);
        assert.deepEqual(stored, [comfyFiles.get(CLIP)]);
      });

      for (const state of ['pending', 'withheld'] as const) {
        it(`listed as ${state}: Fal gets nothing, and the step is told to stop`, async () => {
          page = userOf(mode);
          await pictureCheckAnswers();
          await clipOf(page.userId);
          await hold(page.userId, state);
          const sent = await send(way);
          assert.deepEqual(stored, []);
          assert.equal(sent.url, null);
          assert.equal(sent.refused, true);
          assert.ok(sent.uploadError);
        });
      }

      it('its own check says no: Fal gets nothing, then or later', async () => {
        page = userOf(mode);
        await pictureCheckAnswers(() => true);
        if (way === 'named by the page') await hold(page.userId, 'withheld');
        await send(way);
        await pictureCheckAnswers(() => true);
        assert.equal((await send(way)).refused, true);
        assert.deepEqual(stored, []);
      });
    });
  }
}

describe("another account's clip", () => {
  it('named: it is not read, and Fal gets nothing', async () => {
    page = userOf('sign-in on');
    await pictureCheckAnswers();
    await clipOf('bob');
    assert.equal((await send('named by the page')).refused, true);
    assert.deepEqual(stored, []);
  });

  it('posted, with its content on that account’s list: Fal gets nothing', async () => {
    page = userOf('sign-in on');
    await pictureCheckAnswers();
    await hold('bob', 'withheld');
    assert.equal((await send('posted as a file')).refused, true);
    assert.deepEqual(stored, []);
  });
});

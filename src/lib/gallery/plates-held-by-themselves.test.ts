/**
 * A plate that waits or was refused holds what is made from it, and nothing of another plate: each
 * is kept under its own content's name, on the real routes. ComfyUI is a stand-in, the Casts are
 * made up.
 */
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  comfyFiles,
  EVERYWHERE,
  leavesBy,
  loadedBy,
  MODES,
  picture,
  pictureCheckAnswers,
  SENDERS,
  setUpExits,
  TAKE,
  tryUpload,
  upload,
  userOf,
  view,
  waysOut,
  withholdTake,
  type Who,
} from '../adult/copies-of-held-harness';

setUpExits();

const OTHER = 'noras-photo.png';
const SLOTS = ['story', 'day', 'fitting'] as const;
type Slot = (typeof SLOTS)[number];

/** A tool keeps a plate, as persistOwnedPlateImage sends it: the address it gets. */
async function keepPlate(who: Who, slot: Slot, bytes: Buffer, from?: string, name?: string) {
  const { POST } = await import('../../app/api/gallery/media/persist/route');
  const { sessionPlateMediaId } = await import('./media-client');
  const form = new FormData();
  form.append('kind', 'original');
  form.append('galleryEntryId', name ?? sessionPlateMediaId(slot));
  if (from) form.append('madeFromUrl', from);
  form.append('file', new File([new Uint8Array(bytes)], 'plate.png', { type: 'image/png' }));
  const saved = await POST(
    new Request('http://castcut.test/api/gallery/media/persist', {
      ...{ method: 'POST', body: form, headers: who.cookie ? { cookie: who.cookie } : {} },
    })
  );
  assert.equal(saved.status, 200, await saved.clone().text());
  return ((await saved.json()) as { originalUrl: string }).originalUrl;
}
const idOf = (url: string) => /media\/([^?]+)/.exec(url)![1]!;
async function keptBytes(who: Who, url: string) {
  const { readGalleryOriginalFile } = await import('./media-store');
  return readGalleryOriginalFile({ userId: who.userId, entryId: idOf(url), index: 0 })?.buffer;
}

for (const mode of MODES)
  describe(`plates kept by their content (${mode})`, () => {
    /** Mara's photo was refused, Nora's is fine; both made a plate in `slot`. */
    const both = async (slot: Slot) => {
      const who = userOf(mode);
      comfyFiles.set(OTHER, picture('nora'));
      const { recordComfyFileOwner } = await import('../sqlite/comfy-file-owners');
      recordComfyFileOwner({ filename: OTHER, subfolder: '', type: 'output' }, who.userId ?? '', 'output', {
        promptId: 'job-of-nora',
      });
      await pictureCheckAnswers();
      await keepPlate(who, slot, picture('maras plate'), view(TAKE));
      withholdTake(who, true);
      const nora = await keepPlate(who, slot, picture('noras plate'), view(OTHER));
      return { who, nora };
    };

    for (const slot of SLOTS) {
      it(`${slot}: a refused plate of one Cast doesn’t hold another Cast’s next upload`, async () => {
        const { who, nora } = await both(slot);
        const sent = await tryUpload(who, 'nora.png', picture('noras plate'), nora);
        assert.equal(sent.status, 200, sent.error);
        const made = await SENDERS['the queue'](who, sent.name!);
        await pictureCheckAnswers();
        assert.equal(loadedBy(made!), sent.name);
        assert.deepEqual(await waysOut(who, made!), EVERYWHERE);
      });

      it(`${slot}: what was made from the refused plate is still held`, async () => {
        const who = userOf(mode);
        await pictureCheckAnswers();
        const mara = await keepPlate(who, slot, picture('maras plate'), view(TAKE));
        const sent = await upload(who, 'mara.png', picture('maras plate'), mara);
        const made = await SENDERS['the queue'](who, sent);
        await pictureCheckAnswers();
        assert.deepEqual(await waysOut(who, made!), EVERYWHERE);
        withholdTake(who, true);
        await keepPlate(who, slot, picture('noras plate'));
        assert.deepEqual(await waysOut(who, made!), []);
        assert.deepEqual(await leavesBy(who, mara, idOf(mara)), []);
      });
    }

    it('the same bytes share a name, different ones never do, whatever name is sent', async () => {
      const who = userOf(mode);
      const [one, two] = [picture('one'), picture('two')];
      const first = await keepPlate(who, 'story', one);
      assert.match(first, /^\/api\/gallery\/media\/session-plate-story-[0-9a-f]{32}\?variant=original$/);
      assert.equal(await keepPlate(who, 'story', one), first);
      // Two pictures of one Cast; and the second one sent under the first one's own name.
      const second = await keepPlate(who, 'story', two);
      assert.notEqual(second, first);
      assert.equal(await keepPlate(who, 'story', two, undefined, idOf(first)), second);
      assert.notEqual(await keepPlate(who, 'day', one), first);
      assert.equal((await keptBytes(who, first))?.equals(one), true);
      assert.equal((await keptBytes(who, second))?.equals(two), true);
    });

    it('each plate waits for its own picture check, and a refused one stays in the app', async () => {
      const who = userOf(mode);
      const answers = [picture('one'), picture('two')].map(async bytes => {
        const url = await keepPlate(who, 'story', bytes);
        return { url, early: await leavesBy(who, url, idOf(url)) };
      });
      const [one, two] = [await answers[0]!, await answers[1]!];
      assert.deepEqual([one.early, two.early], [[], []], 'not before its check');
      await pictureCheckAnswers(bytes => Buffer.from(bytes).equals(picture('two')));
      for (const each of [one, two]) await leavesBy(who, each.url, idOf(each.url));
      await pictureCheckAnswers(bytes => Buffer.from(bytes).equals(picture('two')));
      assert.equal((await leavesBy(who, one.url, idOf(one.url))).length, 7);
      assert.deepEqual(await leavesBy(who, two.url, idOf(two.url)), []);
    });

    it('a plate kept under the old name stays readable as it was', async () => {
      const who = userOf(mode);
      const { persistGalleryOriginalFile } = await import('./media-store');
      const old = picture('from before');
      persistGalleryOriginalFile({
        ...{ userId: who.userId, entryId: 'session-plate-story', index: 0, buffer: old },
        ...{ contentType: 'image/png', filename: 'plate.png' },
      });
      await keepPlate(who, 'story', picture('new'));
      const url = '/api/gallery/media/session-plate-story?variant=original';
      assert.equal((await keptBytes(who, url))?.equals(old), true);
    });
  });

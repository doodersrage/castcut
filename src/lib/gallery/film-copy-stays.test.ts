/**
 * A film's kept copy is not written over by another film whose file has the same name: by the
 * page's own save, on the real route. ComfyUI is a stand-in, the films are made up.
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { beforeEach, describe, it } from 'node:test';
import {
  COMFY,
  MODES,
  comfyFiles,
  leavesBy,
  picture,
  pictureCheckAnswers,
  setUpExits,
  userOf,
  type Who,
} from '../adult/copies-of-held-harness';

const load = async () => ({
  media: await import('./media-store'),
  files: await import('./kept-files'),
  gallery: await import('../sqlite/gallery'),
  owners: await import('../sqlite/comfy-file-owners'),
  register: await import('../sqlite/adult-held'),
  persist: await import('../../app/api/gallery/media/persist/route'),
  trash: await import('../../app/api/gallery/media/restore/route'),
  restore: await import('../storage/media-backup-server'),
  tar: await import('../storage/tar-format'),
});
let m: Awaited<ReturnType<typeof load>>;

setUpExits();
beforeEach(async () => {
  m = await load();
  await pictureCheckAnswers(() => false);
});

const NAME = 'rosa-film.mp4';
const FIRST = '0f8fad5b-d9cb-469f-a165-70867728950e';
const SECOND = '1f8fad5b-d9cb-469f-a165-70867728950e';

/** ComfyUI has this under the films' name now. */
function comfyHas(who: Who, bytes: Buffer, filename = NAME) {
  comfyFiles.set(filename, bytes);
  const file = { filename, subfolder: '', type: 'output' };
  m.owners.recordComfyFileOwner(file, who.userId ?? '', 'output', { promptId: 'job-film' });
}
const row = (who: Who, id: string, more: Record<string, unknown> = {}) =>
  m.gallery.upsertGalleryEntries(who.userId ?? '', [
    {
      ...{ id, promptId: `job-${id}`, prompt: 'Rosa film', status: 'completed', queuedAt: 1 },
      ...{ completedAt: 2, comfyUrl: COMFY },
      images: [{ filename: NAME, subfolder: '', type: 'output' }],
      ...more,
    } as never,
  ]);
const film = (who: Who, id: string) => row(who, id, { derivedKind: 'film' });
const keep = (who: Who, entryId: string, buffer: Buffer) =>
  m.media.persistGalleryOriginalFile({
    ...{ userId: who.userId, entryId, buffer },
    ...{ contentType: 'video/mp4', filename: NAME },
  });
const kept = (who: Who, entryId: string): Buffer | null =>
  m.media.readGalleryOriginalFile({ userId: who.userId, entryId })?.buffer ?? null;
const same = (one: Buffer | null, other: Buffer) => Boolean(one?.equals(other));
const headersOf = (who: Who): Record<string, string> => (who.cookie ? { cookie: who.cookie } : {});

/** The page's save of a finished entry (postGalleryMediaCopy). */
async function save(who: Who, galleryEntryId: string, more: Record<string, unknown> = {}) {
  const answer = await m.persist.POST(
    new Request('http://castcut.test/api/gallery/media/persist', {
      method: 'POST',
      headers: { 'content-type': 'application/json', ...headersOf(who) },
      body: JSON.stringify({
        ...{ kind: 'auto', galleryEntryId, index: 0, filename: NAME, type: 'output' },
        ...more,
      }),
    })
  );
  const body = (await answer.json()) as Record<string, unknown>;
  return { status: answer.status, why: body.copyRefused, error: body.error, body };
}

for (const mode of MODES)
  describe(`a film's kept copy stays (${mode})`, () => {
    it('another file under its name: refused, and the copy is the same byte for byte', async () => {
      const who = userOf(mode);
      const [mine, other] = [picture('film one'), picture('film two, longer')];
      film(who, FIRST);
      keep(who, FIRST, mine);
      comfyHas(who, other);
      const marks = m.register.adultEntryLinks(who.userId, FIRST);
      const answer = await save(who, FIRST);
      assert.equal(same(kept(who, FIRST), mine), true, 'the copy that was there');
      assert.deepEqual([answer.status, answer.why], [409, 'film']);
      assert.match(String(answer.error), /wasn’t replaced/);
      assert.equal(typeof answer.body.originalPath, 'string', 'the page learns that it has one');
      assert.deepEqual(m.register.adultEntryLinks(who.userId, FIRST), marks, 'nothing recorded');
    });

    it('a plate kept by its content: never in a film’s way, nor refused itself', async () => {
      const who = userOf(mode);
      const [mine, plate, next] = ['film one', 'a plate', 'the next plate'].map(picture) as [Buffer, Buffer, Buffer];
      const keepPlate = async (bytes: Buffer) => {
        const form = new FormData();
        form.append('kind', 'original');
        form.append('galleryEntryId', 'session-plate-story');
        form.append('file', new File([new Uint8Array(bytes)], NAME, { type: 'image/png' }));
        const answer = await m.persist.POST(
          new Request('http://castcut.test/api/gallery/media/persist', {
            ...{ method: 'POST', body: form, headers: headersOf(who) },
          })
        );
        const { originalUrl } = (await answer.json()) as { originalUrl: string };
        return { status: answer.status, id: /media\/([^?]+)/.exec(originalUrl)![1]! };
      };
      const [first, second] = [await keepPlate(plate), await keepPlate(next)];
      assert.deepEqual([first.status, second.status, first.id === second.id], [200, 200, false]);
      film(who, FIRST);
      keep(who, FIRST, mine);
      film(who, SECOND);
      comfyHas(who, plate);
      const refused = await save(who, FIRST);
      assert.deepEqual([refused.status, refused.why], [409, 'film']);
      assert.equal((await save(who, SECOND)).status, 200, 'the plate is no other film');
      for (const [id, bytes] of [[FIRST, mine], [SECOND, plate], [first.id, plate], [second.id, next]] as const)
        assert.equal(same(kept(who, id), bytes), true, id);
    });

    it('the refused save changes nothing about where the film may go', async () => {
      const who = userOf(mode);
      film(who, FIRST);
      keep(who, FIRST, picture('film one'));
      const at = `/api/gallery/media/${FIRST}?variant=original`;
      await leavesBy(who, at, FIRST);
      const before = await leavesBy(who, at, FIRST);
      comfyHas(who, picture('film two'));
      await save(who, FIRST);
      assert.deepEqual(await leavesBy(who, at, FIRST), before);
    });

    it('no copy, and the file is another film’s: refused and said, nothing is kept', async () => {
      const who = userOf(mode);
      const other = picture('film two');
      film(who, FIRST);
      film(who, SECOND);
      keep(who, SECOND, other);
      comfyHas(who, other);
      const answer = await save(who, FIRST);
      assert.equal(kept(who, FIRST) === null, true, 'nothing kept under it');
      assert.deepEqual([answer.status, answer.why], [409, 'anothers']);
      assert.match(String(answer.error), /belongs to another film/);
      assert.equal(same(kept(who, SECOND), other), true);
    });

    it('the same file again: fine, and so is a first save', async () => {
      const who = userOf(mode);
      const mine = picture('film one');
      film(who, FIRST);
      film(who, SECOND);
      keep(who, SECOND, picture('film two'));
      comfyHas(who, mine);
      assert.equal((await save(who, FIRST)).status, 200);
      assert.equal((await save(who, FIRST)).status, 200);
      assert.equal(same(kept(who, FIRST), mine), true);
    });

    it('two films already kept with the same content are each saved again as they are', async () => {
      const who = userOf(mode);
      const mine = picture('film one');
      for (const id of [FIRST, SECOND]) {
        film(who, id);
        keep(who, id, mine);
      }
      comfyHas(who, mine);
      assert.equal((await save(who, FIRST)).status, 200);
      assert.equal((await save(who, SECOND)).status, 200);
    });

    it('an empty file in the place of its copy is no copy: the film is saved', async () => {
      const who = userOf(mode);
      const mine = picture('film one');
      film(who, FIRST);
      keep(who, FIRST, Buffer.alloc(0));
      comfyHas(who, mine);
      assert.equal((await save(who, FIRST)).status, 200);
      assert.equal(same(kept(who, FIRST), mine), true);
    });

    it('a film known only by the server’s own record of it, or by its clip list', async () => {
      const who = userOf(mode);
      const mine = picture('film one');
      comfyHas(who, picture('film two'));
      row(who, FIRST, { cutRecipe: { version: 1, shots: [] } });
      keep(who, FIRST, mine);
      assert.equal((await save(who, FIRST)).status, 409);
      // Its row says nothing of a film.
      row(who, SECOND);
      m.register.recordAdultKeptFilm([who.userId, ''], SECOND, {
        shots: [{ url: '/api/comfyui/view?filename=shot-one.mp4&subfolder=&type=output' }],
      });
      keep(who, SECOND, mine);
      assert.equal((await save(who, SECOND)).status, 409);
      assert.equal(same(kept(who, FIRST), mine) && same(kept(who, SECOND), mine), true);
    });

    for (const state of ['no row here', 'a held row'])
      it(`a film with ${state}: its copy stays all the same`, async () => {
        const who = userOf(mode);
        const mine = picture('film one');
        // The server keeps only a stub of a held one.
        if (state === 'a held row')
          row(who, FIRST, { derivedKind: 'film', adultCheck: { state: 'pending', at: 1 } });
        keep(who, FIRST, mine);
        comfyHas(who, picture('film two'));
        const answer = await save(who, FIRST);
        assert.equal(same(kept(who, FIRST), mine), true, 'the copy that was there');
        assert.equal(answer.status, 409);
      });

    it('what the page says it is makes no difference', async () => {
      const who = userOf(mode);
      const mine = picture('film one');
      film(who, FIRST);
      keep(who, FIRST, mine);
      comfyHas(who, picture('film two'));
      const said = { derivedKind: 'image', replace: true, format: 'image/png' };
      assert.equal((await save(who, FIRST, said)).status, 409);
      assert.equal(same(kept(who, FIRST), mine), true);
    });

    it('a film deleted from the Gallery does not keep its file from another', async () => {
      const who = userOf(mode);
      const mine = picture('film one');
      film(who, FIRST);
      keep(who, SECOND, mine);
      comfyHas(who, mine);
      assert.equal((await save(who, FIRST)).status, 200);
      assert.equal(same(kept(who, FIRST), mine), true);
    });

    describe('what puts a file in a film’s place on purpose', () => {
      it('a file sent for the film replaces its copy, as before', async () => {
        const who = userOf(mode);
        const next = picture('film one, cut again');
        film(who, FIRST);
        keep(who, FIRST, picture('film one'));
        const form = new FormData();
        form.set('kind', 'original');
        form.set('galleryEntryId', FIRST);
        form.set('file', new File([new Uint8Array(next)], NAME, { type: 'video/mp4' }));
        const answer = await m.persist.POST(
          new Request('http://castcut.test/api/gallery/media/persist', {
            ...{ method: 'POST', headers: headersOf(who), body: form },
          })
        );
        assert.equal(answer.status, 200);
        assert.equal(same(kept(who, FIRST), next), true);
      });

      it('a new cut has an entry of its own: both films are kept', async () => {
        const who = userOf(mode);
        const [mine, next] = [picture('film one'), picture('film one, cut again')];
        film(who, FIRST);
        keep(who, FIRST, mine);
        film(who, SECOND);
        comfyHas(who, next);
        assert.equal((await save(who, SECOND)).status, 200);
        assert.equal(same(kept(who, FIRST), mine) && same(kept(who, SECOND), next), true);
      });

      it('a backup brings a lost copy back, and leaves one that is here', async () => {
        const who = userOf(mode);
        const [mine, old] = [picture('film one'), picture('film one, older')];
        film(who, FIRST);
        const put = async () => {
          const owner = m.restore.mediaBackupOwner(who.userId);
          const { tarFileHeader, tarPadding, tarEnd } = m.tar;
          const files = [
            [`gallery-media/${FIRST}/original`, old],
            ['castcut-media-backup.json', Buffer.from('{"kind":"media-backup"}')],
          ] as const;
          const uploadId = m.restore.startMediaRestoreUpload();
          m.restore.appendMediaRestoreChunk(
            uploadId,
            0,
            Buffer.concat([
              ...files.flatMap(([name, body]) => [
                tarFileHeader(name, body.length),
                body,
                tarPadding(body.length),
              ]),
              tarEnd(),
            ])
          );
          const job = await m.restore.runMediaRestore({ uploadId, owner, comfyUrl: COMFY });
          assert.deepEqual([job.state, job.errors], ['done', []]);
        };
        await put();
        assert.equal(same(kept(who, FIRST), old), true, 'a lost one is back');
        keep(who, FIRST, mine);
        await put();
        assert.equal(same(kept(who, FIRST), mine), true, 'one that is here stays');
      });

      it('a film restored from the trash gets its copy under its new entry', async () => {
        const who = userOf(mode);
        const mine = picture('film one');
        keep(who, FIRST, mine);
        const answer = await m.trash.POST(
          new Request('http://castcut.test/api/gallery/media/restore', {
            method: 'POST',
            headers: { 'content-type': 'application/json', ...headersOf(who) },
            body: JSON.stringify({ from: FIRST, to: SECOND }),
          })
        );
        assert.deepEqual(await answer.json(), { copied: true });
        film(who, SECOND);
        comfyHas(who, mine);
        assert.equal((await save(who, SECOND)).status, 200);
        assert.equal(same(kept(who, SECOND), mine), true);
      });

      it('a copy that was removed is made again from the file there is now', async () => {
        const who = userOf(mode);
        const next = picture('film one, made again');
        film(who, FIRST);
        keep(who, FIRST, picture('film one'));
        fs.rmSync(m.files.keptGalleryFile({ userId: who.userId, entryId: FIRST })!.path);
        comfyHas(who, next);
        assert.equal((await save(who, FIRST)).status, 200);
        assert.equal(same(kept(who, FIRST), next), true);
      });
    });

    it('one with no row here whose copy is gone or empty is saved again', async () => {
      const who = userOf(mode);
      const next = picture('film one, made again');
      comfyHas(who, next);
      assert.equal((await save(who, FIRST)).status, 200);
      keep(who, SECOND, Buffer.alloc(0));
      assert.equal((await save(who, SECOND)).status, 200);
      assert.equal(same(kept(who, FIRST), next) && same(kept(who, SECOND), next), true);
    });
  });

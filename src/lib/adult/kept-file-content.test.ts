/**
 * A kept file goes by the content it has now: new content gets a check of its own before it leaves,
 * and what is saved again or restored is asked what it was asked before. By the page's own saves and every way out, on the real routes; ComfyUI
 * and the checks are stand-ins, the pictures made up.
 */
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterEach, beforeEach, describe, it } from 'node:test';
import nodemailer from 'nodemailer';
import {
  COMFY,
  MODES,
  comfyFiles,
  leavesBy,
  picture,
  setUpExits,
  tenMinutesLater,
  userOf,
  view,
  type Who,
} from './copies-of-held-harness';

const load = async () => ({
  untraced: await import('./untraced-file-check-server'),
  release: await import('./adult-release-server'),
  egress: await import('./untraced-egress-server'),
  marks: await import('./kept-file-marks-server'),
  media: await import('../gallery/media-store'),
  gallery: await import('../sqlite/gallery'),
  owners: await import('../sqlite/comfy-file-owners'),
  register: await import('../sqlite/adult-held'),
  graphs: await import('../sqlite/submitted-graphs'),
  db: await import('../sqlite/studio-db'),
  reviews: await import('../film/review-store'),
  heldServer: await import('../gallery/adult-held-server'),
  persist: await import('../../app/api/gallery/media/persist/route'),
  copy: await import('../../app/api/gallery/media/restore/route'),
  share: await import('../../app/api/film/review/route'),
  link: await import('../../app/api/review/[token]/route'),
  video: await import('../../app/api/review/[token]/video/route'),
  pack: await import('../../app/api/film/export/route'),
  cutPack: await import('../../app/api/cut/export-project/route'),
  hook: await import('../../app/api/webhooks/dispatch/route'),
  mail: await import('../../app/api/email/jobs-completed/route'),
  backup: await import('../../app/api/storage/media-backup/route'),
  zip: await import('../../app/api/gallery/archive/route'),
  zipJobs: await import('../gallery/archive-job'),
  files: await import('../gallery/kept-files'),
  tar: await import('../storage/tar-format'),
  restore: await import('../storage/media-backup-server'),
  notes: await import('../storage/media-restore-notes'),
});
let m: Awaited<ReturnType<typeof load>>;

const sha = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex');
const media = (id: string, index = 0) =>
  `/api/gallery/media/${id}?variant=original${index ? `&index=${index}` : ''}`;
const WAYS = ['page', 'film', 'zip', 'cloud', 'review', 'backup', 'bundle'];
const ADULT = 'A nude woman, explicit.';
/** The bytes of a film: no picture, and a video track. */
const FILM = 'not a picture sharp can read, hdlr\0\0\0\0\0\0\0\0vide';

/** The contents the picture check read, and those the full check was asked about. */
let read: string[] = [];
let fully = 0;
let clean = true;
/** The checks answer only once this is over. */
let over: Promise<void> = Promise.resolve();
let says: 'yes' | 'no' | null = 'yes';
/** Is bare skin seen, and was that asked, each time? */
let bare: 'yes' | 'no' = 'no';
let skinAsked: boolean[] = [];

afterEach(async () => {
  await m.untraced.untracedChecksIdle();
  m.release.resetAdultReleasesForTests();
});
setUpExits();
beforeEach(async () => {
  m = await load();
  m.egress.resetUntracedReviewAnswersForTests();
  [read, fully, clean, says, over] = [[], 0, true, 'yes', Promise.resolve()];
  [bare, skinAsked] = ['no', []];
  m.untraced.setUntracedCheckDepsForTests({
    classify: async bytes => {
      read.push(sha(bytes));
      await over;
      const frames = Buffer.from(bytes).includes(FILM) ? { frames: 3 } : {};
      return { flag: clean ? 'clean' : 'adult', score: clean ? 0.01 : 0.99, ...frames } as never;
    },
    ask: async (_image, clothed) => {
      fully += 1;
      skinAsked.push(clothed === true);
      await over;
      const reply = { answer: says, confidence: 95, people: 1, bare, youngestAge: says === 'yes' ? 30 : 12 };
      return (says ? { available: true, reply } : { available: false, reply: null }) as never;
    },
    askClip: async (bytes, _at, ask) => (Buffer.from(bytes).includes(FILM) ? ask('a frame') : null),
    log: () => undefined,
  });
});

const headersOf = (who: Who): Record<string, string> => (who.cookie ? { cookie: who.cookie } : {});
const save = (who: Who, row: Record<string, unknown>) =>
  m.gallery.upsertGalleryEntries(who.userId ?? '', [
    {
      ...{ promptId: `job-${row.id}`, prompt: 'a garden', status: 'completed', queuedAt: 1 },
      ...{ completedAt: 2, comfyUrl: COMFY },
      ...row,
    } as never,
  ]);
const keep = (who: Who, entryId: string, buffer: Buffer, index = 0) =>
  m.media.persistGalleryOriginalFile({
    ...{ userId: who.userId, entryId, index, buffer },
    ...{ contentType: 'image/png', filename: `kept-${index}.png` },
  });
/** The page saves a file for this entry. */
async function upload(who: Who, entryId: string, bytes: Buffer, filename = 'again.png') {
  const form = new FormData();
  form.set('kind', 'original');
  form.set('galleryEntryId', entryId);
  form.set('file', new File([new Uint8Array(bytes)], filename, { type: 'image/png' }));
  const answer = await m.persist.POST(
    new Request('http://castcut.test/api/gallery/media/persist', {
      ...{ method: 'POST', headers: headersOf(who), body: form },
    })
  );
  return answer.status;
}
/** A tool keeps a plate it made from `from`: the name the server gives it. */
async function savedPlate(who: Who, bytes: Buffer, from: string): Promise<string> {
  const form = new FormData();
  form.set('kind', 'original');
  form.set('galleryEntryId', 'session-plate-story');
  form.set('madeFromUrl', from);
  form.set('file', new File([new Uint8Array(bytes)], 'plate.png', { type: 'image/png' }));
  const answer = await m.persist.POST(
    new Request('http://castcut.test/api/gallery/media/persist', {
      ...{ method: 'POST', headers: headersOf(who), body: form },
    })
  );
  const { originalUrl } = (await answer.json()) as { originalUrl: string };
  return /media\/(session-plate-story-[0-9a-f]{32})\?/.exec(originalUrl)![1]!;
}
/** A take of an app-queued job, passed. `adult`: its words ask for the full check. */
async function take(who: Who, id: string, adult = false) {
  const file = { filename: `${id}.png`, subfolder: '', type: 'output' };
  comfyFiles.set(file.filename, picture(`the take ${id}`));
  m.owners.recordComfyFileOwner(file, who.userId ?? '', 'output', { promptId: `job-${id}` });
  save(who, { id, images: [file], ...(adult ? { prompt: ADULT } : {}) });
  keep(who, id, comfyFiles.get(file.filename)!);
}
/** What the app saved itself: a tool's result of a take, or a film of it. */
async function own(who: Who, kind: 'relight' | 'film', id: string, adult = false): Promise<Buffer> {
  await take(who, 'a-take', adult);
  const bytes = picture(`the ${kind} ${id}`);
  if (kind === 'relight')
    m.register.recordAdultMadeCopy(who.userId ?? '', id, { url: view('a-take.png') });
  keep(who, id, bytes);
  const shots = [{ title: '', kind: 'still', url: view('a-take.png'), entryId: 'a-take' }];
  save(who, {
    ...{ id, promptId: `${kind}-${id}`, images: [{ filename: `${id}.png`, subfolder: '', type: 'output' }] },
    ...(kind === 'film' ? { derivedKind: 'film', cutRecipe: { version: 1, shots } } : {}),
  });
  return bytes;
}
async function leaves(who: Who, id: string, index = 0): Promise<string[]> {
  await leavesBy(who, media(id, index), id);
  await m.untraced.untracedChecksIdle();
  return leavesBy(who, media(id, index), id);
}
const heldAs = (who: Who, entryId: string) =>
  m.heldServer.adultHeldIndexFor(who.userId).state({ entryId });

/** A Pictures backup or a Cast bundle with these files, restored. */
async function restored(who: Who, bundle: boolean, files: Array<[string, Uint8Array]>) {
  const { tarFileHeader, tarPadding, tarEnd } = m.tar;
  const manifest = JSON.stringify({ kind: bundle ? 'cast-bundle' : 'media-backup' });
  const all = [...files, ['castcut-media-backup.json', Buffer.from(manifest)] as const];
  const bytes = Buffer.concat([
    ...all.flatMap(([name, body]) => [
      tarFileHeader(name, body.length),
      body,
      tarPadding(body.length),
    ]),
    tarEnd(),
  ]);
  const uploadId = m.restore.startMediaRestoreUpload();
  m.restore.appendMediaRestoreChunk(uploadId, 0, bytes);
  const owner = m.restore.mediaBackupOwner(who.userId);
  const job = await m.restore.runMediaRestore({ uploadId, owner, comfyUrl: COMFY });
  assert.deepEqual([job.state, job.errors], ['done', []]);
  return job;
}
const lose = (who: Who, entryId: string) =>
  fs.rmSync(m.files.keptGalleryFile({ userId: who.userId, entryId })!.path);

/** It goes nowhere until the check has seen these bytes. */
async function checkedFirst(who: Who, id: string, bytes: Buffer, index = 0) {
  let end = () => {};
  over = new Promise(resolve => (end = resolve));
  try {
    assert.deepEqual(await leavesBy(who, media(id, index), id), [], 'not before its check');
  } finally {
    end();
  }
  await m.untraced.untracedChecksIdle();
  assert.ok(read.includes(sha(bytes)) || fully > 0, 'its own bytes were checked');
  assert.deepEqual(await leaves(who, id, index), WAYS, 'and then it goes');
}

/** Kept with no Gallery row, by the names the app gives them (files-without-a-row.ts). */
const NO_ROW = {
  'a Cast plate': 'cast-plate-char-0f8fad5b-d9cb-469f-a165-70867728950e',
  // Its tool's name from before plates were kept by content: only a restore writes it now.
  'a session plate': 'session-plate-story',
  'a photo taken on the phone page': 'capture-0f8fad5b-d9cb-469f-a165-70867728950e-original',
  'a file of an imported Cut': `pkg-${'0a'.repeat(16)}`,
};
/** The first file of that name: as the page saves it, or a plate as it was kept before. */
const first = async (who: Who, id: string) =>
  id === NO_ROW['a session plate']
    ? void keep(who, id, picture('the first'))
    : assert.equal(await upload(who, id, picture('the first')), 200);
/** A job on record here whose scene must stay clothed, or may show nudity. */
const jobSays = (promptId: string, rating: 'suggestive' | 'explicit') =>
  m.graphs.recordSubmittedGraph({
    promptId,
    graph: { '1': { class_type: 'CLIPTextEncode', inputs: { text: ADULT } } },
    scene: { rating } as never,
  });
/** A take's row as it comes from another computer: no job of it is on record here. */
const movedRow = (who: Who, id: string) =>
  save(who, {
    ...{ id, prompt: ADULT, promptId: `job-${id}` },
    images: [{ filename: `${id}.png`, subfolder: '', type: 'output' }],
  });
const smallOf = async (bytes: Buffer) =>
  (await import('../gallery/thumb-encode-server')).encodeThumbWebp(bytes);

it('nothing here asks an app that runs on this computer', async () => {
  const { serverOwnOrigin } = await import('../server/own-origin');
  assert.equal(serverOwnOrigin(), 'http://127.0.0.1:1');
});

it('the name a restored file is marked under is no file’s, and every pass over stored rows leaves it out', async () => {
  const { keptFileMarkKey, keptArrivalMarkKey } = m.marks;
  const key = keptArrivalMarkKey('alice', 'one', 0, 'original');
  assert.match(key, /^arrived:f:[0-9a-f]{16}$/);
  // What a page's row names is only ever a file's key.
  const { adultMediaKeys } = await import('../gallery/adult-check');
  const own = keptFileMarkKey('alice', 'one', 0, 'original');
  assert.deepEqual(adultMediaKeys({ adultMediaKeys: [key, own] }), [own]);
  for (const kind of [m.register.ADULT_OWN_CHECK_KEY, m.register.ADULT_FULL_CHECK_KEY])
    assert.equal(m.owners.isAdultCheckRecordKey(`${kind}:${key}`), true);
  // A version that doesn't know the name asks for files by their key: this row isn't one of them.
  m.register.markKeptFileContent(null, key, true);
  assert.equal(m.register.adultFileKeyNeedsOwnCheck(own), false);
  assert.equal(m.register.adultFileKeyNeedsFullCheck(own), false);
});

for (const mode of MODES)
  describe(`kept files go by their content (${mode})`, () => {
    for (const kind of ['relight', 'film'] as const) {
      it(`${kind}: checked by itself`, async () => {
        const who = userOf(mode);
        await own(who, kind, 'own-one');
        assert.deepEqual(await leaves(who, 'own-one'), WAYS);
        const bytes = picture('something else');
        assert.equal(await upload(who, 'own-one', bytes), 200);
        await checkedFirst(who, 'own-one', bytes);
      });

      it(`${kind}: refused by its check, it stays`, async () => {
        const who = userOf(mode);
        await own(who, kind, 'own-one');
        assert.deepEqual(await leaves(who, 'own-one'), WAYS);
        [clean, says] = [false, 'no'];
        assert.equal(await upload(who, 'own-one', picture('something else')), 200);
        assert.deepEqual(await leaves(who, 'own-one'), []);
        assert.deepEqual(await leaves(who, 'own-one'), []);
      });

      it(`${kind}: of a take that needs the full check, it gets that`, async () => {
        const who = userOf(mode);
        await own(who, kind, 'own-one', true);
        assert.deepEqual(await leaves(who, 'own-one'), WAYS);
        const asked = fully;
        says = null;
        assert.equal(await upload(who, 'own-one', picture('something else')), 200);
        assert.deepEqual(await leaves(who, 'own-one'), [], 'a clean read is not enough');
        assert.ok(fully > asked);
        says = 'yes';
        await tenMinutesLater();
        assert.deepEqual(await leaves(who, 'own-one'), WAYS);
      });

      it(`${kind}: the same file saved again asks nothing`, async () => {
        const who = userOf(mode);
        const bytes = await own(who, kind, 'own-one');
        assert.deepEqual(await leaves(who, 'own-one'), WAYS);
        const before = [read.length, fully];
        assert.equal(await upload(who, 'own-one', bytes), 200);
        assert.deepEqual(await leaves(who, 'own-one'), WAYS);
        assert.deepEqual([read.length, fully], before);
      });

      it(`${kind}: its name’s ending and its id’s capitals make no difference`, async () => {
        const who = userOf(mode);
        await own(who, kind, 'own-one');
        const bytes = picture('something else');
        const { keptFileMarkKey } = m.marks;
        m.register.markKeptFileContent(
          who.userId,
          keptFileMarkKey(who.userId, 'OWN-One', 0, 'original'),
          false
        );
        m.media.persistGalleryOriginalFile({
          ...{ userId: who.userId, entryId: 'own-one', buffer: bytes },
          ...{ contentType: 'image/webp', filename: 'renamed.webp' },
        });
        await checkedFirst(who, 'own-one', bytes);
      });

      it(`${kind}: a small copy with new content is checked beside its original`, async () => {
        const who = userOf(mode);
        await own(who, kind, 'own-one');
        assert.deepEqual(await leaves(who, 'own-one'), WAYS);
        const small = picture('another small one');
        m.register.markKeptFileContent(
          who.userId,
          m.marks.keptFileMarkKey(who.userId, 'own-one', 0, 'small'),
          false
        );
        m.media.persistGalleryThumbFile({ userId: who.userId, entryId: 'own-one', buffer: small });
        await checkedFirst(who, 'own-one', small);
      });

      it(`${kind}: copied for a restored entry, the copy is checked too`, async () => {
        const who = userOf(mode);
        await own(who, kind, 'own-one');
        const [from, to] = [
          '0f8fad5b-d9cb-469f-a165-70867728950e',
          '1f8fad5b-d9cb-469f-a165-70867728950e',
        ];
        const row = m.gallery.readGalleryEntryById(who.userId ?? '', 'own-one')!;
        save(who, { ...row, id: from, promptId: `${kind}-${from}` });
        keep(who, from, picture('the first'));
        if (kind === 'relight')
          for (const id of [from, to])
            m.register.recordAdultMadeCopy(who.userId ?? '', id, { url: view('a-take.png') });
        const bytes = picture('something else');
        assert.equal(await upload(who, from, bytes), 200);
        const answer = await m.copy.POST(
          new Request('http://castcut.test/api/gallery/media/restore', {
            method: 'POST',
            headers: { 'content-type': 'application/json', ...headersOf(who) },
            body: JSON.stringify({ from, to }),
          })
        );
        assert.deepEqual(await answer.json(), { copied: true });
        save(who, { ...row, id: to, promptId: `${kind}-${to}` });
        await checkedFirst(who, to, bytes);
      });

      it(`${kind}: the mark can’t be written: the file stays as it was`, async () => {
        const who = userOf(mode);
        const bytes = await own(who, kind, 'own-one');
        m.db
          .getStudioDb()
          .exec(
            "CREATE TRIGGER no_marks BEFORE INSERT ON kv WHEN NEW.key LIKE 'adult-own-check:%' BEGIN SELECT RAISE(ABORT, 'no'); END"
          );
        assert.equal(await upload(who, 'own-one', picture('something else')), 503);
        const kept = m.media.readGalleryOriginalFile({ userId: who.userId, entryId: 'own-one' });
        assert.equal(kept?.buffer.equals(bytes), true);
      });
    }

    for (const bundle of [false, true])
      describe(`restored from a ${bundle ? 'Cast bundle' : 'Pictures backup'}`, () => {
        for (const kind of ['relight', 'film'] as const) {
          for (const label of ['image/png', 'audio/wav'] as const)
            it(`${kind}: one that was lost comes back checked, saved as ${label}`, async () => {
              const who = userOf(mode);
              await own(who, kind, 'own-one');
              assert.deepEqual(await leaves(who, 'own-one'), WAYS);
              lose(who, 'own-one');
              // (No kind of file the app knows by its bytes.)
              const bytes =
                label === 'image/png' ? picture('another') : Buffer.from([0, 1, 2, 3, 250, 251]);
              const details = Buffer.from(JSON.stringify({ contentType: label, filename: 'o.png' }));
              const job = await restored(who, bundle, [
                ['gallery-media/own-one/original', bytes],
                ['gallery-media/own-one/original.meta.json', details],
              ]);
              assert.equal(job.galleryFiles, 2);
              await checkedFirst(who, 'own-one', bytes);
            });

          it(`${kind}: one that is here stays, and leaves as before`, async () => {
            const who = userOf(mode);
            const mine = await own(who, kind, 'own-one');
            assert.deepEqual(await leaves(who, 'own-one'), WAYS);
            const before = [read.length, fully];
            const job = await restored(who, bundle, [
              ['gallery-media/own-one/original', picture('another')],
            ]);
            assert.match(job.leftNote ?? '', /^1 picture here differs from the /);
            const kept = m.media.readGalleryOriginalFile({ userId: who.userId, entryId: 'own-one' });
            assert.equal(kept?.buffer.equals(mine), true);
            assert.deepEqual(await leaves(who, 'own-one'), WAYS);
            assert.deepEqual([read.length, fully], before);
          });
        }
      });

    for (const [name, id] of Object.entries(NO_ROW)) {
      const again: Array<[string, (who: Who, bytes: Buffer) => Promise<unknown>]> = [
        ...(id === NO_ROW['a session plate']
          ? []
          : [
              ['saved a second time', (who: Who, bytes: Buffer) => upload(who, id, bytes)] as [
                string,
                (who: Who, bytes: Buffer) => Promise<unknown>,
              ],
            ]),
        ...[false, true].map((bundle): [string, (who: Who, bytes: Buffer) => Promise<unknown>] => [
          `restored from a ${bundle ? 'bundle' : 'backup'} with its small copy`,
          async (who, bytes) => {
            fs.rmSync(m.files.keptGalleryFolder({ userId: who.userId, entryId: id })!, {
              recursive: true,
            });
            // (Its small copy comes from the archive only where none can be made here.)
            const small = await smallOf(picture('small'));
            return restored(who, bundle, [
              [`gallery-media/${id}/original`, bytes],
              [`gallery-media/${id}/thumb.webp`, small],
            ]);
          },
        ]),
      ];
      for (const [how, act] of again) {
        it(`${name}, ${how}: it goes without a vision model`, async () => {
          const who = userOf(mode);
          await first(who, id);
          assert.deepEqual(await leaves(who, id), WAYS);
          says = null;
          const bytes = picture('the second');
          await act(who, bytes);
          await checkedFirst(who, id, bytes);
          assert.equal(fully, 0);
        });
        it(`${name}, ${how}: it goes with bare skin`, async () => {
          const who = userOf(mode);
          await first(who, id);
          bare = 'yes';
          await act(who, picture('the second'));
          assert.deepEqual(await leaves(who, id), WAYS);
        });
        it(`${name}, ${how}: refused by the picture check, it stays`, async () => {
          const who = userOf(mode);
          await first(who, id);
          assert.deepEqual(await leaves(who, id), WAYS);
          [clean, says] = [false, 'no'];
          await act(who, picture('the second'));
          assert.deepEqual(await leaves(who, id), []);
          assert.deepEqual(await leaves(who, id), []);
        });
      }
      it(`${name}: a small copy of its own beside it goes by the picture check`, async () => {
        const who = userOf(mode);
        await first(who, id);
        const small = picture('another small one');
        m.register.markKeptFileContent(
          who.userId,
          m.marks.keptFileMarkKey(who.userId, id, 0, 'small'),
          false
        );
        m.media.persistGalleryThumbFile({ userId: who.userId, entryId: id, buffer: small });
        [says, bare] = [null, 'yes'];
        await checkedFirst(who, id, small);
        [clean, says] = [false, 'no'];
        const refused = picture('a third small one');
        m.media.persistGalleryThumbFile({ userId: who.userId, entryId: id, buffer: refused });
        assert.deepEqual(await leaves(who, id), []);
      });
    }

    it('a plate made from a take whose job may show nudity, saved a second time: as before', async () => {
      const who = userOf(mode);
      await take(who, 'own-take', true);
      jobSays('job-own-take', 'explicit');
      bare = 'yes';
      const id = NO_ROW['a Cast plate'];
      m.register.recordAdultMadeCopy(who.userId ?? '', id, { url: view('own-take.png') });
      assert.equal(await upload(who, id, picture('the first')), 200);
      assert.deepEqual(await leaves(who, id), WAYS);
      assert.equal(await upload(who, id, picture('the second')), 200);
      assert.deepEqual(await leaves(who, id), WAYS);
    });

    it('a session plate made from such a take, under the name the server gives it: as before', async () => {
      const who = userOf(mode);
      await take(who, 'own-take', true);
      jobSays('job-own-take', 'explicit');
      bare = 'yes';
      const ids: string[] = [];
      for (const each of ['the first', 'the second']) {
        const id = await savedPlate(who, picture(each), view('own-take.png'));
        assert.deepEqual(await leaves(who, id), WAYS);
        ids.push(id);
      }
      assert.notEqual(ids[0], ids[1]);
    });

    it('a session plate made from a take: not before its own check, and refused, it stays', async () => {
      const who = userOf(mode);
      await take(who, 'own-take');
      await checkedFirst(who, 'own-take', comfyFiles.get('own-take.png')!);
      const bytes = picture('the plate');
      await checkedFirst(who, await savedPlate(who, bytes, view('own-take.png')), bytes);
      [clean, says] = [false, 'no'];
      const id = await savedPlate(who, picture('a refused plate'), view('own-take.png'));
      assert.deepEqual(await leaves(who, id), []);
      assert.deepEqual(await leaves(who, id), []);
    });

    it('a session plate made from a take whose scene must stay clothed: asked about bare skin, each by itself', async () => {
      const who = userOf(mode);
      await take(who, 'own-take');
      jobSays('job-own-take', 'suggestive');
      assert.deepEqual(await leaves(who, 'own-take'), WAYS);
      skinAsked = [];
      const dressed = await savedPlate(who, picture('a dressed plate'), view('own-take.png'));
      assert.deepEqual(await leaves(who, dressed), WAYS);
      bare = 'yes';
      const undressed = await savedPlate(who, picture('a bare plate'), view('own-take.png'));
      assert.deepEqual(await leaves(who, undressed), []);
      assert.deepEqual(skinAsked, [true, true]);
      assert.deepEqual(await leaves(who, dressed), WAYS);
    });

    for (const bundle of [false, true]) {
      const from = bundle ? 'a bundle' : 'a backup';
      const move = async (who: Who, id: string) => {
        const bytes = picture(`moved ${id}`);
        await restored(who, bundle, [[`gallery-media/${id}/original`, bytes]]);
        movedRow(who, id);
        return bytes;
      };
      it(`a take moved here with ${from}: checked by itself, and asked about bare skin too`, async () => {
        const who = userOf(mode);
        await checkedFirst(who, 'moved', await move(who, 'moved'));
        assert.equal(skinAsked.includes(true), true);
      });
      it(`a take moved here with ${from}, bare skin on it: it stays`, async () => {
        const who = userOf(mode);
        bare = 'yes';
        await move(who, 'moved');
        assert.deepEqual(await leaves(who, 'moved'), []);
      });
      it(`a take moved here with ${from}, whose job here must stay clothed: it stays`, async () => {
        const who = userOf(mode);
        bare = 'yes';
        jobSays('job-moved', 'suggestive');
        await move(who, 'moved');
        assert.deepEqual(await leaves(who, 'moved'), []);
        assert.equal(skinAsked.includes(true), true);
      });
      it(`a take moved here with ${from}, then another content saved: asked about bare skin too`, async () => {
        const who = userOf(mode);
        await move(who, 'moved');
        assert.deepEqual(await leaves(who, 'moved'), WAYS);
        bare = 'yes';
        assert.equal(await upload(who, 'moved', picture('something else')), 200);
        assert.deepEqual(await leaves(who, 'moved'), []);
        assert.equal(skinAsked.at(-1), true);
      });
      it(`a take that got another content, lost, then restored from ${from}: still that`, async () => {
        const who = userOf(mode);
        await move(who, 'moved');
        assert.equal(await upload(who, 'moved', picture('something else')), 200);
        fs.rmSync(m.files.keptGalleryFolder({ userId: who.userId, entryId: 'moved' })!, {
          recursive: true,
        });
        bare = 'yes';
        await move(who, 'moved');
        assert.deepEqual(await leaves(who, 'moved'), []);
      });
      it(`a lost film with bare skin whose small copy is here comes back from ${from}, and goes`, async () => {
        const who = userOf(mode);
        bare = 'yes';
        const film = Buffer.from(FILM);
        const small = await smallOf(picture('a frame'));
        m.media.persistGalleryThumbFile({ userId: who.userId, entryId: 'moved', buffer: small });
        movedRow(who, 'moved');
        await restored(who, bundle, [
          ['gallery-media/moved/original', film],
          ['gallery-media/moved/thumb.webp', small],
        ]);
        await checkedFirst(who, 'moved', film);
      });
    }

    it('a take moved here, copied for a restored entry: the copy is asked the same', async () => {
      const who = userOf(mode);
      const [from, to] = [
        '0f8fad5b-d9cb-469f-a165-70867728950e',
        '1f8fad5b-d9cb-469f-a165-70867728950e',
      ];
      const bytes = picture('moved');
      await restored(who, false, [[`gallery-media/${from}/original`, bytes]]);
      movedRow(who, from);
      const answer = await m.copy.POST(
        new Request('http://castcut.test/api/gallery/media/restore', {
          method: 'POST',
          headers: { 'content-type': 'application/json', ...headersOf(who) },
          body: JSON.stringify({ from, to }),
        })
      );
      assert.deepEqual(await answer.json(), { copied: true });
      movedRow(who, to);
      const names = m.marks.keptFileMarkKeys(who.userId, to, 0, 'original');
      assert.deepEqual(names.map(m.register.adultFileKeyNeedsOwnCheck), [false, true]);
      await checkedFirst(who, to, bytes);
    });

    it('only a small copy here, then an original its check refuses: it stays', async () => {
      const who = userOf(mode);
      await own(who, 'film', 'own-one');
      assert.deepEqual(await leaves(who, 'own-one'), WAYS);
      lose(who, 'own-one');
      const small = await smallOf(picture('a frame'));
      m.media.persistGalleryThumbFile({ userId: who.userId, entryId: 'own-one', buffer: small });
      [clean, says] = [false, 'no'];
      assert.equal(await upload(who, 'own-one', picture('something else')), 200);
      assert.deepEqual(await leavesBy(who, media('own-one'), 'own-one'), []);
      assert.deepEqual(await leaves(who, 'own-one'), []);
    });

    it('only a small copy here, then an original its check passes: it goes', async () => {
      const who = userOf(mode);
      await own(who, 'film', 'own-one');
      lose(who, 'own-one');
      const small = await smallOf(picture('a frame'));
      m.media.persistGalleryThumbFile({ userId: who.userId, entryId: 'own-one', buffer: small });
      const bytes = picture('something else');
      assert.equal(await upload(who, 'own-one', bytes), 200);
      await checkedFirst(who, 'own-one', bytes);
    });

    for (const passes of [true, false])
      it(`only its small copy here, then a take’s own file saved again: it ${passes ? 'goes' : 'stays when refused'}`, async () => {
        const who = userOf(mode);
        [clean, says] = [passes, passes ? 'yes' : 'no'];
        const bytes = picture('the take moved');
        const small = await smallOf(bytes);
        m.media.persistGalleryThumbFile({ userId: who.userId, entryId: 'moved', buffer: small });
        movedRow(who, 'moved');
        assert.equal(await upload(who, 'moved', bytes), 200);
        assert.deepEqual(await leaves(who, 'moved'), passes ? WAYS : []);
      });

    it('a restored file too large for a check is said as that', () => {
      const none = { differ: 0, onlySmall: 0, unknownNames: 0, details: 0, faceLock: false };
      assert.equal(
        m.notes.restoreLeftNote({ ...none, notWritten: 0, tooLarge: 1 }, false),
        '1 file is too large to be checked (over 2 GB). It stays in the app.'
      );
    });

    it('a file over 2 GB that needs a check stays, and the backup and the ZIP say why', async () => {
      const who = userOf(mode);
      await own(who, 'film', 'own-one');
      m.register.markKeptFileContent(
        who.userId,
        m.marks.keptFileMarkKey(who.userId, 'own-one', 0, 'original'),
        false
      );
      const kept = m.files.keptGalleryFile({ userId: who.userId, entryId: 'own-one' })!;
      // (Sparse: it takes no room.)
      fs.truncateSync(kept.path, 2 ** 31 + 1);
      const LARGE = '1 file is too large to be checked (over 2 GB). It stays in the app.';
      const post = (url: string, body: object) =>
        new Request(`http://castcut.test${url}`, {
          method: 'POST',
          headers: { 'content-type': 'application/json', ...headersOf(who) },
          body: JSON.stringify(body),
        });
      const said = (await (
        await m.backup.POST(post('/api/storage/media-backup', { comfyFiles: [] }))
      ).json()) as { message?: string; url: string };
      assert.equal(said.message?.includes(LARGE), true, said.message);
      assert.equal(/withheld/i.test(said.message ?? ''), false);
      const got = await m.backup.GET(
        new Request(`http://castcut.test${said.url}`, { headers: headersOf(who) })
      );
      const tar = Buffer.from(await got.arrayBuffer()).toString('latin1');
      assert.equal(tar.includes('gallery-media/own-one/'), false);
      assert.equal(tar.includes('"tooLargeLeftOut": 1') || tar.includes('"tooLargeLeftOut":1'), true);
      const row = m.gallery.readGalleryEntryById(who.userId ?? '', 'own-one')!;
      const started = (await (
        await m.zip.POST(post('/api/gallery/archive', { entries: [row] }))
      ).json()) as { jobId: string };
      let job = m.zipJobs.readGalleryArchiveJob(started.jobId);
      for (let i = 0; i < 300 && job?.status !== 'ready' && job?.status !== 'error'; i += 1) {
        await new Promise(resolve => setTimeout(resolve, 10));
        job = m.zipJobs.readGalleryArchiveJob(started.jobId);
      }
      assert.equal(job?.status, 'error');
      assert.equal(job?.message?.includes(LARGE), true, job?.message);
    });

    it('the webhook and the finished e-mail carry words, no file of it', async t => {
      const who = userOf(mode);
      await own(who, 'film', 'own-one');
      const bytes = picture('something else');
      assert.equal(await upload(who, 'own-one', bytes), 200);
      const env = {
        WEBHOOK_ALLOW_PRIVATE: 'true',
        PROMPT_EMAIL_ENABLED: 'true',
        PROMPT_SMTP_HOST: 'mail.test',
        PROMPT_EMAIL_FROM: 'app@castcut.test',
        PROMPT_ADMIN_EMAIL: 'someone@castcut.test',
      };
      const saved = Object.keys(env).map(key => [key, process.env[key]] as const);
      Object.assign(process.env, env);
      const got: string[] = [];
      const server = http.createServer((request, response) => {
        const parts: Buffer[] = [];
        request.on('data', part => parts.push(part));
        request.on('end', () => {
          got.push(Buffer.concat(parts).toString('latin1'));
          response.end('ok');
        });
      });
      await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
      t.after(() => {
        server.closeAllConnections();
        server.close();
        for (const [key, value] of saved)
          if (value === undefined) delete process.env[key];
          else process.env[key] = value;
      });
      t.mock.method(nodemailer, 'createTransport', () => ({
        sendMail: async (mail: object) => got.push(JSON.stringify(mail)),
      }));
      const post = (body: object) =>
        new Request('http://castcut.test/x', {
          method: 'POST',
          headers: { 'content-type': 'application/json', ...headersOf(who) },
          body: JSON.stringify(body),
        });
      const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/`;
      for (const template of ['generic', 'discord', 'slack']) {
        const payload = {
          ...{ event: 'comfyui.job.completed', promptId: 'film-own-one', prompt: 'a garden' },
          ...{ completedAt: 2, imageCount: 1 },
        };
        const answer = await m.hook.POST(post({ url, template, payload }));
        assert.equal(answer.status, 200, await answer.clone().text());
      }
      const mailed = await m.mail.POST(post({ completed: 1, title: 'own-one' }));
      // (No accounts, no e-mail.)
      assert.equal(mailed.status, mode === 'sign-in off' ? 400 : 200);
      assert.equal(got.length, mode === 'sign-in off' ? 3 : 4);
      for (const sent of got) {
        assert.equal(sent.includes(bytes.toString('latin1')), false);
        assert.equal(sent.includes(bytes.toString('base64').slice(0, 40)), false);
        assert.doesNotMatch(sent, /attachments|gallery\/media/);
      }
      assert.deepEqual([read.length, fully], [0, 0]);
    });

    it('as a shot of an editor package or a Cut package: only once it was checked', async t => {
      // Its own place for what is packed: other tests count what is left in the shared one.
      const shared = process.env.TMPDIR;
      process.env.TMPDIR = process.env.PROMPT_DATA_DIR;
      t.after(() => {
        if (shared === undefined) delete process.env.TMPDIR;
        else process.env.TMPDIR = shared;
      });
      const who = userOf(mode);
      await own(who, 'film', 'own-one');
      assert.deepEqual(await leaves(who, 'own-one'), WAYS);
      const packs = async () => {
        const shots = [{ url: media('own-one'), entryId: 'own-one', title: 'F', kind: 'clip' }];
        const post = (body: object) =>
          new Request('http://castcut.test/x', {
            method: 'POST',
            headers: { 'content-type': 'application/json', ...headersOf(who) },
            body: JSON.stringify(body),
          });
        const answers = [
          await m.pack.POST(post({ recipe: { version: 1, shots }, name: 'F' })),
          await m.cutPack.POST(post({ recipe: { version: 1, shots }, shots, name: 'F' })),
        ];
        // (Read to the end, so that what was packed for it is removed.)
        await Promise.all(answers.map(answer => answer.arrayBuffer()));
        return answers.map(answer => answer.status === 409);
      };
      assert.deepEqual(await packs(), [false, false]);
      assert.equal(await upload(who, 'own-one', picture('something else')), 200);
      let end = () => {};
      over = new Promise(resolve => (end = resolve));
      const refused = await packs();
      end();
      assert.deepEqual(refused, [true, true]);
      await m.untraced.untracedChecksIdle();
      assert.deepEqual(await packs(), [false, false]);
    });

    it('a take of several pictures, the second with new content: that one is checked', async () => {
      const who = userOf(mode);
      const files = ['one.png', 'two.png'].map(filename => ({ filename, subfolder: '', type: 'output' }));
      for (const [index, file] of files.entries()) {
        comfyFiles.set(file.filename, picture(`of ${file.filename}`));
        m.owners.recordComfyFileOwner(file, who.userId ?? '', 'output', { promptId: 'job-two' });
        keep(who, 'two', comfyFiles.get(file.filename)!, index);
      }
      save(who, { id: 'two', images: files });
      assert.deepEqual(await leaves(who, 'two', 1), WAYS);
      const bytes = picture('something else');
      comfyFiles.set('two.png', bytes);
      const answer = await m.persist.POST(
        new Request('http://castcut.test/api/gallery/media/persist', {
          method: 'POST',
          headers: { 'content-type': 'application/json', ...headersOf(who) },
          body: JSON.stringify({ galleryEntryId: 'two', index: 1, ...files[1] }),
        })
      );
      assert.equal(answer.status, 200);
      await checkedFirst(who, 'two', bytes, 1);
    });

    it('an open review link plays the new film only once it was checked', async () => {
      const who = userOf(mode);
      await own(who, 'film', 'own-one');
      assert.deepEqual(await leaves(who, 'own-one'), WAYS);
      const { token } = m.reviews.createFilmReview({ entryId: 'own-one', ownerId: who.userId, title: 'F' });
      const context = { params: Promise.resolve({ token }) };
      const open = async () => {
        const ask = () => new Request('http://castcut.test/x');
        const [page, video] = [await m.link.GET(ask(), context), await m.video.GET(ask(), context)];
        const share = await m.share.POST(
          new Request('http://castcut.test/api/film/review', {
            method: 'POST',
            headers: { 'content-type': 'application/json', ...headersOf(who) },
            body: JSON.stringify({ entryId: 'own-one' }),
          })
        );
        return [page.status, video.status, share.status];
      };
      assert.deepEqual(await open(), [200, 200, 200]);
      assert.equal(await upload(who, 'own-one', picture('something else')), 200);
      let end = () => {};
      over = new Promise(resolve => (end = resolve));
      const waits = await open();
      end();
      assert.deepEqual(waits, [409, 409, 409]);
      await m.untraced.untracedChecksIdle();
      m.egress.resetUntracedReviewAnswersForTests();
      assert.deepEqual(await open(), [200, 200, 200]);
      // And withheld once its check says no.
      [clean, says] = [false, 'no'];
      assert.equal(await upload(who, 'own-one', picture('a third one')), 200);
      await open();
      await m.untraced.untracedChecksIdle();
      m.egress.resetUntracedReviewAnswersForTests();
      const refused = await open();
      assert.equal(refused.includes(200), false);
      assert.equal(refused[0], 410);
      assert.notEqual(heldAs(who, 'own-one'), 'passed');
    });
  });

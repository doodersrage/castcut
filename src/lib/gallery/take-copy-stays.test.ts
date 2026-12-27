/**
 * A take's kept copy is not written over when ComfyUI has used its file's name again (its output
 * folder was emptied, say): by the page's own save, on the real route. ComfyUI is a stand-in, the
 * takes are made up.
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
  persist: await import('../../app/api/gallery/media/persist/route'),
});
let m: Awaited<ReturnType<typeof load>>;

setUpExits();
beforeEach(async () => {
  m = await load();
  await pictureCheckAnswers(() => false);
});

const ID = '0f8fad5b-d9cb-469f-a165-70867728950e';
/** What is saved: a still, a clip, or the second picture of a take. */
const KINDS = {
  'a still': { names: ['take_00001_.png'], index: 0, type: 'image/png' },
  'a clip': { names: ['take_00001_.mp4'], index: 0, type: 'video/mp4' },
  'the second picture of a take': {
    ...{ names: ['take_00001_.png', 'take_00002_.png'], index: 1, type: 'image/png' },
  },
};
type Kind = (typeof KINDS)[keyof typeof KINDS];

/** ComfyUI has this under the name now. */
function comfyHas(who: Who, bytes: Buffer, filename: string) {
  comfyFiles.set(filename, bytes);
  const file = { filename, subfolder: '', type: 'output' };
  m.owners.recordComfyFileOwner(file, who.userId ?? '', 'output', { promptId: 'job-take' });
}
const row = (who: Who, names: string[]) =>
  m.gallery.upsertGalleryEntries(who.userId ?? '', [
    {
      ...{ id: ID, promptId: 'job-take', prompt: 'a garden', status: 'completed', queuedAt: 1 },
      ...{ completedAt: 2, comfyUrl: COMFY },
      images: names.map(filename => ({ filename, subfolder: '', type: 'output' })),
    } as never,
  ]);
const keep = (who: Who, kind: Kind, buffer: Buffer, filename = kind.names[kind.index]!) =>
  m.media.persistGalleryOriginalFile({
    ...{ userId: who.userId, entryId: ID, index: kind.index, buffer },
    ...{ contentType: kind.type, filename },
  });
const kept = (who: Who, index: number): Buffer | null =>
  m.media.readGalleryOriginalFile({ userId: who.userId, entryId: ID, index })?.buffer ?? null;
const same = (one: Buffer | null, other: Buffer) => Boolean(one?.equals(other));
const headersOf = (who: Who): Record<string, string> => (who.cookie ? { cookie: who.cookie } : {});
/** The file its copy is in, and the name written beside it. */
const at = (who: Who, index: number) =>
  m.files.keptGalleryFile({ userId: who.userId, entryId: ID, index })!.path;
const noteAt = (who: Who, index: number) => at(who, index) + '.meta.json';

/** The page's save of a finished take (postGalleryMediaCopy). */
async function save(who: Who, kind: Kind, filename = kind.names[kind.index]!) {
  const answer = await m.persist.POST(
    new Request('http://castcut.test/api/gallery/media/persist', {
      method: 'POST',
      headers: { 'content-type': 'application/json', ...headersOf(who) },
      body: JSON.stringify({
        ...{ kind: 'auto', galleryEntryId: ID, index: kind.index, filename, type: 'output' },
      }),
    })
  );
  const body = (await answer.json()) as Record<string, unknown>;
  return { status: answer.status, why: body.copyRefused, body };
}

for (const mode of MODES)
  describe(`a take's kept copy stays (${mode})`, () => {
    for (const [what, kind] of Object.entries(KINDS)) {
      const { index, names } = kind;
      it(`${what}: a file under the same name now: refused, the copy is the same byte for byte`, async () => {
        const who = userOf(mode);
        const mine = picture('take one');
        row(who, names);
        keep(who, kind, mine);
        comfyHas(who, picture('take two'), names[index]!);
        const answer = await save(who, kind);
        assert.equal(same(kept(who, index), mine), true, 'the copy that was there');
        assert.deepEqual([answer.status, answer.why], [409, 'take']);
        const file = index ? `original-${index}` : 'original';
        assert.equal(String(answer.body.originalPath).endsWith(`/${ID}/${file}`), true);
      });

      it(`${what}: the same content again is fine, and so is a first save`, async () => {
        const who = userOf(mode);
        const mine = picture('take one');
        row(who, names);
        comfyHas(who, mine, names[index]!);
        assert.equal((await save(who, kind)).status, 200);
        assert.equal((await save(who, kind)).status, 200);
        assert.equal(same(kept(who, index), mine), true);
      });

      it(`${what}: its row names a new file: that one is saved`, async () => {
        const who = userOf(mode);
        const next = picture('take two');
        keep(who, kind, picture('take one'));
        const name = names[index]!.replace('take_', 'again_');
        row(who, names.with(index, name));
        comfyHas(who, next, name);
        assert.equal((await save(who, kind, name)).status, 200);
        assert.equal(same(kept(who, index), next), true);
        // And from then on it is the new one's name that counts.
        comfyHas(who, picture('take three'), name);
        assert.equal((await save(who, kind, name)).status, 409);
        assert.equal(same(kept(who, index), next), true);
      });

      it(`${what}: an empty or a removed copy is made again`, async () => {
        const who = userOf(mode);
        const next = picture('take two');
        row(who, names);
        comfyHas(who, next, names[index]!);
        keep(who, kind, Buffer.alloc(0));
        assert.equal((await save(who, kind)).status, 200);
        assert.equal(same(kept(who, index), next), true);
        fs.rmSync(at(who, index));
        assert.equal((await save(who, kind)).status, 200);
        assert.equal(same(kept(who, index), next), true);
      });

      it(`${what}: no name beside its copy: the copy stays`, async () => {
        const who = userOf(mode);
        const mine = picture('take one');
        for (const note of [null, '{}', '{"filename":"upload.png"}']) {
          keep(who, kind, mine);
          if (note) fs.writeFileSync(noteAt(who, index), note);
          else fs.rmSync(noteAt(who, index));
          row(who, names);
          comfyHas(who, picture('take two'), names[index]!);
          assert.equal((await save(who, kind)).status, 409);
          assert.equal(same(kept(who, index), mine), true);
        }
      });
    }

    const still = KINDS['a still'];
    it('the page asks for a new file the server’s row doesn’t name yet: not over the copy, ask again', async () => {
      const who = userOf(mode);
      const mine = picture('take one');
      row(who, still.names);
      keep(who, still, mine);
      comfyHas(who, picture('take two'), 'again.png');
      const early = await save(who, still, 'again.png');
      assert.deepEqual([early.status, early.why], [503, undefined]);
      assert.equal(same(kept(who, 0), mine), true);
      row(who, ['again.png']);
      assert.equal((await save(who, still, 'again.png')).status, 200);
    });

    it('an imported picture whose row spells its file’s name in other characters keeps its copy', async () => {
      const who = userOf(mode);
      const mine = picture('take one');
      row(who, ['weird_name.png']);
      keep(who, still, mine, 'weird<>name.png');
      comfyHas(who, picture('take two'), 'weird_name.png');
      assert.equal((await save(who, still, 'weird_name.png')).status, 409);
      assert.equal(same(kept(who, 0), mine), true);
    });

    it('a copy that can’t be read from disk: nothing is written, and that is the reason given', async t => {
      if (process.getuid?.() === 0) return t.skip('root reads every file');
      const who = userOf(mode);
      const mine = picture('take one');
      row(who, still.names);
      keep(who, still, mine);
      // Of the same size, so they are compared.
      comfyHas(who, picture('take two'), still.names[0]!);
      const log = t.mock.method(console, 'error', () => {});
      fs.chmodSync(at(who, 0), 0);
      const answer = await save(who, still);
      const file = at(who, 0);
      fs.chmodSync(file, 0o600);
      assert.equal(answer.status, 503);
      assert.match(String(answer.body.error), /kept couldn’t be read, so nothing was saved over it/);
      assert.equal(answer.body.adultRegisterUnreadable, undefined);
      assert.equal(log.mock.callCount() > 0, true);
      assert.equal(same(kept(who, 0), mine), true);
    });
  });

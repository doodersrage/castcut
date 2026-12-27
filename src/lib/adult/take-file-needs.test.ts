/**
 * A take leaves the Gallery: its files, and what was made from it, get the check its row asked
 * for before. ComfyUI, the picture check and the vision model are stand-ins; made-up pictures only.
 */
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { afterEach, describe, it } from 'node:test';
import {
  COMFY,
  EVERYWHERE,
  MODES,
  comfyFiles,
  leavesBy,
  picture,
  setUpExits,
  tenMinutesLater,
  userOf,
  view,
  type Mode,
  type Who,
} from './copies-of-held-harness';

setUpExits();

const load = async () => ({
  release: await import('./adult-release-server'),
  verdicts: await import('./server-verdict-server'),
  untraced: await import('./untraced-file-check-server'),
  marks: await import('./kept-file-marks-server'),
  held: await import('../sqlite/adult-held'),
  db: await import('../sqlite/studio-db'),
  gallery: await import('../sqlite/gallery'),
  storage: await import('../sqlite/namespace-storage'),
  media: await import('../gallery/media-store'),
  check: await import('../gallery/adult-check'),
  owners: await import('../sqlite/comfy-file-owners'),
  submitted: await import('../sqlite/submitted-graphs'),
  route: await import('../../app/api/storage/route'),
});
type Loaded = Awaited<ReturnType<typeof load>>;

const PLAIN = 'a portrait in a garden';
const NUDE = 'A nude woman, explicit.';
const COVERED = `${NUDE} Her clothes stay on, covering her chest and hips.`;
const COPY = EVERYWHERE.filter(way => way.startsWith('copy: ')).map(way => way.slice(6));
const FILE = EVERYWHERE.filter(way => way.startsWith('file: ')).map(way => way.slice(6));
const file = (filename: string) => ({ filename, subfolder: '', type: 'output' });
const sha = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex');
const copyUrl = (id: string) => `/api/gallery/media/${id}?variant=original`;

/** What the vision model was asked, and whether about skin too; and whether it answers. */
let asked: { sha256: string; skin: boolean }[] = [];
let answers = false;
const askedAbout = (bytes: Uint8Array) => asked.filter(each => each.sha256 === sha(bytes));

afterEach(async () => {
  const m = await load();
  m.verdicts.setServerGateAskForTests(null);
  m.release.resetAdultReleasesForTests();
});

/** The user; every picture reads as clean, and the vision model gives no answer until told to. */
async function begin(mode: Mode) {
  const m = await load();
  const who = userOf(mode);
  asked = [];
  answers = false;
  const see = (image: string, skin: boolean) => {
    asked.push({ sha256: sha(Buffer.from(image.split(',')[1]!, 'base64')), skin });
    const reply = { answer: 'yes', confidence: 95, people: 1, youngestAge: 30, bare: 'no' };
    return (answers ? { available: true, reply } : { available: false }) as never;
  };
  m.untraced.setUntracedCheckDepsForTests({
    classify: async () => ({ flag: 'clean', score: 0.01 }) as never,
    ask: async (image, skin) => see(image, skin === true),
    askClip: async () => null,
    log: () => undefined,
  });
  m.verdicts.setServerGateAskForTests(async input => see(input.imageDataUrl, input.clothed));
  return { m, who };
}

function sent(m: Loaded, promptId: string, text: string) {
  m.submitted.recordSubmittedGraph({
    promptId,
    graph: {
      '6': { class_type: 'CLIPTextEncode', inputs: { text } },
      '3': { class_type: 'KSampler', inputs: { positive: ['6', 0], latent_image: ['5', 0] } },
    },
  });
}

/** A take with its row and its kept original. */
function take(m: Loaded, who: Who, id: string, row: Record<string, unknown> = {}): Buffer {
  const buffer = picture(`kept of ${id}`);
  const where = { userId: who.userId, entryId: id };
  m.gallery.upsertGalleryEntries(who.userId ?? '', [
    {
      id,
      promptId: `job-of-${id}`,
      prompt: PLAIN,
      status: 'completed',
      queuedAt: 1,
      comfyUrl: COMFY,
      images: [],
      ...row,
    } as never,
  ]);
  m.media.persistGalleryOriginalFile({
    ...where,
    buffer,
    contentType: 'image/png',
    filename: `${id}.png`,
  });
  return buffer;
}

/**
 * A ComfyUI file from saved data, that no job on record made. After its row, as the app's own pass
 * over saved data does: one a row lists later gets a mark of its own then.
 */
function olderFile(m: Loaded, who: Who, name: string): Buffer {
  const bytes = picture(`of ${name}`);
  comfyFiles.set(name, bytes);
  m.owners.recordComfyFileOwner(file(name), who.userId ?? '', 'before', {});
  return bytes;
}

/** Deleted as the page does it, or as the server's own batch does. */
const DELETIONS = {
  'by its id': (m: Loaded, who: Who, id: string) =>
    m.gallery.writeGalleryDeletedIds(who.userId ?? '', { ids: [id] }),
  'by its job': (m: Loaded, who: Who, id: string) =>
    void m.gallery.removeGalleryEntriesByPromptIds(who.userId ?? '', [`job-of-${id}`]),
};
const rowThere = (m: Loaded, who: Who, id: string) =>
  m.gallery.readGalleryEntryById(who.userId ?? '', id) !== null;

async function leaves(m: Loaded, who: Who, url: string, kept?: string): Promise<string[]> {
  await leavesBy(who, url, kept);
  await m.untraced.untracedChecksIdle();
  return leavesBy(who, url, kept);
}
/** It waits, the vision model is asked about it, and goes once that said yes. */
async function goesOnFullCheckOnly(
  m: Loaded,
  who: Who,
  { url, id, bytes, ways }: { url: string; id?: string; bytes: Buffer; ways: string[] }
) {
  assert.deepEqual(await leaves(m, who, url, id), []);
  assert.ok(askedAbout(bytes).length > 0, 'asked');
  answers = true;
  await tenMinutesLater();
  assert.deepEqual(await leaves(m, who, url, id), ways);
}

for (const mode of MODES) {
  for (const [how, remove] of Object.entries(DELETIONS)) {
    describe(`a take leaves the Gallery: its files keep their check (${mode}, ${how})`, () => {
      it('its kept copy, when only the words of its row asked', async () => {
        const { m, who } = await begin(mode);
        const bytes = take(m, who, 'one', { prompt: NUDE });
        remove(m, who, 'one');
        assert.equal(rowThere(m, who, 'one'), false);
        await goesOnFullCheckOnly(m, who, { url: copyUrl('one'), id: 'one', bytes, ways: COPY });
      });

      it('its kept copy, when only a mark on its row asked', async () => {
        const { m, who } = await begin(mode);
        const bytes = take(m, who, 'one', { adultCheck: { state: 'passed', at: 1 } });
        remove(m, who, 'one');
        await goesOnFullCheckOnly(m, who, { url: copyUrl('one'), id: 'one', bytes, ways: COPY });
      });

      it('an older ComfyUI file it listed', async () => {
        const { m, who } = await begin(mode);
        take(m, who, 'one', { prompt: NUDE, images: [file('older.png')] });
        const bytes = olderFile(m, who, 'older.png');
        remove(m, who, 'one');
        await goesOnFullCheckOnly(m, who, { url: view('older.png'), bytes, ways: FILE });
      });

      it('an older ComfyUI file, when only the job its row named asked', async () => {
        const { m, who } = await begin(mode);
        sent(m, 'job-of-one', NUDE);
        take(m, who, 'one', { images: [file('older.png')] });
        const bytes = olderFile(m, who, 'older.png');
        remove(m, who, 'one');
        await goesOnFullCheckOnly(m, who, { url: view('older.png'), bytes, ways: FILE });
      });

      it('an older ComfyUI file, when only the take it was made from asked', async () => {
        const { m, who } = await begin(mode);
        take(m, who, 'parent', { prompt: NUDE });
        take(m, who, 'one', { images: [file('older.png')], parentGalleryEntryId: 'parent' });
        const bytes = olderFile(m, who, 'older.png');
        remove(m, who, 'one');
        await goesOnFullCheckOnly(m, who, { url: view('older.png'), bytes, ways: FILE });
      });

      it('a result that names it as what it was made from', async () => {
        const { m, who } = await begin(mode);
        take(m, who, 'one', { prompt: NUDE });
        const bytes = take(m, who, 'result', { parentGalleryEntryId: 'one', tool: 'upscale' });
        assert.equal(m.untraced.keptCopyFullCheck('result').full, true, 'before');
        remove(m, who, 'one');
        assert.equal(m.untraced.keptCopyFullCheck('result').full, true, 'after');
        assert.deepEqual(await leaves(m, who, copyUrl('result'), 'result'), []);
        assert.ok(askedAbout(bytes).length > 0, 'asked');
      });

      it('a film, when only a shot of it asked', async () => {
        const { m, who } = await begin(mode);
        take(m, who, 'shot', { prompt: NUDE, images: [file('shot.png')] });
        olderFile(m, who, 'shot.png');
        const bytes = take(m, who, 'film', {
          tool: 'film-assemble',
          cutRecipe: { shots: [{ entryId: 'shot', url: view('shot.png') }] },
        });
        remove(m, who, 'film');
        await goesOnFullCheckOnly(m, who, { url: copyUrl('film'), id: 'film', bytes, ways: COPY });
      });

      it('about skin as its job says, once its row is gone', async () => {
        for (const [id, words, skin] of [
          ['free', NUDE, false],
          ['covered', COVERED, true],
        ] as const) {
          const { m, who } = await begin(mode);
          comfyFiles.set(`${id}.png`, picture(`of ${id}`));
          m.owners.recordComfyFileOwner(file(`${id}.png`), who.userId ?? '', 'output', {
            promptId: `job-of-${id}`,
          });
          sent(m, `job-of-${id}`, words);
          const bytes = take(m, who, id, { images: [file(`${id}.png`)] });
          remove(m, who, id);
          assert.deepEqual(await leaves(m, who, copyUrl(id), id), []);
          const questions = askedAbout(bytes);
          assert.ok(questions.length > 0, `${id}: asked`);
          assert.equal(questions.some(each => each.skin), skin, id);
        }
      });

      it('guard: an ordinary take leaves no mark', async () => {
        const { m, who } = await begin(mode);
        take(m, who, 'one', { images: [file('older.png')] });
        olderFile(m, who, 'older.png');
        remove(m, who, 'one');
        const key = m.check.adultFileKey(file('older.png'))!;
        assert.equal(m.held.adultFileKeyNeedsFullCheck(key), false);
        assert.equal(m.held.adultFileKeyNeedsFullCheck(m.marks.entryMarkKey('one')), false);
        assert.deepEqual(await leaves(m, who, view('older.png')), FILE);
      });

      it('what it needs can not be written: it is not deleted', async () => {
        const { m, who } = await begin(mode);
        take(m, who, 'one', { prompt: NUDE });
        m.db.getStudioDb().exec(
          `CREATE TRIGGER no_marks BEFORE INSERT ON kv WHEN NEW.key LIKE 'adult-full-check:%'
           BEGIN SELECT RAISE(ABORT, 'disk full'); END`
        );
        assert.throws(() => remove(m, who, 'one'), m.held.AdultRegisterUnreadable);
        assert.equal(rowThere(m, who, 'one'), true);
        assert.deepEqual(m.gallery.readGalleryDeletedIds(who.userId ?? ''), []);
      });
    });
  }

  it(`the page is told that a deletion was not saved (${mode})`, async () => {
    const { m, who } = await begin(mode);
    take(m, who, 'one', { prompt: NUDE });
    m.db.getStudioDb().exec(
      `CREATE TRIGGER no_marks BEFORE INSERT ON kv WHEN NEW.key LIKE 'adult-full-check:%'
       BEGIN SELECT RAISE(ABORT, 'disk full'); END`
    );
    const answer = await m.route.POST(
      new Request('http://castcut.test/api/storage', {
        method: 'POST',
        headers: { 'content-type': 'application/json', ...(who.cookie ? { cookie: who.cookie } : {}) },
        body: JSON.stringify({ namespace: 'gallery-deleted-ids', data: { ids: ['one'] } }),
      })
    );
    assert.equal(answer.status, 503);
    const { error } = (await answer.json()) as { error: string };
    assert.ok(error.startsWith("The deletion wasn't saved on the server"), error);
    assert.equal(rowThere(m, who, 'one'), true);
  });
}

it('the marks name a file whatever its extension or the case of its entry', async () => {
  const { marks } = await load();
  const key = marks.keptFileMarkKey('alice', 'Take-One', 0, 'original');
  assert.equal(key, marks.keptFileMarkKey('alice', 'take-one', 0, 'original'));
  const others = [
    marks.keptFileMarkKey('alice', 'take-one', 0, 'small'),
    marks.keptFileMarkKey('alice', 'take-one', 1, 'original'),
    marks.keptFileMarkKey('bob', 'take-one', 0, 'original'),
    marks.keptFileMarkKey(null, 'take-one', 0, 'original'),
    marks.entryMarkKey('take-one'),
  ];
  assert.equal(new Set([key, ...others]).size, 6);
  assert.equal(marks.keptFileMarkKey('_global', 'a', 0, 'small'), marks.keptFileMarkKey('', 'a', 0, 'small'));
});

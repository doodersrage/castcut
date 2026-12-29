/**
 * What a picture or clip was made from decides which check it gets before it leaves: made from one
 * that needs the full check, it gets that check too, through every step. ComfyUI, the picture check
 * and the vision model are stand-ins; made-up pictures only.
 */
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { afterEach, describe, it } from 'node:test';
import {
  COMFY,
  EVERYWHERE,
  MODES,
  TAKE,
  comfyFiles,
  leavesBy,
  picture,
  setUpExits,
  tenMinutesLater,
  userOf,
  view,
  waysOut,
  type Mode,
  type Who,
} from './copies-of-held-harness';

setUpExits();

const load = async () => ({
  background: await import('./background-picture-check-server'),
  ready: await import('./picture-check-ready-server'),
  release: await import('./adult-release-server'),
  verdicts: await import('./server-verdict-server'),
  untraced: await import('./untraced-file-check-server'),
  egress: await import('./untraced-egress-server'),
  held: await import('../sqlite/adult-held'),
  kv: await import('../sqlite/kv'),
  heldRoute: await import('../../app/api/adult-check/held/route'),
  persist: await import('../../app/api/gallery/media/persist/route'),
  gallery: await import('../sqlite/gallery'),
  media: await import('../gallery/media-store'),
  check: await import('../gallery/adult-check'),
  owners: await import('../sqlite/comfy-file-owners'),
  submitted: await import('../sqlite/submitted-graphs'),
});
type Loaded = Awaited<ReturnType<typeof load>>;

const PLAIN = 'a portrait in a garden';
const NUDE = 'A nude woman, explicit.';
/** Adult words, and a line that says the clothes stay on: skin is asked about too. */
const COVERED = `${NUDE} Her clothes stay on, covering her chest and hips.`;
const RESULT = 'a-result.png';
const file = (filename: string, type = 'output') => ({ filename, subfolder: '', type });
const sha = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex');
const contentOf = (name: string) => sha(comfyFiles.get(name)!);

/** Each question the vision model was asked: the content, and whether about skin too. */
let asked: { sha256: string; skin: boolean }[] = [];
/** The contents it gives an answer about (a yes); null: all of them. */
let answers: Set<string> | null = null;
/** The contents it sees bare skin in. */
let bareIn = new Set<string>();
const askedAbout = (name: string) => asked.filter(each => each.sha256 === contentOf(name));

afterEach(async () => {
  const m = await load();
  m.verdicts.setServerGateAskForTests(null);
  m.release.resetAdultReleasesForTests();
  m.ready.setPictureCheckReadyForTests(null);
});

/** The user, and the take: made by a job with these words. Every picture reads as clean. */
async function begin(mode: Mode, words = NUDE) {
  const m = await load();
  const who = userOf(mode);
  asked = [];
  answers = null;
  bareIn = new Set();
  const see = (image: string, skin: boolean) => {
    const sha256 = sha(Buffer.from(image.split(',')[1]!, 'base64'));
    asked.push({ sha256, skin });
    if (answers && !answers.has(sha256)) return { available: false } as never;
    const reply = { answer: 'yes', confidence: 95, people: 1, youngestAge: 30, bare: bareIn.has(sha256) ? 'yes' : 'no' };
    return { available: true, reply } as never;
  };
  m.untraced.setUntracedCheckDepsForTests({
    classify: async () => ({ flag: 'clean', score: 0.01 }) as never,
    ask: async (image, skin) => see(image, skin === true),
    askClip: async () => null,
    log: () => undefined,
  });
  m.verdicts.setServerGateAskForTests(async input => see(input.imageDataUrl, input.clothed));
  sent(m, 'job-of-the-take', words);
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

/** What a result was made from: a file, by its name; or as given. */
type From = string | { url?: string; entryId?: string; sha256?: string };
const sourceOf = (from: From) =>
  typeof from === 'string'
    ? { url: view(from), ...(comfyFiles.has(from) ? { sha256: contentOf(from) } : {}) }
    : from;

/** A result of a job with plain words, recorded with what it was made from as a tool's is. */
function result(m: Loaded, who: Who, name: string, from: From[], bytes = picture(`of ${name}`)) {
  comfyFiles.set(name, bytes);
  m.owners.recordComfyFileOwner(file(name), who.userId ?? '', 'output', {
    promptId: `job-of-${name}`,
  });
  sent(m, `job-of-${name}`, PLAIN);
  if (from.length > 0) m.held.recordAdultHeldDerived(who.userId, from.map(sourceOf), [file(name)]);
  return { url: view(name), image: file(name), promptId: `job-of-${name}` };
}

/** The full check's yes about a file, on these questions. */
function passed(m: Loaded, name: string, on: ('age' | 'bare')[] = ['age', 'bare']) {
  m.verdicts.writeGateVerdict(
    m.verdicts.gateFileKey(file(name))!,
    contentOf(name),
    'clear',
    on,
    'the adult check passed it, ages read'
  );
}
/**
 * On record that nobody is in it: enough for a still that needs no full check, and never for one
 * that does.
 */
function plainStill(m: Loaded, ...contents: (string | Buffer | [key: string, bytes: Buffer])[]) {
  for (const of of contents) {
    const [key, sha256] = typeof of === 'string' ? [keyOf(m, of), contentOf(of)] : Array.isArray(of) ? [of[0], sha(of[1])] : [`f:${sha(of).slice(0, 32)}`, sha(of)];
    m.owners.writeComfyFileCheck(key, sha256, 'clear', 'the picture read as clean');
    m.verdicts.writeGateVerdict(`gate:${key}`, sha256, 'clear', ['bare'], m.verdicts.NOBODY_WHY);
  }
}
const keyOf = (m: Loaded, name: string, type = 'output') => m.check.adultFileKey(file(name, type))!;
/** Asked once so that its checks run, then again with their answers. */
async function leaves(m: Loaded, who: Who, url: string, kept?: string): Promise<string[]> {
  await leavesBy(who, url, kept);
  await m.untraced.untracedChecksIdle();
  return leavesBy(who, url, kept);
}

/** A stored link with these fields. */
function storeLink(m: Loaded, who: Who, id: string, link: unknown) {
  const scope = who.userId ? `user:${who.userId}` : 'global';
  const known = (m.kv.readKv(scope, m.held.ADULT_LINKS_KEY) ?? { v: 1, links: {} }) as {
    links: Record<string, unknown>;
  };
  m.kv.writeKv(scope, m.held.ADULT_LINKS_KEY, { v: 1, links: { ...known.links, [id]: link } });
  m.held.resetAdultHeldRegisterCache();
}

/** A tool's result kept in the Gallery by the page: its copy through the route, then its row. */
async function keep(
  m: Loaded,
  who: Who,
  kind: string,
  id: string,
  bytes: Buffer,
  from: { madeFromUrl?: string; madeFromEntryId?: string } = {},
  row: Record<string, unknown> = {}
) {
  const form = new FormData();
  form.append('kind', 'original');
  form.append('galleryEntryId', id);
  for (const [key, value] of Object.entries(from)) form.append(key, value);
  const name = `castcut-${kind}-${id}.png`;
  form.append('file', new File([new Uint8Array(bytes)], name, { type: 'image/png' }));
  const saved = await m.persist.POST(
    new Request('http://castcut.test/api/gallery/media/persist', {
      method: 'POST',
      headers: who.cookie ? { cookie: who.cookie } : {},
      body: form,
    })
  );
  assert.equal(saved.status, 200, await saved.clone().text());
  push(m, who, { id, promptId: `${kind}-${id}`, images: [file(name)], ...row });
  return `/api/gallery/media/${id}?variant=original`;
}
function push(m: Loaded, who: Who, row: Record<string, unknown> & { id: string }) {
  m.gallery.upsertGalleryEntries(who.userId ?? '', [
    { prompt: PLAIN, status: 'completed', queuedAt: 1, comfyUrl: COMFY, ...row } as never,
  ]);
}
const takeRow = {
  id: 'the-take',
  promptId: 'job-of-the-take',
  images: [file(TAKE)],
};
/** A file in the input folder: the archives name it elsewhere (leavesBy looks for an output). */
const STAGED_WAYS = 5;
const COPY = EVERYWHERE.filter(way => way.startsWith('copy: ')).map(way => way.slice(6));

for (const mode of MODES) {
  describe(`made from a picture that needs the full check (${mode})`, () => {
    it('a result of it waits for its own full check on every way out', async () => {
      const { m, who } = await begin(mode);
      passed(m, TAKE);
      const made = result(m, who, RESULT, [TAKE]);
      answers = new Set();
      assert.deepEqual(await waysOut(who, made), []);
      assert.ok(askedAbout(RESULT).length > 0, 'asked');
      answers = null;
      await tenMinutesLater();
      assert.deepEqual(await waysOut(who, made), EVERYWHERE);
    });

    it('guard: a result of an ordinary still needs no full check', async () => {
      const { m, who } = await begin(mode, PLAIN);
      const made = result(m, who, RESULT, [TAKE]);
      plainStill(m, TAKE, RESULT);
      assert.deepEqual(await waysOut(who, made), EVERYWHERE);
      assert.equal(asked.length, 0);
    });

    it('guard: a result with no source on record needs no full check', async () => {
      const { m, who } = await begin(mode);
      const made = result(m, who, RESULT, []);
      plainStill(m, RESULT);
      assert.deepEqual(await waysOut(who, made), EVERYWHERE);
      assert.equal(asked.length, 0);
    });

    it('two steps away: the same', async () => {
      const { m, who } = await begin(mode);
      passed(m, TAKE);
      result(m, who, 'middle.png', [TAKE]);
      passed(m, 'middle.png');
      const made = result(m, who, RESULT, ['middle.png']);
      answers = new Set();
      assert.deepEqual(await waysOut(who, made), []);
    });

    it('its source is no longer there: the same', async () => {
      const { m, who } = await begin(mode);
      passed(m, TAKE);
      const made = result(m, who, RESULT, [TAKE]);
      comfyFiles.delete(TAKE);
      answers = new Set();
      assert.deepEqual(await waysOut(who, made), []);
      answers = null;
      await tenMinutesLater();
      assert.deepEqual(await waysOut(who, made), EVERYWHERE);
    });

    it('a source named by its Gallery entry, or by its job', async () => {
      const { m, who } = await begin(mode);
      push(m, who, takeRow);
      passed(m, TAKE);
      result(m, who, RESULT, [{ entryId: 'the-take' }]);
      storeLink(m, who, `file:${keyOf(m, 'by-job.png')}`, {
        k: [keyOf(m, 'by-job.png')],
        src: ['p:job-of-the-take'],
        t: 1,
      });
      result(m, who, 'by-job.png', []);
      answers = new Set();
      for (const name of [RESULT, 'by-job.png']) {
        assert.deepEqual(await leaves(m, who, view(name)), [], name);
        assert.ok(askedAbout(name).length > 0, name);
      }
    });

    it('with no link, the parent its row names counts as its source', async () => {
      const { m, who } = await begin(mode);
      push(m, who, takeRow);
      passed(m, TAKE);
      result(m, who, 'plain.png', []);
      push(m, who, { id: 'ordinary', promptId: 'job-of-plain.png', images: [file('plain.png')] });
      for (const [name, parent, waits] of [
        ['of-the-take.png', 'the-take', true],
        ['of-ordinary.png', 'ordinary', false],
      ] as const) {
        result(m, who, name, []);
        push(m, who, {
          id: `row-${name}`,
          promptId: `job-of-${name}`,
          images: [file(name)],
          parentGalleryEntryId: parent,
        });
        plainStill(m, 'plain.png', name);
        answers = new Set();
        assert.equal((await leaves(m, who, view(name))).length === 0, waits, name);
        assert.equal(askedAbout(name).length > 0, waits, name);
      }
    });

    it('a file from saved data, confirmed by the server: it gets the check of its source', async () => {
      const { m, who } = await begin(mode);
      passed(m, TAKE);
      for (const [name, from, waits] of [
        ['older.png', [TAKE], true],
        ['older-plain.png', [], false],
      ] as const) {
        comfyFiles.set(name, picture(name));
        push(m, who, { id: `row-${name}`, promptId: `job-of-${name}`, images: [file(name)] });
        m.owners.recordComfyFileOwner(file(name), who.userId ?? '', 'before');
        m.owners.recordComfyJobOwner(`job-of-${name}`, who.userId ?? '', { origin: 'before' });
        m.verdicts.markEntryConfirmed(who.userId, `row-${name}`, contentOf(name));
        plainStill(m, name);
        if (from.length) m.held.recordAdultHeldDerived(who.userId, from.map(sourceOf), [file(name)]);
        answers = new Set();
        assert.equal((await leaves(m, who, view(name))).length === 0, waits, name);
      }
    });
  });

  describe(`a tool's result, kept in the Gallery (${mode})`, () => {
    for (const raw of ['there', 'gone'] as const)
      it(`its file ${raw}: it waits for the full check too`, async () => {
        const { m, who } = await begin(mode);
        push(m, who, takeRow);
        passed(m, TAKE);
        const made = result(m, who, RESULT, [TAKE]);
        // The kept copy has a check of its own.
        const bytes = picture('the saved copy');
        const from = { madeFromUrl: made.url, madeFromEntryId: 'the-take' };
        const url = await keep(m, who, 'lip-sync', 'kept', bytes, from);
        await m.untraced.untracedChecksIdle();
        passed(m, RESULT);
        if (raw === 'gone') comfyFiles.delete(RESULT);
        answers = new Set();
        assert.deepEqual(await leaves(m, who, url, 'kept'), []);
        assert.ok(asked.some(each => each.sha256 === sha(bytes)), 'asked');
        answers = null;
        await tenMinutesLater();
        assert.deepEqual(await leaves(m, who, url, 'kept'), COPY);
      });

    it('with no link: by the parent its row names', async () => {
      const { m, who } = await begin(mode);
      push(m, who, takeRow);
      passed(m, TAKE);
      result(m, who, 'plain.png', []);
      push(m, who, { id: 'ordinary', promptId: 'job-of-plain.png', images: [file('plain.png')] });
      for (const [id, row, waits] of [
        ['of-the-take', { parentGalleryEntryId: 'the-take' }, true],
        ['of-ordinary', { parentGalleryEntryId: 'ordinary' }, false],
        ['of-nothing', {}, false],
      ] as const) {
        const bytes = picture(id);
        const url = await keep(m, who, 'extend', id, bytes, {}, row);
        await m.untraced.untracedChecksIdle();
        // (Checked as itself, or by the name its row has for it.)
        const { keptFileRef } = await import('./kept-media-address');
        const own = m.check.adultFileKey(keptFileRef(who.userId ?? '', id, 0, 'kept.png'))!;
        plainStill(m, 'plain.png', [own, bytes], [keyOf(m, `castcut-extend-${id}.png`), bytes]);
        asked = [];
        answers = new Set();
        assert.deepEqual(await leaves(m, who, url, id), waits ? [] : COPY, id);
        assert.equal(asked.some(each => each.sha256 === sha(bytes)), waits, id);
      }
    });

    it('with no row: by what its link names', async () => {
      const { m, who } = await begin(mode);
      passed(m, TAKE);
      const made = result(m, who, RESULT, [TAKE]);
      const bytes = picture('the saved copy');
      const url = await keep(m, who, 'relight', 'kept', bytes, { madeFromUrl: made.url });
      passed(m, RESULT);
      const { getStudioDb } = await import('../sqlite/studio-db');
      getStudioDb().prepare("DELETE FROM gallery_entries WHERE id = 'kept'").run();
      m.held.noteGalleryRowsChanged();
      answers = new Set();
      assert.deepEqual(await leaves(m, who, url, 'kept'), []);
      assert.ok(asked.some(each => each.sha256 === sha(bytes)), 'asked');
    });
  });

  describe(`a file whose own check waits (${mode})`, () => {
    it('a pass of the same bytes under its name ends its wait, on every question it needs', async () => {
      const { m, who } = await begin(mode);
      passed(m, TAKE);
      const made = result(m, who, RESULT, [TAKE]);
      answers = new Set();
      assert.deepEqual(await leaves(m, who, made.url), []);
      const [key, sha256] = [keyOf(m, RESULT), contentOf(RESULT)];
      const waits = () => Object.keys(m.held.readAdultHeldRegister('').entries).length;
      assert.equal(waits(), 1);
      const before = asked.length;
      for (const [on, bytes] of [[['age'], sha256], [['age', 'bare'], 'e'.repeat(64)]] as const) {
        m.verdicts.writeGateVerdict(`gate:${key}`, bytes, 'clear', on, 'the adult check passed it, ages read');
        m.untraced.endOwnWaitOnFullPass(key, bytes);
        assert.equal(waits(), 1, `${on.join()} is not enough`);
      }
      passed(m, RESULT);
      m.untraced.endOwnWaitOnFullPass(key, sha256);
      assert.equal(waits(), 0);
      assert.equal((await leavesBy(who, made.url)).length > 0, true);
      assert.equal(asked.length, before, 'not asked again');
    });

    it('the pass comes while its own check runs: it waits no longer', async () => {
      const { m, who } = await begin(mode);
      passed(m, TAKE);
      const made = result(m, who, RESULT, [TAKE]);
      let asks = 0;
      m.untraced.setUntracedCheckDepsForTests({
        classify: async () => ({ flag: 'clean', score: 0.01 }) as never,
        ask: async () => {
          asks += 1;
          passed(m, RESULT);
          return { available: false } as never;
        },
        askClip: async () => null,
        log: () => undefined,
      });
      // Asked for once: a later ask would look again by itself.
      const asker = { userId: who.userId };
      assert.equal(await m.egress.untracedAddressLeaving(made.url, asker), 'waiting');
      await m.untraced.untracedChecksIdle();
      // Its hold comes off without another ask.
      assert.deepEqual([Object.keys(m.held.readAdultHeldRegister('').entries), asks], [[], 1]);
      assert.equal((await leavesBy(who, made.url)).length > 0, true);
    });

    it('its check was asked for with the skin question: a pass on age alone doesn’t end its wait', async () => {
      const { m, who } = await begin(mode);
      passed(m, TAKE);
      result(m, who, RESULT, []);
      sent(m, `job-of-${RESULT}`, NUDE);
      const bytes = new Uint8Array(comfyFiles.get(RESULT)!);
      const at = { file: file(RESULT), sha256: contentOf(RESULT), load: async () => bytes };
      const waits = () => Object.keys(m.held.readAdultHeldRegister('').entries).length;
      for (const [bare, left] of [[true, 1], [false, 0]] as const) {
        const { getStudioDb } = await import('../sqlite/studio-db');
        getStudioDb().prepare('DELETE FROM comfy_file_checks').run();
        m.untraced.setUntracedCheckDepsForTests({
          classify: async () => ({ flag: 'clean', score: 0.01 }) as never,
          ask: async () => {
            passed(m, RESULT, ['age']);
            return { available: false } as never;
          },
          askClip: async () => null,
          log: () => undefined,
        });
        const state = m.untraced.ensureUntracedFileCheck({ ...at, needsGate: true, bare, requeue: true });
        assert.equal(state, 'pending');
        await m.untraced.untracedChecksIdle();
        assert.equal(waits(), left, `skin asked: ${bare}`);
      }
    });
  });

  describe(`a picture sent with a request, with the content of a result (${mode})`, () => {
    /** Its picture read is clean, and what it was made from is recorded. */
    const readAsClean = async () => {
      const begun = await begin(mode);
      const { m, who } = begun;
      m.ready.setPictureCheckReadyForTests(true);
      passed(m, TAKE);
      const made = result(m, who, RESULT, []);
      plainStill(m, RESULT);
      assert.equal((await leaves(m, who, made.url)).length > 0, true, 'with no full check');
      m.held.recordAdultHeldDerived(who.userId, [sourceOf(TAKE)], [file(RESULT)]);
      asked = [];
      const { cloudUploadBytesLeaving, storedContentsLeaving } = await import(
        './cloud-upload-check-server'
      );
      const bytes = new Uint8Array(comfyFiles.get(RESULT)!);
      return {
        ...begun,
        send: () => cloudUploadBytesLeaving({ userId: who.userId, bytes, mime: 'image/png' }),
        inFilm: () => storedContentsLeaving(who.userId, [contentOf(RESULT)]),
      };
    };

    it('it waits for the full check, and so does a film with it', async () => {
      const { m, send, inFilm } = await readAsClean();
      answers = new Set();
      assert.deepEqual([await send(), inFilm()], ['waiting', 'waiting']);
      await m.untraced.untracedChecksIdle();
      assert.deepEqual([await send(), askedAbout(RESULT).length > 0], ['waiting', true]);
      answers = null;
      await tenMinutesLater();
      await send();
      await m.untraced.untracedChecksIdle();
      assert.deepEqual([await send(), inFilm()], ['go', 'go']);
    });

    it('passed by the full check under the result’s name: it goes, with no second check', async () => {
      const { m, send, inFilm } = await readAsClean();
      passed(m, RESULT);
      assert.deepEqual([await send(), inFilm(), asked.length], ['go', 'go', 0]);
    });

    it('its source is recorded later: it gets the full check then', async () => {
      const { m, who } = await begin(mode);
      m.ready.setPictureCheckReadyForTests(true);
      passed(m, TAKE);
      const { cloudUploadBytesLeaving } = await import('./cloud-upload-check-server');
      const made = result(m, who, RESULT, []);
      const bytes = new Uint8Array(comfyFiles.get(RESULT)!);
      const send = () => cloudUploadBytesLeaving({ userId: who.userId, bytes, mime: 'image/png' });
      plainStill(m, RESULT);
      assert.equal(await send(), 'go');
      await leaves(m, who, made.url);
      assert.deepEqual([await send(), asked.length], ['go', 0], 'the control');
      m.held.recordAdultHeldDerived(who.userId, [sourceOf(TAKE)], [file(RESULT)]);
      assert.equal(await send(), 'waiting');
      await m.untraced.untracedChecksIdle();
      assert.deepEqual([await send(), askedAbout(RESULT).length], ['go', 1]);
    });

    describe('the full check passed it by its content', () => {
      const passedAsSent = async () => {
        const begun = await begin(mode);
        const { m, who } = begun;
        m.ready.setPictureCheckReadyForTests(true);
        passed(m, TAKE);
        const made = result(m, who, RESULT, [TAKE]);
        answers = new Set();
        await leaves(m, who, made.url);
        answers = null;
        const { cloudUploadBytesLeaving, storedContentsLeaving } = await import(
          './cloud-upload-check-server'
        );
        const bytes = new Uint8Array(comfyFiles.get(RESULT)!);
        const send = () => cloudUploadBytesLeaving({ userId: who.userId, bytes, mime: 'image/png' });
        const inFilm = () => storedContentsLeaving(who.userId, [contentOf(RESULT)]);
        assert.equal(inFilm(), 'again', 'it still needs its check');
        assert.equal(await send(), 'waiting');
        assert.equal(inFilm(), 'waiting', 'its check runs');
        await m.untraced.untracedChecksIdle();
        assert.equal(await send(), 'go');
        assert.equal(m.untraced.untracedCheckWaiting(keyOf(m, RESULT), contentOf(RESULT)), false);
        return { ...begun, inFilm };
      };

      it('a film with it goes', async () => {
        assert.equal((await passedAsSent()).inFilm(), 'go');
      });
      it('a later answer about it waits for a review: the film waits', async () => {
        const { m, inFilm } = await passedAsSent();
        const why = m.verdicts.GATE_BARE_PENDING_WHY;
        const name = `gate:${keyOf(m, 'other.png')}`;
        m.verdicts.writeGateVerdict(name, contentOf(RESULT), 'pending', ['age', 'bare'], why);
        assert.equal(inFilm(), 'waiting');
      });
      it('refused later: the film stays', async () => {
        const { m, inFilm } = await passedAsSent();
        const sha256 = contentOf(RESULT);
        m.verdicts.writeGateVerdict(`gate:${keyOf(m, 'other.png')}`, sha256, 'withheld', ['age'], 'no');
        assert.equal(inFilm(), 'adult');
      });
      for (const state of ['pending', 'withheld'] as const)
        for (const of of ['mine', 'a second one'] as const)
          it(`a take with it is ${state} on a list (${of}): the film stays`, async () => {
            const { m, who, inFilm } = await passedAsSent();
            const take = { file: file('of-a-take.png'), sha256: contentOf(RESULT) };
            m.held.recordAdultHeldFile(of === 'mine' ? who.userId : 'bob', 'a-take', take, state);
            assert.equal(inFilm() === 'go', false);
          });
    });
  });

  describe(`what a link can say (${mode})`, () => {
    it('only the file itself, by its own content: no source', async () => {
      const { m, who } = await begin(mode);
      for (const [name, h, waits] of [
        ['itself.png', null, false],
        ['another.png', 'c'.repeat(64), true],
      ] as const) {
        const made = result(m, who, name, []);
        const key = keyOf(m, name);
        storeLink(m, who, `file:${key}`, { k: [key], src: [key, `h:${h ?? contentOf(name)}`], t: 1 });
        plainStill(m, name);
        answers = new Set();
        assert.equal((await leaves(m, who, made.url)).length === 0, waits, name);
        assert.equal(askedAbout(name).length > 0, waits, name);
      }
    });

    it('named by its content alone: as the files that have it', async () => {
      const { m, who } = await begin(mode);
      passed(m, TAKE);
      for (const [name, sha256, waits] of [
        ['of-the-take.png', contentOf(TAKE), true],
        ['of-a-recording.png', 'd'.repeat(64), false],
      ] as const) {
        const made = result(m, who, name, [{ sha256 }]);
        plainStill(m, name);
        answers = new Set();
        assert.equal((await leaves(m, who, made.url)).length === 0, waits, name);
        assert.equal(askedAbout(name).length > 0, waits, name);
      }
    });

    it('a plate with no Gallery row: it waits for the full check', async () => {
      const { m, who } = await begin(mode);
      result(m, who, RESULT, [{ entryId: 'a-plate' }]);
      answers = new Set();
      assert.deepEqual(await leaves(m, who, view(RESULT)), []);
      // A check of its kept copy changes nothing in that.
      const plate = picture('the plate');
      m.media.persistGalleryOriginalFile({
        userId: who.userId,
        entryId: 'a-plate',
        buffer: plate,
        contentType: 'image/png',
        filename: 'plate.png',
      } as never);
      await leaves(m, who, '/api/gallery/media/a-plate?variant=original', 'a-plate');
      assert.equal(m.untraced.gateNeededFor(keyOf(m, RESULT)), true);
    });

    it('one that can’t be read in full: it waits', async () => {
      const { m, who } = await begin(mode);
      for (const [name, link] of [
        ['no-sources.png', { k: ['x'], src: 5, t: 1 }],
        ['a-lost-source.png', { k: ['K'], src: ['K', 7], t: 1 }],
      ] as const) {
        const key = keyOf(m, name);
        const own = (list: unknown) =>
          Array.isArray(list) ? list.map(each => (each === 'K' ? key : each)) : list;
        storeLink(m, who, `file:${key}`, { ...link, k: own(link.k), src: own(link.src) });
        result(m, who, name, []);
        assert.equal(m.untraced.gateNeededFor(key), true, name);
      }
    });

    it('a list that can’t be decoded: everything needs it', async () => {
      const { m, who } = await begin(mode);
      result(m, who, RESULT, []);
      assert.equal(m.untraced.gateNeededFor(keyOf(m, RESULT)), false, 'guard');
      const { getStudioDb } = await import('../sqlite/studio-db');
      storeLink(m, who, 'file:x', { k: ['f:x'], src: ['e:y'], t: 1 });
      getStudioDb()
        .prepare('UPDATE kv SET json = ? WHERE key = ?')
        .run('{"v":1,', m.held.ADULT_LINKS_KEY);
      assert.equal(m.untraced.gateNeededFor(keyOf(m, RESULT)), true);
    });

    it('a loop of links ends', async () => {
      const { m, who } = await begin(mode);
      result(m, who, 'one.png', ['two.png']);
      result(m, who, 'two.png', ['one.png']);
      assert.equal(m.untraced.gateNeededFor(keyOf(m, 'one.png')), false);
      m.held.recordAdultHeldDerived(who.userId, [sourceOf('one.png'), sourceOf(TAKE)], [
        file('two.png'),
      ]);
      assert.equal(m.untraced.gateNeededFor(keyOf(m, 'one.png')), true);
    });
  });

  describe(`which questions (${mode})`, () => {
    /** A picture the page staged from the take, with no job of its own. */
    const staged = (m: Loaded, who: Who, name: string, from: From[]) => {
      comfyFiles.set(name, picture(name));
      m.owners.recordComfyFileOwner(file(name, 'input'), who.userId ?? '', 'upload');
      m.held.recordAdultHeldDerived(who.userId, from.map(sourceOf), [file(name, 'input')]);
      return view(name, 'input');
    };
    for (const [words, skin] of [
      [NUDE, false],
      [COVERED, true],
    ] as const)
      it(`a staged copy with no job takes its source's: skin ${skin ? 'too' : 'not asked'}`, async () => {
        const { m, who } = await begin(mode, words);
        passed(m, TAKE);
        const url = staged(m, who, 'staged.png', [TAKE]);
        assert.equal((await leaves(m, who, url)).length, STAGED_WAYS);
        assert.deepEqual(askedAbout('staged.png').map(each => each.skin), [skin]);
        // A finished film with it goes by the same questions.
        assert.equal(m.untraced.storedFilePassStands(keyOf(m, 'staged.png', 'input')), true);
        // And what is made from it, through it.
        const next = staged(m, who, 'next.png', [{ url, sha256: contentOf('staged.png') }]);
        assert.equal((await leaves(m, who, next)).length, STAGED_WAYS);
        assert.deepEqual(askedAbout('next.png').map(each => each.skin), [skin]);
      });

    it('only a source that needs the check says what is asked, not an ordinary one beside it', async () => {
      const { m, who } = await begin(mode, NUDE);
      passed(m, TAKE);
      const plain = staged(m, who, 'plain.png', []);
      const both = [TAKE, { url: plain, sha256: contentOf('plain.png') }];
      const url = staged(m, who, 'of-both.png', both as never);
      assert.equal((await leaves(m, who, url)).length, STAGED_WAYS);
      assert.deepEqual(askedAbout('of-both.png').map(each => each.skin), [false]);
      // Nor in what is made from it.
      const next = staged(m, who, 'after.png', [{ url, sha256: contentOf('of-both.png') }]);
      assert.equal((await leaves(m, who, next)).length, STAGED_WAYS);
      assert.deepEqual(askedAbout('after.png').map(each => each.skin), [false]);
    });

    it('its source was asked about skin: a yes about age alone is not enough', async () => {
      const { m, who } = await begin(mode, COVERED);
      passed(m, TAKE);
      const url = staged(m, who, 'staged.png', [TAKE]);
      m.verdicts.writeGateVerdict(
        m.verdicts.gateKeyOf(keyOf(m, 'staged.png', 'input')),
        contentOf('staged.png'),
        'clear',
        ['age'],
        'the adult check passed it, ages read'
      );
      assert.equal(m.untraced.storedFilePassStands(keyOf(m, 'staged.png', 'input')), false);
      answers = new Set();
      assert.deepEqual(await leaves(m, who, url), []);
      assert.deepEqual(askedAbout('staged.png').map(each => each.skin), [true]);
    });

    /** The job has no rating on record. */
    const beforeRatings = async (promptId: string) => {
      const { getStudioDb } = await import('../sqlite/studio-db');
      const { JOB_RATING_KEY, JOB_RATING_SINCE_KEY } = await import('../sqlite/job-rating');
      const db = getStudioDb();
      db.prepare('DELETE FROM kv WHERE key = ?').run(`${JOB_RATING_KEY}:${promptId}`);
      const since = JSON.stringify({ at: Date.now() + 60_000 });
      db.prepare('UPDATE kv SET json = ? WHERE key = ?').run(since, JOB_RATING_SINCE_KEY);
    };
    const noGraph = async (promptId: string) => {
      const { getStudioDb } = await import('../sqlite/studio-db');
      getStudioDb().prepare('DELETE FROM submitted_graphs WHERE prompt_id = ?').run(promptId);
    };
    /** Its own jobs, in words; what else is so of them; is skin asked about, as of its source? */
    const OWN_JOBS: [string, string[], ((promptId: string) => Promise<void>) | null, boolean][] = [
      ['one that asks for nudity', [NUDE], null, false],
      ['one with adult words, not rated', [NUDE], beforeRatings, false],
      ['an innocent one', [PLAIN], null, true],
      ['an innocent one, not rated', [PLAIN], beforeRatings, true],
      ['one with no graph kept', [PLAIN], noGraph, true],
      ['two, only one asking for nudity', [NUDE, PLAIN], null, true],
    ];
    for (const [name, jobs, also, skin] of OWN_JOBS) {
      it(`its source is asked about skin, its own job is ${name}: ${skin ? 'so is it' : 'age is enough'}`, async () => {
        const { m, who } = await begin(mode, COVERED);
        passed(m, TAKE);
        const made = result(m, who, RESULT, [TAKE]);
        for (const [at, words] of jobs.entries()) {
          const promptId = at === 0 ? made.promptId : `another-job-${at}`;
          m.owners.recordComfyFileOwner(file(RESULT), who.userId ?? '', 'output', { promptId });
          sent(m, promptId, words);
          await also?.(promptId);
        }
        const key = keyOf(m, RESULT);
        assert.equal(m.verdicts.readFileJobIds(key).length, jobs.length);
        assert.equal(m.untraced.gateNeededFor(key), true, 'the full check either way');
        passed(m, RESULT, ['age']);
        bareIn.add(contentOf(RESULT));
        assert.deepEqual(await waysOut(who, made), skin ? [] : EVERYWHERE);
        assert.deepEqual([...new Set(askedAbout(RESULT).map(each => each.skin))], skin ? [true] : []);
        assert.equal(m.untraced.storedFilePassStands(key), !skin);
      });
    }

    it('guard: with no job and no source, the picture read is enough', async () => {
      const { m, who } = await begin(mode);
      const url = staged(m, who, 'alone.png', []);
      assert.equal((await leaves(m, who, url)).length, STAGED_WAYS);
      assert.equal(asked.length, 0);
      const key = keyOf(m, 'alone.png', 'input');
      assert.equal(m.untraced.storedFilePassStands(key), true, 'a clean read is enough');
      const { getStudioDb } = await import('../sqlite/studio-db');
      getStudioDb().prepare('DELETE FROM comfy_file_checks').run();
      m.verdicts.writeGateVerdict(
        m.verdicts.gateKeyOf(key),
        contentOf('alone.png'),
        'clear',
        ['age'],
        'the adult check passed it, ages read'
      );
      assert.equal(m.untraced.storedFilePassStands(key), false, 'asked about skin in a film');
    });
  });

  describe(`an exact copy of its source (${mode})`, () => {
    const copy = (m: Loaded, who: Who) => result(m, who, RESULT, [TAKE], comfyFiles.get(TAKE)!);
    it('the full check’s answer about the source counts', async () => {
      const { m, who } = await begin(mode);
      passed(m, TAKE);
      const made = copy(m, who);
      answers = new Set();
      assert.deepEqual(await waysOut(who, made), EVERYWHERE);
      assert.equal(asked.length, 0);
    });

    it('so it does for a result kept in the Gallery', async () => {
      const { m, who } = await begin(mode);
      passed(m, TAKE);
      const made = result(m, who, RESULT, [TAKE]);
      passed(m, RESULT);
      const from = { madeFromUrl: made.url };
      const url = await keep(m, who, 'upscale', 'kept', comfyFiles.get(RESULT)!, from);
      answers = new Set();
      assert.deepEqual(await leaves(m, who, url, 'kept'), COPY);
      assert.equal(asked.length, 0);
    });

    it('not one that leaves a question open that the copy needs', async () => {
      const { m, who } = await begin(mode);
      // Enough for the take, whose words ask for it; the copy's own job has plain ones.
      passed(m, TAKE, ['age']);
      const made = copy(m, who);
      answers = new Set();
      assert.deepEqual(await waysOut(who, made), []);
      assert.ok(asked.some(each => each.skin), 'asked about skin');
    });

    it('not a clean read of the source', async () => {
      const { m, who } = await begin(mode);
      m.verdicts.writePictureClear(keyOf(m, TAKE), contentOf(TAKE), 'the picture read as clean');
      const made = copy(m, who);
      answers = new Set();
      assert.deepEqual(await waysOut(who, made), []);
    });

    it('not when other bytes have that answer, or these were refused under any name', async () => {
      const { m, who } = await begin(mode);
      passed(m, TAKE);
      const other = result(m, who, 'other.png', [TAKE]);
      answers = new Set();
      assert.deepEqual(await leaves(m, who, other.url), [], 'other bytes');
      const made = copy(m, who);
      m.verdicts.writeGateVerdict('gate:f:0123456789abcdef', contentOf(TAKE), 'withheld', ['age'], 'x');
      assert.deepEqual(await waysOut(who, made), [], 'refused');
    });
  });

  describe(`the checks are started (${mode})`, () => {
    it('one try starts every step of a chain', async () => {
      const { m, who } = await begin(mode);
      const steps = [TAKE, 'one.png', 'two.png', 'three.png', 'four.png'];
      for (const [at, name] of steps.slice(1).entries()) result(m, who, name, [steps[at]!]);
      // Each has a clean picture read.
      for (const name of steps) m.verdicts.writePictureClear(keyOf(m, name), contentOf(name), 'clean');
      await m.egress.untracedAddressLeaving(view('four.png'), { userId: who.userId });
      await m.untraced.untracedChecksIdle();
      assert.deepEqual(steps.map(name => askedAbout(name).length), [1, 1, 1, 1, 1]);
      const now = await m.egress.untracedAddressLeaving(view('four.png'), { userId: who.userId });
      assert.equal(now, 'go');
    });

    it('a shot with its entry: the file is asked about in the same try as the kept copy', async () => {
      const { m, who } = await begin(mode);
      const made = result(m, who, RESULT, [TAKE]);
      const bytes = picture('the saved copy');
      await keep(m, who, 'relight', 'kept', bytes, { madeFromUrl: made.url });
      await m.untraced.untracedChecksIdle();
      asked = [];
      const { getStudioDb } = await import('../sqlite/studio-db');
      getStudioDb().prepare('DELETE FROM comfy_file_checks').run();
      result(m, who, 'clip.png', [TAKE]);
      const shots = [{ url: view('clip.png'), entryId: 'kept' }];
      await m.egress.refuseUntracedWaitingShots(shots, { userId: who.userId });
      await m.untraced.untracedChecksIdle();
      assert.ok(askedAbout('clip.png').length > 0);
    });

    it('needed from now on: asked at once, then not again for ten minutes', async () => {
      const { m, who } = await begin(mode);
      passed(m, TAKE);
      const made = result(m, who, RESULT, []);
      plainStill(m, RESULT);
      const goes = async () => {
        await m.egress.untracedAddressLeaving(made.url, { userId: who.userId });
        await m.untraced.untracedChecksIdle();
        return m.egress.untracedAddressLeaving(made.url, { userId: who.userId });
      };
      assert.equal(await goes(), 'go');
      assert.equal(asked.length, 0);
      m.held.recordAdultHeldDerived(who.userId, [sourceOf(TAKE)], [file(RESULT)]);
      answers = new Set();
      assert.equal(await goes(), 'waiting');
      assert.equal(askedAbout(RESULT).length, 1, 'at once');
      assert.equal(await goes(), 'waiting');
      assert.equal(askedAbout(RESULT).length, 1, 'it was tried: ten minutes');
      answers = null;
      await tenMinutesLater();
      assert.equal(await goes(), 'go');
      assert.equal(askedAbout(RESULT).length, 2);
    });

    it('it says that what it was made from is waiting', async () => {
      const { m, who } = await begin(mode);
      const made = result(m, who, RESULT, [TAKE]);
      const alone = result(m, who, 'alone.png', []);
      sent(m, 'job-of-alone.png', NUDE);
      answers = new Set();
      const says = async (url: string) => {
        const refused = await m.egress.refuseUntracedWaitingShots([{ url }], { userId: who.userId });
        const page = await m.heldRoute.POST(
          new Request('http://castcut.test/api/adult-check/held', {
            method: 'POST',
            headers: {
              'content-type': 'application/json',
              ...(who.cookie ? { cookie: who.cookie } : {}),
            },
            body: JSON.stringify({ urls: [url] }),
          })
        );
        return [
          /made from is waiting/.test(await refused!.text()),
          ((await page.json()) as { sourceWaits?: boolean }).sourceWaits === true,
        ];
      };
      assert.deepEqual(await says(made.url), [true, true], 'first');
      await m.untraced.untracedChecksIdle();
      assert.deepEqual(await says(made.url), [true, true], 'held');
      assert.deepEqual(await says(alone.url), [false, false]);
    });
  });

  describe(`the server's other checks go by the same rule (${mode})`, () => {
    for (const [from, words] of [
      ['one that needs it', NUDE],
      ['an ordinary one', PLAIN],
    ] as const) {
      const needs = words === NUDE;
      it(`the release step, a finished film and the background check: ${from}`, async () => {
        const { m, who } = await begin(mode, words);
        if (needs) passed(m, TAKE);
        result(m, who, RESULT, [TAKE]);
        const row = { id: 'a-row', promptId: `job-of-${RESULT}`, images: [file(RESULT)] };
        const save = (extra: Record<string, unknown>) =>
          m.gallery.upsertGalleryEntries(
            who.userId ?? '',
            m.check.galleryEntriesForSync([
              { prompt: PLAIN, status: 'completed', queuedAt: 1, completedAt: 2, comfyUrl: COMFY, ...row, ...extra } as never,
            ]) as never
          );
        if (!needs) plainStill(m, TAKE);
        answers = needs ? new Set() : null;
        save({ adultCheck: { state: 'pending', at: 2, classify: true } });
        save({});
        await m.release.adultReleasesIdle();
        assert.equal(m.verdicts.entryConfirmed(who.userId, 'a-row'), !needs, 'released');
        m.verdicts.writePictureClear(keyOf(m, RESULT), contentOf(RESULT), 'the picture read as clean (nudity score 0.01)');
        assert.equal(m.untraced.storedFilePassStands(keyOf(m, RESULT)), !needs, 'in a finished film');

        comfyFiles.set('older.png', picture('older'));
        push(m, who, { id: 'older', promptId: 'an-older-job', images: [file('older.png')] });
        m.owners.recordComfyFileOwner(file('older.png'), who.userId ?? '', 'before');
        m.held.recordAdultHeldDerived(who.userId, [sourceOf(TAKE)], [file('older.png')]);
        const listed = await m.background.listPictureCheckWaiting();
        assert.equal(listed.some(item => item.entryId === 'older'), !needs, 'in the background');
      });
    }
  });
}

/**
 * A Gallery ZIP and an editor package, made while everything in them had passed, then downloaded:
 * asked about again as each leaves, by what is really in it. Through the real routes, with sign-in
 * off and on; ComfyUI and the checks are stand-ins, the pictures made up.
 */
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { afterEach, beforeEach, describe, it } from 'node:test';
import {
  COMFY,
  MODES,
  comfyFiles,
  failsOnce,
  forgetMemos,
  setUpExits,
  userOf,
  view,
  type Who,
} from './copies-of-held-harness';

import { nudityReadReason } from './nudity-classifier';

const load = async () => ({
  own: await import('./film-own-check-server'),
  untraced: await import('./untraced-file-check-server'),
  release: await import('./adult-release-server'),
  verdicts: await import('./server-verdict-server'),
  check: await import('../gallery/adult-check'),
  heldServer: await import('../gallery/adult-held-server'),
  jobs: await import('../gallery/archive-job'),
  owners: await import('../sqlite/comfy-file-owners'),
  gallery: await import('../sqlite/gallery'),
  client: await import('../comfyui/client'),
  status: await import('../comfyui/status'),
  ctx: await import('../comfyui/file-owner-server'),
  persist: await import('../../app/api/gallery/media/persist/route'),
  ask: await import('../../app/api/adult-check/route'),
  storage: await import('../../app/api/storage/route'),
  start: await import('../../app/api/gallery/archive/route'),
  zipStatus: await import('../../app/api/gallery/archive/[jobId]/route'),
  download: await import('../../app/api/gallery/archive/[jobId]/download/route'),
  pack: await import('../../app/api/film/export/route'),
});
let m: Awaited<ReturnType<typeof load>>;

type Reply = Record<string, unknown>;
const PASS: Reply = { answer: 'yes', confidence: 95, people: 1, bare: 'no', youngestAge: 30 };
/** Two different answers on age: the age question alone passes, both together don't. */
const TWO: Reply = { ...PASS, answer: 'no', confidence: 90 };
const NO: Reply = { ...PASS, answer: 'no', youngestAge: 9 };
let says = PASS;

setUpExits();
beforeEach(async () => {
  m = await load();
  says = PASS;
  m.own.resetFilmOwnChecksForTests();
  m.release.resetAdultReleasesForTests();
  const answer = async (clothed?: boolean) =>
    ({ available: true, reply: says === TWO && !clothed ? PASS : { ...PASS, ...says } }) as never;
  m.verdicts.setServerGateAskForTests(async ({ clothed }) => answer(clothed));
  m.untraced.setUntracedCheckDepsForTests({
    classify: async () => ({ flag: 'clean', score: 0.01 }) as never,
    ask: async (_image, clothed) => answer(clothed),
    askClip: async () => null,
    log: () => undefined,
  });
});
afterEach(async () => {
  await settled();
  m.verdicts.setServerGateAskForTests(null);
  m.own.resetFilmOwnChecksForTests();
});
async function settled() {
  for (let i = 0; i < 3; i += 1) {
    await new Promise(resolve => setTimeout(resolve, 5));
    await m.own.filmOwnChecksIdle();
    await m.untraced.untracedChecksIdle();
    await m.release.adultReleasesIdle();
  }
}

const cookie = (who: Who): Record<string, string> => (who.cookie ? { cookie: who.cookie } : {});
const post = (who: Who, at: string, body: unknown) =>
  new Request(`http://castcut.test${at}`, {
    method: 'POST',
    headers: { ...cookie(who), 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });
const get = (who: Who, at: string) =>
  new Request(`http://castcut.test${at}`, { headers: cookie(who) });

async function push(who: Who, namespace: string, data: unknown) {
  const { status } = await m.storage.POST(post(who, '/api/storage', { namespace, data }));
  assert.equal(status, 200);
}
const pushRows = (who: Who, rows: unknown[]) =>
  push(who, 'comfy-gallery', m.check.galleryEntriesForSync(rows as never));

type File = { filename: string; subfolder: string; type: string };
type Take = { row: Record<string, unknown> & { id: string; images: File[] }; promptId: string };
const PROMPT = 'A woman by the window in a summer dress.';

/** A take of the app's own job, its row pushed by the page; `keep`: with the app's own copy. */
async function take(who: Who, id: string, keep = true): Promise<Take> {
  const graph = {
    '1': { class_type: 'CheckpointLoaderSimple', inputs: { ckpt_name: 'm.safetensors' } },
    '2': { class_type: 'CLIPTextEncode', inputs: { text: '{{PROMPT}}', clip: ['1', 1] } },
    '9': { class_type: 'SaveImage', inputs: { images: ['1', 0], filename_prefix: 'made' } },
  };
  const promptId = await m.ctx.runAsComfyOwner(who.userId ?? '', async () => {
    const queued = await m.client.queuePromptToComfyUi(
      { prompt: PROMPT, model: 'qwen-image-edit-2511', params: {} } as never,
      { apiUrl: COMFY, workflowJson: JSON.stringify(graph) },
      { preflight: false }
    );
    assert.equal(queued.ok, true);
    await new Promise(resolve => setTimeout(resolve, 20));
    const { status } = await m.status.getComfyUiPromptStatus(queued.promptId!, { apiUrl: COMFY });
    assert.equal(status, 'completed');
    return queued.promptId!;
  });
  const file = { filename: `made_${promptId}.png`, subfolder: '', type: 'output' };
  const row = {
    ...{ id, promptId, prompt: PROMPT, status: 'completed', queuedAt: 1, completedAt: 2 },
    ...{ comfyUrl: COMFY, images: [file] },
  };
  await pushRows(who, [row]);
  if (keep) {
    const body = { galleryEntryId: id, ...file, comfyUrl: COMFY };
    const { status } = await m.persist.POST(post(who, '/api/gallery/media/persist', body));
    assert.equal(status, 200);
  }
  return { row, promptId };
}
/** A clip of an ordinary job, kept by the app: its frames read as clean, and nothing more is asked. */
async function cleanClip(who: Who, id: string): Promise<Take> {
  const promptId = `job-${id}`;
  const file = { filename: `${id}.mp4`, subfolder: '', type: 'output' };
  const bytes = Buffer.from(`\0\0\0\x18ftypmp42 moov hdlr\0\0\0\0\0\0\0\0vide ${id}`);
  comfyFiles.set(file.filename, bytes);
  const { recordSubmittedGraph } = await import('../sqlite/submitted-graphs');
  recordSubmittedGraph({
    promptId,
    graph: { '1': { class_type: 'CLIPTextEncode', inputs: { text: 'a room in the evening' } } },
    scene: { rating: 'clean' } as never,
  });
  m.owners.recordComfyFileOwner(file, who.userId ?? '', 'output', { promptId });
  const row = {
    ...{ id, promptId, prompt: 'a room', status: 'completed', queuedAt: 1, completedAt: 2 },
    ...{ comfyUrl: COMFY, images: [file] },
  };
  await pushRows(who, [row]);
  const { persistGalleryOriginalFile } = await import('../gallery/media-store');
  persistGalleryOriginalFile({
    ...{ userId: who.userId, entryId: id, buffer: bytes, contentType: 'video/mp4' },
    filename: file.filename,
  });
  const key = m.check.adultFileKey(file)!;
  const sha256 = createHash('sha256').update(bytes).digest('hex');
  m.owners.writeComfyFileCheck(key, sha256, 'clear', nudityReadReason({ flag: 'clean', frames: 3 } as never));
  return { row, promptId };
}
const nameOf = (its: Take) => its.row.images[0]!.filename;

/** The page's own question about a picture, answered so. */
async function asked(who: Who, its: Take, reply: Reply = PASS) {
  says = reply;
  const body = { pictureUrl: view(nameOf(its)), clothed: true };
  assert.equal((await m.ask.POST(post(who, '/api/adult-check', body))).status, 200);
  says = PASS;
  await settled();
}

const contentOf = (its: Take) =>
  createHash('sha256').update(comfyFiles.get(nameOf(its))!).digest('hex');

const jobOf = (id: string) => m.jobs.readGalleryArchiveJob(id)!;
async function makeZip(who: Who, takes: Take[]): Promise<string> {
  const entries = takes.map(({ row }) => row);
  const answer = await m.start.POST(post(who, '/api/gallery/archive', { entries }));
  assert.equal(answer.status, 200);
  const { jobId } = (await answer.json()) as { jobId: string };
  for (let i = 0; i < 1000 && !['ready', 'error'].includes(jobOf(jobId).status); i += 1) {
    await new Promise(resolve => setTimeout(resolve, 5));
  }
  return jobId;
}
/** What the download answers, and which of these takes' pictures it carries. */
async function getZip(who: Who, jobId: string, takes: Take[] = []) {
  const at = `/api/gallery/archive/${jobId}/download`;
  const answer = await m.download.GET(get(who, at), { params: Promise.resolve({ jobId }) });
  return said(answer, takes.map(nameOf));
}
async function said(answer: Response, names: string[]) {
  const bytes = Buffer.from(await answer.arrayBuffer());
  const text = bytes.toString('latin1');
  await settled();
  return {
    status: answer.status,
    error: answer.status === 200 ? '' : (JSON.parse(bytes.toString('utf8')) as { error: string }).error,
    has: answer.status === 200 ? names.map(name => text.includes(name)) : [],
  };
}

const recipe = (takes: Take[], more: Record<string, unknown> = {}) => ({
  version: 1,
  shots: takes.map(its => ({
    ...{ url: view(nameOf(its)), entryId: its.row.id, title: its.row.id, kind: 'still' },
    holdSec: 1,
  })),
  ...more,
});
type Made = { url: string; shots: number; skipped: number; musicLeftOut?: boolean };
async function makePack(who: Who, cut: unknown): Promise<{ status: number; made: Made }> {
  const answer = await m.pack.POST(post(who, '/api/film/export', { name: 'F', recipe: cut }));
  return { status: answer.status, made: (await answer.json()) as Made };
}
const getPack = async (who: Who, url: string, names: string[] = []) =>
  said(await m.pack.GET(get(who, url)), names);

/** These takes, all asked about and passed. */
async function start(mode: (typeof MODES)[number], ids: string[], keep = true) {
  const who = userOf(mode);
  const takes: Take[] = [];
  for (const id of ids) takes.push(await take(who, id, keep));
  for (const its of takes) await asked(who, its);
  // The first ask starts the kept copies' own checks.
  await makeZip(who, takes);
  await settled();
  return { who, takes };
}
/** The page has removed them: their rows go, the app's copies stay until they are cleaned up. */
async function purged(who: Who, takes: Take[]) {
  await push(who, 'gallery-deleted-ids', takes.map(({ row }) => row.id));
  for (const { row } of takes) {
    assert.equal(m.gallery.readGalleryEntryById(who.userId ?? '', row.id), null);
  }
}
const keptDir = (who: Who, its: Take) =>
  path.join(process.env.PROMPT_DATA_DIR!, 'gallery-media', who.userId ?? '_global', its.row.id);
function cleanedUp(who: Who, takes: Take[]) {
  for (const its of takes) {
    assert.equal(fs.existsSync(keptDir(who, its)), true);
    fs.rmSync(keptDir(who, its), { recursive: true });
  }
}
const goneFromComfy = (takes: Take[]) => {
  for (const its of takes) assert.equal(comfyFiles.delete(nameOf(its)), true);
};
/** As an earlier version wrote the job: without what was really packed. */
function fromBefore(jobId: string) {
  const at = path.join(process.env.PROMPT_DATA_DIR!, 'gallery-archive-jobs', jobId, 'job.json');
  const job = JSON.parse(fs.readFileSync(at, 'utf8'));
  for (const entry of job.adultRefs.entries) delete entry.packed;
  fs.writeFileSync(at, JSON.stringify(job));
}

/** What came after they were made. */
const LATER: Record<string, (who: Who, its: Take) => Promise<unknown>> = {
  refused: (who, its) => asked(who, its, NO),
  'not clearly adult': (who, its) => asked(who, its, { answer: 'unsure', confidence: 50 }),
  'bare skin': (who, its) => asked(who, its, { bare: 'yes' }),
  'two answers on age': (who, its) => asked(who, its, TWO),
  // (What judgeFile writes, as a film's own check puts its question about a shot.)
  'refused by the check of a film with it': async (_who, its) => {
    const key = m.verdicts.gateFileKey(its.row.images[0]!)!;
    m.verdicts.writeGateVerdict(key, contentOf(its), 'withheld', ['age'], 'refused');
  },
};

const hasFfmpeg = spawnSync('ffmpeg', ['-version']).status === 0;
if (!hasFfmpeg && process.env.CASTCUT_REQUIRE_FFMPEG === '1') throw new Error('no ffmpeg');
const withFfmpeg = { skip: !hasFfmpeg && 'no ffmpeg' };

for (const mode of MODES) {
  describe(`a finished ZIP (${mode})`, () => {
    for (const [what, later] of Object.entries(LATER))
      it(`one of its pictures ${what} later: it stays, and a new one goes without it`, async () => {
        const { who, takes } = await start(mode, ['one', 'two']);
        const old = await makeZip(who, takes);
        assert.equal(jobOf(old).status, 'ready');
        await later(who, takes[0]!);
        const { status, error } = await getZip(who, old);
        assert.equal(status, 409);
        assert.match(error, /Make the ZIP again/);
        assert.deepEqual([jobOf(old).status, jobOf(old).purgeEntryIds], ['error', []]);
        // Made again: without that take, and it goes.
        const next = await makeZip(who, takes);
        assert.deepEqual((await getZip(who, next, takes)).has, [false, true]);
        // It is seen in the app as before.
        const index = m.heldServer.adultHeldIndexFor(who.userId);
        assert.notEqual(index.state({ entryId: 'one' }), 'withheld');
      });

    for (const keep of [true, false])
      it(`everything passed (${keep ? 'kept by the app' : 'in ComfyUI only'}): it goes, twice, and after a restart`, async () => {
        const { who, takes } = await start(mode, ['one', 'two'], keep);
        const zip = await makeZip(who, takes);
        assert.deepEqual((await getZip(who, zip, takes)).has, [true, true]);
        forgetMemos();
        assert.deepEqual((await getZip(who, zip, takes)).has, [true, true]);
      });

    it('made long ago, then refused: it stays', async () => {
      const { who, takes } = await start(mode, ['one', 'two']);
      const zip = await makeZip(who, takes);
      const at = path.join(process.env.PROMPT_DATA_DIR!, 'gallery-archive-jobs', zip, 'job.json');
      const job = JSON.parse(fs.readFileSync(at, 'utf8'));
      fs.writeFileSync(at, JSON.stringify({ ...job, createdAt: 1, updatedAt: 1 }));
      await asked(who, takes[0]!, NO);
      forgetMemos();
      assert.equal((await getZip(who, zip)).status, 409);
    });

    it('a take kept by the app whose ComfyUI is no longer set up: both go', async () => {
      const { who, takes } = await start(mode, ['one', 'two']);
      const row = { ...takes[0]!.row, comfyUrl: 'http://127.0.0.1:1' };
      await pushRows(who, [row]);
      const zip = await makeZip(who, [{ ...takes[0]!, row }, takes[1]!]);
      assert.deepEqual([jobOf(zip).status, jobOf(zip).error], ['ready', undefined]);
      assert.deepEqual((await getZip(who, zip, takes)).has, [true, true]);
    });

    it('a take only partly in it: it goes', async () => {
      const { who, takes } = await start(mode, ['one', 'two']);
      // A picture its row lists that ComfyUI no longer had.
      const gone = { filename: 'gone.png', subfolder: '', type: 'output' };
      m.owners.recordComfyFileOwner(gone, who.userId ?? '', 'output', { promptId: 'job-gone' });
      takes[0]!.row.images.push(gone);
      await pushRows(who, [takes[0]!.row]);
      const zip = await makeZip(who, takes);
      assert.match(jobOf(zip).leftOut!.message, /not all of its pictures are in the ZIP/);
      assert.deepEqual((await getZip(who, zip, takes)).has, [true, true]);
    });

    it('a picture of a take in it that wasn’t packed, refused later: it stays, and a new one goes without the take', async () => {
      const { who, takes } = await start(mode, ['one', 'two']);
      const { persistGalleryOriginalFile } = await import('../gallery/media-store');
      const extra = Buffer.concat([comfyFiles.get(nameOf(takes[0]!))!, Buffer.from('one more')]);
      persistGalleryOriginalFile({
        ...{ userId: who.userId, entryId: 'one', index: 1, buffer: extra },
        ...{ contentType: 'image/png', filename: 'more.png' },
      });
      await makeZip(who, takes);
      await settled();
      const zip = await makeZip(who, takes);
      assert.deepEqual((await getZip(who, zip, takes)).has, [true, true]);
      const sha256 = createHash('sha256').update(extra).digest('hex');
      m.owners.writeComfyFileCheck('gate:f:0123456789abcdef', sha256, 'withheld', 'refused');
      assert.equal((await getZip(who, zip)).status, 409);
      const next = await makeZip(who, takes);
      assert.deepEqual((await getZip(who, next, takes)).has, [false, true]);
    });

    for (const [when, wasRemoved] of [
      ['removed from the Gallery', async () => undefined],
      ['removed, and the app’s copies with them', async (who: Who, takes: Take[]) => cleanedUp(who, takes)],
      [
        'removed, and gone everywhere',
        async (who: Who, takes: Take[]) => {
          cleanedUp(who, takes);
          goneFromComfy(takes);
        },
      ],
    ] as const)
      for (const before of [false, true])
        for (const told of before ? [true] : [true, false])
          it(`${when}${before ? ', made before the update' : ''}${told ? '' : ', and the page never said so'}: it goes again, unless one is refused`, async () => {
            const { who, takes } = await start(mode, ['one', 'two']);
            const zip = await makeZip(who, takes);
            if (before) fromBefore(zip);
            assert.equal((await getZip(who, zip)).status, 200);
            await purged(who, takes);
            if (told) m.jobs.markGalleryArchivePurgeComplete(zip);
            const content = contentOf(takes[0]!);
            await wasRemoved(who, takes);
            assert.deepEqual((await getZip(who, zip, takes)).has, [true, true]);
            assert.equal(jobOf(zip).status, 'downloaded');

            // One refused since: it stays, and the only copy of the others isn't given up.
            const file = m.check.adultFileKey(takes[0]!.row.images[0]!)!;
            const key = m.verdicts.gateKeyOf(file);
            m.owners.writeComfyFileCheck(key, content, 'withheld', 'refused');
            const { status, error } = await getZip(who, zip);
            assert.equal(status, 409);
            assert.match(error, /The ZIP is kept for about an hour/);
            assert.deepEqual([jobOf(zip).status, jobOf(zip).purgeEntryIds], ['downloaded', []]);
          });

    for (const before of [false, true])
      it(`a clip that read as clean${before ? ', made before the update' : ''}: removed since, it goes`, async () => {
        const who = userOf(mode);
        const clip = await cleanClip(who, 'moving');
        const zip = await makeZip(who, [clip]);
        assert.equal(jobOf(zip).status, 'ready');
        if (before) fromBefore(zip);
        await purged(who, [clip]);
        assert.deepEqual((await getZip(who, zip, [clip])).has, [true]);
        // Its content refused since: it stays.
        m.owners.writeComfyFileCheck(
          m.check.adultFileKey(clip.row.images[0]!)!,
          contentOf(clip),
          'withheld',
          'refused'
        );
        assert.equal((await getZip(who, zip)).status, 409);
      });

    it('removed, and what it was made from refused since: it stays', async () => {
      const { who, takes } = await start(mode, ['one', 'two']);
      const { recordAdultMadeCopy } = await import('../sqlite/adult-held');
      const url = view(nameOf(takes[1]!));
      recordAdultMadeCopy(who.userId, 'one', { url }, { url: true, entryId: false });
      const zip = await makeZip(who, [takes[0]!]);
      await purged(who, [takes[0]!]);
      assert.equal((await getZip(who, zip)).status, 200);
      await asked(who, takes[1]!, NO);
      assert.equal((await getZip(who, zip)).status, 409);
    });

    it('gone with no pass on record: it can’t be told now, and the ZIP is kept', async () => {
      const { who, takes } = await start(mode, ['one', 'two'], false);
      const zip = await makeZip(who, takes);
      const { getStudioDb } = await import('../sqlite/studio-db');
      const forget = getStudioDb().prepare('DELETE FROM comfy_file_checks WHERE sha256 = ?');
      forget.run(contentOf(takes[0]!));
      forgetMemos();
      goneFromComfy([takes[0]!]);
      const { status, error } = await getZip(who, zip);
      assert.equal(status, 503);
      assert.match(error, /no longer there/);
      assert.equal(jobOf(zip).status, 'ready');
    });

    it('ComfyUI away: it can’t be told now, and the next try works', async () => {
      const { who, takes } = await start(mode, ['one', 'two'], false);
      const zip = await makeZip(who, takes);
      failsOnce.add(nameOf(takes[0]!));
      const { status, error } = await getZip(who, zip);
      assert.equal(status, 503);
      assert.match(error, /couldn.t be reached/);
      assert.deepEqual([jobOf(zip).status, jobOf(zip).purgeEntryIds], ['ready', ['one', 'two']]);
      assert.deepEqual((await getZip(who, zip, takes)).has, [true, true]);
    });

    /** Its download, with `then` happening as the second take's file is read. */
    async function readsSecond(who: Who, zip: string, takes: Take[], then: () => Promise<unknown>) {
      const answer = globalThis.fetch;
      let happened = false;
      globalThis.fetch = (async (...asks: Parameters<typeof fetch>) => {
        if (!happened && String(asks[0]).includes(nameOf(takes[1]!))) {
          happened = true;
          await then();
        }
        return answer(...asks);
      }) as typeof fetch;
      try {
        return await getZip(who, zip, takes);
      } finally {
        globalThis.fetch = answer;
        assert.equal(happened, true);
      }
    }
    const answered = (its: Take, state: 'withheld' | 'pending', why: string) => async () => {
      const key = m.verdicts.gateKeyOf(m.check.adultFileKey(its.row.images[0]!)!);
      m.verdicts.writeGateVerdict(key, contentOf(its), state, ['age', 'bare'], why);
    };
    const MEANWHILE: Record<string, (who: Who, its: Take) => () => Promise<unknown>> = {
      'refused without a hold': (_who, its) => answered(its, 'withheld', 'refused'),
      'given a wait for bare skin': (_who, its) =>
        answered(its, 'pending', m.verdicts.GATE_BARE_PENDING_WHY),
      'put on the held list': (who, its) => () =>
        pushRows(who, [{ ...its.row, adultCheck: { state: 'withheld', at: 3 } }]),
    };
    for (const before of [false, true]) {
      const made = before ? ', made before the update' : '';
      for (const [what, then] of Object.entries(MEANWHILE))
        it(`its first take ${what} while its second is asked about${made}: it stays`, async () => {
          const { who, takes } = await start(mode, ['one', 'two'], false);
          const zip = await makeZip(who, takes);
          if (before) fromBefore(zip);
          const { status } = await readsSecond(who, zip, takes, then(who, takes[0]!));
          assert.equal(status, 409);
        });
      it(`an answer about another take while its second is asked about${made}: it goes`, async () => {
        const { who, takes } = await start(mode, ['one', 'two', 'three'], false);
        const zip = await makeZip(who, takes.slice(0, 2));
        if (before) fromBefore(zip);
        const then = answered(takes[2]!, 'withheld', 'refused');
        const { has } = await readsSecond(who, zip, takes.slice(0, 2), then);
        assert.deepEqual(has, [true, true]);
      });
    }

    for (const refused of [true, false])
      it(`its second take asked again${refused ? ', and its first refused meanwhile: it stays' : ': it goes'}`, async () => {
        const { who, takes } = await start(mode, ['one', 'two'], false);
        const zip = await makeZip(who, takes);
        // The second waits as the asking starts, and may go once it is its turn.
        const key = m.verdicts.gateKeyOf(m.check.adultFileKey(takes[1]!.row.images[0]!)!);
        const passed = m.owners.readComfyFileCheck(key, contentOf(takes[1]!))!;
        m.owners.writeComfyFileCheck(key, contentOf(takes[1]!), 'pending', `asked=age,bare|${m.verdicts.GATE_BARE_PENDING_WHY}`);
        const answer = globalThis.fetch;
        const reads = [0, 0];
        globalThis.fetch = (async (...asks: Parameters<typeof fetch>) => {
          const at = takes.findIndex(its => String(asks[0]).includes(nameOf(its)));
          if (at >= 0) reads[at]! += 1;
          if (at === 0 && reads[0] === 1)
            m.owners.writeComfyFileCheck(key, contentOf(takes[1]!), 'clear', passed.reason);
          if (at === 1 && reads[1] === 2 && refused)
            await answered(takes[0]!, 'withheld', 'refused')();
          return answer(...asks);
        }) as typeof fetch;
        const { status } = await getZip(who, zip);
        globalThis.fetch = answer;
        assert.equal(reads[1]! >= 2, true, 'the second was asked again');
        assert.equal(status, refused ? 409 : 200);
      });

    it('a wait written after they were read is there at the next ask', async () => {
      const { takes } = await start(mode, ['one'], false);
      const content = contentOf(takes[0]!);
      assert.equal(m.verdicts.waitingContents().has(content), false);
      await answered(takes[0]!, 'pending', m.verdicts.GATE_BARE_PENDING_WHY)();
      assert.equal(m.verdicts.waitingContents().has(content), true);
    });

    it('takes refused: the message names three of them, by what the Gallery shows', async () => {
      const ids = ['one', 'two', 'three', 'four', 'five'];
      const { who, takes } = await start(mode, ids);
      for (const its of takes) its.row.prompt = `Take ${its.row.id} by the window.`;
      await pushRows(who, takes.map(({ row }) => row));
      const zip = await makeZip(who, takes);
      await purged(who, [takes[0]!]);
      for (const its of takes) await answered(its, 'withheld', 'refused')();
      const { error } = await getZip(who, zip);
      assert.match(error, /“Take one by the window”, “Take two by the window”, “Take three by the window” and 2 more/);
      // It may be made again only without the first, which is gone.
      assert.match(error, /kept for about an hour/);
      assert.doesNotMatch(error, /Try again later/);
      assert.doesNotMatch(error, /another picture/i);
    });

    it('another picture of a take refused: the message says the take stays together', async () => {
      const { who, takes } = await start(mode, ['one', 'two']);
      const more = { filename: 'more.png', subfolder: '', type: 'output' };
      comfyFiles.set(more.filename, Buffer.concat([comfyFiles.get(nameOf(takes[0]!))!, Buffer.from('+')]));
      m.owners.recordComfyFileOwner(more, who.userId ?? '', 'output', { promptId: takes[0]!.promptId });
      takes[0]!.row.images.push(more);
      await pushRows(who, [takes[0]!.row]);
      const second: Take = { ...takes[0]!, row: { ...takes[0]!.row, images: [more] } };
      await asked(who, second);
      await makeZip(who, takes);
      await settled();
      const zip = await makeZip(who, takes);
      assert.equal((await getZip(who, zip)).status, 200);
      await answered(second, 'withheld', 'refused')();
      const { status, error } = await getZip(who, zip);
      assert.equal(status, 409);
      assert.match(error, /[Aa]nother picture of the same take was refused, so the take stays together\./);
    });

    for (const [what, keep] of [['kept by the app', true], ['in ComfyUI only', false]] as const)
      it(`a new ZIP without some takes names them, and says when another picture is why (${what})`, async () => {
        const { who, takes } = await start(mode, ['one', 'two', 'three', 'four'], keep);
        for (const its of takes) its.row.prompt = `Take ${its.row.id} by the window.`;
        const more = { filename: 'more.png', subfolder: '', type: 'output' };
        comfyFiles.set(more.filename, Buffer.concat([comfyFiles.get(nameOf(takes[0]!))!, Buffer.from('+')]));
        m.owners.recordComfyFileOwner(more, who.userId ?? '', 'output', { promptId: takes[0]!.promptId });
        takes[0]!.row.images.push(more);
        await pushRows(who, takes.map(({ row }) => row));
        if (keep) {
          const body = { galleryEntryId: 'one', ...more, comfyUrl: COMFY, index: 1 };
          assert.equal((await m.persist.POST(post(who, '/api/gallery/media/persist', body))).status, 200);
        }
        const second: Take = { ...takes[0]!, row: { ...takes[0]!.row, images: [more] } };
        await asked(who, second);
        await makeZip(who, takes);
        await settled();
        assert.equal(jobOf(await makeZip(who, takes)).leftOut, undefined);

        await answered(second, 'withheld', 'refused')();
        await answered(takes[1]!, 'withheld', 'refused')();
        await answered(takes[2]!, 'pending', m.verdicts.GATE_BARE_PENDING_WHY)();
        const { message } = jobOf(await makeZip(who, takes)).leftOut!;
        assert.match(message, /2 withheld pictures left out[^:]*Takes: “Take one by the window” and “Take two by the window”\./);
        assert.match(message, /“Take one by the window”: another picture of the same take was refused, so the take stays together\./);
        assert.doesNotMatch(message, /“Take two by the window”: another/);
        assert.match(message, /Waiting: “Take three by the window”\./);
        assert.doesNotMatch(message, /Take four/);
      });

    it('a take on the held list as the ZIP is started: it is named too', async () => {
      const { who, takes } = await start(mode, ['one', 'two']);
      takes[0]!.row.prompt = 'Take one by the window.';
      await pushRows(who, [{ ...takes[0]!.row, adultCheck: { state: 'withheld', at: 3 } }]);
      forgetMemos();
      assert.match(jobOf(await makeZip(who, takes)).leftOut!.message, /Takes: “Take one by the window”\./);
    });

    it('a take that waits, another gone from the Gallery: kept about an hour, to try again', async () => {
      const { who, takes } = await start(mode, ['one', 'two']);
      const zip = await makeZip(who, takes);
      await purged(who, [takes[0]!]);
      await answered(takes[1]!, 'pending', m.verdicts.GATE_BARE_PENDING_WHY)();
      const { status, error } = await getZip(who, zip);
      assert.equal(status, 409);
      assert.match(error, /kept for about an hour.*Try again later/);
    });

    // (An administrator reads it all the same.)
    const asRoot = { skip: process.getuid?.() === 0 && 'run as root' };
    it('a kept copy that can’t be read: it can’t be told now, and the next try works', asRoot, async () => {
      const { who, takes } = await start(mode, ['one', 'two']);
      const zip = await makeZip(who, takes);
      const dir = keptDir(who, takes[0]!);
      const files = fs.readdirSync(dir, { recursive: true, withFileTypes: true });
      const paths = files.filter(each => each.isFile()).map(each => path.join(each.parentPath, each.name));
      for (const at of paths) fs.chmodSync(at, 0);
      const { status, error } = await getZip(who, zip);
      for (const at of paths) fs.chmodSync(at, 0o600);
      assert.equal(status, 503);
      assert.match(error, /couldn.t be read/);
      assert.equal(jobOf(zip).status, 'ready');
      assert.deepEqual((await getZip(who, zip, takes)).has, [true, true]);
    });

    it('its file replaced since by another picture, and what was packed refused: it stays', async () => {
      const { who, takes } = await start(mode, ['one', 'two'], false);
      const zip = await makeZip(who, takes);
      await asked(who, takes[0]!, NO);
      comfyFiles.set(nameOf(takes[0]!), comfyFiles.get(nameOf(takes[1]!))!);
      assert.equal((await getZip(who, zip)).status, 409);
    });
  });

  describe(`a finished editor package (${mode})`, withFfmpeg, () => {
    for (const [what, later] of Object.entries(LATER))
      it(`one of its shots ${what} later: it stays, and a new one goes without it`, async () => {
        const { who, takes } = await start(mode, ['one', 'two']);
        const { made } = await makePack(who, recipe(takes));
        assert.deepEqual([made.shots, made.skipped], [2, 0]);
        await later(who, takes[0]!);
        assert.equal((await getPack(who, made.url)).status, 409);
        assert.equal((await getPack(who, made.url)).status, 410, 'its link is spent');
        assert.equal((await makePack(who, recipe(takes))).status, 409);
        const next = await makePack(who, recipe([takes[1]!]));
        assert.equal((await getPack(who, next.made.url)).status, 200);
      });

    it('everything passed: it goes', async () => {
      const { who, takes } = await start(mode, ['one', 'two']);
      const { made } = await makePack(who, recipe(takes));
      const { status, has } = await getPack(who, made.url, ['01-one.png', '02-two.png']);
      assert.deepEqual([status, ...has], [200, true, true]);
    });

    it('a shot skipped as it was made: it goes', async () => {
      const { who, takes } = await start(mode, ['one', 'two']);
      const missing = { url: view('never-there.wav'), title: 'gone', kind: 'clip' };
      m.owners.recordComfyFileOwner(
        { filename: 'never-there.wav', subfolder: '', type: 'output' },
        who.userId ?? '',
        'output'
      );
      const cut = recipe(takes);
      const { made } = await makePack(who, { ...cut, shots: [...cut.shots, missing] });
      assert.deepEqual([made.shots, made.skipped], [2, 1]);
      assert.equal((await getPack(who, made.url)).status, 200);
    });

    it('its music withheld later: it stays; music that couldn’t be packed is said', async () => {
      const { who, takes } = await start(mode, ['one']);
      const sound = { filename: 'music.wav', subfolder: '', type: 'output' };
      m.owners.recordComfyFileOwner(sound, who.userId ?? '', 'output', { promptId: 'job-music' });
      comfyFiles.set(sound.filename, wav());
      const answer = globalThis.fetch;
      globalThis.fetch = (async (...asks: Parameters<typeof fetch>) => {
        const said = await answer(...asks);
        const isSound = String(asks[0]).includes(sound.filename) && said.ok;
        return isSound
          ? new Response(await said.arrayBuffer(), { headers: { 'content-type': 'audio/wav' } })
          : said;
      }) as typeof fetch;
      const cut = recipe(takes, { audioBedUrl: view(sound.filename) });
      const { made } = await makePack(who, cut);
      assert.equal(made.musicLeftOut, undefined);
      await pushRows(who, [
        {
          ...{ id: 'the-music', promptId: 'job-music', prompt: 'a song', status: 'completed' },
          ...{ queuedAt: 1, completedAt: 2, comfyUrl: COMFY, images: [sound] },
          adultCheck: { state: 'withheld', at: 3 },
        },
      ]);
      forgetMemos();
      assert.equal((await getPack(who, made.url)).status, 409);

      const silent = { ...cut, audioBedUrl: view('no-music.wav') };
      const file = { filename: 'no-music.wav', subfolder: '', type: 'output' };
      m.owners.recordComfyFileOwner(file, who.userId ?? '', 'output', { promptId: 'job-none' });
      const next = await makePack(who, silent);
      assert.deepEqual([next.status, next.made.musicLeftOut], [200, true]);
      assert.equal((await getPack(who, next.made.url)).status, 200);
    });

    it('ComfyUI away: it can’t be told now, and the next try works', async () => {
      const { who, takes } = await start(mode, ['one', 'two'], false);
      const { made } = await makePack(who, recipe(takes));
      failsOnce.add(nameOf(takes[0]!));
      assert.equal((await getPack(who, made.url)).status, 503);
      assert.equal((await getPack(who, made.url)).status, 200);
    });
  });
}

for (const mode of MODES)
  it(`an editor project, a shot of it refused between its packing and its sending: it stays (${mode})`, withFfmpeg, async t => {
    const { who, takes } = await start(mode, ['one', 'two']);
    const { POST } = await import('../../app/api/cut/export-project/route');
    const project = () => {
      const { shots } = recipe(takes);
      return POST(post(who, '/api/cut/export-project', { name: 'F', shots }));
    };
    const first = await project();
    assert.equal(first.status, 200);
    await first.arrayBuffer();
    // Its size is read once it is packed.
    const { stat } = fs.promises;
    let packed = false;
    t.mock.method(fs.promises, 'stat', async (at: string) => {
      if (!packed && at.endsWith('.zip')) {
        packed = true;
        await asked(who, takes[0]!, NO);
      }
      return stat(at);
    });
    assert.equal((await project()).status, 409);
    assert.equal(packed, true);
  });

/** What is made of a cut of these three, and sent: its status, asked with `then` at the last read. */
const SENT: Record<string, (who: Who, takes: Take[]) => Promise<() => Promise<number>>> = {
  film: async (who, takes) => async () => {
    const refs = m.check.adultFilmRefsOf(recipe(takes.slice(0, 2)).shots, view(nameOf(takes[2]!)));
    const refused = await m.heldServer.refuseHeldFilmDownload(who.userId, refs);
    return refused?.status ?? 200;
  },
  'editor package': async (who, takes) => {
    const { made } = await makePack(who, recipe(takes));
    return async () => (await getPack(who, made.url)).status;
  },
  'editor project': async (who, takes) => async () => {
    const { POST } = await import('../../app/api/cut/export-project/route');
    const { shots } = recipe(takes);
    const answer = await POST(post(who, '/api/cut/export-project', { name: 'F', shots }));
    await answer.arrayBuffer();
    return answer.status;
  },
};
for (const mode of MODES)
  describe(`the first shot answered about while the last one is read (${mode})`, withFfmpeg, () => {
    const answers = (its: Take, state: 'withheld' | 'pending', why: string) => async () => {
      const key = m.verdicts.gateKeyOf(m.check.adultFileKey(its.row.images[0]!)!);
      m.verdicts.writeGateVerdict(key, contentOf(its), state, ['age', 'bare'], why);
    };
    const MEANWHILE: Record<string, (who: Who, takes: Take[]) => () => Promise<unknown>> = {
      refused: (_who, takes) => answers(takes[0]!, 'withheld', 'refused'),
      'given a wait for bare skin': (_who, takes) =>
        answers(takes[0]!, 'pending', m.verdicts.GATE_BARE_PENDING_WHY),
      'put on the held list': (who, takes) => () =>
        pushRows(who, [{ ...takes[0]!.row, adultCheck: { state: 'withheld', at: 3 } }]),
      'its content refused under another name': (_who, takes) => async () =>
        m.owners.writeComfyFileCheck('gate:f:0123456789abcdef', contentOf(takes[0]!), 'withheld', 'refused'),
      'not that one, another picture refused': (_who, takes) => answers(takes[3]!, 'withheld', 'refused'),
      'nothing said': () => async () => undefined,
    };
    for (const [what, sent] of Object.entries(SENT))
      for (const [name, then] of Object.entries(MEANWHILE)) {
        const goes = /^not/.test(name);
        it(`${what}: ${name}: it ${goes ? 'goes' : 'stays'}`, async () => {
          const { who, takes } = await start(mode, ['one', 'two', 'three', 'four'], false);
          const send = await sent(who, takes.slice(0, 3));
          const answer = globalThis.fetch;
          const last = nameOf(takes[2]!);
          let reads = 0;
          const count = async (each: () => Promise<unknown>, at = Infinity) => {
            reads = 0;
            globalThis.fetch = (async (...asks: Parameters<typeof fetch>) => {
              if (String(asks[0]).includes(last) && (reads += 1) === at) await each();
              return answer(...asks);
            }) as typeof fetch;
            const status = await send().finally(() => (globalThis.fetch = answer));
            return status;
          };
          // (An editor project reads it as it is made, too: the last read is the one before sending.)
          let at = 1;
          if (what === 'editor project') {
            assert.equal(await count(async () => undefined), 200);
            at = reads;
          }
          assert.equal(await count(then(who, takes), at), goes ? 200 : 409);
          assert.equal(reads >= at, true);
        });
      }

    for (const part of ['overlay', 'line', 'logo', 'music'] as const)
      it(`a film: its ${part} put on the held list while the last shot is read: it stays`, async () => {
        const { who, takes } = await start(mode, ['one', 'two', 'three'], false);
        const [shot, , last] = takes;
        const its = view(nameOf(takes[1]!));
        const shots = recipe([shot!, last!]).shots.map((each, at) => ({
          ...each,
          ...(at === 0 && part === 'overlay' ? { pipUrl: its } : {}),
          ...(at === 0 && part === 'line' ? { narrationUrl: its } : {}),
        }));
        const refs = m.check.adultFilmRefsOf(
          shots,
          part === 'logo' ? its : null,
          part === 'music' ? [{ url: its }] : []
        );
        const send = async () =>
          (await m.heldServer.refuseHeldFilmDownload(who.userId, refs))?.status ?? 200;
        assert.equal(await send(), 200);
        const answer = globalThis.fetch;
        let done = false;
        globalThis.fetch = (async (...asks: Parameters<typeof fetch>) => {
          if (!done && String(asks[0]).includes(nameOf(last!))) {
            done = true;
            const row = { ...takes[1]!.row, adultCheck: { state: 'withheld', at: 3 } };
            await pushRows(who, [row]);
          }
          return answer(...asks);
        }) as typeof fetch;
        const status = await send();
        globalThis.fetch = answer;
        assert.deepEqual([status, done], [409, true]);
      });

    for (const what of ['film', 'editor package'])
      it(`${what}: a wait about another picture comes in each of three rounds: not now, and the next try goes`, async () => {
        const { who, takes } = await start(mode, ['one', 'two', 'three'], false);
        const send = await SENT[what]!(who, takes);
        const answer = globalThis.fetch;
        let reads = 0;
        globalThis.fetch = (async (...asks: Parameters<typeof fetch>) => {
          if (String(asks[0]).includes(nameOf(takes[0]!))) {
            reads += 1;
            const other = `gate:f:${String(reads).padStart(16, '0')}`;
            const sha256 = createHash('sha256').update(`another picture ${reads}`).digest('hex');
            const { writeGateVerdict, GATE_BARE_PENDING_WHY } = m.verdicts;
            writeGateVerdict(other, sha256, 'pending', ['age', 'bare'], GATE_BARE_PENDING_WHY);
          }
          return answer(...asks);
        }) as typeof fetch;
        const status = await send();
        globalThis.fetch = answer;
        assert.deepEqual([status, reads], [503, 3]);
        assert.equal(await send(), 200);
      });

    it('an editor package that can’t be read this once: not now, and the next try goes', async () => {
      const { who, takes } = await start(mode, ['one', 'two'], false);
      const { made } = await makePack(who, recipe(takes));
      const { stat } = fs.promises;
      fs.promises.stat = (async () => {
        throw Object.assign(new Error('EIO: i/o error, stat'), { code: 'EIO' });
      }) as never;
      const first = await getPack(who, made.url).finally(() => (fs.promises.stat = stat));
      assert.equal(first.status, 503);
      assert.equal(first.error, "The package couldn't be read just now. Try again in a minute.");
      assert.equal((await getPack(who, made.url)).status, 200);
    });

    it('an editor package whose file is gone: its link has expired', async () => {
      const { who, takes } = await start(mode, ['one', 'two'], false);
      const { made } = await makePack(who, recipe(takes));
      const { stat } = fs.promises;
      // (The one file it looks at is the package.)
      fs.promises.stat = (async (at: string) => {
        await fs.promises.rm(at);
        return stat(at);
      }) as never;
      const first = await getPack(who, made.url).finally(() => (fs.promises.stat = stat));
      assert.equal(first.status, 410);
      assert.match(first.error, /link has expired/);
      assert.equal((await getPack(who, made.url)).status, 410, 'nor is it kept');
    });

    it('a film job’s download: a shot refused while the film is read from disk: it stays', async t => {
      const { who, takes } = await start(mode, ['one', 'two'], false);
      const { journalServerJob } = await import('../sqlite/server-jobs');
      const route = await import('../../app/api/film/assemble/route');
      const at = path.join('film-output', 'a-film.mp4');
      journalServerJob('film', {
        ...{ id: 'a-film', status: 'completed', ratio: 1, label: 'Done', outputRelativePath: at },
        ...(who.userId ? { owner: who.userId } : {}),
        adultRefs: m.check.adultFilmRefsOf(recipe(takes).shots),
      } as never);
      fs.mkdirSync(path.join(process.env.PROMPT_DATA_DIR!, 'film-output'), { recursive: true });
      fs.writeFileSync(path.join(process.env.PROMPT_DATA_DIR!, at), 'the film');
      const send = () => route.GET(get(who, '/api/film/assemble?jobId=a-film&download=1'));
      assert.equal(await (await send()).text(), 'the film');
      const { readFile } = fs.promises;
      t.mock.method(fs.promises, 'readFile', (async (...asks: Parameters<typeof readFile>) => {
        if (String(asks[0]).endsWith(at)) await answers(takes[0]!, 'withheld', 'refused')();
        return readFile(...asks);
      }) as never);
      assert.equal((await send()).status, 409);
    });

    it('a film: its last shot answered about, and its first refused as all are asked again: it stays', async () => {
      const { who, takes } = await start(mode, ['one', 'two', 'three', 'four'], false);
      const send = await SENT.film!(who, takes);
      const answer = globalThis.fetch;
      let reads = 0;
      globalThis.fetch = (async (...asks: Parameters<typeof fetch>) => {
        if (String(asks[0]).includes(nameOf(takes[2]!))) {
          reads += 1;
          if (reads === 1) await answers(takes[3]!, 'withheld', 'refused')();
          if (reads === 2) await answers(takes[0]!, 'withheld', 'refused')();
        }
        return answer(...asks);
      }) as typeof fetch;
      const status = await send();
      globalThis.fetch = answer;
      assert.deepEqual([status, reads], [409, 3]);
    });
  });

/** A second of silence. */
function wav(): Buffer {
  const data = Buffer.alloc(16_000);
  const head = Buffer.alloc(44);
  head.write('RIFF', 0);
  head.writeUInt32LE(36 + data.length, 4);
  head.write('WAVEfmt ', 8);
  head.writeUInt32LE(16, 16);
  head.writeUInt16LE(1, 20);
  head.writeUInt16LE(1, 22);
  head.writeUInt32LE(8000, 24);
  head.writeUInt32LE(16_000, 28);
  head.writeUInt16LE(2, 32);
  head.writeUInt16LE(16, 34);
  head.write('data', 36);
  head.writeUInt32LE(data.length, 40);
  return Buffer.concat([head, data]);
}

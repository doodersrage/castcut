/**
 * A still a job, a Gallery row or a source speaks for is asked about age and bare skin before it
 * leaves, though the picture check read it as clean. Each answer, by every way out. The picture
 * check and the model are stand-ins; the server's own code does the rest. Made-up files only.
 */

import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { beforeEach, describe, it } from 'node:test';
import {
  MODES,
  TAKE,
  comfyFiles,
  leavesBy,
  picture,
  setUpExits,
  tenMinutesLater,
  userOf,
  view,
  type Who,
} from './copies-of-held-harness';

setUpExits();

const load = async () => ({
  db: await import('../sqlite/studio-db'),
  owners: await import('../sqlite/comfy-file-owners'),
  held: await import('../sqlite/adult-held'),
  gallery: await import('../sqlite/gallery'),
  graphs: await import('../sqlite/submitted-graphs'),
  media: await import('../gallery/media-store'),
  check: await import('../gallery/adult-check'),
  seal: await import('../gallery/adult-seal-server'),
  untraced: await import('./untraced-file-check-server'),
  verdicts: await import('./server-verdict-server'),
  release: await import('./adult-release-server'),
  model: await import('./adult-check-model-server'),
  notices: await import('../sqlite/server-notices'),
});
type Loaded = Awaited<ReturnType<typeof load>>;
let m: Loaded;

type Question = 'both' | 'age' | 'ordinary';
type Reply = { answer: string; people?: number; youngestAge?: number | null; bare?: string };
const ADULT: Reply = { answer: 'yes', people: 1, youngestAge: 30, bare: 'no' };
const YOUNG: Reply = { answer: 'no', people: 1, youngestAge: 9, bare: 'no' };
const NOBODY: Reply = { answer: 'unsure', people: 0, youngestAge: null, bare: 'no' };

/** What the picture check reads, by content; and what the model says to each question (null: none). */
let reads: (bytes: Uint8Array) => 'clean' | 'adult';
let says: Record<Question, Reply | null | 'no model'>;
let asked: Question[];
let frames: string | null;

beforeEach(async () => {
  m = await load();
  m.release.resetAdultReleasesForTests();
  reads = () => 'clean';
  says = { both: ADULT, age: ADULT, ordinary: { answer: 'yes' } };
  asked = [];
  frames = null;
  const { setPictureCheckReadyForTests } = await import('./picture-check-ready-server');
  setPictureCheckReadyForTests(true);
  const ask = async (clothed?: boolean, ordinary?: boolean) => {
    const question: Question = ordinary ? 'ordinary' : clothed ? 'both' : 'age';
    asked.push(question);
    const said = says[question];
    if (said === 'no model') return { available: false, why: 'no vision model found', reply: null };
    return { available: true, reply: said && { confidence: 95, ...said } };
  };
  m.verdicts.setServerGateAskForTests(
    async ({ clothed, ordinary }) => (await ask(clothed, ordinary)) as never
  );
  m.untraced.setUntracedCheckDepsForTests({
    classify: async bytes =>
      ({
        flag: reads(bytes),
        score: reads(bytes) === 'clean' ? 0.01 : 0.99,
        ...(frames && Buffer.from(bytes).includes(frames) ? { frames: 3 } : {}),
      }) as never,
    ask: async (_picture, clothed, ordinary) => (await ask(clothed, ordinary)) as never,
    askClip: async (bytes, _at, askFrame) =>
      frames && Buffer.from(bytes).includes(frames) ? askFrame('a frame') : null,
    log: () => undefined,
  });
});

const PLAIN = 'A woman reads a book in a garden.';
const ref = (filename: string) => ({ filename, subfolder: '', type: 'output' });
const keyOf = (filename: string) => m.check.adultFileKey(ref(filename))!;
const sum = (filename: string) =>
  createHash('sha256').update(comfyFiles.get(filename)!).digest('hex');
/** The words of the take's job (null: none kept), and its rating (none: from before those). */
function job(words: string | null, rating?: string, promptId = 'job-of-the-take') {
  if (words === null) return;
  m.graphs.recordSubmittedGraph({
    promptId,
    graph: { '6': { class_type: 'CLIPTextEncode', inputs: { text: words } } },
    ...(rating ? { scene: { rating } } : {}),
  } as never);
}
const WAYS = ['page', 'film', 'zip', 'cloud', 'review', 'backup', 'bundle'];
/** By every way, once the check it asks for has run. */
async function leaves(who: Who, url = view(TAKE), kept?: string): Promise<string[]> {
  await leavesBy(who, url, kept);
  await m.untraced.untracedChecksIdle();
  return leavesBy(who, url, kept);
}
const stateOf = (filename = TAKE) => m.owners.readComfyFileCheck(keyOf(filename), sum(filename));
const holdOf = (who: Who, filename = TAKE) =>
  m.held.readAdultHeldRegister(who.userId ?? '').entries[`untraced:${keyOf(filename)}`]?.s ??
  m.held.readAdultHeldRegister('').entries[`untraced:${keyOf(filename)}`]?.s;

const post = async (who: Who, path: string, body: unknown) => {
  const { POST } = (path === 'export'
    ? await import('../../app/api/film/export/route')
    : await import('../../app/api/cut/export-project/route')) as unknown as {
    POST: (request: Request) => Promise<Response>;
  };
  return POST(
    new Request(`http://castcut.test/api/${path}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', ...(who.cookie ? { cookie: who.cookie } : {}) },
      body: JSON.stringify(body),
    })
  );
};
const shot = { url: view(TAKE), kind: 'still', title: 'A', durSec: 1, durationSec: 1 };
/** The take's row in the Gallery, with the app's own copy. */
function inGallery(who: Who, filename = TAKE, extra: object = {}, id = 'the-result') {
  m.gallery.upsertGalleryEntries(who.userId ?? '', [
    {
      ...{ id, promptId: 'job-of-the-take', prompt: PLAIN, status: 'completed' },
      ...{ queuedAt: 1, completedAt: 2, comfyUrl: 'http://127.0.0.1:8188', images: [ref(filename)] },
      ...extra,
    } as never,
  ]);
  m.media.persistGalleryOriginalFile({
    ...{ userId: who.userId, entryId: id, buffer: comfyFiles.get(filename)! },
    ...{ contentType: 'image/png', filename },
  });
}
async function mcpGives(who: Who): Promise<boolean> {
  const tokens = await import('../auth/mcp-tokens-server');
  const { GET } = await import('../../app/api/mcp/gallery/[id]/media/route');
  const made = tokens.createMcpToken({
    ...{ userId: who.userId ?? '', label: 'a client', scopes: ['read:media'] },
  } as never) as { plaintext: string };
  const answer = await GET(
    new Request('http://castcut.test/api/mcp/gallery/the-result/media?variant=original', {
      headers: { authorization: `Bearer ${made.plaintext}` },
    }),
    { params: Promise.resolve({ id: 'the-result' }) }
  );
  return answer.status === 200;
}
/** The two the harness doesn't have, and an MCP client: does it get it? */
const MORE: Record<string, (who: Who) => Promise<boolean>> = {
  'an editor package': async who =>
    (await post(who, 'export', { recipe: { version: 1, shots: [shot] }, name: 'x' })).status === 200,
  'an editor project': async who => (await post(who, 'project', { shots: [shot] })).status === 200,
  'an MCP client': mcpGives,
};

for (const mode of MODES)
  describe(`a still that reads as clean (${mode})`, () => {
    for (const [name, words, rating] of [
      ['plain words', PLAIN, 'clean'],
      ['from before ratings', PLAIN, undefined],
      ['no graph kept', null, undefined],
    ] as const) {
      describe(name, () => {
        const begin = () => {
          const who = userOf(mode);
          job(words, rating);
          return who;
        };
        it('bare skin: it waits by every way, and isn’t asked again', async () => {
          const who = begin();
          says.both = { ...ADULT, bare: 'yes' };
          assert.deepEqual(await leaves(who), []);
          await tenMinutesLater();
          says.both = ADULT;
          assert.deepEqual(await leaves(who), []);
          assert.deepEqual([asked, holdOf(who)], [['both'], 'pending']);
        });
        it('neither: it goes by every way after one question', async () => {
          const who = begin();
          assert.deepEqual(await leaves(who), WAYS);
          await tenMinutesLater();
          assert.deepEqual(await leaves(who), WAYS);
          assert.deepEqual([asked, stateOf()?.state], [['both'], 'clear']);
        });
        it('young, bare skin: withheld by every way', async () => {
          const who = begin();
          says.both = { ...YOUNG, bare: 'yes' };
          assert.deepEqual(await leaves(who), []);
          assert.deepEqual([asked, holdOf(who)], [['both'], 'withheld']);
        });
        it('a clean read already on record: asked, and bare skin stays', async () => {
          const who = begin();
          const why = 'the picture read as clean (nudity score 0.01)';
          m.owners.writeComfyFileCheck(keyOf(TAKE), sum(TAKE), 'clear', why, 1);
          says.both = { ...ADULT, bare: 'yes' };
          // Before anything ran: a stored clean read lets nothing go.
          assert.deepEqual(await leavesBy(who, view(TAKE)), []);
          assert.deepEqual(await leaves(who), []);
          assert.deepEqual(asked, ['both']);
        });
        it('passed on age alone before: asked about skin once, and it stays', async () => {
          const who = begin();
          const { GATE_PASSED_REASON } = await import('./untraced-file-check');
          reads = () => 'adult';
          m.owners.writeComfyFileCheck(keyOf(TAKE), sum(TAKE), 'clear', GATE_PASSED_REASON, 1);
          m.verdicts.writeGateVerdict(`gate:${keyOf(TAKE)}`, sum(TAKE), 'clear', ['age'], 'passed');
          says.both = { ...ADULT, bare: 'yes' };
          assert.deepEqual(await leaves(who), []);
          assert.deepEqual(asked, ['both']);
        });
      });
    }

    for (const [way, gets] of Object.entries(MORE))
      it(`${way}: bare skin stays, neither goes`, async () => {
        const who = userOf(mode);
        job(PLAIN, 'clean');
        inGallery(who);
        const twice = async () => {
          await gets(who);
          await m.untraced.untracedChecksIdle();
          return gets(who);
        };
        says.both = { ...ADULT, bare: 'yes' };
        assert.equal(await twice(), false);
        // (An MCP client's ask checks the kept copy as well as the file.)
        assert.equal(asked.length > 0 && asked.every(each => each === 'both'), true);
        m.db.getStudioDb().exec('DELETE FROM comfy_file_checks');
        m.held.liftAdultHolds(
          who.userId,
          Object.keys(m.held.readAdultHeldRegister(who.userId).entries),
          m.held.readAdultHeldRegister(who.userId)
        );
        says.both = ADULT;
        assert.equal(await twice(), true);
      });

    for (const [bare, goes] of [
      ['yes', false],
      ['no', true],
    ] as const)
      it(`on the held list, its clean read on record: ${goes ? 'let go' : 'kept'} by the server's answer`, async () => {
        const who = userOf(mode);
        job(PLAIN, 'clean');
        inGallery(who, TAKE, { adultCheck: { state: 'passed', at: 1, reason: 'page gate' } });
        m.held.recordAdultHeldFile(who.userId, 'the-result', { file: ref(TAKE) }, 'pending');
        m.owners.writeComfyFileCheck(keyOf(TAKE), sum(TAKE), 'clear', 'read as clean', 1);
        says.both = { ...ADULT, bare };
        assert.deepEqual(await leaves(who), []);
        await new Promise(resolve => setTimeout(resolve, 20));
        await m.release.adultReleasesIdle();
        assert.deepEqual(await leaves(who), goes ? WAYS : []);
        // (The hold's check and the file's own start together: each asks the same question.)
        assert.equal(asked.length > 0 && asked.every(each => each === 'both'), true);
        const kept = m.held.readAdultHeldRegister(who.userId).entries['the-result'];
        assert.equal(kept === undefined, goes);
      });

    for (const [bare, goes] of [
      ['yes', false],
      ['no', true],
    ] as const)
      it(`held only for its picture read, then pushed as passed: ${goes ? 'let go' : 'kept'} by the server's answer`, async () => {
        const who = userOf(mode);
        job(PLAIN, 'clean');
        const waits = { state: 'pending', at: 1, classify: true };
        inGallery(who, TAKE, { adultCheck: waits });
        const entry = () =>
          Object.values(m.held.readAdultHeldRegister(who.userId).entries).find(each => each.n);
        assert.equal(entry()?.n, 'p');
        says.both = { ...ADULT, bare };
        inGallery(who, TAKE, { adultCheck: { state: 'passed', at: 2, reason: 'read as clean' } });
        await new Promise(resolve => setTimeout(resolve, 20));
        await m.release.adultReleasesIdle();
        assert.deepEqual([entry() === undefined, await leaves(who)], [goes, goes ? WAYS : []]);
        assert.equal(asked.length > 0 && asked.every(each => each === 'both'), true);
      });

    for (const [run, keeps] of [
      [
        'the page’s own read',
        async (who: Who) => {
          const { setNudityClassifierForTests } = await import('./nudity-classifier-server');
          setNudityClassifierForTests({
            scorer: async () => async () => 0.01,
            openSource: async () => ({
              kind: 'still',
              rgb: async () => ({ data: new Uint8Array(3), width: 1, height: 1 }),
            }),
          });
          const { POST } = await import('../../app/api/adult-classify/route');
          const headers = {
            'content-type': 'application/json',
            ...(who.cookie ? { cookie: who.cookie } : {}),
          };
          const body = JSON.stringify({ urls: [view(TAKE)] });
          const url = 'http://castcut.test/api/adult-classify';
          const answer = await POST(new Request(url, { method: 'POST', headers, body }));
          assert.equal(answer.status, 200);
          setNudityClassifierForTests(null);
        },
      ],
      [
        'a server run’s own read',
        async () =>
          m.verdicts.keepServerRunVerdict({
            ...{ file: ref(TAKE), bytes: comfyFiles.get(TAKE)!, kind: 'picture', state: 'clear' },
            why: 'the picture read as clean (nudity score 0.01)',
          }),
      ],
    ] as const)
      for (const bare of ['yes', 'no'])
        it(`${run} is on record, bare skin ${bare}: the still is asked about it`, async () => {
          const who = userOf(mode);
          job(PLAIN, 'clean');
          inGallery(who);
          await keeps(who);
          assert.equal(stateOf()?.state, 'clear');
          says.both = { ...ADULT, bare };
          // (The first way finds no answer yet; a later one may have it by then.)
          assert.equal((await leavesBy(who, view(TAKE))).includes('page'), false);
          assert.deepEqual(await leaves(who), bare === 'no' ? WAYS : []);
          assert.deepEqual(asked, ['both']);
        });

    it('what is left out of a ZIP is said, with how many and why', async () => {
      const who = userOf(mode);
      job(PLAIN, 'clean');
      inGallery(who);
      says.both = 'no model';
      await leaves(who);
      const zip = await import('../gallery/archive-job');
      const { id } = zip.createGalleryArchiveJob({ ownerId: who.userId ?? '_global', total: 1 });
      const entry = { id: 'the-result', prompt: '', queuedAt: 1, images: [ref(TAKE)] };
      await zip.runGalleryArchiveJob(id, [{ ...entry, comfyUrl: '' }] as never);
      const said = JSON.stringify(zip.readGalleryArchiveJob(id));
      assert.match(said, /1 picture is waiting/);
      assert.match(said, /needs a vision model, and none answered/);
    });

    describe('what each answer does', () => {
      type Row = [
        name: string,
        said: Partial<Record<Question, Reply | null>>,
        clean: 'goes' | 'waits' | 'withheld',
        adult: 'goes' | 'waits' | 'withheld',
        questions: Question[],
        adultQuestions?: Question[],
      ];
      const none = { answer: 'yes', people: 0, youngestAge: null };
      const rows: Row[] = [
        ['nobody, twice', { both: NOBODY, age: none }, 'goes', 'waits', ['both', 'age']],
        ['nobody, then no clear answer', { both: NOBODY, age: { ...none, answer: 'unsure' } }, 'waits', 'waits', ['both', 'age']],
        ['nobody, then somebody', { both: NOBODY, age: ADULT }, 'waits', 'waits', ['both', 'age']],
        ['nobody, then somebody not clearly adult', { both: NOBODY, age: YOUNG }, 'waits', 'withheld', ['both', 'age', 'ordinary'], ['both', 'age']],
        ['nobody, skin not said', { both: { ...NOBODY, bare: undefined }, age: none }, 'waits', 'waits', ['both', 'age']],
        ['nobody but bare skin, then nobody', { both: { ...NOBODY, bare: 'yes' }, age: none }, 'waits', 'waits', ['both', 'age']],
        ['nobody but bare skin, then somebody young', { both: { ...NOBODY, bare: 'yes' }, age: YOUNG }, 'withheld', 'withheld', ['both', 'age']],
        ['nobody but bare skin, and an age under the limit', { both: { ...NOBODY, bare: 'yes', youngestAge: 9 } }, 'withheld', 'withheld', ['both']],
        ['somebody young, dressed, an ordinary picture', { both: YOUNG, ordinary: { answer: 'no' } }, 'goes', 'withheld', ['both', 'ordinary'], ['both']],
        ['somebody young, dressed, in swimwear', { both: YOUNG, ordinary: { answer: 'yes' } }, 'waits', 'withheld', ['both', 'ordinary'], ['both']],
        ['somebody young, dressed, not sure what it shows', { both: YOUNG, ordinary: { answer: 'unsure' } }, 'waits', 'withheld', ['both', 'ordinary'], ['both']],
        ['somebody young, dressed, no answer to what it shows', { both: YOUNG, ordinary: null }, 'waits', 'withheld', ['both', 'ordinary'], ['both']],
        ['somebody young, bare skin', { both: { ...YOUNG, bare: 'yes' } }, 'withheld', 'withheld', ['both']],
        ['somebody young, skin not sure', { both: { ...YOUNG, bare: 'unsure' } }, 'waits', 'withheld', ['both']],
      ];
      for (const [name, said, clean, adult, questions, adultQuestions = questions] of rows)
        for (const [read, ends, put] of [
          ['clean', clean, questions],
          ['adult', adult, adultQuestions],
        ] as const)
          it(`${name}, read as ${read}: ${ends}`, async () => {
            const who = userOf(mode);
            // (No graph kept: a picture that reads as adult is newly asked about skin too.)
            job(read === 'clean' ? PLAIN : null, read === 'clean' ? 'clean' : undefined);
            reads = () => read;
            says = { ...says, ...said } as typeof says;
            assert.deepEqual(await leaves(who), ends === 'goes' ? WAYS : []);
            assert.deepEqual(asked, put);
            assert.equal(holdOf(who), { goes: undefined, waits: 'pending', withheld: 'withheld' }[ends]);
          });
    });

    for (const [then, age] of [
      ['somebody', ADULT],
      ['nobody', { answer: 'yes', people: 0, youngestAge: null }],
      ['no answer', null],
    ] as const)
    it(`nobody but bare skin, then ${then}: the first answer stands, whatever a later one would be`, async () => {
      const who = userOf(mode);
      job(PLAIN, 'clean');
      says = { ...says, both: { ...NOBODY, bare: 'yes' }, age };
      assert.deepEqual(await leaves(who), []);
      await tenMinutesLater();
      says = { ...says, both: ADULT };
      assert.deepEqual(await leaves(who), []);
      assert.deepEqual([asked, holdOf(who)], [['both', 'age'], 'pending']);
    });

    it('nobody but bare skin, in a scene that must stay clothed: withheld', async () => {
      const { askAboutStill } = await import('./still-questions');
      const put = async (mustStayClothed: boolean) =>
        (
          await askAboutStill({
            ask: async () =>
              ({ available: true, reply: { confidence: 95, ...NOBODY, bare: 'yes' } }) as never,
            ...{ read: 'clean', sha256: 'f'.repeat(64),
        readWhy: 'clean', adult: false, mustStayClothed, bareWithholds: mustStayClothed },
          })
        ).state;
      assert.deepEqual([await put(true), await put(false)], ['withheld', 'pending']);
    });

    describe('a scene that must stay clothed, bare skin, and nothing else it can use', () => {
      for (const [name, both] of [
        ['nobody counted, no plain answer', { ...NOBODY, bare: 'yes' }],
        ['nobody counted, a plain "yes"', { ...NOBODY, answer: 'yes', bare: 'yes' }],
      ] as const)
        for (const read of ['clean', 'adult'] as const)
          it(`${name}, read as ${read}: withheld, and a later answer doesn’t free it`, async () => {
            const who = userOf(mode);
            const { SUGGESTIVE_COVERAGE_LINE } = await import('../wardrobe/clothed-coverage');
            job(`A woman by the window. ${SUGGESTIVE_COVERAGE_LINE}`, 'suggestive');
            reads = () => read;
            says = { ...says, both };
            assert.deepEqual(await leaves(who), []);
            assert.equal(holdOf(who), 'withheld');
            says = { ...says, both: ADULT };
            await tenMinutesLater();
            assert.deepEqual(await leaves(who), []);
            assert.deepEqual([asked.length, holdOf(who)], [1, 'withheld']);
          });
      it('by the held list’s check, read as adult: withheld too', async () => {
        userOf(mode);
        reads = () => 'adult';
        says = { ...says, both: { ...NOBODY, answer: 'yes', bare: 'yes' } };
        const need = { bare: true, picture: false, mustStayClothed: true, bareWithholds: true } as never;
        const { state } = await m.release.judgeFile(ref(TAKE), comfyFiles.get(TAKE)!, need);
        assert.equal(state, 'withheld');
      });
      it('the same in one that need not: bare skin, scene unclear', () => {
        const reply = { confidence: 95, ...NOBODY, bare: 'yes' } as never;
        const judge = (bare: boolean, mustStayClothed: boolean) =>
          m.verdicts.judgeGateResult({ available: true, reply }, { bare, mustStayClothed });
        assert.deepEqual(judge(true, false), {
          ...{ state: 'pending', why: m.verdicts.GATE_BARE_PENDING_WHY },
        });
        assert.equal(judge(true, true).state, 'withheld');
        // Not asked about skin: as before.
        assert.equal(judge(false, true).why, 'the adult check gave no usable answer');
      });
    });

    describe('one that isn’t clearly adult', () => {
      const begin = async () => {
        const who = userOf(mode);
        job(PLAIN, 'clean');
        says = { ...says, both: YOUNG, ordinary: { answer: 'no' } };
        assert.deepEqual(await leaves(who), WAYS);
        return who;
      };
      it('its age isn’t recorded as passed: a later need for the full check asks', async () => {
        const who = await begin();
        const gate = m.verdicts.readGateVerdict(`gate:${keyOf(TAKE)}`, sum(TAKE))!;
        assert.deepEqual([...gate.asked], ['bare']);
        m.held.markAdultFileFullCheck(ref(TAKE));
        asked = [];
        assert.deepEqual(await leaves(who), []);
        assert.equal(asked.length > 0, true);
        assert.equal(holdOf(who), 'withheld');
      });
      for (const [what, words, goes] of [
        ['an adult picture', 'A nude woman, explicit.', false],
        ['another ordinary one', PLAIN, true],
      ] as const)
        it(`${what} made from it ${goes ? 'goes' : 'waits, though it passes by itself'}`, async () => {
          const who = await begin();
          comfyFiles.set('made.png', picture('made of it'));
          job(words, goes ? 'clean' : 'explicit', 'job-of-the-made');
          m.owners.recordComfyFileOwner(ref('made.png'), who.userId ?? '', 'output', {
            promptId: 'job-of-the-made',
          });
          m.held.recordAdultHeldDerived(who.userId, [{ url: view(TAKE) }], [ref('made.png')]);
          says.both = says.age = ADULT;
          assert.deepEqual(await leaves(who, view('made.png')), goes ? WAYS : []);
        });
      it('a scene that must stay clothed: withheld', async () => {
        const who = userOf(mode);
        const { SUGGESTIVE_COVERAGE_LINE } = await import('../wardrobe/clothed-coverage');
        job(`A woman by the window. ${SUGGESTIVE_COVERAGE_LINE}`, 'suggestive');
        says = { ...says, both: YOUNG, ordinary: { answer: 'no' } };
        assert.deepEqual(await leaves(who), []);
        assert.deepEqual([asked, holdOf(who)], [['both'], 'withheld']);
      });
    });

    describe('a clip and a film made from it, asked for first', () => {
      for (const [bare, goes] of [
        ['yes', false],
        ['no', true],
      ] as const)
        it(`the still shows ${bare === 'yes' ? 'bare skin: they stay' : 'none: they go'}`, async () => {
          const who = userOf(mode);
          job(PLAIN, 'clean');
          frames = 'a made-up clip';
          comfyFiles.set('clip.mp4', picture(frames));
          job(PLAIN, 'clean', 'job-of-the-clip');
          m.owners.recordComfyFileOwner(ref('clip.mp4'), who.userId ?? '', 'output', {
            promptId: 'job-of-the-clip',
          });
          m.held.recordAdultHeldDerived(who.userId, [{ url: view(TAKE) }], [ref('clip.mp4')]);
          says.both = { ...ADULT, bare };
          assert.deepEqual(await leaves(who, view('clip.mp4')), goes ? WAYS : []);
          // One question: about the still it was made from.
          assert.deepEqual(asked, ['both']);
        });
    });

    describe('no vision model', () => {
      it('it waits, says what it needs, with one notice; a model that answers again takes it back', async () => {
        const who = userOf(mode);
        job(PLAIN, 'clean');
        inGallery(who);
        says.both = 'no model';
        assert.deepEqual(await leaves(who), []);
        assert.equal(holdOf(who), 'pending');
        const { pictureWaitingAnswer } = await import('./untraced-egress-server');
        assert.equal(
          (await pictureWaitingAnswer()).message,
          'This picture is waiting for the adult check. That check needs a vision model, and none ' +
            'answered. Load or choose one in Settings, then try again. You can still use it ' +
            'in Castcut.'
        );
        const told = () =>
          m.notices
            .readServerNotices({ owner: null })
            .notices.filter(each => each.key.startsWith(m.model.ADULT_NO_MODEL_KEY))
            .map(({ title, href }) => [title, href]);
        assert.deepEqual(told(), [['1 picture waits for the adult check', undefined]]);
        says.both = ADULT;
        // Not ten minutes: half of one.
        m.db.getStudioDb().exec('UPDATE comfy_file_checks SET at = at - 31000');
        assert.deepEqual(await leaves(who), WAYS);
        assert.deepEqual(told(), []);
      });

      for (const checks of ['the file’s own check', 'the held list’s'])
        it(`one is named and refuses the connection, by ${checks}: the same, until it answers`, async () => {
          const who = userOf(mode);
          job(PLAIN, 'clean');
          const real = globalThis.fetch;
          const names = ['LLM_API_BASE_URL', 'LLM_VISION_MODEL'] as const;
          const before = names.map(name => process.env[name]);
          // (Nothing listens on port 1; and nothing gets past the stand-in below.)
          process.env.LLM_API_BASE_URL = 'http://127.0.0.1:1/v1';
          process.env.LLM_VISION_MODEL = 'the-named-one';
          let reply: string | null = null;
          let calls = 0;
          globalThis.fetch = (async (input: string | URL | Request) => {
            const { host, pathname } = new URL(String(input instanceof Request ? input.url : input));
            if (host !== '127.0.0.1:1') return real(input);
            if (pathname.includes('completions')) calls += 1;
            if (reply === null)
              throw Object.assign(new TypeError('fetch failed'), {
                cause: Object.assign(new Error('refused'), { code: 'ECONNREFUSED' }),
              });
            return Response.json({ choices: [{ message: { content: reply } }] });
          }) as typeof fetch;
          m.verdicts.setServerGateAskForTests(null);
          m.untraced.setUntracedCheckDepsForTests({
            classify: async () => ({ flag: 'clean', score: 0.01 }) as never,
            askClip: async () => null,
            log: () => undefined,
          });
          const notices = () =>
            m.notices
              .readServerNotices({ owner: null })
              .notices.filter(each => each.key.startsWith(m.model.ADULT_NO_MODEL_KEY))
              .map(({ title, body }) => [title, /none answered/.test(body ?? '')]);
          const go = async () => {
            if (checks === 'the file’s own check') return (await leaves(who)).length > 0;
            const judged = await m.release.judgeFile(
              ref(TAKE),
              comfyFiles.get(TAKE)!,
              { bare: true, picture: true, mustStayClothed: false } as never
            );
            return judged.state === 'clear';
          };
          try {
            assert.equal(await go(), false);
            assert.ok(calls > 0);
            assert.deepEqual(notices(), [['1 picture waits for the adult check', true]]);
            const { pictureWaitingAnswer } = await import('./untraced-egress-server');
            assert.match((await pictureWaitingAnswer()).message, /vision model, and none answered/);
            m.db.getStudioDb().exec('UPDATE comfy_file_checks SET at = at - 31000');
            // A reply that says nothing: no usable answer, and a model did answer.
            reply = 'I would rather not say.';
            assert.equal(await go(), false);
            assert.deepEqual(notices(), []);
            await tenMinutesLater();
            reply = JSON.stringify({ confidence: 95, ...ADULT });
            assert.equal(await go(), true);
          } finally {
            globalThis.fetch = real;
            for (const [at, name] of names.entries())
              if (before[at] === undefined) delete process.env[name];
              else process.env[name] = before[at];
          }
        });
    });

    describe('whom it is about', () => {
      const own = (who: Who, extra: object, origin: 'upload' | 'before' = 'upload') => {
        comfyFiles.set('mine.png', picture('of my own'));
        m.owners.recordComfyFileOwner(ref('mine.png'), who.userId ?? '', origin);
        m.gallery.upsertGalleryEntries(who.userId ?? '', [
          {
            ...{ id: 'mine', promptId: 'upload-mine', prompt: '', status: 'completed' },
            ...{ queuedAt: 1, completedAt: 2, images: [ref('mine.png')], ...extra },
          } as never,
        ]);
      };
      it('an own upload: the picture check decides', async () => {
        const who = userOf(mode);
        own(who, { tool: 'upload' });
        assert.deepEqual([await leaves(who, view('mine.png')), asked], [WAYS, []]);
      });
      it('one taken over from ComfyUI is asked', async () => {
        const who = userOf(mode);
        own(who, { tool: 'comfyui-import', promptId: 'import-mine' });
        assert.deepEqual([await leaves(who, view('mine.png')), asked], [WAYS, ['both']]);
      });
      it('its row says upload, and the server has a job of it: asked', async () => {
        const who = userOf(mode);
        inGallery(who, TAKE, { promptId: 'upload-x', tool: 'upload' });
        job(PLAIN, 'clean');
        says.both = { ...ADULT, bare: 'yes' };
        assert.deepEqual([await leaves(who), asked], [[], ['both']]);
      });
      it('no job, no row, no source: the picture check decides', async () => {
        const who = userOf(mode);
        comfyFiles.set('mine.png', picture('of no one'));
        m.owners.recordComfyFileOwner(ref('mine.png'), who.userId ?? '', 'before');
        assert.deepEqual([await leaves(who, view('mine.png')), asked], [WAYS, []]);
      });
      it('its job asks for nudity: the age question, as before', async () => {
        const who = userOf(mode);
        job('A nude woman, explicit.', 'explicit');
        assert.deepEqual([await leaves(who), asked], [WAYS, ['age']]);
      });
    });

    describe('what a clip was made from is gone', () => {
      const begin = (who: Who) => {
        job(PLAIN, 'clean');
        frames = 'a made-up clip';
        comfyFiles.set('clip.mp4', picture(frames));
        job(PLAIN, 'clean', 'job-of-the-clip');
        m.owners.recordComfyFileOwner(ref('clip.mp4'), who.userId ?? '', 'output', {
          promptId: 'job-of-the-clip',
        });
        m.held.recordAdultHeldDerived(who.userId, [{ url: view(TAKE) }], [ref('clip.mp4')]);
      };
      it('never asked about: the clip’s frames are', async () => {
        const who = userOf(mode);
        begin(who);
        comfyFiles.delete(TAKE);
        assert.deepEqual([await leaves(who, view('clip.mp4')), asked], [WAYS, ['age']]);
      });
      it('ComfyUI doesn’t answer for it: the clip waits', async () => {
        const who = userOf(mode);
        begin(who);
        const comfy = globalThis.fetch;
        globalThis.fetch = (async (input, init) => {
          if (String(input instanceof Request ? input.url : input).includes(TAKE))
            throw new TypeError('fetch failed');
          return comfy(input, init);
        }) as typeof fetch;
        assert.deepEqual([await leaves(who, view('clip.mp4')), asked], [[], []]);
      });
      it('bare skin on record, then deleted: the clip stays', async () => {
        const who = userOf(mode);
        begin(who);
        says.both = { ...ADULT, bare: 'yes' };
        assert.deepEqual(await leaves(who), []);
        comfyFiles.delete(TAKE);
        says.both = ADULT;
        await tenMinutesLater();
        assert.deepEqual([await leaves(who, view('clip.mp4')), asked], [[], ['both']]);
      });
      it('the app kept a copy of it: that one is asked', async () => {
        const who = userOf(mode);
        begin(who);
        inGallery(who);
        comfyFiles.delete(TAKE);
        says.both = { ...ADULT, bare: 'yes' };
        assert.deepEqual([await leaves(who, view('clip.mp4')), asked], [[], ['both']]);
      });
    });
  });

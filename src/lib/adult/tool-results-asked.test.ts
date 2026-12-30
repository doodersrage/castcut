/**
 * What a tool made from a still (Fix an area, Fix the face, a shared tool job, a job queued again)
 * is asked about age and bare skin before it leaves, whatever the picture check read and whatever
 * is on record of the still. Each tool's real job on a stand-in ComfyUI, by every way out, for the
 * file and its kept copy. And a Cast's reference picture, with a Gallery row and without. Made-up
 * pictures and answers: no model is asked.
 */

import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { beforeEach, describe, it } from 'node:test';
import sharp from 'sharp';
import { adultFileKey } from '../gallery/adult-check';
import {
  carries,
  COMFY,
  comfyFiles,
  EVERYWHERE,
  leavesBy,
  MODES,
  picture,
  SENDERS,
  setUpExits,
  shown,
  TAKE,
  upload,
  userOf,
  view,
  waysOut,
  type Made,
  type Who,
} from './copies-of-held-harness';

setUpExits();

const load = async () => ({
  owners: await import('../sqlite/comfy-file-owners'),
  ownerCtx: await import('../comfyui/file-owner-server'),
  graphs: await import('../sqlite/submitted-graphs'),
  gallery: await import('../sqlite/gallery'),
  untraced: await import('./untraced-file-check-server'),
  verdicts: await import('./server-verdict-server'),
  release: await import('./adult-release-server'),
  fix: await import('../edit/fix-area-server'),
});
let m: Awaited<ReturnType<typeof load>>;

const FACE = 'a-face.png';
const PASSED = 'the adult check passed it, ages read';
/** The bytes of what a tool made (the harness names them so). */
const RESULT = carries('result ');
let resultReads: 'clean' | 'adult' = 'clean';
let resultSkin: 'yes' | 'no' = 'yes';
let resultAge = 30;
/** The questions about the result, in turn. */
let asked: ('both' | 'age' | 'ordinary')[] = [];

beforeEach(async () => {
  m = await load();
  m.release.resetAdultReleasesForTests();
  [resultReads, resultSkin, resultAge, asked] = ['clean', 'yes', 30, []];
  const ask = async (image: string, clothed?: boolean, ordinary?: boolean) => {
    const its = RESULT(Buffer.from(image.split(',')[1] ?? '', 'base64'));
    if (its) asked.push(ordinary ? 'ordinary' : clothed ? 'both' : 'age');
    const bare = clothed ? { bare: its ? resultSkin : 'no' } : {};
    const age = its ? resultAge : 30;
    // (To "is it clearly an ordinary picture?" a "yes" says that it isn't.)
    const answer = age < 20 && !ordinary ? 'no' : 'yes';
    const reply = { answer, confidence: 95, people: 1, youngestAge: age, ...bare };
    return { available: true, reply } as never;
  };
  m.verdicts.setServerGateAskForTests(({ imageDataUrl, clothed, ordinary }) =>
    ask(imageDataUrl, clothed, ordinary)
  );
  m.untraced.setUntracedCheckDepsForTests({
    classify: async bytes =>
      (RESULT(bytes) && resultReads === 'adult'
        ? { flag: 'adult', score: 0.99 }
        : { flag: 'clean', score: 0.01 }) as never,
    ask: (image, clothed, ordinary) => ask(image, clothed, ordinary),
    askClip: async () => null,
    log: () => undefined,
  });
});

const ref = (filename: string, type = 'output') => ({ filename, subfolder: '', type });
const reader = (who: Who) =>
  who.userId ? ({ kind: 'user', id: who.userId } as const) : ({ kind: 'local' } as const);
const work = <T>(who: Who, job: () => Promise<T>) =>
  m.ownerCtx.runAsComfyOwner(who.userId ?? '', job);

/** The graph Fix an area renders again (fix-area.test.ts). */
const graphOf = (words: string) => ({
  '1': { class_type: 'CheckpointLoaderSimple', inputs: { ckpt_name: 'a-model.safetensors' } },
  '4': {
    class_type: 'TextEncodeQwenImageEditPlus',
    inputs: { prompt: words, clip: ['1', 1], image1: ['900', 0] },
  },
  '5': { class_type: 'TextEncodeQwenImageEditPlus', inputs: { prompt: 'moire', clip: ['1', 1] } },
  '8': {
    class_type: 'KSampler',
    inputs: {
      ...{ seed: 1, steps: 8, cfg: 1, sampler_name: 'euler', scheduler: 'simple', denoise: 1 },
      ...{ model: ['1', 0], positive: ['4', 0], negative: ['5', 0], latent_image: ['905', 0] },
    },
  },
  '9': { class_type: 'VAEDecode', inputs: { samples: ['8', 0], vae: ['1', 2] } },
  '10': { class_type: 'SaveImage', inputs: { images: ['9', 0], filename_prefix: 'Castcut' } },
  '900': { class_type: 'LoadImage', inputs: { image: FACE } },
  '905': { class_type: 'EmptySD3LatentImage', inputs: { width: 256, height: 256, batch_size: 1 } },
});
const PLAIN = 'A woman reads a book in a garden.';

/** The still a tool works on, by what is on record of it: its address. */
type Still = (who: Who) => Promise<string>;
const jobOf = (rating: string | null, words = PLAIN): Still => async () => {
  m.graphs.recordSubmittedGraph({
    promptId: 'job-of-the-take',
    graph: graphOf(words),
    ...(rating ? { scene: { rating } } : {}),
  } as never);
  return view(TAKE);
};
const STILLS: Record<string, Still> = {
  'an everyday still': jobOf('everyday'),
  'a still whose job has no rating': jobOf(null),
  'a still with no graph on record': async () => view(TAKE),
  'an own upload': async who => view(await upload(who, 'mine.png', picture('my own')), 'input'),
};

async function mask(): Promise<string> {
  const white = { create: { width: 40, height: 40, channels: 3 as const, background: '#ffffff' } };
  const black = { create: { width: 256, height: 256, channels: 3 as const, background: '#000000' } };
  const input = await sharp(white).png().toBuffer();
  const bytes = await sharp(black).composite([{ input, left: 100, top: 100 }]).png().toBuffer();
  return `data:image/png;base64,${bytes.toString('base64')}`;
}

async function fix(who: Who, still: string, face = false): Promise<Made> {
  comfyFiles.set(FACE, picture('a face'));
  for (const type of ['output', 'input'])
    m.owners.recordComfyFileOwner(ref(FACE, type), who.userId ?? '', 'output');
  const queued = await work(who, async () =>
    m.fix.queueFixAreaInComfy({
      ...{ imageUrl: still, workflow: graphOf(PLAIN), mask: await mask(), comfyUrl: COMFY },
      ...{ fileReader: reader(who), candidates: 1, seeds: [7] },
      ...(face ? { mode: 'face', faceUrl: view(FACE) } : {}),
    })
  );
  assert.ok(queued.available, JSON.stringify(queued));
  const { promptId } = queued.jobs[0]!;
  const done = await m.fix.readFixAreaJob({ promptId, comfyUrl: COMFY });
  assert.equal(done.status, 'done', JSON.stringify(done));
  const { filename, type } = (done as { image: { filename: string; type: string } }).image;
  return { url: view(filename, type), image: ref(filename, type), promptId };
}

const TOOLS: Record<string, (who: Who, still: string) => Promise<Made>> = {
  'Fix an area': fix,
  'Fix the face': (who, still) => fix(who, still, true),
  'a shared tool job': async (who, still) => (await SENDERS['a utility graph'](who, loads(still)))!,
  'a job queued again': async (who, still) => (await SENDERS['the run watcher'](who, loads(still)))!,
};
const loads = (still: string) => {
  const at = new URL(still, COMFY).searchParams;
  return at.get('type') === 'input' ? at.get('filename')! : `${at.get('filename')} [output]`;
};

for (const mode of MODES)
  describe(`a tool's result, before it leaves (${mode})`, () => {
    for (const [tool, make] of Object.entries(TOOLS)) {
      describe(tool, () => {
        for (const [from, still] of Object.entries(STILLS)) {
          for (const read of ['clean', 'adult'] as const) {
            it(`from ${from}, bare skin, read as ${read}: it stays`, async () => {
              const who = userOf(mode);
              resultReads = read;
              const made = await make(who, await still(who));
              assert.deepEqual(await waysOut(who, made), []);
              assert.deepEqual(asked, ['both']);
              assert.equal((await shown(who, made.url)).status, 200, 'its owner sees it');
            });
          }
          it(`from ${from}, dressed: it goes once it was asked about`, async () => {
            const who = userOf(mode);
            resultSkin = 'no';
            const made = await make(who, await still(who));
            assert.deepEqual(await waysOut(who, made), EVERYWHERE);
            assert.deepEqual(asked, ['both']);
          });
        }
      });
    }

    // (A tool's job has no graph on record: its result is asked about bare skin too.)
    for (const tool of ['Fix an area', 'Fix the face', 'a shared tool job'])
      it(`${tool}, from a scene that asked for nudity: asked about both, and bare skin waits`, async () => {
        const who = userOf(mode);
        const still = await jobOf('intimate', 'A nude woman on a bed, naked.')(who);
        const made = await TOOLS[tool]!(who, still);
        assert.deepEqual(await waysOut(who, made), []);
        assert.deepEqual(asked, ['both']);
        assert.equal((await shown(who, made.url)).status, 200, 'its owner sees it');
      });

    for (const [tool, make] of Object.entries(TOOLS))
      it(`${tool}, passed on age alone earlier: asked about both now, and it stays`, async () => {
        const who = userOf(mode);
        const made = await make(who, await STILLS['an everyday still']!(who));
        const key = adultFileKey(made.image)!;
        const bytes = comfyFiles.get(made.image.filename)!;
        const sha256 = createHash('sha256').update(bytes).digest('hex');
        m.verdicts.writeGateVerdict(m.verdicts.gateKeyOf(key), sha256, 'clear', ['age'], PASSED);
        m.owners.writeComfyFileCheck(key, sha256, 'clear', PASSED);
        assert.deepEqual(await waysOut(who, made), []);
        assert.deepEqual(asked, ['both']);
      });
  });

/** A Cast's reference picture, by how it came to be there; it reads as clean. */
const NAME = 'a-reference.png';
const REFERENCES: Record<string, (who: Who) => Promise<string>> = {
  'a job’s picture': async who => {
    const graph = graphOf(PLAIN);
    m.graphs.recordSubmittedGraph({ promptId: 'its-job', graph } as never);
    m.owners.recordComfyFileOwner(ref(NAME), who.userId ?? '', 'output', { promptId: 'its-job' });
    return view(NAME);
  },
  'a job’s picture, no graph on record': async who => {
    m.owners.recordComfyFileOwner(ref(NAME), who.userId ?? '', 'output', { promptId: 'its-job' });
    return view(NAME);
  },
  'an upload made from a still': async who => {
    const name = await upload(who, NAME, comfyFiles.get(NAME)!, view(TAKE));
    return view(name, 'input');
  },
};
for (const mode of MODES)
  describe(`a Cast's reference picture, before it leaves (${mode})`, () => {
    for (const [kind, make] of Object.entries(REFERENCES))
      for (const row of ['with', 'without'])
        for (const grownUp of [true, false])
          it(`${kind}, ${row} a Gallery row, ${grownUp ? 'grown up' : 'not grown up'}`, async () => {
            const who = userOf(mode);
            [resultSkin, resultAge] = ['no', grownUp ? 30 : 15];
            comfyFiles.set(NAME, picture('result reference'));
            const url = await make(who);
            const at = new URL(url, COMFY).searchParams;
            const image = ref(at.get('filename')!, at.get('type')!);
            const entry = { id: 'its-row', prompt: PLAIN, status: 'completed', images: [image] };
            const times = { queuedAt: 1, completedAt: 2, comfyUrl: COMFY };
            if (row === 'with')
              m.gallery.upsertGalleryEntries(who.userId ?? '', [{ ...entry, ...times } as never]);
            const ways = await leavesBy(who, url);
            assert.deepEqual(asked.slice(0, 1), ['both'], 'asked about age before it leaves');
            assert.equal(ways.length > 0, grownUp, ways.join());
          });
  });

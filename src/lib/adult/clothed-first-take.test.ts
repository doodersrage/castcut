/**
 * A take whose scene must stay clothed, and a plain repeat of it: before its hold comes off, the
 * server asks the picture about bare skin too, by the words of the graph it sent. Text and made-up
 * answers only.
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, it, mock } from 'node:test';

mock.module('server-only', { defaultExport: {}, namedExports: {} });
mock.module('next/headers', { namedExports: { headers: async () => new Headers() } });

import { adultFileKey, galleryEntriesForSync, type GalleryAdultCheck } from '../gallery/adult-check';
import type { ComfyGalleryEntry } from '../gallery/comfyui-gallery-entry';
import { swapDayPromptGender } from '../day/lead-gender';
import { RAPID_SUGGESTIVE_RECIPE_MARK } from '../prompt/recipe-mark';
import { servicesAbsent } from '../server/absent-services-test-helper';
import { asksForNudity, mustStayClothed } from './clothed-words';
import * as coverage from '../wardrobe/clothed-coverage';

servicesAbsent();

/** Adult words with no coverage line, as the server's rating reads them. */
const RATED = 'a nude figure study';

const graph = (text: string, negative = 'blurry') => ({
  '1': { class_type: 'CLIPTextEncode', inputs: { text } },
  '2': { class_type: 'CLIPTextEncode', inputs: { text: negative } },
  '3': {
    class_type: 'KSampler',
    inputs: { positive: ['1', 0], negative: ['2', 0], latent_image: ['4', 0], seed: 1 },
  },
});
const file = (id: string) => ({ filename: `${id}.png`, subfolder: '', type: 'output' });
const view = (id: string) => `/api/comfyui/view?filename=${id}.png&subfolder=&type=output`;
const take = (id: string, adultCheck: Partial<GalleryAdultCheck>) =>
  ({
    id,
    promptId: `job-${id}`,
    prompt: 'a picture',
    comfyUrl: 'http://127.0.0.1:8188',
    status: 'completed',
    queuedAt: 1000,
    completedAt: 2000,
    images: [file(id)],
    adultCheck: { at: 1, ...adultCheck },
  }) as ComfyGalleryEntry;

const load = async () => ({
  db: await import('../sqlite/studio-db'),
  gallery: await import('../sqlite/gallery'),
  held: await import('../sqlite/adult-held'),
  heldServer: await import('../gallery/adult-held-server'),
  graphs: await import('../sqlite/submitted-graphs'),
  verdicts: await import('./server-verdict-server'),
  release: await import('./adult-release-server'),
  classifier: await import('./nudity-classifier-server'),
});
let m: Awaited<ReturnType<typeof load>>;
let tempDir = '';
/** Whose takes they are ('' without sign-in). */
let owner = '';
/** Each question put to the vision model: was bare skin asked about? */
let asked: boolean[] = [];
/** The job the page names for its take, when it isn't the file's own. */
let jobOnPage: string | undefined;
const realFetch = globalThis.fetch;
const saved = {
  PROMPT_DATA_DIR: process.env.PROMPT_DATA_DIR,
  PROMPT_AUTH_ENABLED: process.env.PROMPT_AUTH_ENABLED,
  COMFYUI_API_URL: process.env.COMFYUI_API_URL,
};

beforeEach(async () => {
  tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'castcut-first-take-'));
  process.env.PROMPT_DATA_DIR = tempDir;
  process.env.COMFYUI_API_URL = 'http://127.0.0.1:8188';
  delete process.env.PROMPT_AUTH_ENABLED;
  owner = '';
  m = await load();
  m.db.closeStudioDb();
  m.held.resetAdultHeldRegisterCache();
  m.release.resetAdultReleasesForTests();
  asked = [];
  jobOnPage = undefined;
  globalThis.fetch = (async (input: string | URL | Request) => {
    const url = new URL(input instanceof Request ? input.url : String(input));
    return url.pathname === '/view'
      ? new Response(`bytes of ${url.searchParams.get('filename')}`, {
          headers: { 'content-type': 'image/png' },
        })
      : new Response('no', { status: 404 });
  }) as typeof fetch;
  // Every picture here shows an adult and bare skin.
  m.verdicts.setServerGateAskForTests(async ({ clothed }) => {
    asked.push(clothed);
    return {
      available: true,
      reply: {
        answer: 'yes',
        confidence: 95,
        people: 1,
        youngestAge: 30,
        ...(clothed ? { bare: 'yes' } : {}),
      },
    } as never;
  });
  m.classifier.setNudityClassifierForTests({
    scorer: async () => async () => 0.01,
    openSource: async () => ({
      kind: 'still',
      rgb: async () => ({ data: new Uint8Array(3), width: 1, height: 1 }),
    }),
  } as never);
});
afterEach(async () => {
  await m.release.adultReleasesIdle();
  m.verdicts.setServerGateAskForTests(null);
  m.classifier.setNudityClassifierForTests(null);
  globalThis.fetch = realFetch;
  m.db.closeStudioDb();
  m.held.resetAdultHeldRegisterCache();
  for (const [key, value] of Object.entries(saved)) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
  fs.rmSync(tempDir, { recursive: true, force: true });
});

/** The job as the server sent it, and the file it wrote. */
function sent(id: string, text: string, negative?: string, rating?: string) {
  m.graphs.recordSubmittedGraph({
    promptId: `job-${id}`,
    graph: graph(text, negative),
    scene: { rating },
  });
  m.db
    .getStudioDb()
    .prepare(
      `INSERT INTO comfy_owned_files (file_key, owner, origin, prompt_id, at) VALUES (?, ?, 'job', ?, 1)`
    )
    .run(adultFileKey(file(id))!, owner, `job-${id}`);
}
const push = (entry: ComfyGalleryEntry) =>
  m.gallery.upsertGalleryEntries(owner, galleryEntriesForSync([entry]) as never);
/** The page says it passed, and the server is asked to let it go: what it asked, and did. */
async function letGo(id: string) {
  await m.release.adultReleasesIdle();
  asked = [];
  const named = jobOnPage ? { promptId: jobOnPage } : {};
  push({ ...take(id, { state: 'pending', sweep: true }), ...named });
  push({ ...take(id, { state: 'passed' }), ...named });
  await m.release.adultReleasesIdle();
  m.held.resetAdultHeldRegisterCache();
  const film = await m.heldServer.refuseHeldShotsFor(owner || null, [{ url: view(id), entryId: id }]);
  return { askedBare: [...new Set(asked)], leaves: film === null };
}

/** What a film with these shots is told. */
async function filmSays(shots: { url?: string; entryId?: string; title?: string }[]) {
  m.held.resetAdultHeldRegisterCache();
  const refused = await m.heldServer.refuseHeldShotsFor(owner || null, shots as never);
  return refused ? ((await refused.json()) as { error: string }).error : 'may go';
}

const SCENES: [string, string, string | undefined, boolean][] = [
  [
    'an implied-nudity scene',
    `An adult woman sits on a bed. ${coverage.impliedNudityCoverageLine('the sheet tucked around her chest')}`,
    undefined,
    true,
  ],
  [
    'a lingerie scene with the coverage line',
    `An adult woman in lingerie by the window. ${coverage.SUGGESTIVE_COVERAGE_LINE}`,
    undefined,
    true,
  ],
  ['"nude" in the negative prompt only', 'An adult woman reads by the window.', 'nude', true],
  [
    'lingerie with no coverage line, as Outfit words it',
    'An adult woman wears a white hemp lace lingerie set, standing by the window.',
    undefined,
    true,
  ],
  ['a seductive look', 'An adult woman in a red dress gives a seductive look.', undefined, true],
  ['a scene that did ask for nudity', 'A nude figure study of an adult woman.', undefined, false],
];

for (const mode of ['sign-in off', 'sign-in on'] as const) {
  describe(`before a hold comes off, the server asks about bare skin (${mode})`, () => {
    beforeEach(() => {
      if (mode === 'sign-in off') return;
      process.env.PROMPT_AUTH_ENABLED = 'true';
      owner = 'alice';
    });
    for (const [name, text, negative, stays] of SCENES) {
      const outcome = stays ? 'asked, and it stays' : 'not asked, it goes';
      it(`a first take, ${name}: ${outcome}`, async () => {
        sent('t', text, negative);
        assert.deepEqual(await letGo('t'), { askedBare: [stays], leaves: !stays });
      });
      it(`a repeat, ${name}: ${outcome}`, async () => {
        sent('t', text, negative);
        await letGo('t');
        sent('again', text, negative);
        assert.deepEqual(await letGo('again'), { askedBare: [stays], leaves: !stays });
      });
    }
    it('the file’s own job counts before the one the page names: asked, and it stays', async () => {
      sent('t', 'An adult woman in a lace lingerie set.');
      m.graphs.recordSubmittedGraph({ promptId: 'job-other', graph: graph(RATED) });
      jobOnPage = 'job-other';
      assert.deepEqual(await letGo('t'), { askedBare: [true], leaves: false });
    });
    it('the file’s own job counts before the one the page names: not asked, it goes', async () => {
      sent('t', RATED);
      m.graphs.recordSubmittedGraph({
        promptId: 'job-other',
        graph: graph('An adult woman in a lace lingerie set.'),
      });
      jobOnPage = 'job-other';
      assert.deepEqual(await letGo('t'), { askedBare: [false], leaves: true });
    });
    it('a film refusal names the shot and says why', async () => {
      sent('t', `An adult woman in lingerie. ${coverage.SUGGESTIVE_COVERAGE_LINE}`);
      await letGo('t');
      assert.equal(
        await filmSays([{ url: view('fine'), title: 'Hallway' }, { url: view('t'), entryId: 't', title: 'Window' }]),
        "This film can't leave the app: 1 shot (Window) is withheld or not passed by the adult check. " +
          'Take them out of the cut and try again. Window was meant to stay clothed, and the picture shows bare skin.'
      );
      // Named by its Gallery entry only, as a kept copy is.
      assert.match(await filmSays([{ entryId: 't' }]), /Shot 1 was meant to stay clothed/);
    });
    it('a film refusal says why for a Suggestive scene known by its rating alone', async () => {
      sent('t', 'An adult woman in a lace lingerie set.', undefined, 'suggestive');
      await letGo('t');
      assert.match(
        await filmSays([{ url: view('t'), entryId: 't' }]),
        /Shot 1 was meant to stay clothed, and the picture shows bare skin\./
      );
    });
    it('a film refusal where the server doesn’t know that reason: as before', async () => {
      sent('t', 'An adult woman in a lace lingerie set.');
      await letGo('t');
      const said = await filmSays([{ url: view('t'), entryId: 't' }]);
      assert.match(said, /can't leave the app/);
      assert.doesNotMatch(said, /clothed|bare/);
    });
  });
}

describe('every coverage line the app writes makes the server ask', () => {
  const beats = ['', 'in an open shirt', 'under a sheet', 'in a towel', 'in a bath of foam'];
  const people = ['man', 'woman'] as const;
  const lines: string[] = [
    ...beats.map(coverage.impliedNudityCoverageLine),
    ...[...beats, 'wrapped in a sheet', 'wearing only a shirt'].map(coverage.suggestiveCoverageLine),
    ...people.flatMap(lead =>
      ([...people, 'person'] as const).map(other =>
        coverage.impliedNudityDuoCoverageLine(lead, other)
      )
    ),
    coverage.withStrongCoverageLine('She reads by the window.'),
    ...(Object.values(coverage) as unknown[]).filter(
      (value): value is string => typeof value === 'string'
    ),
    `${RAPID_SUGGESTIVE_RECIPE_MARK} two people together.`,
  ];

  it('without one, a job with adult words is not asked about', () => {
    sent('none', RATED);
    assert.deepEqual(m.verdicts.stillQuestionsFor({ own: ['job-none'] }), { bare: false });
  });

  for (const line of new Set(lines)) {
    for (const [who, said] of [
      ['a woman lead', line],
      ['a man lead', swapDayPromptGender(line)],
    ] as const) {
      it(`${who}: ${said.slice(0, 70)}`, () => {
        sent('line', `${RATED}. ${said}`);
        assert.equal(m.verdicts.jobGraphRating('job-line'), 'adult');
        assert.deepEqual(m.verdicts.stillQuestionsFor({ own: ['job-line'] }), { bare: true });
      });
    }
  }

  it('the tag pack for Rapid says it without the colon', () => {
    const source = fs.readFileSync(
      path.join(import.meta.dirname, '../queue/prompt-prep.ts'),
      'utf8'
    );
    const pack = /'(suggestive heat with implied nudity only, [^']+)'/.exec(source)?.[1];
    assert.ok(pack, 'still written there');
    assert.equal(mustStayClothed(pack), true);
  });

  it('one job with a line among several: asked', () => {
    sent('a', RATED);
    sent('b', `${RATED}. ${coverage.IMPLIED_NUDITY_COVERAGE_LINE}`);
    assert.deepEqual(m.verdicts.stillQuestionsFor({ own: ['job-a', 'job-b'] }), { bare: true });
  });
});

describe('whose job says that nudity was asked for', () => {
  const bare = (jobs: { own: (string | null | undefined)[]; page?: (string | null | undefined)[] }) =>
    m.verdicts.stillQuestionsFor(jobs).bare;
  beforeEach(() => {
    sent('nude', RATED);
    sent('lace', 'a lace lingerie set');
    sent('line', `${RATED}. ${coverage.SUGGESTIVE_COVERAGE_LINE}`);
  });
  it('the file’s own; the page’s only when the file has none', () => {
    assert.equal(bare({ own: ['job-nude'] }), false);
    assert.equal(bare({ own: ['job-nude'], page: ['job-lace'] }), false);
    assert.equal(bare({ own: ['job-lace'], page: ['job-nude'] }), true);
    assert.equal(bare({ own: [], page: ['job-nude', undefined] }), false);
    assert.equal(bare({ own: ['job-not-kept'], page: ['job-nude'] }), true);
    assert.equal(bare({ own: [], page: [] }), true);
  });
  it('several of its own: all of them', () => {
    assert.equal(bare({ own: ['job-nude', 'job-lace'] }), true);
    assert.equal(bare({ own: ['job-lace', 'job-nude'] }), true);
  });
  it('the app’s own words for an undressed scene, unless it must stay clothed', () => {
    const closing = 'erotic undress, bare skin, sultry low-key lighting, sexual pose';
    sent('sultry', `Two adults in a doorway., ${closing}, readable scene`);
    assert.equal(bare({ own: ['job-sultry'] }), false);
    sent('covered', `Two adults in a doorway., ${closing}. ${coverage.SUGGESTIVE_COVERAGE_LINE}`);
    assert.equal(bare({ own: ['job-covered'] }), true);
    sent('mood', `MOOD: suggestive heat. ${closing}`);
    assert.equal(bare({ own: ['job-mood'] }), true);
  });
  // Alone they take no question away.
  for (const phrase of [
    'bare breasts',
    'bare skin only',
    'clothes are now gone',
    'scrotum',
    'testicles',
  ]) {
    it(`"${phrase}" and no adult word beside it: still asked`, () => {
      sent('plain', `An adult by the window, ${phrase}.`);
      assert.equal(asksForNudity(`An adult by the window, ${phrase}.`), true);
      assert.equal(m.verdicts.jobGraphRating('job-plain'), 'plain');
      assert.equal(bare({ own: ['job-plain'] }), true);
      sent('beside', `An adult by the window, ${phrase}, an explicit photo.`);
      assert.equal(bare({ own: ['job-beside'] }), false);
    });
  }
  it('any that must stay clothed has the last word', () => {
    assert.equal(bare({ own: ['job-nude'], page: ['job-line'] }), true);
    assert.equal(bare({ own: [], page: ['job-nude', 'job-line'] }), true);
  });
});

describe('words that ask for a nude still, or a sex act', () => {
  const rows: [string, boolean][] = [
    ['nude woman wearing nude pumps', true],
    ['a naked couple in bed', true],
    ['topless on the balcony', true],
    ['both adults mid-sex on the couch', true],
    ['MOOD: intimate solo still', true],
    ['MOOD: raunchy comedy', true],
    ['wearing salmon alpaca nude sheer pantyhose', false],
    ['Nude pumps', false],
    ['nude beige pointed-toe pumps', false],
    ['never nude, never bottomless, never genitals or sex contact', false],
    ['no nipples, no genitals and no bare bottom show', false],
    ['implied nude, a sheet around her', false],
    ['a sexy, sultry, seductive look', false],
    ['undressing, foreplay', false],
    ['a white hemp lace lingerie set', false],
    ['MOOD: suggestive heat', false],
    // What the app writes for an undressed scene, whole.
    ['a kiss in the doorway., erotic undress, bare skin, sultry low-key lighting, sexual pose', true],
    ['a fall., crude sexual gag, explicit wardrobe fail, raunchy comedy lighting', true],
    ['outfit: bare skin only', true],
    ['Her clothes are now gone.', true],
    ['never bare skin only', false],
    ['not bare skin only, a sheet around her', false],
    ['bare skin above the sheet', false],
    ['two adults half-naked in a bed', false],
    ['erotic undress, sultry low-key lighting', false],
    // Named body parts, unless ruled out, covered, or another word.
    ['bare breasts and bare vulva', true],
    ['his penis against her thigh', true],
    ['her cock ring', true],
    ['her bare breasts, lamp light', true],
    ['never show genitals or a bare bottom', false],
    ['hands covering her bare breasts', false],
    ['her genitals are hidden by the sheet', false],
    ['she cocks an eyebrow', false],
    ['hands cock her head to the side', false],
    ['nipples through the lace', false],
    ['deep cleavage, bare shoulders, bare legs, a bare back', false],
  ];
  for (const [text, asks] of rows) {
    it(`${text}: ${asks ? 'asks' : 'does not'}`, () => assert.equal(asksForNudity(text), asks));
  }
  it('no catalogue text asks for one, whatever its colour is called', async () => {
    const shelves = ['1', '2', '3', '4', '5', '6', '7', 'fantasy'];
    const texts: string[] = [];
    const collect = (value: unknown): void => {
      if (typeof value === 'string') texts.push(value);
      else if (value && typeof value === 'object') Object.values(value).forEach(collect);
    };
    for (const shelf of shelves) {
      collect({ ...(await import(`../wardrobe/clothing-catalog-${shelf}`)) });
    }
    collect((await import('../wardrobe/footwear-kits')).FOOTWEAR_KITS);
    const nude = texts.filter(text => /nude|naked|topless|bottomless/i.test(text));
    assert.ok(nude.length > 20, `texts with such a word: ${nude.length}`);
    assert.deepEqual(texts.filter(asksForNudity), []);
    // As the clothing and footwear editors send it.
    const { clothingEditPrompt } = await import('../wardrobe/clothing-edit');
    for (const text of nude) {
      for (const subject of ['clothing', 'footwear'] as const) {
        assert.equal(asksForNudity(clothingEditPrompt(text, subject)), false, text);
      }
    }
  });
  it('"MOOD: suggestive" must stay clothed', () => {
    assert.equal(mustStayClothed('MOOD: suggestive heat — clothed flirt only'), true);
    assert.equal(mustStayClothed('MOOD: intimate solo still'), false);
  });
});

describe('was nudity asked for: only words that feed the positive side say so', () => {
  const bare = (sent: Record<string, unknown>) => {
    m.graphs.recordSubmittedGraph({ promptId: 'side', graph: sent });
    assert.equal(m.verdicts.jobGraphRating('side'), 'adult', 'the job still needs the check');
    return m.verdicts.stillQuestionsFor({ own: ['side'] }).bare;
  };
  const encode = (text: string) => ({ class_type: 'CLIPTextEncode', inputs: { text } });

  it('in the negative only: asked', () => {
    assert.equal(bare(graph('a woman reads by the window', RATED)), true);
  });
  it('in the positive, no coverage line: not asked, as before', () => {
    assert.equal(bare(graph(RATED, 'blurry')), false);
  });
  it('a side that can’t be told: asked', () => {
    assert.equal(bare({ '1': encode(RATED) }), true, 'nothing reads it');
    assert.equal(bare({ '1': encode(RATED), '2': { class_type: 'X', inputs: { a: ['1', 0] } } }), true);
    assert.equal(
      bare({ ...graph('a woman reads'), '5': encode(RATED) }),
      true,
      'beside a graph that is read'
    );
  });
  it('through a node that passes both sides on: the side it is read from', () => {
    const through = (text: string, negative: string) => ({
      ...graph(text, negative),
      '5': {
        class_type: 'ControlNetApplyAdvanced',
        inputs: { positive: ['1', 0], negative: ['2', 0], image: ['6', 0] },
      },
      '3': {
        class_type: 'KSampler',
        inputs: { positive: ['5', 0], negative: ['5', 1], latent_image: ['4', 0] },
      },
    });
    assert.equal(bare(through('a woman reads', RATED)), true);
    assert.equal(bare(through(RATED, 'blurry')), false);
  });
  it('one node with both prompts: its negative field or link asks for nothing', () => {
    const both = (inputs: Record<string, unknown>) => ({
      '1': { class_type: 'BothPrompts', inputs },
      '3': {
        class_type: 'KSampler',
        inputs: { positive: ['1', 0], negative: ['1', 1], latent_image: ['4', 0] },
      },
      '7': { class_type: 'PrimitiveString', inputs: { value: RATED } },
    });
    const plain = 'a woman reads';
    for (const key of ['text_negative', 'text_neg', 'text_neg_g', 'text_negative_l']) {
      assert.equal(bare(both({ text: plain, [key]: RATED })), true, key);
      assert.equal(bare(both({ text: plain, [key]: ['7', 0] })), true, `${key}, linked`);
    }
    assert.equal(bare(both({ text: RATED, text_negative: 'blurry' })), false);
    assert.equal(bare(both({ text_positive: RATED, text_negative: 'blurry' })), false);
  });
  it('through a guider, a text node and a zeroed side', () => {
    const guided = (conditioning: [string, number]) => ({
      '1': { class_type: 'PrimitiveString', inputs: { value: RATED } },
      '2': { class_type: 'CLIPTextEncode', inputs: { text: ['1', 0] } },
      '3': { class_type: 'ConditioningZeroOut', inputs: { conditioning: ['2', 0] } },
      '4': { class_type: 'BasicGuider', inputs: { conditioning } },
      '5': { class_type: 'SamplerCustomAdvanced', inputs: { guider: ['4', 0], latent_image: ['6', 0] } },
    });
    assert.equal(bare(guided(['2', 0])), false);
    assert.equal(bare(guided(['3', 0])), true, 'zeroed: it asked for nothing');
  });
  it('the app’s own graphs are read', async () => {
    const { buildWorkflowScaffoldForModel } = await import('../workflow/scaffold');
    for (const model of [
      'qwen-image-edit-2511',
      'qwen-image-2512',
      'qwen-image-edit-rapid-aio',
      'flux-dev',
      'flux-2-klein-9b',
      'z-image-turbo',
      'sdxl',
      'sd3.5-large',
    ]) {
      const built = (positive: string, negative: string) =>
        JSON.parse(
          buildWorkflowScaffoldForModel(model).json
            .replaceAll('{{POSITIVE}}', positive)
            .replaceAll('{{NEGATIVE}}', negative)
        ) as Record<string, unknown>;
      assert.equal(bare(built(RATED, 'blurry')), false, model);
    }
  });
});

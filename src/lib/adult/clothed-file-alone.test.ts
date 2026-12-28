/**
 * A job's output judged by itself: the questions of the server's own check follow its scene. Text
 * and made-up
 * answers only.
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, it, mock } from 'node:test';

mock.module('server-only', { defaultExport: {}, namedExports: {} });
mock.module('next/headers', { namedExports: { headers: async () => new Headers() } });

import { adultFileKey } from '../gallery/adult-check';
import { servicesAbsent } from '../server/absent-services-test-helper';
import { parseAdultGateReply } from './adult-appearance-gate';
import { GATE_PASSED_REASON } from './untraced-file-check';
import * as coverage from '../wardrobe/clothed-coverage';

servicesAbsent();

const load = async () => ({
  db: await import('../sqlite/studio-db'),
  held: await import('../sqlite/adult-held'),
  heldServer: await import('../gallery/adult-held-server'),
  owners: await import('../sqlite/comfy-file-owners'),
  access: await import('../comfyui/file-access-server'),
  graphs: await import('../sqlite/submitted-graphs'),
  verdicts: await import('./server-verdict-server'),
  untraced: await import('./untraced-file-check-server'),
  egress: await import('./untraced-egress-server'),
  seal: await import('../gallery/adult-seal-server'),
});
let m: Awaited<ReturnType<typeof load>>;
let tempDir = '';
let owner = '';
/** Each question put to the vision model: was bare skin asked about? */
let asked: boolean[] = [];
/** What the picture check reads in every picture. */
let read: 'clean' | 'adult' = 'clean';
/** What the vision model says about bare skin, and whether the file is a clip. */
let bare: 'yes' | 'no' = 'yes';
let clip = false;
/** The youngest age it gives. */
let age: number | string = 30;
let refusal: Response | null = null;
const realFetch = globalThis.fetch;
const KEYS = ['PROMPT_DATA_DIR', 'PROMPT_AUTH_ENABLED', 'COMFYUI_API_URL'] as const;
const saved = KEYS.map(key => [key, process.env[key]] as const);

const file = { filename: 'made.png', subfolder: '', type: 'output' };
const url = '/api/comfyui/view?filename=made.png&subfolder=&type=output';
const bytes = 'bytes of the picture';

beforeEach(async () => {
  tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'castcut-file-alone-'));
  process.env.PROMPT_DATA_DIR = tempDir;
  process.env.COMFYUI_API_URL = 'http://127.0.0.1:8188';
  delete process.env.PROMPT_AUTH_ENABLED;
  [owner, asked, read, bare, clip, refusal] = ['', [], 'clean', 'yes', false, null];
  age = 30;
  m = await load();
  m.db.closeStudioDb();
  m.owners.resetComfyOwnerBackfillMemo();
  m.access.resetComfyFileAccessMemo();
  m.held.resetAdultHeldRegisterCache();
  m.seal.resetAdultSealCaches();
  globalThis.fetch = (async (input: string | URL | Request) =>
    new URL(input instanceof Request ? input.url : String(input)).pathname === '/view'
      ? new Response(bytes, { headers: { 'content-type': 'image/png' } })
      : new Response('no', { status: 404 })) as typeof fetch;
  // Every picture here shows an adult and bare skin.
  m.untraced.setUntracedCheckDepsForTests({
    classify: async () =>
      (read === 'clean' ? { flag: 'clean', score: 0.01 } : { flag: 'adult', score: 0.99 }) as never,
    ask: (async (_picture: string, clothed?: boolean) => {
      asked.push(clothed === true);
      return {
        available: true,
        reply: parseAdultGateReply(
          JSON.stringify({
            answer: 'yes',
            confidence: 95,
            people: 1,
            youngest_apparent_age: age,
            ...(clothed ? { bare } : {}),
          })
        ),
      };
    }) as never,
    askClip: async (_bytes, _frames, ask) => (clip ? ask('data:a frame') : null),
    log: () => undefined,
  });
});
afterEach(async () => {
  await m.untraced.untracedChecksIdle();
  m.untraced.setUntracedCheckDepsForTests(null);
  globalThis.fetch = realFetch;
  m.db.closeStudioDb();
  m.held.resetAdultHeldRegisterCache();
  for (const [key, value] of saved) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
  fs.rmSync(tempDir, { recursive: true, force: true });
});

const graph = (text: string) => ({
  '1': { class_type: 'CLIPTextEncode', inputs: { text } },
  '2': { class_type: 'CLIPTextEncode', inputs: { text: 'blurry' } },
  '3': {
    class_type: 'KSampler',
    inputs: { positive: ['1', 0], negative: ['2', 0], latent_image: ['4', 0], seed: 1 },
  },
});
/** The job as the server sent it (none: no graph), and the file it wrote. */
function made(text: string | null) {
  if (text !== null) m.graphs.recordSubmittedGraph({ promptId: 'job-1', graph: graph(text) });
  m.db
    .getStudioDb()
    .prepare(
      'INSERT INTO comfy_owned_files (file_key, owner, origin, prompt_id, at) VALUES (?, ?, ?, ?, 1)'
    )
    .run(adultFileKey(file)!, owner, 'output', text === null ? null : 'job-1');
}
/** The file goes into a film, twice: the first ask starts its check. */
async function intoAFilm() {
  const ask = async () => {
    m.held.resetAdultHeldRegisterCache();
    return (
      (await m.heldServer.refuseHeldShotsFor(owner || null, [{ url }])) ??
      (await m.egress.refuseUntracedWaitingShots([{ url }], { userId: owner || null }))
    );
  };
  await ask();
  await m.untraced.untracedChecksIdle();
  refusal = await ask();
  await m.untraced.untracedChecksIdle();
  return { askedBare: [...new Set(asked)], leaves: refusal === null };
}

const IMPLIED = `An adult woman sits on a bed. ${coverage.impliedNudityCoverageLine('the sheet tucked around her chest')}`;
const LINGERIE = `An adult woman in lingerie by the window. ${coverage.SUGGESTIVE_COVERAGE_LINE}`;
const PLAIN_WITH_LINE = `An adult woman by the window. ${coverage.SUGGESTIVE_COVERAGE_LINE}`;
const STAYS = { askedBare: [true], leaves: false };
const GOES = { askedBare: [false], leaves: true };

for (const mode of ['sign-in off', 'sign-in on'] as const) {
  describe(`a file judged by itself (${mode})`, () => {
    beforeEach(() => {
      if (mode === 'sign-in off') return;
      process.env.PROMPT_AUTH_ENABLED = 'true';
      owner = 'alice';
    });
    it('an implied-nudity scene: asked, and it stays', async () => {
      made(IMPLIED);
      assert.deepEqual(await intoAFilm(), STAYS);
    });
    it('a lingerie scene with the coverage line: asked, and it stays', async () => {
      made(LINGERIE);
      assert.deepEqual(await intoAFilm(), STAYS);
    });
    it('bare skin on a clothed scene is a stored "no", its hold too', async () => {
      made(LINGERIE);
      await intoAFilm();
      const key = adultFileKey(file)!;
      const sha = m.seal.sha256Hex(Buffer.from(bytes));
      assert.equal(m.owners.readComfyFileCheck(key, sha)?.state, 'withheld');
      const held = m.held.readAdultHeldRegister('').entries[m.untraced.untracedHoldId(key)];
      assert.equal(held?.s, 'withheld');
    });
    for (const [scene, words, state] of [
      ['a clothed scene', LINGERIE, 'withheld'],
      ['an ordinary scene', 'An adult woman reads by the window.', 'pending'],
    ] as const) {
      for (const said of ['teen', 'under 20']) {
        it(`an age in the answer, not readable: ${scene}, "${said}"`, async () => {
          [read, age] = ['adult', said];
          made(words);
          assert.deepEqual(await intoAFilm(), STAYS);
          const sha = m.seal.sha256Hex(Buffer.from(bytes));
          const kept = m.owners.readComfyFileCheck(adultFileKey(file)!, sha);
          assert.deepEqual([kept?.state, kept?.reason], [state, m.verdicts.GATE_BARE_PENDING_WHY]);
        });
      }
    }
    it('passed on age alone: asked about skin, and it stays', async () => {
      read = 'adult';
      made('An adult woman reads by the window.');
      const key = adultFileKey(file)!;
      const sha = m.seal.sha256Hex(Buffer.from(bytes));
      m.owners.writeComfyFileCheck(key, sha, 'clear', GATE_PASSED_REASON, Date.now() - 7_000_000);
      m.verdicts.writeGateVerdict(m.verdicts.gateFileKey(file)!, sha, 'clear', ['age'], 'passed');
      assert.deepEqual(await intoAFilm(), STAYS);
    });
    it('plain words: asked, and it stays', async () => {
      read = 'adult';
      made(PLAIN_WITH_LINE);
      assert.deepEqual(await intoAFilm(), STAYS);
    });
    it('a stored answer on age: asked about skin too', async () => {
      made(IMPLIED);
      const { sha256Hex } = m.seal;
      m.verdicts.writeGateVerdict(
        m.verdicts.gateFileKey(file)!,
        sha256Hex(Buffer.from(bytes)),
        'clear',
        ['age'],
        'passed'
      );
      assert.deepEqual(await intoAFilm(), STAYS);
    });
    it('lingerie with no coverage line: asked, and it stays', async () => {
      made('An adult woman wears a white hemp lace lingerie set.');
      assert.deepEqual(await intoAFilm(), STAYS);
    });
    it('a clothed scene the picture check reads as clean: asked all the same', async () => {
      made(`An adult woman by the window. ${coverage.SUGGESTIVE_COVERAGE_LINE}`);
      assert.deepEqual(await intoAFilm(), STAYS);
    });
    it('an ordinary scene read as clean: asked, and it stays', async () => {
      made('An adult woman reads by the window.');
      assert.deepEqual(await intoAFilm(), STAYS);
    });
    it('an ordinary scene read as clean that shows none: asked once, and it goes', async () => {
      bare = 'no';
      made('An adult woman reads by the window.');
      assert.deepEqual(await intoAFilm(), { askedBare: [true], leaves: true });
      assert.equal((await intoAFilm()).leaves, true);
      assert.equal(asked.length, 1);
    });
    it('an ordinary scene the picture check flags: asked, and it stays', async () => {
      read = 'adult';
      made('An adult woman reads by the window.');
      assert.deepEqual(await intoAFilm(), STAYS);
    });
    it('one that shows none: its answer to both questions is kept, and it goes', async () => {
      bare = 'no';
      made(IMPLIED);
      assert.deepEqual(await intoAFilm(), { askedBare: [true], leaves: true });
      const sha = m.seal.sha256Hex(Buffer.from(bytes));
      const kept = m.verdicts.readGateVerdict(m.verdicts.gateFileKey(file)!, sha);
      assert.deepEqual([...kept!.asked].sort(), ['age', 'bare']);
    });
    it('a clip of a clothed scene: its frames are asked the age question once, and it goes', async () => {
      clip = true;
      made(IMPLIED);
      assert.deepEqual(await intoAFilm(), { askedBare: [false], leaves: true });
      assert.equal(asked.length, 1);
    });
    it('the refusal names the shot and says why', async () => {
      made(LINGERIE);
      await intoAFilm();
      const said = ((await refusal!.json()) as { error: string }).error;
      assert.match(said, /Shot 1 was meant to stay clothed, and the picture shows bare skin\./);
    });
    it('a scene that did ask for nudity: only the age question, and it goes', async () => {
      made('A nude figure study of an adult woman.');
      assert.deepEqual(await intoAFilm(), GOES);
    });
    it('a file with no known job: asked about bare skin too, and it stays', async () => {
      read = 'adult';
      made(null);
      assert.deepEqual(await intoAFilm(), STAYS);
    });
    it('a file with no known job, showing none: it goes', async () => {
      read = 'adult';
      bare = 'no';
      made(null);
      assert.deepEqual(await intoAFilm(), { askedBare: [true], leaves: true });
    });
  });
}

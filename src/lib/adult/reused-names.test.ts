/**
 * A file's name ComfyUI used again (sqlite/comfy-file-owners.ts furtherComfyFileJobs): every job
 * that wrote it is asked, and the strictest answer decides. Text and made-up pictures only; each
 * shows an adult and bare skin.
 */
import assert from 'node:assert/strict';
import { beforeEach, describe, it, mock } from 'node:test';

let incoming = new Headers();
mock.module('next/headers', { namedExports: { headers: async () => incoming } });

import {
  COMFY,
  EVERYWHERE,
  comfyFiles,
  MODES,
  setUpExits,
  userOf,
  view,
  waysOut,
  type Made,
  type Who,
} from './copies-of-held-harness';
import { forgetWorkedOutForTests } from '../sqlite/db-changes';
import { SUGGESTIVE_COVERAGE_LINE } from '../wardrobe/clothed-coverage';

setUpExits();

const PLAIN = 'an adult woman reads by the window';
const NUDE = 'a nude figure study of an adult woman';

const load = async () => ({
  owners: await import('../sqlite/comfy-file-owners'),
  storage: await import('../../app/api/storage/route'),
  db: await import('../sqlite/studio-db'),
  graphs: await import('../sqlite/submitted-graphs'),
  check: await import('../gallery/adult-check'),
  ownerCtx: await import('../comfyui/file-owner-server'),
  status: await import('../comfyui/status'),
  queue: await import('../../app/api/comfyui/route'),
  release: await import('./adult-release-server'),
  verdicts: await import('./server-verdict-server'),
  untraced: await import('./untraced-file-check-server'),
});
let m: Awaited<ReturnType<typeof load>>;
/** Each question put to the vision model: was bare skin asked about? */
let asked: boolean[] = [];
/** What the vision model answers about age, and what the picture read sees. */
let age: 'yes' | 'no' | 'unsure' | 'nothing' = 'yes';
let read: 'adult' | 'clean' = 'adult';
/** What it answers about bare skin, when that is asked. */
let bare: 'yes' | 'no' = 'no';
/** The name each job's picture gets (ComfyUI uses a name again once its file is gone). */
const NAME = 'made_00001_.png';

beforeEach(async () => {
  m = await load();
  m.release.resetAdultReleasesForTests();
  incoming = new Headers();
  asked = [];
  age = 'yes';
  read = 'adult';
  bare = 'yes';
  const ask = async (clothed: boolean) => {
    asked.push(clothed);
    if (age === 'nothing') return { available: false, why: 'off' } as never;
    return {
      available: true,
      reply: {
        answer: age,
        confidence: age === 'unsure' ? 40 : 95,
        people: 1,
        youngestAge: age === 'no' ? 15 : 30,
        ...(clothed ? { bare } : {}),
      },
    } as never;
  };
  m.verdicts.setServerGateAskForTests(({ clothed }) => ask(clothed));
  // The whole node list isn't known here: the graph goes as it is.
  const comfy = globalThis.fetch;
  globalThis.fetch = (async (input, init) => {
    const url = new URL(input instanceof Request ? input.url : String(input));
    if (url.pathname === '/object_info') return new Response('no', { status: 404 });
    const answer = await comfy(input, init);
    if (!url.pathname.startsWith('/history/')) return answer;
    return new Response((await answer.text()).replaceAll(/made_[^"]*\.png/g, NAME));
  }) as typeof fetch;
  m.untraced.setUntracedCheckDepsForTests({
    classify: async () =>
      (read === 'adult' ? { flag: 'adult', score: 0.99 } : { flag: 'clean', score: 0.01 }) as never,
    ask: (_image, clothed) => ask(clothed === true),
    askClip: async () => null,
    log: () => undefined,
  });
});

type Job = {
  text?: string;
  rating?: string;
};
const graphOf = ({ text = PLAIN }: Job) => ({
  '1': { class_type: 'CLIPTextEncode', inputs: { text } },
  '2': { class_type: 'CLIPTextEncode', inputs: { text: 'blurry' } },
  '3': {
    class_type: 'KSampler',
    inputs: { positive: ['1', 0], negative: ['2', 0], latent_image: ['4', 0], seed: 1 },
  },
  '9': { class_type: 'SaveImage', inputs: { images: ['3', 0], filename_prefix: 'made' } },
});
async function land(who: Who, promptId: string): Promise<Made> {
  await m.ownerCtx.runAsComfyOwner(who.userId ?? '', () =>
    m.status.getComfyUiPromptStatus(promptId, { apiUrl: COMFY })
  );
  const image = { filename: NAME, subfolder: '', type: 'output' };
  return { url: view(image.filename), image, promptId };
}
/** Queued as the page does, and its picture landed. */
async function make(who: Who, job: Job = {}): Promise<Made> {
  const { text = PLAIN, ...scene } = job;
  incoming = new Headers({
    'content-type': 'application/json',
    ...(who.cookie ? { cookie: who.cookie } : {}),
  });
  const response = await m.queue.POST(
    new Request('http://castcut.test/api/comfyui', {
      method: 'POST',
      headers: incoming,
      body: JSON.stringify({
        prompt: text,
        model: 'qwen-image-edit-2511',
        comfy: { apiUrl: COMFY, workflowJson: JSON.stringify(graphOf(job)), workflowFinal: true },
        ...scene,
      }),
    })
  );
  const body = (await response.json()) as { promptId: string };
  assert.equal(response.status, 200, JSON.stringify(body));
  for (let i = 0; i < 200 && !m.graphs.readSubmittedGraph(body.promptId); i += 1) {
    await new Promise(resolve => setTimeout(resolve, 5));
  }
  comfyFiles.set(NAME, comfyFiles.get(`made_${body.promptId}.png`)!);
  return land(who, body.promptId);
}


const KEY = () => m.check.adultFileKey({ filename: NAME, subfolder: '', type: 'output' })!;
const file = (filename = NAME) => ({ filename, subfolder: '', type: 'output' });
const furtherRows = () =>
  m.db
    .getStudioDb()
    .prepare("SELECT key, json FROM kv WHERE key LIKE 'comfy-file-job%' ORDER BY key")
    .all() as { key: string; json: string }[];
const SULTRY = { text: NUDE, rating: 'sultry' };
const CLEAN = { rating: 'clean' };

for (const mode of MODES) {
  describe(`a name used again (${mode})`, () => {
    let who: Who;
    beforeEach(() => {
      who = userOf(mode);
    });
    /** The second job's picture, under the first one's name. */
    const again = async (first: Job, second: Job) => {
      await make(who, first);
      return make(who, { ...second, text: `${second.text ?? PLAIN}, by day` });
    };
    it('1 the first job counts: the skin question is asked', async () => {
      const made = await again(SULTRY, CLEAN);
      assert.deepEqual(await waysOut(who, made), []);
      assert.equal(asked.includes(true), true);
    });
    it('2 the second job counts', async () => {
      const made = await again(CLEAN, SULTRY);
      assert.deepEqual(await waysOut(who, made), []);
      assert.equal(m.verdicts.readFileJobIds(KEY()).length, 2);
    });
    it('3 both jobs say the same: it leaves', async () => {
      const made = await again(SULTRY, SULTRY);
      assert.deepEqual(await waysOut(who, made), EVERYWHERE);
      assert.deepEqual([...new Set(asked)], [false]);
      assert.equal(m.verdicts.readFileJobIds(KEY()).length, 2);
    });
    it('4 the second’s coverage line counts', async () => {
      const text = `${NUDE}. ${SUGGESTIVE_COVERAGE_LINE}`;
      const made = await again(SULTRY, { text, rating: 'sultry' });
      assert.deepEqual(await waysOut(who, made), []);
    });
    it('5 the second has no graph on record: the skin question is asked', async () => {
      const made = await again(SULTRY, SULTRY);
      const db = m.db.getStudioDb();
      db.prepare('DELETE FROM submitted_graphs WHERE prompt_id = ?').run(made.promptId);
      assert.deepEqual(await waysOut(who, made), []);
      assert.equal(asked.includes(true), true);
    });
    it('6 one row per further job, however often its status is asked for', async () => {
      const made = await make(who, SULTRY);
      await land(who, made.promptId);
      assert.deepEqual(furtherRows(), []);
      const second = await make(who, CLEAN);
      const once = furtherRows();
      await land(who, second.promptId);
      await land(who, made.promptId);
      assert.deepEqual(once.map(row => row.key), [`comfy-file-job:${KEY()}:${second.promptId}`]);
      assert.deepEqual(furtherRows(), once);
    });
    it('8 the further jobs, not known just now: the full check is needed', async t => {
      await again(CLEAN, { rating: 'pg13' });
      assert.equal(m.untraced.gateNeededFor(KEY()), false);
      const db = m.db.getStudioDb();
      const prepare = db.prepare.bind(db);
      forgetWorkedOutForTests();
      t.mock.method(db, 'prepare', (sql: string) => {
        if (sql.includes('key >= ?')) throw new Error('disk I/O error');
        return prepare(sql);
      });
      assert.equal(m.untraced.gateNeededFor(KEY()), true);
      assert.equal(m.verdicts.fileAskedAboutBareSkin(KEY()), true);
    });
    it('8 the further jobs, asked for before, not read now: the kept answer stands until a write', async t => {
      await again(CLEAN, { rating: 'pg13' });
      const needs = () => m.untraced.gateNeededFor(KEY());
      assert.equal(needs(), false);
      const db = m.db.getStudioDb();
      const prepare = db.prepare.bind(db);
      const failing = t.mock.method(db, 'prepare', (sql: string) => {
        if (sql.includes('key >= ?')) throw new Error('disk I/O error');
        return prepare(sql);
      });
      assert.equal(needs(), false, 'nothing was written');
      db.exec("UPDATE kv SET updated_at = 2 WHERE key LIKE 'comfy-file-job:%'");
      assert.equal(needs(), true, 'written, and not read');
      failing.mock.restore();
      assert.equal(needs(), false, 'read again');
    });
    it('a file on record for no job, then for one: the skin question is asked', async () => {
      const owner = who.userId ?? '';
      m.owners.recordComfyFileOwner(file(), owner, 'before');
      const made = await make(who, SULTRY);
      assert.deepEqual(await waysOut(who, made), []);
      assert.equal(asked.includes(true), true);
    });
  });
}

describe('the further jobs of a file', () => {
  const jobs = () => m.verdicts.readFileJobIds(KEY()).sort();
  const own = (id: string, owner = '', origin: 'queued' | 'before' = 'queued') =>
    m.owners.recordComfyJobOwner(id, owner, { origin });
  const landed = (id: string) =>
    (
      m.db
        .getStudioDb()
        .prepare('SELECT landed_at FROM comfy_owned_jobs WHERE prompt_id = ?')
        .get(id) as { landed_at: number | null }
    ).landed_at !== null;

  it('7 two accounts and one name: every job of both', () => {
    for (const [id, owner] of [
      ['a-1', 'alice'],
      ['b-1', 'bob'],
      ['a-2', 'alice'],
      ['b-2', 'bob'],
    ] as const) {
      own(id, owner);
      m.owners.recordComfyJobOutputs(id, [file()]);
    }
    assert.deepEqual(jobs(), ['a-1', 'a-2', 'b-1', 'b-2']);
  });
  it('on record for no job for one account, then another account’s job: both count', () => {
    m.owners.recordComfyFileOwner(file(), 'alice', 'before');
    const graph = { '1': { class_type: 'CLIPTextEncode', inputs: { text: NUDE } } };
    m.graphs.recordSubmittedGraph({ promptId: 'b-1', graph, scene: { rating: 'sultry' } });
    own('b-1', 'bob');
    m.owners.recordComfyJobOutputs('b-1', [file()]);
    assert.deepEqual(furtherRows(), []);
    assert.equal(m.verdicts.fileAskedAboutBareSkin(KEY()), true);
    assert.equal(m.verdicts.stillQuestionsFor({ own: jobs() }).bare, true);
    assert.deepEqual(jobs(), ['b-1', 'not-on-record']);
  });
  it('9 the row is the server’s own', async () => {
    for (const namespace of ['comfy-file-job', `comfy-file-job:${KEY()}:a`]) {
      const answer = await m.storage.POST(
        new Request('http://castcut.test/api/storage', {
          method: 'POST',
          body: JSON.stringify({ namespace, data: { at: 1 } }),
        })
      );
      assert.equal(answer.status, 400);
    }
    assert.deepEqual(furtherRows(), []);
  });
  it('a file recorded directly with its job', () => {
    m.owners.recordComfyFileOwner(file(), '', 'output', { promptId: 'one' });
    m.owners.recordComfyFileOwner(file(), '', 'output', { promptId: 'two' });
    m.owners.recordComfyFileOwner(file(), '', 'output');
    assert.deepEqual(jobs(), ['one', 'two']);
  });
  it('they can’t be written: none of its files is recorded, and it hasn’t landed', () => {
    own('one');
    own('two');
    m.owners.recordComfyJobOutputs('one', [file()]);
    const db = m.db.getStudioDb();
    db.exec(`CREATE TEMP TRIGGER further_fails BEFORE INSERT ON kv
      WHEN NEW.key LIKE 'comfy-file-job%' BEGIN SELECT RAISE(ABORT, 'disk I/O error'); END;`);
    const both = [file('another.png'), file()];
    assert.throws(() => m.owners.recordComfyJobOutputs('two', both), /disk I\/O error/);
    assert.deepEqual(m.owners.comfyFileOwners(both[0]!), []);
    assert.equal(landed('two'), false);
    db.exec('DROP TRIGGER further_fails');
    m.owners.recordComfyJobOutputs('two', both);
    assert.deepEqual([jobs(), landed('two')], [['one', 'two'], true]);
  });
  it('a job and a file both from the saved data: as before', () => {
    own('old-job-1', '', 'before');
    m.owners.recordComfyFileOwner(file(), '', 'before');
    m.owners.recordComfyJobOutputs('old-job-1', [file()]);
    assert.deepEqual([jobs(), furtherRows()], [[], []]);
  });
  it('they stay when old graphs, ratings and job sources are cleared away', async () => {
    own('one');
    own('two');
    m.owners.recordComfyJobOutputs('one', [file()]);
    m.owners.recordComfyJobOutputs('two', [file()]);
    m.db.getStudioDb().exec('UPDATE kv SET updated_at = 1');
    const graph = { '1': { class_type: 'CLIPTextEncode', inputs: { text: PLAIN } } };
    for (const promptId of ['two', 'three', 'four']) {
      m.graphs.recordSubmittedGraph({ promptId, graph, scene: { rating: 'clean' }, limit: 1 });
    }
    const held = await import('../sqlite/adult-held');
    held.recordAdultJobSources('five', '', [{ url: '/api/comfyui/view?filename=a.png' }]);
    assert.equal(m.graphs.readSubmittedGraph('two'), null);
    assert.deepEqual(jobs(), ['one', 'two']);
  });
  it('the row says only when: {at}', () => {
    own('one');
    m.owners.recordComfyFileOwner(file(), '', 'before');
    m.owners.recordComfyJobOutputs('one', [file()]);
    assert.deepEqual(furtherRows().map(row => Object.keys(JSON.parse(row.json) as object)), [['at']]);
    assert.deepEqual(jobs(), ['not-on-record', 'one']);
  });
});

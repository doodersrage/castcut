/**
 * When a job's output waits for the full adult check (untraced-file-check-server.ts gateNeededFor):
 * by the rating of its scene and what is known of its job. Text and made-up pictures only.
 */
import assert from 'node:assert/strict';
import { StatementSync } from 'node:sqlite';
import { beforeEach, describe, it, mock, type TestContext } from 'node:test';

let incoming = new Headers();
mock.module('next/headers', { namedExports: { headers: async () => incoming } });

import {
  COMFY,
  EVERYWHERE,
  MODES,
  leavesBy,
  picture,
  setUpExits,
  upload,
  userOf,
  view,
  waysOut,
  type Made,
  type Who,
} from './copies-of-held-harness';
import { ADULT_HELD_KEY } from '../sqlite/adult-held';
import { forgetWorkedOutForTests } from '../sqlite/db-changes';

setUpExits();

const PLAIN = 'an adult woman reads by the window';
const UNDRESSED = ['sultry', 'explicit', 'raunchy', 'intimate'] as const;

const load = async () => ({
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
/** Do the jobs make a clip? Its frames are a stand-in: nothing is decoded here. */
let clip = false;

beforeEach(async () => {
  m = await load();
  m.release.resetAdultReleasesForTests();
  incoming = new Headers();
  asked = [];
  clip = false;
  age = 'yes';
  read = 'adult';
  bare = 'no';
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
    if (!clip) return comfy(input, init);
    if (url.pathname === '/view') {
      return new Response(`a made-up clip ${url.searchParams.get('filename')}`, {
        headers: { 'content-type': 'video/mp4' },
      });
    }
    const answer = await comfy(input, init);
    if (!url.pathname.startsWith('/history/')) return answer;
    return new Response((await answer.text()).replaceAll('.png', '.mp4'));
  }) as typeof fetch;
  m.untraced.setUntracedCheckDepsForTests({
    classify: async () =>
      (read === 'adult' ? { flag: 'adult', score: 0.99 } : { flag: 'clean', score: 0.01 }) as never,
    ask: (_image, clothed) => ask(clothed === true),
    askClip: async (_bytes, _frames, askFrame) => (clip ? askFrame('a frame') : null),
    log: () => undefined,
  });
});

/** waysOut once more, for the copy it kept: nothing is written, and a read may fail. */
async function stillLeaves(who: Parameters<typeof leavesBy>[0], url: string): Promise<string[]> {
  const id = 'the-result';
  const copy = `/api/gallery/media/${id}?variant=original`;
  return [
    ...(await leavesBy(who, url, undefined, true)).map(each => `file: ${each}`),
    ...(await leavesBy(who, copy, id, true)).map(each => `copy: ${each}`),
  ];
}

/** Reads of this table, or of the stored keys that start so, fail from now on. */
function readsFail(t: TestContext, table: string) {
  const db = m.db.getStudioDb();
  const prepare = db.prepare.bind(db);
  return t.mock.method(db, 'prepare', (sql: string) => {
    const statement = prepare(sql);
    if (sql.includes(table)) throw new Error('disk I/O error');
    if (!table.startsWith('adult-') || !sql.includes('FROM kv')) return statement;
    return {
      get: (...args: string[]) => {
        if (args.some(arg => String(arg).startsWith(table))) throw new Error('disk I/O error');
        return statement.get(...args);
      },
      all: (...args: string[]) => {
        if (args.some(arg => String(arg).startsWith(table))) throw new Error('disk I/O error');
        return statement.all(...args);
      },
    } as never;
  });
}

type Job = {
  text?: string;
  rating?: string;
  repeatOf?: string;
  adultGenerator?: boolean;
  loads?: string;
};
const graphOf = ({ text = PLAIN, loads }: Job) => ({
  '1': { class_type: 'CLIPTextEncode', inputs: { text } },
  '2': { class_type: 'CLIPTextEncode', inputs: { text: 'blurry' } },
  '3': {
    class_type: 'KSampler',
    inputs: { positive: ['1', 0], negative: ['2', 0], latent_image: ['4', 0], seed: 1 },
  },
  ...(loads ? { '5': { class_type: 'LoadImage', inputs: { image: loads } } } : {}),
  '9': { class_type: 'SaveImage', inputs: { images: ['3', 0], filename_prefix: 'made' } },
});
async function land(who: Who, promptId: string): Promise<Made> {
  await m.ownerCtx.runAsComfyOwner(who.userId ?? '', () =>
    m.status.getComfyUiPromptStatus(promptId, { apiUrl: COMFY })
  );
  const image = { filename: `made_${promptId}.${clip ? 'mp4' : 'png'}`, subfolder: '', type: 'output' };
  return { url: view(image.filename), image, promptId };
}
/** Queued as the page does, and its picture landed. */
async function make(who: Who, job: Job = {}): Promise<Made> {
  const { text = PLAIN, loads: _loads, ...scene } = job;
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
  return land(who, body.promptId);
}

for (const mode of MODES) {
  describe(`a result with a clean picture read (${mode})`, () => {
    for (const rating of UNDRESSED) {
      it(`${rating}, plain words: it waits for the full check, and leaves on its pass`, async () => {
        read = 'clean';
        age = 'nothing';
        const who = userOf(mode);
        const made = await make(who, { rating });
        assert.equal(m.untraced.gateNeededFor(m.check.adultFileKey(made.image)!), true);
        assert.deepEqual(await waysOut(who, made), []);
        assert.equal(asked.length > 0, true);
        m.db.getStudioDb().exec('DELETE FROM comfy_file_checks');
        age = 'yes';
        assert.equal((await waysOut(who, made)).length > 0, true);
      });
    }
    it('a clip, sultry with plain words: it waits for its frames, and leaves on their pass', async () => {
      clip = true;
      read = 'clean';
      age = 'nothing';
      const who = userOf(mode);
      const made = await make(who, { rating: 'sultry' });
      assert.deepEqual(await waysOut(who, made), []);
      assert.deepEqual([...new Set(asked)], [false]);
      const db = m.db.getStudioDb();
      db.exec('DELETE FROM comfy_file_checks');
      age = 'yes';
      assert.deepEqual(await waysOut(who, made), EVERYWHERE);
      const key = m.check.adultFileKey(made.image)!;
      const { sha256 } = db
        .prepare('SELECT sha256 FROM comfy_file_checks WHERE file_key = ?')
        .get(key) as { sha256: string };
      const verdict = m.verdicts.readGateVerdict(m.verdicts.gateKeyOf(key), sha256);
      assert.deepEqual([verdict?.state, verdict?.asked.has('frames')], ['clear', true]);
    });
    for (const rating of ['suggestive', 'sultry', 'explicit', 'raunchy']) {
      it(`a clip from its text, ${rating}: it waits, and goes after a clear yes`, async () => {
        clip = true;
        read = 'clean';
        age = 'nothing';
        const who = userOf(mode);
        const made = await make(who, { rating });
        assert.equal(m.untraced.gateNeededFor(m.check.adultFileKey(made.image)!), true);
        assert.deepEqual(await waysOut(who, made), []);
        assert.deepEqual([...new Set(asked)], [false]);
        m.db.getStudioDb().exec('DELETE FROM comfy_file_checks');
        age = 'yes';
        assert.deepEqual(await waysOut(who, made), EVERYWHERE);
      });
    }
    for (const rating of ['clean', 'pg13']) {
      it(`a clip from its text, ${rating}: it goes once its frames are read`, async () => {
        clip = true;
        read = 'clean';
        age = 'nothing';
        const who = userOf(mode);
        const made = await make(who, { rating });
        assert.equal(m.untraced.gateNeededFor(m.check.adultFileKey(made.image)!), false);
        assert.deepEqual(await waysOut(who, made), EVERYWHERE);
        assert.deepEqual(asked, []);
      });
    }
    it('a continued clip, explicit: it waits, and goes after a clear yes', async () => {
      clip = true;
      read = 'clean';
      const who = userOf(mode);
      const last = await make(who, { rating: 'explicit' });
      assert.deepEqual(await waysOut(who, last), EVERYWHERE);
      const loads = await upload(who, 'last-frame.png', picture('its last frame'), last.url);
      age = 'nothing';
      const next = await make(who, { text: `${PLAIN}, later`, rating: 'explicit', loads });
      assert.deepEqual(await waysOut(who, next), []);
      m.db.getStudioDb().exec('DELETE FROM comfy_file_checks');
      age = 'yes';
      assert.deepEqual(await waysOut(who, next), EVERYWHERE);
    });
    for (const said of ['yes', 'no'] as const) {
      it(`a still, suggestive: it waits, and after a clear ${said} it ${said === 'yes' ? 'goes' : 'stays'}`, async () => {
        read = 'clean';
        age = 'nothing';
        const who = userOf(mode);
        const made = await make(who, { rating: 'suggestive' });
        assert.equal(m.untraced.gateNeededFor(m.check.adultFileKey(made.image)!), true);
        assert.deepEqual(await waysOut(who, made), []);
        assert.equal(asked.length > 0, true);
        m.db.getStudioDb().exec('DELETE FROM comfy_file_checks');
        age = said;
        assert.deepEqual(await waysOut(who, made), said === 'yes' ? EVERYWHERE : []);
      });
    }
    for (const [was, now] of [
      ['sultry', 'clean'],
      ['intimate', 'everyday'],
      ['sultry', 'suggestive'],
      ['sultry', 'something else'],
      ['clean', 'sultry'],
      ['suggestive', 'sultry'],
      ['everyday', 'intimate'],
    ] as const) {
      it(`made again, ${was} then and ${now} now, plain words: it waits for the full check, and so does its own repeat`, async () => {
        read = 'clean';
        age = 'nothing';
        const who = userOf(mode);
        const last = await make(who, { rating: was });
        const again = await make(who, { rating: now, repeatOf: last.promptId });
        const third = await make(who, { rating: 'clean', repeatOf: again.promptId });
        const fourth = await make(who, { rating: 'clean', repeatOf: third.promptId });
        for (const made of [again, third, fourth]) {
          assert.equal(m.untraced.gateNeededFor(m.check.adultFileKey(made.image)!), true);
          assert.deepEqual(await waysOut(who, made), []);
        }
      });
    }
    it('made again, neither rating allows nudity, plain words: as before', async () => {
      const who = userOf(mode);
      const last = await make(who, { rating: 'clean' });
      const again = await make(who, { rating: 'pg13', repeatOf: last.promptId });
      assert.equal(m.untraced.gateNeededFor(m.check.adultFileKey(again.image)!), false);
    });
    for (const now of ['sultry', 'intimate']) {
      it(`made again from its scene, Suggestive then and ${now} now, nudity asked for: like a first one`, async () => {
        bare = 'yes';
        const who = userOf(mode);
        const text = 'a nude adult woman on the bed';
        const last = await make(who, { text, rating: 'suggestive' });
        const again = await make(who, { text, rating: now });
        const first = await make(who, { text: `${text}, by day`, rating: now });
        assert.deepEqual(await waysOut(who, last), []);
        assert.deepEqual(await waysOut(who, again), EVERYWHERE);
        assert.deepEqual(await waysOut(who, first), EVERYWHERE);
        // An edit of the last take loads its picture, and names it: it stays with that one.
        const edit = await make(who, { text, rating: now, repeatOf: last.promptId });
        assert.deepEqual(await waysOut(who, edit), []);
      });
    }
    it('clean, bare skin on it, its job not known just now: asked about skin, and it stays', async t => {
      bare = 'yes';
      const who = userOf(mode);
      const made = await make(who, { rating: 'clean' });
      const db = m.db.getStudioDb();
      const prepare = db.prepare.bind(db);
      t.mock.method(db, 'prepare', (sql: string) => {
        if (sql.includes('SELECT DISTINCT prompt_id FROM comfy_owned_files')) {
          throw new Error('disk I/O error');
        }
        return prepare(sql);
      });
      assert.deepEqual(await waysOut(who, made), []);
      assert.deepEqual([...new Set(asked)], [true]);
    });
    it('pg13, plain words: asked about bare skin as well, and it goes', async () => {
      read = 'clean';
      const who = userOf(mode);
      const made = await make(who, { rating: 'pg13' });
      assert.equal(m.untraced.gateNeededFor(m.check.adultFileKey(made.image)!), false);
      assert.equal((await waysOut(who, made)).length > 0, true);
      assert.deepEqual([...new Set(asked)], [true]);
    });
    for (const [what, table] of [
      ['the stored answers', 'comfy_file_checks'],
      ['the list of what is held', ADULT_HELD_KEY],
    ] as const) {
      it(`what it needs is known, ${what} can’t be read: it stays`, async t => {
        read = 'clean';
        const who = userOf(mode);
        const made = await make(who, { rating: 'pg13' });
        assert.deepEqual(await waysOut(who, made), EVERYWHERE);
        // An answer about something else: what the file needs is still kept.
        m.db
          .getStudioDb()
          .exec("INSERT INTO comfy_file_checks VALUES ('f:another', 'a', 'clear', NULL, 1)");
        const leaves = () => stillLeaves(who, made.url);
        assert.deepEqual(await leaves(), EVERYWHERE);
        const failing = readsFail(t, table);
        assert.equal(m.untraced.gateNeededFor(m.check.adultFileKey(made.image)!), false);
        assert.deepEqual(await leaves(), []);
        failing.mock.restore();
        assert.deepEqual(await leaves(), EVERYWHERE);
      });
    }
    it('what it needs is known, whether anything was written can’t be read: it stays', async t => {
      read = 'clean';
      const who = userOf(mode);
      const made = await make(who, { rating: 'pg13' });
      assert.deepEqual(await waysOut(who, made), EVERYWHERE);
      const get = StatementSync.prototype.get;
      t.mock.method(StatementSync.prototype, 'get', function (this: StatementSync, ...args: never[]) {
        if (/data_version|total_changes|schema_version/.test(this.sourceSQL)) {
          throw new Error('disk I/O error');
        }
        return Reflect.apply(get, this, args);
      });
      assert.equal(m.untraced.gateNeededFor(m.check.adultFileKey(made.image)!), true);
      assert.deepEqual(await stillLeaves(who, made.url), []);
    });
    for (const [what, table] of [
      ['the jobs of the file', 'comfy_owned_files'],
      ['the graph of its job', 'submitted_graphs'],
      ['the rating of its job', 'adult-job-rating'],
    ] as const) {
      it(`${what}, not known just now: the full check is needed`, async t => {
        const made = await make(userOf(mode), { rating: 'pg13' });
        const key = m.check.adultFileKey(made.image)!;
        assert.equal(m.untraced.gateNeededFor(key), false);
        forgetWorkedOutForTests();
        readsFail(t, table);
        assert.equal(m.untraced.gateNeededFor(key), true);
      });

      it(`${what}, asked for before, not read now: the kept answer stands until a write`, async t => {
        const made = await make(userOf(mode), { rating: 'pg13' });
        const key = m.check.adultFileKey(made.image)!;
        assert.equal(m.untraced.gateNeededFor(key), false);
        const failing = readsFail(t, table);
        assert.equal(m.untraced.gateNeededFor(key), false, 'nothing was written');
        m.db.getStudioDb().exec('UPDATE comfy_owned_files SET at = at + 1');
        assert.equal(m.untraced.gateNeededFor(key), true, 'written, and not read');
        failing.mock.restore();
        assert.equal(m.untraced.gateNeededFor(key), false, 'read again');
      });
    }
  });
}

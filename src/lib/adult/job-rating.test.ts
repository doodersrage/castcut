/**
 * The rating of a still's scene, kept with its job when it is queued (sqlite/job-rating.ts), and
 * what the server then asks about its picture: a sultry scene that says so only in mild words is
 * not taken for a clothed one, and no rating takes away a question asked before. Text and made-up
 * jobs only.
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, it, mock } from 'node:test';

/** The request being answered, as next/headers gives it. */
let incoming = new Headers();
mock.module('server-only', { defaultExport: {}, namedExports: {} });
mock.module('next/headers', { namedExports: { headers: async () => incoming } });

import { adultFileKey } from '../gallery/adult-check';
import { servicesAbsent } from '../server/absent-services-test-helper';
import { SUGGESTIVE_COVERAGE_LINE } from '../wardrobe/clothed-coverage';

servicesAbsent();

const COMFY = 'http://127.0.0.1:8188';
const load = async () => ({
  db: await import('../sqlite/studio-db'),
  kv: await import('../sqlite/kv'),
  owners: await import('../sqlite/comfy-file-owners'),
  graphs: await import('../sqlite/submitted-graphs'),
  verdicts: await import('./server-verdict-server'),
  auth: await import('../auth/store'),
  session: await import('../auth/session'),
  queue: await import('../../app/api/comfyui/route'),
  storage: await import('../../app/api/storage/route'),
  watcher: await import('../server/run-watcher-server'),
  watched: await import('../sqlite/run-watch-jobs'),
  runs: await import('../sqlite/scene-runs'),
  status: await import('../comfyui/status'),
});
let m: Awaited<ReturnType<typeof load>>;
let tempDir = '';
const realFetch = globalThis.fetch;
const KEYS = [
  'PROMPT_DATA_DIR',
  'PROMPT_AUTH_ENABLED',
  'PROMPT_SESSION_SECRET',
  'COMFYUI_API_URL',
] as const;
const saved = KEYS.map(key => [key, process.env[key]] as const);

beforeEach(async () => {
  tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'castcut-job-rating-'));
  process.env.PROMPT_DATA_DIR = tempDir;
  process.env.COMFYUI_API_URL = COMFY;
  process.env.PROMPT_SESSION_SECRET = 'a-test-secret-that-is-long-enough-0123456789';
  delete process.env.PROMPT_AUTH_ENABLED;
  incoming = new Headers();
  m = await load();
  m.db.closeStudioDb();
  m.owners.resetComfyOwnerBackfillMemo();
  m.auth.invalidateAuthStoreCache();
  globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(input instanceof Request ? input.url : String(input));
    if (url.pathname !== '/prompt') return new Response('no', { status: 404 });
    return Response.json({ prompt_id: JSON.parse(String(init?.body)).prompt_id });
  }) as typeof fetch;
});
afterEach(() => {
  globalThis.fetch = realFetch;
  m.db.closeStudioDb();
  m.auth.invalidateAuthStoreCache();
  for (const [key, value] of saved) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
  fs.rmSync(tempDir, { recursive: true, force: true });
});

const graph = (text: string, seed = 1) => ({
  '1': { class_type: 'CLIPTextEncode', inputs: { text } },
  '2': { class_type: 'CLIPTextEncode', inputs: { text: 'blurry' } },
  '3': {
    class_type: 'KSampler',
    inputs: { positive: ['1', 0], negative: ['2', 0], latent_image: ['4', 0], seed },
  },
});
type Scene = { rating?: unknown; repeatOf?: string };
/** A job the server sent; `now` 1 is long before the first one with a rating. */
const sent = (promptId: string, text: string, scene?: Scene, now?: number) =>
  m.graphs.recordSubmittedGraph({
    promptId,
    graph: graph(text),
    ...(scene ? { scene } : {}),
    ...(now ? { now } : {}),
  });
/** A job an older version of the app kept: its graph alone. */
const sentBefore = (promptId: string, text: string, at = 1) =>
  m.db
    .getStudioDb()
    .prepare('INSERT INTO submitted_graphs (prompt_id, graph, created_at) VALUES (?, ?, ?)')
    .run(promptId, JSON.stringify(graph(text)), at);
const asked = (id: string) => m.verdicts.stillQuestionsFor({ own: [id] }).bare;
const kept = (id: string) => m.kv.readKv('global', `adult-job-rating:${id}`);

const MILD = [
  'erotic mood, two adults on a sofa',
  'a sultry adult woman by the window',
  'an adult woman in lingerie',
  'an adult woman, nipples visible through the silk',
];
const COVERED = `an adult woman in lingerie. ${SUGGESTIVE_COVERAGE_LINE}`;

describe('what a scene’s rating changes', () => {
  for (const text of MILD) {
    for (const rating of ['sultry', 'explicit', 'raunchy', 'intimate']) {
      it(`${rating}, "${text}": not asked about bare skin`, () => {
        sent('a', text, { rating });
        assert.equal(asked('a'), false);
      });
    }
    for (const rating of [undefined, 'suggestive', 'everyday', 'pg13', 'anything', 'SULTRY', 1, {}]) {
      it(`${JSON.stringify(rating) ?? 'no rating'}, "${text}": asked`, () => {
        sent('a', text, { rating });
        assert.equal(asked('a'), true);
      });
    }
  }
  it('Suggestive wins over words that ask for nudity', () => {
    sent('a', 'a nude figure study', { rating: 'suggestive' });
    assert.equal(asked('a'), true);
  });
  it('a coverage line wins over any rating', () => {
    sent('a', COVERED, { rating: 'sultry' });
    sent('b', `MOOD: suggestive heat. an adult woman in lingerie`, { rating: 'raunchy' });
    assert.deepEqual([asked('a'), asked('b')], [true, true]);
  });
  it('a job asked about for its plain words is still asked, whatever its rating', () => {
    for (const text of ['an adult woman reads by the window', 'bare breasts']) {
      sent('a', text, { rating: 'raunchy' });
      assert.equal(asked('a'), true, text);
    }
  });
  it('several jobs of one file: each must allow it', () => {
    sent('a', MILD[1]!, { rating: 'sultry' });
    sent('b', MILD[1]!, { rating: 'sultry' });
    sent('c', MILD[1]!);
    assert.equal(m.verdicts.stillQuestionsFor({ own: ['a', 'b'] }).bare, false);
    assert.equal(m.verdicts.stillQuestionsFor({ own: ['a', 'c'] }).bare, true);
  });
});

describe('jobs from before ratings were kept', () => {
  const file = { filename: 'made.png', subfolder: '', type: 'output' };
  const fileOf = (job: string) => {
    m.db
      .getStudioDb()
      .prepare(
        `INSERT INTO comfy_owned_files (file_key, owner, origin, prompt_id, at) VALUES (?, '', 'job', ?, 1)`
      )
      .run(adultFileKey(file)!, job);
    return m.verdicts.fileAskedAboutBareSkin(adultFileKey(file)!);
  };
  for (const [when, start] of [
    ['before the first rated job', false],
    ['after it', true],
  ] as const) {
    it(`${when}: judged by the adult words alone, as they were`, () => {
      sentBefore('old', MILD[2]!);
      sentBefore('plain', 'an adult woman reads by the window');
      if (start) sent('new', MILD[2]!);
      assert.deepEqual([asked('old'), asked('plain')], [false, true]);
    });
    it(`${when}: its file by itself isn't newly asked, unless it must stay clothed`, () => {
      sentBefore('old', 'an adult woman reads by the window');
      sentBefore('covered', COVERED);
      if (start) sent('new', MILD[2]!);
      assert.equal(fileOf('old'), false);
      assert.equal(asked('covered'), true);
      m.db.getStudioDb().exec('DELETE FROM comfy_owned_files');
      assert.equal(fileOf('covered'), true);
    });
  }
  it('queued by an older version after ratings were kept: asked', () => {
    sent('new', MILD[1]!, { rating: 'sultry' }, 1000);
    sentBefore('back', MILD[2]!, 1000);
    sentBefore('older', MILD[2]!, 999);
    assert.deepEqual([asked('back'), asked('older')], [true, false]);
  });
  it('the start is written once', () => {
    sentBefore('old', MILD[2]!);
    sent('new', 'x', undefined, 1000);
    sent('newer', 'x', undefined, 5000);
    assert.deepEqual(m.kv.readKv('global', 'adult-job-rating-since'), { at: 1000 });
    m.db.getStudioDb().exec("UPDATE kv SET json = '{' WHERE key = 'adult-job-rating-since'");
    assert.equal(asked('old'), true);
  });
});

describe('a repeat', () => {
  it('takes the rating of the job it repeats, unless the scene’s rating now allows less', () => {
    sent('a', MILD[1]!, { rating: 'sultry' });
    sent('p', MILD[1]!, { rating: 'pg13' });
    sent('b', MILD[2]!, { repeatOf: 'a', rating: 'pg13' });
    sent('c', MILD[2]!, { repeatOf: 'a' });
    sent('d', MILD[1]!, { repeatOf: 'p', rating: 'sultry' });
    assert.deepEqual([kept('b'), kept('c'), kept('d')], [{ r: 'pg13', n: 1 }, { r: 'sultry' }, { r: 'pg13', n: 1 }]);
    assert.deepEqual([asked('b'), asked('c'), asked('d')], [true, false, true]);
  });
  it('Suggestive wins, now or then, whatever else is said', () => {
    sent('a', MILD[1]!, { rating: 'sultry' });
    sent('s', MILD[1]!, { rating: 'suggestive' });
    sentBefore('earlier', MILD[2]!);
    sentBefore('covered', COVERED);
    sent('covered-sultry', COVERED, { rating: 'sultry' });
    const REPEATS: [string, Scene][] = [
      ['now, of a sultry one', { repeatOf: 'a', rating: 'suggestive' }],
      ['now, of an earlier one', { repeatOf: 'earlier', rating: 'suggestive' }],
      ['then, now sultry', { repeatOf: 's', rating: 'sultry' }],
      ['then, now nothing', { repeatOf: 's' }],
      ['then by its coverage line', { repeatOf: 'covered', rating: 'explicit' }],
      ['then by its coverage line, though rated', { repeatOf: 'covered-sultry', rating: 'sultry' }],
    ];
    for (const [name, scene] of REPEATS) {
      sent('b', MILD[2]!, scene);
      assert.equal((kept('b') as { r?: string }).r, 'suggestive', name);
      assert.equal(asked('b'), true, name);
    }
  });
  it('of an earlier job, now PG-13, the same words: asked', () => {
    sentBefore('old', MILD[2]!);
    sent('a', MILD[2]!, { repeatOf: 'old', rating: 'pg13' });
    assert.deepEqual([kept('a'), asked('a')], [{ r: 'pg13' }, true]);
  });
  it('a close-up and an end picture, made after the scene’s rating was changed', async () => {
    const { filmAnglePrompt } = await import('../film/angles-client');
    const { buildDayEndPoseEditPrompt } = await import('../day/end-pose');
    const EDITS = [filmAnglePrompt('face', 'she reads'), buildDayEndPoseEditPrompt('sits down', 'woman')];
    for (const text of EDITS) {
      for (const [was, now, counts] of [
        ['sultry', 'clean', 'clean'],
        ['clean', 'sultry', 'clean'],
        ['suggestive', 'sultry', 'suggestive'],
        ['sultry', 'suggestive', 'suggestive'],
      ] as const) {
        sent('still', MILD[1]!, { rating: was });
        sent('edit', text, { repeatOf: 'still', rating: now });
        assert.deepEqual(kept('edit'), { r: counts, n: 1 }, `${was}, then ${now}`);
        // (Plain words: asked, as before ratings were kept, whatever the rating.)
        assert.equal(asked('edit'), true);
      }
    }
  });
  it('of an earlier job, the same words but for spaces and capitals: as the earlier one, three deep', () => {
    sentBefore('old', MILD[2]!);
    sent('a', MILD[2]!, { repeatOf: 'old' });
    sent('b', `  ${MILD[2]!.toUpperCase().replaceAll(' ', '  ')}\n`, { repeatOf: 'a' });
    sent('c', MILD[2]!, { repeatOf: 'b' });
    assert.deepEqual([asked('a'), asked('b'), asked('c')], [false, false, false]);
  });
  it('of an earlier job, one word changed: asked; with a sultry rating: not', () => {
    sentBefore('old', MILD[2]!);
    sent('a', `${MILD[2]!} outdoors`, { repeatOf: 'old' });
    sent('b', `${MILD[2]!} outdoors`, { repeatOf: 'old', rating: 'sultry' });
    assert.deepEqual([asked('a'), asked('b')], [true, false]);
  });
  it('of an earlier job whose words aren’t known, one that isn’t there, or a later one with none: asked', () => {
    m.db
      .getStudioDb()
      .prepare('INSERT INTO submitted_graphs (prompt_id, graph, created_at) VALUES (?, ?, 1)')
      .run('wordless', JSON.stringify({ '1': { class_type: 'X', inputs: { text: MILD[2] } } }));
    sent('later', MILD[2]!);
    for (const repeatOf of ['wordless', 'nothing', 'later', '']) {
      sent('a', MILD[2]!, { repeatOf });
      assert.equal(asked('a'), true, repeatOf);
    }
    const wordless = { '1': { class_type: 'X', inputs: { text: MILD[2] } } };
    m.graphs.recordSubmittedGraph({
      promptId: 'b',
      graph: wordless,
      scene: { repeatOf: 'wordless' },
    });
    assert.equal(kept('b'), null);
  });
  it('of a job that had to stay clothed: asked, whatever it was rated', () => {
    sentBefore('old', COVERED);
    sent('rated', COVERED, { rating: 'sultry' });
    sent('a', COVERED, { repeatOf: 'old' });
    sent('b', MILD[2]!, { repeatOf: 'rated' });
    assert.deepEqual([asked('a'), asked('b')], [true, true]);
  });
});

describe('how it is kept', () => {
  it('as long as the graph', () => {
    const record = (promptId: string, now: number) =>
      m.graphs.recordSubmittedGraph({
        promptId,
        graph: graph('x'),
        scene: { rating: 'sultry' },
        now,
        limit: 2,
      });
    [1, 2, 3].forEach(n => record(`j${n}`, n));
    assert.deepEqual([kept('j1'), kept('j2'), kept('j3')], [null, { r: 'sultry' }, { r: 'sultry' }]);
  });
  it('not written: said in the log, the graph is kept, and the still is asked', t => {
    const log = t.mock.method(console, 'error', () => undefined);
    m.db.getStudioDb().exec(
      `CREATE TRIGGER no_rating BEFORE INSERT ON kv WHEN NEW.key LIKE 'adult-job-rating:%'
       BEGIN SELECT RAISE(ABORT, 'full'); END`
    );
    assert.equal(sent('a', MILD[1]!, { rating: 'sultry' }), true);
    assert.equal(log.mock.callCount(), 1);
    assert.equal(m.graphs.readSubmittedGraph('a') !== null, true);
    assert.equal(asked('a'), true);
  });
  it('the storage route takes neither row', async () => {
    sent('a', MILD[1]!, { rating: 'suggestive' });
    for (const namespace of ['adult-job-rating:a', 'adult-job-rating-since', 'adult-job-rating']) {
      const response = await m.storage.POST(
        new Request('http://castcut.test/api/storage', {
          method: 'POST',
          body: JSON.stringify({ namespace, data: { r: 'sultry', at: 9e15 } }),
        })
      );
      assert.equal(response.status, 400);
    }
    assert.deepEqual(kept('a'), { r: 'suggestive' });
    assert.equal(asked('a'), true);
  });
  it('a lost job queued again by the server keeps it', async () => {
    const lost = (id: string) => {
      const run = { id: `run-${id}`, castId: 'c', items: [], state: 'handed', log: [] };
      m.runs.writeSceneRun('global', {
        ...run,
        handOff: { sceneIds: ['s'], handed: { s: id } },
        updatedAt: Date.now(),
      } as never);
      m.watched.markJobSeen(id, { runId: run.id, sceneId: 's', comfyUrl: COMFY });
    };
    sentBefore('old', MILD[2]!);
    sent('rated', MILD[1]!, { rating: 'sultry' });
    sent('none', MILD[1]!);
    ['old', 'rated', 'none'].forEach(lost);
    const again = new Map<string, string>();
    await m.watcher.tickRunWatcher({
      status: async (promptId: string) => ({
        promptId,
        status: 'error',
        statusMessage: m.status.COMFY_PROMPT_LOST_MESSAGE,
        comfyUrl: COMFY,
      }),
      submit: async (sentGraph: Record<string, unknown>) => {
        const text = (sentGraph['1'] as { inputs: { text: string } }).inputs.text;
        const id = `again-${again.size}`;
        again.set(id, text);
        return id;
      },
    } as never);
    const texts = [...again].map(([id, text]) => [text, asked(id)]);
    assert.deepEqual(
      texts.sort(),
      [
        [MILD[1], false],
        [MILD[1], true],
        [MILD[2], false],
      ].sort()
    );
  });
});

for (const mode of ['sign-in off', 'sign-in on'] as const) {
  describe(`queued through the app (${mode})`, () => {
    let cookies: Record<string, string> = {};
    beforeEach(() => {
      cookies = {};
      if (mode === 'sign-in off') return;
      process.env.PROMPT_AUTH_ENABLED = 'true';
      m.auth.invalidateAuthStoreCache();
      for (const name of ['admin', 'alice', 'bob']) {
        const user = m.auth.upsertUser({
          id: name,
          username: name,
          password: `${name}-password-long-enough`,
          role: name === 'admin' ? 'admin' : 'user',
          groupIds: [],
          blockedFeatures: [],
          enabled: true,
        });
        const token = m.session.createSessionToken({
          userId: user.id,
          username: user.username,
          role: user.role,
        });
        cookies[name] = `prompt-studio-session=${token}`;
      }
    });
    /** Queue as the page does; the ids of the jobs, once their graphs are kept. */
    async function queue(who: string, text: string, extra: Record<string, unknown> = {}) {
      incoming = new Headers({
        'content-type': 'application/json',
        ...(cookies[who] ? { cookie: cookies[who]! } : {}),
      });
      const response = await m.queue.POST(
        new Request('http://castcut.test/api/comfyui', {
          method: 'POST',
          headers: incoming,
          body: JSON.stringify({
            prompt: text,
            model: 'qwen-image-edit-2511',
            comfy: { apiUrl: COMFY, workflowJson: JSON.stringify(graph(text)), workflowFinal: true },
            ...extra,
          }),
        })
      );
      const body = await response.json();
      assert.equal(response.status, 200, JSON.stringify(body));
      const ids: string[] = body.results
        ? body.results.map((result: { promptId: string }) => result.promptId)
        : [body.promptId];
      for (let i = 0; i < 100 && !ids.every(id => m.graphs.readSubmittedGraph(id)); i += 1) {
        await new Promise(resolve => setTimeout(resolve, 5));
      }
      return ids;
    }

    it('its rating is kept, one job or several; an unknown one isn’t', async () => {
      const [one] = await queue('alice', MILD[1]!, { rating: 'sultry' });
      assert.deepEqual(kept(one!), { r: 'sultry' });
      assert.equal(asked(one!), false);
      const several = await queue('alice', MILD[1]!, {
        prompts: [MILD[1], MILD[1]],
        rating: 'sultry',
      });
      assert.deepEqual(several.map(asked), [false, false]);
      const [odd] = await queue('alice', MILD[1]!, { rating: { r: 'sultry' } });
      assert.equal(kept(odd!), null);
      assert.equal(asked(odd!), true);
    });
    for (const [where, words] of [
      ['Story', 'An adult woman in lingerie stands by the window.\nShe is an adult, 34 years old.'],
      ['Short', 'keep everything as it is; she sits down on the sofa in her lingerie'],
    ] as const) {
      const RATINGS = ['clean', 'pg13', 'suggestive', 'sultry', 'explicit'];
      const allows = (rating: string) => rating === 'sultry' || rating === 'explicit';
      for (const was of RATINGS) {
        it(`${where}: a still made again, ${was} then, any rating now: asked unless both allow nudity`, async () => {
          for (const now of RATINGS) {
            const [last] = await queue('alice', words, { rating: was });
            const [again] = await queue('alice', words, { rating: now, repeatOf: last });
            assert.equal(asked(again!), !(allows(was) && allows(now)), `${was}, then ${now}`);
          }
        });
      }
      it(`${where}: it names a take that isn’t the last: judged by that one and the rating now`, async () => {
        const [suggestive] = await queue('alice', words, { rating: 'suggestive' });
        const [sultry] = await queue('alice', words, { rating: 'sultry' });
        const [clean] = await queue('alice', words, { rating: 'clean' });
        for (const [named, now, counts] of [
          [suggestive, 'sultry', 'suggestive'],
          [suggestive, 'clean', 'suggestive'],
          [sultry, 'clean', 'clean'],
          [sultry, 'suggestive', 'suggestive'],
          [sultry, 'sultry', 'sultry'],
          [clean, 'sultry', 'clean'],
        ] as const) {
          const [again] = await queue('alice', words, { rating: now, repeatOf: named });
          assert.equal((kept(again!) as { r?: string }).r, counts, `${counts}, now ${now}`);
          assert.equal(asked(again!), counts !== 'sultry');
        }
      });
    }
    it('a repeat sent with a rating the server doesn’t know: none, so asked; sent with none, the old one', async () => {
      const [last] = await queue('alice', MILD[2]!, { rating: 'sultry' });
      for (const rating of ['something else', '', null, { r: 'sultry' }]) {
        const [odd] = await queue('alice', MILD[2]!, { repeatOf: last, rating });
        assert.deepEqual([kept(odd!), asked(odd!)], [{ n: 1 }, true], JSON.stringify(rating));
      }
      const [none] = await queue('alice', MILD[2]!, { repeatOf: last });
      assert.deepEqual([kept(none!), asked(none!)], [{ r: 'sultry' }, false]);
      const [clothed] = await queue('alice', MILD[2]!, { rating: 'suggestive' });
      const [oddOfClothed] = await queue('alice', MILD[2]!, { repeatOf: clothed, rating: 'something else' });
      assert.deepEqual(kept(oddOfClothed!), { r: 'suggestive' });
    });
    it('whose job is repeated isn’t known: no rating but Suggestive, and the full check', async t => {
      const [last] = await queue('alice', MILD[2]!, { rating: 'suggestive' });
      t.mock.method(console, 'warn', () => undefined);
      const db = m.db.getStudioDb();
      const prepare = db.prepare.bind(db);
      t.mock.method(db, 'prepare', (sql: string) => {
        if (sql === 'SELECT owner FROM comfy_owned_jobs WHERE prompt_id = ?') {
          throw new Error('disk I/O error');
        }
        return prepare(sql);
      });
      const [again] = await queue('alice', MILD[2]!, { repeatOf: last, rating: 'sultry' });
      const [clothed] = await queue('alice', MILD[2]!, { repeatOf: last, rating: 'suggestive' });
      assert.deepEqual([kept(again!), asked(again!)], [{ n: 1 }, true]);
      assert.deepEqual([kept(clothed!), asked(clothed!)], [{ r: 'suggestive', n: 1 }, true]);
      assert.equal(m.verdicts.anyAdultRating([again!]), true);
    });
    it('a repeat of one’s own earlier job: as it was; of somebody else’s: asked', async () => {
      sentBefore('old', MILD[2]!);
      sentBefore('unowned', MILD[2]!);
      m.owners.recordComfyJobOwner('old', mode === 'sign-in on' ? 'alice' : '');
      const [own] = await queue('alice', MILD[2]!, { repeatOf: 'old' });
      assert.equal(asked(own!), false);
      const [unowned] = await queue('alice', MILD[2]!, { repeatOf: 'unowned' });
      assert.equal(asked(unowned!), true);
      if (mode === 'sign-in off') return;
      const [other] = await queue('bob', MILD[2]!, { repeatOf: 'old' });
      assert.equal(asked(other!), true);
      const [rated] = await queue('alice', MILD[2]!, { rating: 'sultry' });
      const [stolen] = await queue('bob', MILD[2]!, { repeatOf: rated });
      assert.equal(kept(stolen!), null);
      assert.equal(asked(stolen!), true);
    });
    it('a page that sends an object or a number as the job it repeats is still served', async () => {
      const [id] = await queue('alice', MILD[2]!, { repeatOf: { id: 1 } });
      assert.equal(asked(id!), true);
    });
  });
}

/**
 * What a file needs, and what a film waits for, is kept in memory between asks (db-changes.ts):
 * the answers are those of working it out anew each time, whatever is written between them. The
 * same made-up writes run twice from the same start, once with the memory and once without.
 */
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { after, before, describe, it, mock } from 'node:test';
import { adultFileKey } from '../gallery/adult-check';
import { encodeJson } from '../sqlite/studio-db';
import { GATE_BARE_PENDING_WHY, NOBODY_WHY } from './server-verdict-server';

mock.module('server-only', { namedExports: {} });
const load = async () => ({
  ...(await import('../auth/store')),
  ...(await import('../gallery/kept-files')),
  ...(await import('../gallery/media-store')),
  ...(await import('../sqlite/adult-held')),
  ...(await import('../sqlite/comfy-file-owners')),
  ...(await import('../sqlite/db-changes')),
  ...(await import('../sqlite/studio-db')),
  ...(await import('./film-own-check-server')),
  ...(await import('./picture-check-ready-server')),
  ...(await import('./untraced-file-check-server')),
});
let m: Awaited<ReturnType<typeof load>>;

const FILES = Array.from({ length: 9 }, (_, i) => `file-${i}.png`);
const OWNERS = ['', 'bob'];
const ref = (filename: string) => ({ filename, subfolder: '', type: 'output' });
const KEYS = FILES.map(name => adultFileKey(ref(name))!);
const sha = (text: string) => createHash('sha256').update(text).digest('hex');
const FILM_BYTES = Buffer.from('a whole film');
const HASHES = [...FILES.slice(0, 6).map(sha), sha(FILM_BYTES.toString())];
const ENTRIES = ['e0', 'e1', 'e2', 'e3', 'e4'];
const FILMS = ['film-a', 'film-b'];
const JOBS = Array.from({ length: 6 }, (_, i) => `job-${i}`);
const CLEAN = 'the picture read as clean (nudity score 0.01)';
const WORDS = [
  'a portrait in a garden',
  'a portrait in a garden',
  'A nude woman, explicit.',
  'A nude woman, explicit. Her clothes stay on, covering her chest and hips.',
];
const view = (name: string) =>
  `/api/comfyui/view?${new URLSearchParams({ filename: name, subfolder: '', type: 'output' })}`;

type Statement = { sql: string; values: (string | number | null)[] };
type Random = (below: number) => number;
/** mulberry32 */
function randomOf(seed: number): Random {
  let at = seed;
  return below => {
    at = (at + 0x6d2b79f5) | 0;
    let t = Math.imul(at ^ (at >>> 15), 1 | at);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return (((t ^ (t >>> 14)) >>> 0) % 1_000_003) % below;
  };
}

const kv = (scope: string, key: string, value: unknown): Statement => ({
  sql: 'INSERT OR REPLACE INTO kv (scope, key, json, updated_at) VALUES (?, ?, ?, 1)',
  values: [scope, key, encodeJson(value)],
});
const galleryRow = (owner: string, id: string, entry: object): Statement => ({
  sql: `INSERT OR REPLACE INTO gallery_entries (owner, id, prompt_id, json, updated_at)
        VALUES (?, ?, ?, ?, 1)`,
  values: [
    owner,
    id,
    `row-${id}`,
    encodeJson({ id, status: 'completed', queuedAt: 1, completedAt: 2, ...entry }),
  ],
});
const film = (id: string, names: string[]): Statement =>
  galleryRow('', id, {
    prompt: 'Assembled film · A day',
    derivedKind: 'film',
    images: [{ filename: `${id}.mp4`, subfolder: '', type: 'output' }],
    cutRecipe: {
      version: 1,
      shots: names.map(name => ({ title: '', kind: 'still', url: view(name), entryId: `gone-${name}` })),
    },
  });

/** The links of each account, as stored: changed one at a time. */
type State = { links: Record<string, Record<string, unknown>>; at: number };

function write(random: Random, state: State): Statement[] {
  const one = <T>(of: readonly T[]) => of[random(of.length)]!;
  state.at += 1;
  const link = (id: string, src: string[]) => {
    const scope = one(['global', 'user:bob']);
    const links = (state.links[scope] ??= {});
    if (random(4) === 0) delete links[id];
    else links[id] = { k: [id.replace(/^[a-z]+:/, '')], src, t: 1 };
    return [kv(scope, 'adult-derived-links', { v: 1, links })];
  };
  const source = () => one([one(KEYS), one(KEYS), `e:${one(ENTRIES)}`, `p:${one(JOBS)}`, `h:${one(HASHES)}`]);
  switch (random(20)) {
    case 0:
      return link(`file:${one(KEYS)}`, [source(), source()]);
    case 1:
      return link(`file:${one(KEYS)}`, [`h:${one(HASHES)}`]);
    case 2:
      return link(`${one(['made', 'kept'])}:${one(ENTRIES)}`, [source(), source()]);
    case 3: {
      const id = one(ENTRIES);
      const parent = random(2) ? { parentGalleryEntryId: one(ENTRIES) } : {};
      const mark = random(4) ? {} : { adultCheck: { state: 'pending', at: 1, reason: 'asked' } };
      const entry = { prompt: one(WORDS), images: [ref(one(FILES))], ...parent, ...mark };
      return [galleryRow(one(OWNERS), id, { ...entry, ...(random(2) ? { promptId: one(JOBS) } : {}) })];
    }
    case 4:
      return [
        { sql: 'DELETE FROM gallery_entries WHERE owner = ? AND id = ?', values: [one(OWNERS), one(ENTRIES)] },
      ];
    case 5: {
      const graph = { '1': { class_type: 'CLIPTextEncode', inputs: { text: one(WORDS) } } };
      return [
        {
          sql: 'INSERT OR REPLACE INTO submitted_graphs (prompt_id, graph, created_at) VALUES (?, ?, 5)',
          values: [one(JOBS), JSON.stringify(graph)],
        },
      ];
    }
    case 6:
      return [{ sql: 'DELETE FROM submitted_graphs WHERE prompt_id = ?', values: [one(JOBS)] }];
    case 7:
      return [kv('global', `adult-job-rating:${one(JOBS)}`, { r: one(['clean', 'suggestive', 'explicit']) })];
    case 8:
      return [
        {
          sql: `INSERT OR REPLACE INTO comfy_owned_files (file_key, owner, origin, prompt_id, at)
                VALUES (?, ?, 'output', ?, 1)`,
          values: [one(KEYS), one(OWNERS), random(4) ? one(JOBS) : null],
        },
      ];
    case 9:
      return random(3)
        ? [{ sql: 'DELETE FROM kv WHERE key = ?', values: [`adult-full-check:${one(KEYS)}`] }]
        : [kv('global', `adult-full-check:${one(KEYS)}`, { t: 1 })];
    case 10:
      return [kv('global', `comfy-input-sha:${one(KEYS)}`, one(HASHES))];
    case 11:
      return [kv('global', `comfy-file-job:${one(KEYS)}:${one(JOBS)}`, 1)];
    case 12:
      return [{ sql: 'DELETE FROM comfy_file_checks WHERE sha256 = ?', values: [one(HASHES)] }];
    default: {
      const key = one([one(KEYS), one(KEYS), `f:${sha(`other ${random(3)}`).slice(0, 16)}`]);
      const full = random(2) === 1;
      const asked = one(['age', 'age,bare', 'frames']);
      const [state_, why] = one([
        ['clear', CLEAN],
        ['clear', CLEAN],
        ['pending', 'the model did not answer'],
        ['pending', GATE_BARE_PENDING_WHY],
        ['withheld', 'refused'],
      ] as const);
      return [
        {
          sql: `INSERT OR REPLACE INTO comfy_file_checks (file_key, sha256, state, reason, at)
                VALUES (?, ?, ?, ?, ?)`,
          values: [full ? `gate:${key}` : key, one(HASHES), state_, full ? `asked=${asked}|${why}` : why, state.at],
        },
      ];
    }
  }
}

function put(db: DatabaseSync, statements: readonly Statement[]) {
  for (const { sql, values } of statements) db.prepare(sql).run(...values);
}

const dirs: string[] = [];
const dataDir = process.env.PROMPT_DATA_DIR;
before(async () => {
  m = await load();
});
after(() => {
  m.closeStudioDb();
  m.setPictureCheckReadyForTests(null);
  if (dataDir === undefined) delete process.env.PROMPT_DATA_DIR;
  else process.env.PROMPT_DATA_DIR = dataDir;
  for (const dir of dirs) fs.rmSync(dir, { recursive: true, force: true });
});

/** Every file read as clean, and both films passed by their frames. */
function allPassed() {
  const db = m.getStudioDb();
  const answer = 'INSERT OR REPLACE INTO comfy_file_checks VALUES (?, ?, ?, ?, ?)';
  put(db, [
    { sql: 'DELETE FROM comfy_file_checks', values: [] },
    ...KEYS.map((key, at) => ({ sql: answer, values: [key, HASHES[at % 6]!, 'clear', CLEAN, 1] })),
    // (And nobody is in them: enough for a still that needs no full check, and for no other.)
    ...KEYS.map((key, at) => ({
      sql: answer,
      values: [`gate:${key}`, HASHES[at % 6]!, 'clear', `asked=bare|${NOBODY_WHY}`, 1],
    })),
    ...FILMS.map(id => adultFileKey(ref(`${id}.mp4`))!).flatMap(key => [
      { sql: answer, values: [`gate:${key}`, HASHES[6]!, 'clear', 'asked=age,ages,frames|passed', 2] },
      kv('global', `adult-full-check:${key}`, {}),
    ]),
  ]);
}

/** A new database with two films whose clips left the Gallery, each with its kept file. */
function start() {
  m.closeStudioDb();
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'castcut-need-memory-'));
  dirs.push(dir);
  process.env.PROMPT_DATA_DIR = dir;
  m.resetAdultHeldRegisterCache();
  m.resetComfyOwnerBackfillMemo();
  m.resetFilmOwnChecksForTests();
  m.setPictureCheckReadyForTests(true);
  put(m.getStudioDb(), [film('film-a', FILES.slice(0, 2)), film('film-b', FILES.slice(2, 4))]);
  for (const entryId of FILMS) {
    m.persistGalleryOriginalFile({
      ...{ userId: null, entryId, buffer: FILM_BYTES },
      ...{ contentType: 'video/mp4', filename: `${entryId}.mp4` },
    });
  }
  allPassed();
}

const STEPS = 160;
/** Every answer after every write. `forget`: none is kept. */
async function answersOf(seed: number, forget: boolean): Promise<string[]> {
  start();
  const random = randomOf(seed);
  const state: State = { links: {}, at: 10 };
  const anew = () => {
    if (!forget) return;
    m.resetAdultHeldRegisterCache();
    m.forgetWorkedOutForTests();
    m.resetFilmOwnChecksForTests();
  };
  const other = new DatabaseSync(m.studioDbPath());
  const said: string[] = [];
  const ask = async () => {
    const answers: unknown[] = [];
    const tell = (work: () => unknown) => {
      anew();
      answers.push(work());
    };
    for (const key of KEYS) {
      tell(() => [m.fullCheckOf(key), m.filmFileNeedOf(key), m.galleryRowsOnFullCheck(key)]);
      tell(() => m.storedFilePassStands(key));
    }
    for (const id of ENTRIES) tell(() => [m.keptCopyFullCheck(id), m.adultKeptCopySources('bob', id)]);
    for (const hash of HASHES) tell(() => m.contentFullCheck(hash));
    for (const read of [false, true]) {
      // (The film's own file is read in the background, once: told before and after.)
      if (read) {
        if (!forget) await m.filmOwnChecksIdle();
        else {
          anew();
          m.adultLegacyFilmRegisterFor('');
          await m.filmOwnChecksIdle();
        }
        const films = m.adultLegacyFilmRegisterFor('').entries;
        answers.push(FILMS.map(id => films[id]?.r ?? 'goes'));
        const all = m.adultHeldIndexAllOwners();
        answers.push(FILMS.map(entryId => all.held({ entryId })));
      } else m.adultLegacyFilmRegisterFor('');
    }
    said.push(JSON.stringify(answers));
  };
  try {
    await ask();
    for (let step = 0; step < STEPS; step += 1) {
      if (step % 12 === 11) {
        // (So that films go as well as stay.)
        put(m.getStudioDb(), [
          { sql: "DELETE FROM kv WHERE key LIKE 'adult-full-check:%'", values: [] },
          { sql: "DELETE FROM kv WHERE key = 'adult-derived-links'", values: [] },
          { sql: "DELETE FROM gallery_entries WHERE id LIKE 'e%'", values: [] },
        ]);
        state.links = {};
        allPassed();
        await ask();
      }
      const kept = structuredClone(state.links);
      const statements = write(random, state);
      const how = random(8);
      if (how === 0) put(other, statements);
      else if (how === 1) {
        const db = m.getStudioDb();
        db.exec('BEGIN IMMEDIATE');
        put(db, statements);
        // Asked while it is open, then undone.
        for (const key of KEYS) m.fullCheckOf(key);
        m.adultLegacyFilmRegisterFor('');
        db.exec('ROLLBACK');
        state.links = kept;
      } else put(m.getStudioDb(), statements);
      await ask();
    }
  } finally {
    other.close();
  }
  return said;
}

describe('kept between asks, the answers are those worked out anew', () => {
  for (const seed of [1, 2, 3, 4, 5, 6])
    it(`made-up writes ${seed}: this connection's, another's, and undone ones`, async () => {
      const kept = await answersOf(seed, false);
      const anew = await answersOf(seed, true);
      const at = anew.findIndex((each, step) => each !== kept[step]);
      assert.equal(at, -1, at < 0 ? '' : `after write ${at}:\nkept ${kept[at]}\nanew ${anew[at]}`);
      assert.equal(new Set(anew).size > STEPS / 4, true, `answers: ${new Set(anew).size}`);
      const goes = anew.map(each => each.includes('"goes"'));
      assert.deepEqual([goes.includes(true), goes.includes(false)], [true, true], 'films go and stay');
    });
});

describe('a film that goes, asked about before and after', () => {
  /** Why it stays; null: it goes. */
  const why = () => m.adultLegacyFilmRegisterFor('').entries['film-a']?.r ?? null;
  const link = (src: string[]) =>
    kv('user:bob', 'adult-derived-links', {
      v: 1,
      links: { [`file:${KEYS[0]}`]: { k: [KEYS[0]], src, t: 1 } },
    });
  const graph = (job: string, text: string): Statement => ({
    sql: 'INSERT OR REPLACE INTO submitted_graphs (prompt_id, graph, created_at) VALUES (?, ?, 5)',
    values: [job, JSON.stringify({ '1': { class_type: 'CLIPTextEncode', inputs: { text } } })],
  });
  const madeBy = (key: string, job: string | null, owner = ''): Statement => ({
    sql: 'INSERT OR REPLACE INTO comfy_owned_files VALUES (?, ?, ?, ?, 1)',
    values: [key, owner, 'output', job],
  });
  const answer = (key: string, hash: string, state: string, said: string): Statement => ({
    sql: 'INSERT OR REPLACE INTO comfy_file_checks VALUES (?, ?, ?, ?, 9)',
    values: [key, hash, state, said],
  });
  const other = `f:${sha('another file').slice(0, 16)}`;
  const goes = async () => {
    why();
    await m.filmOwnChecksIdle();
    assert.deepEqual([why(), why()], [null, null], 'it goes');
  };

  const cases: Record<string, [first: Statement[], then: Statement[]]> = {
    'its content is refused under another name': [
      [],
      [answer(other, HASHES[0]!, 'withheld', 'refused')],
    ],
    'the film’s own content waits under another name': [
      [],
      [answer(`gate:${other}`, HASHES[6]!, 'pending', 'asked=age|the model did not answer')],
    ],
    'a file in it waits': [[], [answer(KEYS[1]!, HASHES[1]!, 'pending', 'no answer')]],
    'its answer is taken off': [
      [],
      [`gate:${KEYS[1]}`, KEYS[1]!].map(key => ({
        ...{ sql: 'DELETE FROM comfy_file_checks WHERE file_key = ?', values: [key] },
      })),
    ],
    'its answer is another one of the same time': [
      [],
      [{ sql: "UPDATE comfy_file_checks SET state = 'pending' WHERE file_key = ?", values: [KEYS[1]!] }],
    ],
    'a link to one that needs more, in any list': [
      [madeBy(KEYS[7]!, 'job-1'), graph('job-1', WORDS[2]!)],
      [link([KEYS[7]!])],
    ],
    'the job two steps up is known later': [
      [link([KEYS[7]!]), madeBy(KEYS[7]!, 'job-2'), graph('job-2', WORDS[0]!)],
      [graph('job-2', WORDS[2]!)],
    ],
    'the rating of its job is written later': [
      [madeBy(KEYS[0]!, 'job-1'), graph('job-1', WORDS[0]!)],
      [kv('global', 'adult-job-rating:job-1', { r: 'explicit' })],
    ],
    'a marked row names it': [
      [],
      [galleryRow('bob', 'e1', { prompt: WORDS[2], images: [ref(FILES[0]!)] })],
    ],
    'a job with other words made it too': [
      [graph('job-1', WORDS[2]!)],
      [madeBy(KEYS[0]!, 'job-1', 'bob')],
    ],
    'a mark that it needs the full check': [
      [],
      [kv('global', `adult-full-check:${KEYS[0]}`, { t: 1 })],
    ],
    'the content it was made from has a name that needs more': [
      [link([`h:${HASHES[5]}`]), graph('job-1', WORDS[2]!), madeBy(other, 'job-1')],
      [answer(other, HASHES[5]!, 'clear', CLEAN)],
    ],
  };
  for (const [name, [first, then]] of Object.entries(cases))
    for (const by of ['this connection', 'another connection'] as const)
      it(`${name} (written by ${by}): it stays`, async () => {
        start();
        put(m.getStudioDb(), first);
        await goes();
        const same = m.adultLegacyFilmRegisterFor('');
        // An answer about something else: the same object, so what is built on it stands.
        const else_ = answer(`f:${sha('x').slice(0, 16)}`, sha('x'), 'clear', CLEAN);
        put(m.getStudioDb(), [else_]);
        assert.equal(m.adultLegacyFilmRegisterFor('') === same, true);
        // Written and undone: as before.
        const db = m.getStudioDb();
        db.exec('BEGIN IMMEDIATE');
        put(db, then);
        const inside = why() === null;
        db.exec('ROLLBACK');
        assert.equal(inside, false, 'inside the write');
        assert.equal(why(), null, 'undone');
        if (by === 'this connection') put(db, then);
        else {
          const second = new DatabaseSync(m.studioDbPath());
          put(second, then);
          second.close();
        }
        assert.equal(why() === null, false);
        // As after a restart: the same, from what is stored.
        const said = why();
        m.closeStudioDb();
        m.resetAdultHeldRegisterCache();
        m.resetFilmOwnChecksForTests();
        why();
        await m.filmOwnChecksIdle();
        assert.equal(why(), said);
      });

  it('more answers written at once than are told one by one: every one counts', async () => {
    start();
    const first = [link([`h:${HASHES[5]}`]), graph('job-1', WORDS[2]!), madeBy(other, 'job-1')];
    put(m.getStudioDb(), first);
    await goes();
    m.inStudioWrite(() => {
      put(m.getStudioDb(), [answer(other, HASHES[5]!, 'clear', CLEAN)]);
      for (let i = 0; i < 10_001; i += 1) {
        put(m.getStudioDb(), [answer(`f:${i}`, sha('x'), 'clear', CLEAN)]);
      }
    });
    assert.equal(why() === null, false);
  });

  it('another file in its place, with nothing written: it stays', async () => {
    start();
    await goes();
    const { path: at } = m.keptGalleryFile({ userId: null, entryId: 'film-a', index: 0 })!;
    fs.writeFileSync(at, 'another film');
    assert.equal(why() === null, false);
    await m.filmOwnChecksIdle();
    assert.equal(why() === null, false);
  });

  it('sign-in switched on: a film with another account’s file stays; off again: it goes', async () => {
    const was = process.env.PROMPT_AUTH_ENABLED;
    const signIn = (on: boolean) => {
      process.env.PROMPT_AUTH_ENABLED = String(on);
      m.invalidateAuthStoreCache();
    };
    try {
      signIn(false);
      start();
      why();
      // (The first ask gives every file on record to the shared account.)
      put(m.getStudioDb(), [
        { sql: 'DELETE FROM comfy_owned_files WHERE file_key = ?', values: [KEYS[0]!] },
        madeBy(KEYS[0]!, null, 'bob'),
      ]);
      await goes();
      signIn(true);
      assert.equal(why() === null, false);
      signIn(false);
      assert.equal(why(), null);
    } finally {
      if (was === undefined) delete process.env.PROMPT_AUTH_ENABLED;
      else process.env.PROMPT_AUTH_ENABLED = was;
      m.invalidateAuthStoreCache();
    }
  });
});

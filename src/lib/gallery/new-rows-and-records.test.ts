/**
 * New Gallery rows and their picture check records: a row stored first is noted, and its record is
 * written next. Made-up pictures and answers.
 */
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync } from 'node:fs';
import { afterEach, beforeEach, describe, it } from 'node:test';
import {
  COMFY,
  comfyFiles,
  EVERYWHERE,
  MODES,
  picture,
  pictureCheckAnswers,
  setUpExits,
  TAKE,
  tenMinutesLater,
  userOf,
  view,
  waysOut,
  type Mode,
  type Who,
} from '../adult/copies-of-held-harness';
import type { AdultGateReply } from '../adult/adult-appearance-gate';
import type { ComfyGalleryEntry } from './comfyui-gallery-entry';

setUpExits();

const load = async () => ({
  db: await import('../sqlite/studio-db'),
  kv: await import('../sqlite/kv'),
  held: await import('../sqlite/adult-held'),
  rows: await import('../sqlite/gallery'),
  verdict: await import('../adult/server-verdict-server'),
  release: await import('../adult/adult-release-server'),
  route: await import('../../app/api/storage/route'),
  persist: await import('../../app/api/gallery/media/persist/route'),
});
let m: Awaited<ReturnType<typeof load>>;
let asked = 0;
let answer: 'yes' | 'no' | null = 'yes';
const YES: AdultGateReply = {
  answer: 'yes',
  confidence: 95,
  people: 1,
  youngestAge: 30,
  bare: 'no',
};

beforeEach(async () => {
  m = await load();
  asked = 0;
  answer = 'yes';
  m.release.resetAdultReleasesForTests();
  m.verdict.setServerGateAskForTests(async () => {
    asked += 1;
    const reply = answer && { ...YES, answer, ...(answer === 'no' ? { youngestAge: 15 } : {}) };
    return { available: true, reply };
  });
});
afterEach(async () => {
  await m.release.adultReleasesIdle();
  m.verdict.setServerGateAskForTests(null);
  m.release.resetAdultReleasesForTests();
});

const HELD = 'adult-held-register';
const OWED = 'adult-holds-owed';
const file = (filename: string) => ({ filename, subfolder: '', type: 'output' });
type Mark = ComfyGalleryEntry['adultCheck'];
const PASSED = { state: 'passed', at: 5 } as Mark;
const WITHHELD = { state: 'withheld', cause: 'age', at: 5 } as Mark;
const PENDING = { state: 'pending', sweep: true, at: 5 } as Mark;
const take = (adultCheck: Mark, more: Partial<ComfyGalleryEntry> = {}) =>
  ({
    id: 'the-take',
    promptId: 'job-of-the-take',
    prompt: 'a portrait',
    status: 'completed',
    queuedAt: 1,
    completedAt: 2,
    comfyUrl: COMFY,
    images: [file(TAKE)],
    ...(adultCheck ? { adultCheck } : {}),
    ...more,
  }) as ComfyGalleryEntry;
const other = (adultCheck: Mark, more: Partial<ComfyGalleryEntry>) =>
  take(adultCheck, {
    id: 'made-from-it',
    promptId: 'job-of-the-other',
    images: [file('made.png')],
    ...more,
  });
const scope = (who: Who) => m.kv.kvScopeForUser(who.userId);
const set = (who: Who, key: string, json: string) => {
  m.db
    .getStudioDb()
    .prepare('INSERT OR REPLACE INTO kv (scope, key, json, updated_at) VALUES (?, ?, ?, 1)')
    .run(scope(who), key, json);
};
const unset = (who: Who, key: string) => m.kv.deleteKv(scope(who), key);
const owed = (who: Who) => m.kv.readKv<{ ids: string[] }>(scope(who), OWED)?.ids ?? [];
const post = (who: Who, namespace: string, data: unknown) =>
  m.route.POST(
    new Request('http://castcut.test/api/storage', {
      method: 'POST',
      headers: { 'content-type': 'application/json', ...(who.cookie ? { cookie: who.cookie } : {}) },
      body: JSON.stringify({ namespace, data }),
    })
  );
const send = async (who: Who, namespace: string, data: unknown) => {
  const { status } = await post(who, namespace, data);
  await m.release.adultReleasesIdle();
  return status;
};
const save = async (who: Who, ...entries: ComfyGalleryEntry[]) => {
  const { galleryEntriesForSync } = await import('./adult-check');
  return send(who, 'comfy-gallery', galleryEntriesForSync(entries));
};
/** The rows are stored first; then their records can be written. */
async function storedWithoutHolds(who: Who, ...entries: ComfyGalleryEntry[]): Promise<void> {
  set(who, HELD, 'not json');
  assert.equal(await save(who, ...entries), 503);
  unset(who, HELD);
}
const holdOf = (who: Who, id = 'the-take') =>
  m.held.readAdultHeldRegister(who.userId).entries[id]?.s;
const ask = (who: Who, url = view(TAKE)) =>
  m.held.adultHeldIndexForUser(who.userId).state({ url });
const restart = async () => {
  await m.release.adultReleasesIdle();
  m.db.closeStudioDb();
  m.held.resetAdultHeldRegisterCache();
  m.release.resetAdultReleasesForTests();
};
const leaves = async (who: Who, name = TAKE, promptId = 'job-of-the-take') => {
  await waysOut(who, { url: view(name), image: file(name), promptId });
  await m.release.adultReleasesIdle();
  return waysOut(who, { url: view(name), image: file(name), promptId });
};
/** The page keeps its upload's bytes, held for the adult check, through the real route. */
const upload = async (who: Who, bytes = comfyFiles.get(TAKE)!) => {
  const form = new FormData();
  form.append('kind', 'original');
  form.append('galleryEntryId', 'the-upload');
  form.append('adultHold', 'pending');
  form.append('file', new Blob([new Uint8Array(bytes)], { type: 'image/png' }), 'upload.png');
  const { status } = await m.persist.POST(
    new Request('http://castcut.test/api/gallery/media/persist', {
      method: 'POST',
      headers: who.cookie ? { cookie: who.cookie } : {},
      body: form,
    })
  );
  return status;
};
async function begin(mode: Mode): Promise<Who> {
  await pictureCheckAnswers();
  comfyFiles.set('made.png', picture('made from it'));
  return userOf(mode);
}

for (const mode of MODES) {
  describe(`new rows and their records, ${mode}`, () => {
    for (const [name, mark, state] of [
      ['withheld', WITHHELD, 'withheld'],
      ['waiting', PENDING, 'pending'],
    ] as const) {
      for (const again of [false, true]) {
        it(`${name}${again ? ', after a restart' : ''}: stays`, async () => {
          const who = await begin(mode);
          await storedWithoutHolds(who, take(mark));
          assert.deepEqual(owed(who), ['the-take']);
          if (again) await restart();
          assert.deepEqual(await leaves(who), []);
          assert.equal(holdOf(who), state);
          assert.deepEqual(owed(who), []);
        });
      }

      it(`${name}: the first question has the answer, for everyone`, async () => {
        const who = await begin(mode);
        await storedWithoutHolds(who, take(mark));
        assert.equal(ask(who), state);
        assert.deepEqual(owed(who), []);
        await storedWithoutHolds(who, other(mark, {}));
        assert.equal(m.held.adultHeldIndexAllOwners().held({ url: view('made.png') }), true);
        assert.equal(holdOf(who, 'made-from-it'), state);
      });
    }

    it('the next save writes the hold, and the id leaves the note', async () => {
      const who = await begin(mode);
      await storedWithoutHolds(who, take(WITHHELD));
      assert.equal(await save(who, take(WITHHELD)), 200);
      assert.equal(holdOf(who), 'withheld');
      assert.deepEqual(owed(who), []);
    });

    for (const says of ['yes', 'no'] as const) {
      it(`waiting, the page then says passed: asked, and the server says ${says}`, async () => {
        const who = await begin(mode);
        await storedWithoutHolds(who, take(PENDING));
        answer = null;
        await save(who, take(PASSED));
        assert.equal(asked, 1);
        assert.equal(holdOf(who), 'pending');
        assert.deepEqual(owed(who), []);
        assert.deepEqual(await leaves(who), []);
        await tenMinutesLater();
        answer = says;
        await save(who, take(PASSED));
        assert.equal(holdOf(who), says === 'yes' ? undefined : 'withheld');
        assert.deepEqual(await leaves(who), says === 'yes' ? EVERYWHERE : []);
      });
    }

    it('withheld, the page then says passed: stays, nobody asked', async () => {
      const who = await begin(mode);
      await storedWithoutHolds(who, take(WITHHELD));
      await save(who, take(PASSED));
      assert.equal(asked, 0);
      assert.equal(holdOf(who), 'withheld');
      assert.deepEqual(await leaves(who), []);
    });

    it('a good take is noted, settled, and leaves', async () => {
      const who = await begin(mode);
      await storedWithoutHolds(who, take(undefined));
      assert.deepEqual(owed(who), ['the-take']);
      assert.deepEqual(await leaves(who), EVERYWHERE);
      assert.equal(holdOf(who), undefined);
      assert.deepEqual(owed(who), []);
    });

    for (const [what, more] of [
      ['a take made from it', { parentGalleryEntryId: 'the-take' }],
      ['a film cutting it', { cutRecipe: { shots: [{ url: view(TAKE), entryId: 'the-take' }] } }],
    ] as const) {
      for (const together of [true, false]) {
        it(`${what}, no mark of its own, ${together ? 'stored with it' : 'its source held before'}: stays`, async () => {
          const who = await begin(mode);
          const made = other(undefined, more as never);
          if (together) await storedWithoutHolds(who, take(WITHHELD), made);
          else {
            await save(who, take(WITHHELD));
            const kept = m.db
              .getStudioDb()
              .prepare('SELECT json FROM kv WHERE scope = ? AND key = ?')
              .get(scope(who), HELD) as { json: string };
            await storedWithoutHolds(who, made);
            set(who, HELD, kept.json);
          }
          assert.deepEqual(await leaves(who, 'made.png', 'job-of-the-other'), []);
          assert.equal(holdOf(who, 'made-from-it'), 'withheld');
        });
      }
    }

    it('the note isn’t known just now: everything waits, and it is said', async () => {
      const who = await begin(mode);
      await storedWithoutHolds(who, take(undefined));
      set(who, OWED, 'not json');
      assert.throws(() => ask(who), { name: 'AdultRegisterUnreadable' });
      assert.equal(m.held.adultHeldIndexAllOwners().held({ url: view(TAKE) }), true);
      assert.equal(await save(who, take(undefined)), 503);
      const said = m.db
        .getStudioDb()
        .prepare("SELECT count(*) AS n FROM server_notices WHERE key LIKE 'adult-register-unreadable:%'")
        .get() as { n: number };
      assert.equal(said.n, 1);
      set(who, OWED, JSON.stringify({ v: 1, ids: ['the-take'] }));
      assert.deepEqual(await leaves(who), EVERYWHERE);
    });

    it('the records can’t be written yet: everything waits, and the note stays', async () => {
      const who = await begin(mode);
      await storedWithoutHolds(who, take(WITHHELD));
      m.db.getStudioDb().exec(
        `CREATE TRIGGER no_holds BEFORE INSERT ON kv WHEN NEW.key = '${HELD}'
         BEGIN SELECT RAISE(ABORT, 'test: no room'); END`
      );
      assert.throws(() => ask(who), { name: 'AdultRegisterUnreadable' });
      assert.equal(m.held.adultHeldIndexAllOwners().held({ url: view(TAKE) }), true);
      assert.deepEqual(owed(who), ['the-take']);
      m.db.getStudioDb().exec('DROP TRIGGER no_holds');
      assert.equal(ask(who), 'withheld');
    });

    it('the rows and their note are stored together', async () => {
      const who = await begin(mode);
      m.db.getStudioDb().exec(
        `CREATE TRIGGER no_note BEFORE INSERT ON kv WHEN NEW.key = '${OWED}'
         BEGIN SELECT RAISE(ABORT, 'test: no room'); END`
      );
      set(who, HELD, 'not json');
      assert.throws(
        () => m.rows.upsertGalleryEntries(who.userId ?? '', [take(WITHHELD)]),
        (error: { galleryRowsLost?: boolean }) => error.galleryRowsLost === true
      );
      assert.equal(m.rows.readGalleryEntryById(who.userId ?? '', 'the-take'), null);
      assert.equal(m.rows.countGalleryEntries(who.userId ?? ''), 0);
    });

    for (const [how, remove] of [
      ['by its id', (who: Who) => send(who, 'gallery-deleted-ids', ['the-take'])],
      [
        'by its job',
        async (who: Who) => {
          m.rows.removeGalleryEntriesByPromptIds(who.userId ?? '', ['job-of-the-take']);
          return 200;
        },
      ],
    ] as const) {
      it(`deleted ${how}: held first, then deleted`, async () => {
        const who = await begin(mode);
        await storedWithoutHolds(who, take(WITHHELD), other(undefined, {}));
        assert.equal(await remove(who), 200);
        assert.equal(m.rows.countGalleryEntries(who.userId ?? ''), 1);
        assert.equal(holdOf(who), 'withheld');
        assert.deepEqual(owed(who), []);
        assert.deepEqual(await leaves(who), []);
      });

      it(`deleted ${how} before its record is written: not deleted yet`, async () => {
        const who = await begin(mode);
        await storedWithoutHolds(who, take(WITHHELD));
        set(who, HELD, 'not json');
        assert.notEqual(await remove(who).catch(() => 503), 200);
        assert.equal(m.rows.countGalleryEntries(who.userId ?? ''), 1);
        unset(who, HELD);
        assert.deepEqual(owed(who), ['the-take']);
      });
    }

    it('another take is deleted meanwhile: as ever', async () => {
      const who = await begin(mode);
      await save(who, other(undefined, {}));
      await storedWithoutHolds(who, take(WITHHELD));
      set(who, HELD, 'not json');
      assert.equal(await send(who, 'gallery-deleted-ids', ['made-from-it']), 200);
      assert.equal(m.rows.countGalleryEntries(who.userId ?? ''), 1);
      assert.deepEqual(owed(who), ['the-take']);
    });

    it('a waiting take the server has checked already gets no new hold', async () => {
      const who = await begin(mode);
      await storedWithoutHolds(who, take(PENDING));
      m.verdict.markEntryConfirmed(who.userId, 'the-take', 'a'.repeat(64));
      ask(who);
      assert.equal(holdOf(who), undefined);
      assert.deepEqual(owed(who), []);
    });

    it('two saves in that time: both are noted, the oldest too', async () => {
      const who = await begin(mode);
      set(who, HELD, 'not json');
      await save(who, take(WITHHELD));
      for (let at = 0; at < 30; at += 1) await save(who, other(undefined, { id: `more-${at}` }));
      assert.equal(owed(who).length, 31);
      unset(who, HELD);
      assert.equal(ask(who), 'withheld');
    });

    it('a row that was there already, saved again with no stricter mark, is not noted', async () => {
      const who = await begin(mode);
      await save(who, take(undefined));
      await storedWithoutHolds(who, take(undefined));
      assert.deepEqual(owed(who), []);
    });

    it('someone else’s note is settled for them, and only theirs', async () => {
      const who = await begin(mode);
      const them: Who = { userId: 'somebody-else' };
      set(them, HELD, 'not json');
      assert.throws(() => m.rows.upsertGalleryEntries('somebody-else', [take(WITHHELD)]));
      unset(them, HELD);
      await save(who, other(undefined, {}));
      assert.deepEqual(owed(them), ['the-take']);
      assert.equal(m.held.adultHeldIndexAllOwners().held({ url: view(TAKE) }), true);
      assert.deepEqual(owed(them), []);
      assert.equal(holdOf(them), 'withheld');
      assert.equal(holdOf(who), undefined);
    });

    for (const [name, mark] of [
      ['waiting', PENDING],
      ['with no mark', undefined],
      ['passed by the page', PASSED],
    ] as const) {
      it(`an upload whose row (${name}) was saved first: held`, async () => {
        const who = await begin(mode);
        answer = null;
        set(who, HELD, 'not json');
        const row = other(mark, { id: 'the-upload', promptId: '', images: [] });
        assert.equal(await save(who, row), 503);
        assert.equal(await upload(who), 503);
        unset(who, HELD);
        assert.equal(await upload(who), 200);
        assert.equal(holdOf(who, 'the-upload'), 'pending');
        const url = '/api/gallery/media/the-upload?variant=original';
        assert.equal(ask(who, url), 'pending');
        assert.equal(m.rows.countGalleryEntries(who.userId ?? ''), 1);
      });
    }

    it('an upload the server has let go: the same bytes again get no new hold, new ones do', async () => {
      const who = await begin(mode);
      const url = '/api/gallery/media/the-upload?variant=original';
      assert.equal(await upload(who), 200);
      assert.equal(holdOf(who, 'the-upload'), 'pending');
      await save(who, other(PASSED, { id: 'the-upload', promptId: '', images: [] }));
      assert.equal(m.verdict.entryConfirmed(who.userId, 'the-upload'), true);
      assert.equal(holdOf(who, 'the-upload'), undefined);
      const times = asked;

      assert.equal(await upload(who), 200);
      assert.equal(holdOf(who, 'the-upload'), undefined);
      assert.equal(ask(who, url), null);
      await m.release.adultReleasesIdle();
      assert.equal(asked, times, 'nobody is asked again');

      // The stored answers come first.
      const { writeComfyFileCheck } = await import('../sqlite/comfy-file-owners');
      const bytes = createHash('sha256').update(comfyFiles.get(TAKE)!).digest('hex');
      writeComfyFileCheck('gate:f:elsewhere', bytes, 'withheld', 'asked=age|no');
      answer = null;
      assert.equal(await upload(who), 200);
      assert.equal(holdOf(who, 'the-upload'), 'pending');
      m.db.getStudioDb().prepare("DELETE FROM comfy_file_checks WHERE file_key LIKE '%elsewhere'").run();
      m.held.liftAdultHolds(who.userId, ['the-upload'], m.held.readAdultHeldRegister(who.userId));
      m.held.resetAdultHeldRegisterCache();
      assert.equal(await upload(who), 200);
      assert.equal(holdOf(who, 'the-upload'), undefined);

      assert.equal(await upload(who, picture('another upload')), 200);
      assert.equal(holdOf(who, 'the-upload'), 'pending');
      assert.equal(ask(who, url), 'pending');
    });

    it('a deletion that can’t be saved yet is said as one, and counts once it is sent again', async () => {
      const who = await begin(mode);
      await storedWithoutHolds(who, take(WITHHELD));
      set(who, HELD, 'not json');
      const refused = await post(who, 'gallery-deleted-ids', ['the-take']);
      assert.equal(refused.status, 503);
      const { error } = (await refused.json()) as { error: string };
      assert.match(error, /^The deletion wasn't saved on the server: .*tried again/);
      assert.doesNotMatch(error, /Gallery couldn't be saved/);
      const saved = (await (await post(who, 'comfy-gallery', [take(WITHHELD)])).json()) as {
        error: string;
      };
      assert.match(saved.error, /^The Gallery couldn't be saved on the server/);
      unset(who, HELD);
      assert.equal(await send(who, 'gallery-deleted-ids', ['the-take']), 200);
      assert.equal(m.rows.countGalleryEntries(who.userId ?? ''), 0);
    });
  });
}

/** What the server's own row of a take says. */
const rowOf = (who: Who, id = 'the-take') => {
  const row = m.db
    .getStudioDb()
    .prepare('SELECT json FROM gallery_entries WHERE owner = ? AND id = ?')
    .get(who.userId ?? '', id) as { json: string } | undefined;
  return row ? (JSON.parse(row.json) as ComfyGalleryEntry) : null;
};
/** Another process has the database until it is let go. */
async function taken(): Promise<{ letGo: () => Promise<void> }> {
  const flag = `${m.db.studioDbPath()}.taken`;
  const child = spawn(
    process.execPath,
    [
      '-e',
      `const { DatabaseSync } = require('node:sqlite');
       const db = new DatabaseSync(process.argv[1]);
       db.exec('PRAGMA busy_timeout=5000');
       db.exec('BEGIN IMMEDIATE');
       require('node:fs').writeFileSync(process.argv[2], '');
       process.stdin.on('end', () => { db.exec('COMMIT'); db.close(); }).resume();
       setTimeout(() => process.exit(), 60_000).unref();`,
      m.db.studioDbPath(),
      flag,
    ],
    { stdio: ['pipe', 'ignore', 'ignore'] }
  );
  const gone = new Promise<void>(resolve => child.once('exit', () => resolve()));
  for (let waited = 0; !existsSync(flag) && waited < 10_000; waited += 20) {
    await new Promise(resolve => setTimeout(resolve, 20));
  }
  assert.ok(existsSync(flag), 'it has the database');
  return {
    letGo: () => {
      child.stdin!.end();
      return gone;
    },
  };
}

for (const mode of MODES) {
  describe(`a take the server has, marked while the database can't be written, ${mode}`, () => {
    for (const [name, mark, state] of [
      ['withheld', WITHHELD, 'withheld'],
      ['waiting', PENDING, 'pending'],
    ] as const) {
      for (const again of [false, true]) {
        it(`${name}${again ? ', after a restart' : ''}: its mark is changed`, async () => {
          const who = await begin(mode);
          assert.equal(await save(who, take(PASSED)), 200);
          const before = rowOf(who)!;
          await storedWithoutHolds(who, take(mark));
          assert.deepEqual(owed(who), ['the-take']);
          const after = rowOf(who)!;
          assert.equal(after.adultCheck?.state, state);
          assert.deepEqual({ ...after, adultCheck: null }, { ...before, adultCheck: null });
          if (again) await restart();
          assert.deepEqual(await leaves(who), []);
          assert.equal(holdOf(who), state);
          assert.deepEqual(owed(who), []);
        });
      }
    }

    for (const [name, has, says] of [
      ['withheld, then waiting', WITHHELD, PENDING],
      ['withheld, then passed', WITHHELD, PASSED],
      ['waiting, then passed', PENDING, PASSED],
    ] as const) {
      it(`${name}: the mark it has`, async () => {
        const who = await begin(mode);
        await storedWithoutHolds(who, take(has));
        assert.notEqual(ask(who), undefined);
        await storedWithoutHolds(who, take(says));
        assert.equal(rowOf(who)?.adultCheck?.state, has!.state);
        assert.deepEqual(owed(who), []);
      });
    }

    it('withheld until asked again, then for good', async () => {
      const who = await begin(mode);
      await save(who, take({ state: 'withheld', cause: 'unchecked', at: 5 } as Mark));
      await storedWithoutHolds(who, take(WITHHELD));
      assert.equal(rowOf(who)?.adultCheck?.cause, 'age');
      assert.deepEqual(await leaves(who), []);
    });

    it('another copy of the module took the save', async () => {
      const who = await begin(mode);
      assert.equal(await save(who, take(undefined)), 200);
      // As the start-up code and each route have their own in the built app.
      const copy = (await import(
        `../sqlite/adult-held.ts?copy=${mode.replace(' ', '-')}`
      )) as typeof import('../sqlite/adult-held');
      const holds = () => copy.adultHeldIndexForUser(who.userId).held({ url: view(TAKE) });
      assert.equal(holds(), false);
      const { letGo } = await taken();
      assert.equal(await save(who, take(WITHHELD)), 503);
      let stays = false;
      let everyone = false;
      try {
        stays = holds();
      } catch (error) {
        // Can't be written yet.
        stays = (error as Error).name === 'AdultRegisterUnreadable';
      }
      try {
        everyone = copy.adultHeldIndexAllOwners().held({ url: view(TAKE) });
      } catch {
        everyone = true;
      }
      await letGo();
      assert.equal(stays, true);
      assert.equal(everyone, true);
      // Written by one copy, and known to the other.
      assert.equal(holds(), true);
      assert.equal(rowOf(who)?.adultCheck?.state, 'withheld');
      assert.equal(ask(who), 'withheld');
    });

    it('another process has the database for longer than a save waits', async () => {
      const who = await begin(mode);
      assert.equal(await save(who, take(undefined)), 200);
      assert.equal(ask(who), null);
      const { letGo } = await taken();
      assert.equal(await save(who, take(WITHHELD), other(WITHHELD, {})), 503);
      assert.equal(rowOf(who)?.adultCheck, undefined, 'it was not written');
      const { adultHeldIndexFor } = await import('./adult-held-server');
      const started = Date.now();
      assert.equal(adultHeldIndexFor(who.userId).held({ url: view(TAKE) }), true);
      assert.equal(m.held.adultHeldIndexAllOwners().held({ url: view(TAKE) }), true);
      assert.ok(Date.now() - started < 4000, 'asking does not wait for the database');
      await letGo();
      assert.equal(ask(who), 'withheld');
      assert.equal(rowOf(who)?.adultCheck?.state, 'withheld');
      assert.equal(holdOf(who, 'made-from-it'), 'withheld');
      await restart();
      assert.equal(ask(who), 'withheld');
      assert.deepEqual(await leaves(who), []);
      assert.deepEqual(await leaves(who, 'made.png', 'job-of-the-other'), []);
    });
  });
}

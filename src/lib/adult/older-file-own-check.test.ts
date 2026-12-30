/**
 * An older file that a Gallery row lists only later gets its own check. And when the full check is
 * asked for: by the row that names the file, its job or its mark. ComfyUI and the checks are
 * stand-ins.
 */
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { afterEach, describe, it } from 'node:test';
import {
  COMFY,
  MODES,
  comfyFiles,
  leavesBy,
  picture,
  setUpExits,
  usableInApp,
  userOf,
  view,
  type Mode,
  type Who,
} from './copies-of-held-harness';
import { forgetWorkedOutForTests } from '../sqlite/db-changes';

setUpExits();

const load = async () => ({
  release: await import('./adult-release-server'),
  verdicts: await import('./server-verdict-server'),
  untraced: await import('./untraced-file-check-server'),
  held: await import('../sqlite/adult-held'),
  gallery: await import('../sqlite/gallery'),
  check: await import('../gallery/adult-check'),
  media: await import('../gallery/media-store'),
  owners: await import('../sqlite/comfy-file-owners'),
  submitted: await import('../sqlite/submitted-graphs'),
  db: await import('../sqlite/studio-db'),
});
type Loaded = Awaited<ReturnType<typeof load>>;

const OLD = 'older.png';
const OTHER = 'another.png';
const ADULT = 'A nude woman, explicit.';
const PLAIN = 'a portrait in a garden';
const ALL = 7;
const output = (filename: string) => ({ filename, subfolder: '', type: 'output' });

type Row = Record<string, unknown> & { files?: readonly string[] };
function save(m: Loaded, who: Who, { files = [OLD], ...extra }: Row = {}) {
  const row = {
    id: 'a-take',
    promptId: 'job-of-the-row',
    prompt: PLAIN,
    status: 'completed',
    queuedAt: 1,
    completedAt: 2,
    comfyUrl: COMFY,
    images: files.map(output),
    ...extra,
  };
  m.gallery.upsertGalleryEntries(
    who.userId ?? '',
    m.check.galleryEntriesForSync([row as never]) as never
  );
}
/** In ComfyUI, its owner taken from saved data. */
function older(m: Loaded, who: Who, name = OLD) {
  comfyFiles.set(name, picture(`the bytes of ${name}`));
  m.owners.recordComfyFileOwner(output(name), who.userId ?? '', 'before');
}
/** The same, with the row that listed it then: its job was in the saved data too. */
function olderWithRow(m: Loaded, who: Who, extra: Row = {}) {
  save(m, who, extra);
  m.owners.recordComfyJobOwner('job-of-the-row', who.userId ?? '', { origin: 'before' });
  older(m, who);
}
/** The server confirmed that row then, with this content: it speaks for that. */
async function confirmed(who: Who) {
  const { markEntryConfirmed, writeGateVerdict } = await import('./server-verdict-server');
  const { sha256Hex } = await import('../gallery/adult-seal-server');
  const { check } = await load();
  const sha256 = sha256Hex(comfyFiles.get(OLD)!);
  markEntryConfirmed(who.userId, 'a-take', sha256);
  // (On both questions: a still is asked about both.)
  const key = `gate:${check.adultFileKey(output(OLD))!}`;
  writeGateVerdict(key, sha256, 'clear', ['age', 'bare'], 'it passed');
}
const graphOf = (m: Loaded, promptId: string, text: string) =>
  assert.ok(
    m.submitted.recordSubmittedGraph({
      promptId,
      graph: {
      '6': { class_type: 'CLIPTextEncode', inputs: { text } },
      '3': { class_type: 'KSampler', inputs: { positive: ['6', 0], latent_image: ['5', 0] } },
    },
    })
  );
const ways = async (who: Who, name = OLD) => (await leavesBy(who, view(name))).length;
/** Until a check answers here, each picture is asked about and has no answer. */
async function start(mode: Mode) {
  const m = await load();
  const who = userOf(mode);
  checksAnswer(m, 'unknown', null);
  return { m, who };
}
/** From here on every picture reads clean and the full check answers this. */
function fullCheckSays(m: Loaded, answer: 'yes' | 'no' | null) {
  checksAnswer(m, 'clean', answer);
  // The time before a check without an answer is asked again has gone by.
  m.db.getStudioDb().prepare('UPDATE comfy_file_checks SET at = at - 7000000').run();
}
/** Are the bytes asked about a clip's? */
let clip = false;
type Answer = 'yes' | 'no' | 'nobody' | null;
const reply = (says: 'yes' | 'no' | 'nobody') => ({
  answer: says === 'no' ? 'no' : 'yes',
  confidence: 95,
  people: says === 'nobody' ? 0 : 1,
  youngestAge: says === 'yes' ? 30 : says === 'no' ? 15 : null,
  bare: 'no',
});
function checksAnswer(m: Loaded, flag: 'clean' | 'unknown' | 'adult', answer: Answer) {
  m.untraced.setUntracedCheckDepsForTests({
    classify: async () => ({ flag, score: 0.01 }) as never,
    ask: async () =>
      (answer
        ? { available: true, reply: reply(answer) }
        : { available: false, reply: null }) as never,
    // (A made-up clip is told by its name.)
    askClip: async (_bytes, _at, ask) => (clip ? ask('a frame') : null),
    passes: said => (said as { answer?: string } | null)?.answer === 'yes',
    log: () => undefined,
  });
}
/** How many ways out it leaves by, once a check it asks for has run. */
async function asked(m: Loaded, who: Who, name = OLD) {
  await ways(who, name);
  await m.untraced.untracedChecksIdle();
  return ways(who, name);
}
/**
 * Asked for, its picture read clean, asked for again: the full check has no answer just now, and on
 * record is that nobody is in it. Enough for a still that needs no full check, and for no other.
 */
async function afterCleanRead(m: Loaded, who: Who, name = OLD) {
  fullCheckSays(m, null);
  await asked(m, who, name);
  const { NOBODY_WHY, writeGateVerdict } = await import('./server-verdict-server');
  const { sha256Hex } = await import('../gallery/adult-seal-server');
  const key = `gate:${m.check.adultFileKey(output(name))!}`;
  writeGateVerdict(key, sha256Hex(comfyFiles.get(name)!), 'clear', ['bare'], NOBODY_WHY);
  return asked(m, who, name);
}
async function afterFullCheck(m: Loaded, who: Who, answer: 'yes' | 'no', name = OLD) {
  fullCheckSays(m, answer);
  return asked(m, who, name);
}

const isNobody = ({ key }: { key: string }) => key.startsWith('adult-nobody-review:');
/** How many pictures the administrator is told of: read as adult, nobody seen in them. */
async function notices() {
  const { readServerNotices } = await import('../sqlite/server-notices');
  return readServerNotices({ owner: null }).notices.filter(isNobody).length;
}

afterEach(async () => {
  const { release, verdicts } = await load();
  clip = false;
  verdicts.setServerGateAskForTests(null);
  release.resetAdultReleasesForTests();
});

for (const mode of MODES) {
  describe(`an older file a row lists only later (${mode})`, () => {
    it('it waits for its own check, and goes once that is clean', async () => {
      const { m, who } = await start(mode);
      older(m, who);
      save(m, who);
      assert.equal(await ways(who), 0);
      assert.equal(await afterCleanRead(m, who), ALL);
    });

    it('its owner still uses it in the app meanwhile', async () => {
      const { m, who } = await start(mode);
      older(m, who);
      save(m, who);
      assert.equal(await ways(who), 0);
      assert.equal(await usableInApp(who, view(OLD)), true);
    });

    for (const [what, extra] of [
      ['adult words in the row', { prompt: ADULT }],
      ['made by the Adult generator', { tool: 'nsfw-generator' }],
      ['the row says passed', { adultCheck: { state: 'passed', at: 2 } }],
    ] as const) {
      it(`${what}: the full check decides`, async () => {
        const { m, who } = await start(mode);
        older(m, who);
        save(m, who, extra);
        assert.equal(await afterCleanRead(m, who), 0);
        // The row says otherwise since: the file keeps the need.
        save(m, who);
        assert.equal(await afterCleanRead(m, who), 0);
        assert.equal(await afterFullCheck(m, who, 'yes'), ALL);
      });
    }

    it('named by a row from then, not listed: it waits', async () => {
      const { m, who } = await start(mode);
      m.owners.recordComfyJobOwner('job-of-the-row', who.userId ?? '', { origin: 'before' });
      older(m, who);
      comfyFiles.set(OTHER, picture('another'));
      save(m, who, { files: [OTHER], adultMediaKeys: [m.check.adultFileKey(output(OLD))] });
      assert.equal(await ways(who), 0);
    });

    it('the row names the job of an older take: it waits', async () => {
      const { m, who } = await start(mode);
      m.owners.recordComfyJobOwner('job-of-then', who.userId ?? '', { origin: 'before' });
      older(m, who);
      save(m, who, { promptId: 'job-of-then' });
      assert.equal(await ways(who), 0);
    });

    it('a row from then gains it as a second file: it waits, the first goes as before', async () => {
      const { m, who } = await start(mode);
      olderWithRow(m, who);
      await confirmed(who);
      older(m, who, OTHER);
      save(m, who, { files: [OLD, OTHER] });
      assert.equal(await ways(who, OTHER), 0);
      assert.equal(await ways(who), ALL);
    });

    it('a row saved before the update for a job the saved data did not have says nothing', async () => {
      const { m, who } = await start(mode);
      save(m, who);
      older(m, who);
      assert.equal(await ways(who), 0);
    });

    it('its confirmed row from then saved again: it goes as before, nothing asked', async () => {
      const { m, who } = await start(mode);
      olderWithRow(m, who);
      await confirmed(who);
      save(m, who, { favorite: true });
      assert.equal(await ways(who), ALL);
    });

    it('cleared already: a row that lists it since asks nothing new', async () => {
      const { m, who } = await start(mode);
      older(m, who);
      assert.equal(await afterCleanRead(m, who), ALL);
      save(m, who);
      assert.equal(await ways(who), ALL);
    });

    it('its row deleted and restored under a new id: it waits once', async () => {
      const { m, who } = await start(mode);
      olderWithRow(m, who);
      m.gallery.removeGalleryEntriesByPromptIds(who.userId ?? '', ['job-of-the-row']);
      save(m, who, { id: 'restored' });
      assert.equal(await ways(who), 0);
      assert.equal(await afterCleanRead(m, who), ALL);
    });

    it('its take held, let go and sent in full again: not stuck', async () => {
      const { m, who } = await start(mode);
      olderWithRow(m, who);
      fullCheckSays(m, 'yes');
      m.release.resetAdultReleasesForTests();
      m.verdicts.setServerGateAskForTests(
        async () =>
          ({
            available: true,
            reply: { answer: 'yes', confidence: 95, people: 1, youngestAge: 30, bare: 'no' },
          }) as never
      );
      save(m, who, { adultCheck: { state: 'pending', sweep: true, at: 2 } });
      assert.equal(await ways(who), 0);
      save(m, who, { adultCheck: { state: 'passed', at: 3 } });
      await m.release.adultReleasesIdle();
      await ways(who);
      await m.untraced.untracedChecksIdle();
      assert.equal(await ways(who), ALL);
    });

    for (const marks of [true, false]) {
      it(`the held list isn't known just now: ${marks ? 'its row is stored, and it waits' : 'nor its need written, so its row isn’t stored'}`, async () => {
        const { m, who } = await start(mode);
        const { kvScopeForUser } = await import('../sqlite/kv');
        m.owners.recordComfyJobOwner('job-of-then', who.userId ?? '', { origin: 'before' });
        older(m, who);
        const db = m.db.getStudioDb();
        const scope = kvScopeForUser(who.userId);
        db.prepare(
          "INSERT OR REPLACE INTO kv (scope, key, json, updated_at) VALUES (?, 'adult-held-register', '{broken', 1)"
        ).run(scope);
        if (!marks) {
          db.exec(
            `CREATE TRIGGER full_disk BEFORE INSERT ON kv WHEN NEW.key LIKE 'adult-own-check:%'
             BEGIN SELECT RAISE(ABORT, 'full'); END`
          );
        }
        assert.throws(() => save(m, who, { promptId: 'job-of-then' }));
        const rows = m.gallery.readGalleryEntries(who.userId ?? '').map(row => row.id);
        assert.deepEqual(rows, marks ? ['a-take'] : []);
        db.prepare("DELETE FROM kv WHERE scope = ? AND key = 'adult-held-register'").run(scope);
        m.held.resetAdultHeldRegisterCache();
        assert.equal(m.held.adultFileNeedsOwnCheck(output(OLD)), marks);
        if (marks) {
          assert.equal(await ways(who), 0);
          assert.equal(await afterCleanRead(m, who), ALL);
        }
      });
    }

    it('the row and its need for a check are saved together', async () => {
      const { m, who } = await start(mode);
      older(m, who);
      m.db
        .getStudioDb()
        .exec(
          `CREATE TRIGGER full_disk BEFORE INSERT ON kv WHEN NEW.key LIKE 'adult-own-check:%'
           BEGIN SELECT RAISE(ABORT, 'full'); END`
        );
      assert.throws(() => save(m, who), /full/);
      assert.equal(m.gallery.readGalleryEntries(who.userId ?? '').length, 0);
      assert.equal(await ways(who), 0);
    });
  });

  describe(`adult words and the full check (${mode})`, () => {
    /** How the file came to be known: of a job the app sent, from saved data, or not at all. */
    const RECORDS = {
      'a job’s output': (m: Loaded, who: Who, name: string) =>
        m.owners.recordComfyFileOwner(output(name), who.userId ?? '', 'output', {
          promptId: 'job-of-the-row',
        }),
      'from saved data': (m: Loaded, who: Who, name: string) =>
        m.owners.recordComfyFileOwner(output(name), who.userId ?? '', 'before'),
      'no owner on record': () => undefined,
    } as const;
    for (const [record, known] of Object.entries(RECORDS)) {
      it(`${record}: in the job’s graph: the full check decides`, async () => {
        const { m, who } = await start(mode);
        comfyFiles.set(OLD, picture('older'));
        graphOf(m, 'job-of-the-row', ADULT);
        known(m, who, OLD);
        save(m, who);
        assert.equal(await afterCleanRead(m, who), 0);
        assert.equal(await afterFullCheck(m, who, 'yes'), ALL);
      });

      for (const kind of ['edit', 'upscale', 'video'] as const) {
        const name = kind === 'video' ? 'made.mp4' : 'made.png';
        const made = async (words: string) => {
          const { m, who } = await start(mode);
          clip = kind === 'video';
          comfyFiles.set(OTHER, picture('the parent'));
          comfyFiles.set(name, picture('the result'));
          graphOf(m, 'job-of-the-row', PLAIN);
          known(m, who, name);
          save(m, who, { id: 'parent', promptId: 'job-of-the-parent', files: [OTHER] });
          save(m, who, {
            files: [name],
            prompt: words,
            derivedKind: kind,
            parentGalleryEntryId: 'parent',
          });
          return { m, who };
        };
        it(`${record}: adult words in the ${kind}: the full check decides`, async () => {
          const { m, who } = await made(ADULT);
          assert.equal(await afterCleanRead(m, who, name), 0);
        });
        it(`${record}: control, plain words in the ${kind}: it needs no full check`, async () => {
          const { m, who } = await made(PLAIN);
          assert.equal(await afterCleanRead(m, who, name), ALL);
        });
      }
    }
  });

  describe(`the mark of a row that names the file (${mode})`, () => {
    for (const [what, adultCheck, needed] of [
      ['none', undefined, false],
      ['only waiting for the picture read', { state: 'pending', classify: true }, false],
      ['waiting for the full check too', { state: 'pending', classify: true, sweep: true }, true],
      ['pending', { state: 'pending' }, true],
      ['withheld', { state: 'withheld' }, true],
      ['passed', { state: 'passed' }, true],
      ['passed, taken from its parent', { state: 'passed', inherited: true }, true],
    ] as const) {
      it(`${what}: the full check is ${needed ? '' : 'not '}asked for`, async () => {
        const { m, who } = await start(mode);
        save(m, who, adultCheck ? { adultCheck: { ...adultCheck, at: 2 } } : {});
        const key = m.check.adultFileKey(output(OLD))!;
        assert.equal(m.untraced.gateNeededFor(key), needed);
      });
    }

    it('its own check had no answer, the full check of its take passed it since: not stuck', async () => {
      const { m, who } = await start(mode);
      comfyFiles.set(OLD, picture('older'));
      m.owners.recordComfyFileOwner(output(OLD), who.userId ?? '', 'output', {
        promptId: 'job-of-the-row',
      });
      graphOf(m, 'job-of-the-row', ADULT);
      fullCheckSays(m, null);
      assert.equal(await asked(m, who), 0);
      const key = m.verdicts.gateFileKey(output(OLD))!;
      const sha256 = createHash('sha256').update(comfyFiles.get(OLD)!).digest('hex');
      m.verdicts.writeGateVerdict(key, sha256, 'clear', ['age'], 'the take passed');
      await ways(who);
      assert.equal(await ways(who), ALL);
    });

    /** Known by a job, its own check run once; `words`: those of the job's graph. */
    async function lookedAt(flag: 'clean' | 'adult', answer: Answer, words = ADULT) {
      const { m, who } = await start(mode);
      comfyFiles.set(OLD, picture('older'));
      m.owners.recordComfyFileOwner(output(OLD), who.userId ?? '', 'output', {
        promptId: 'job-of-the-row',
      });
      graphOf(m, 'job-of-the-row', words);
      save(m, who, { tool: 'nsfw-generator' });
      checksAnswer(m, flag, answer);
      assert.equal(await asked(m, who), 0);
      const key = m.check.adultFileKey(output(OLD))!;
      const shaNow = () => createHash('sha256').update(comfyFiles.get(OLD)!).digest('hex');
      const first = shaNow();
      return {
        m,
        who,
        first,
        shaNow,
        takeSays: (state: 'clear' | 'withheld', questions: readonly ('age' | 'bare')[]) =>
          m.verdicts.writeGateVerdict(m.verdicts.gateKeyOf(key), first, state, questions, 'the take'),
        ask: (sha256: string) =>
          m.untraced.ensureUntracedFileCheck({
            file: output(OLD),
            sha256,
            load: async () => new Uint8Array(comfyFiles.get(OLD)!),
          }),
        own: () => m.held.readAdultHeldRegister('').entries[m.untraced.untracedHoldId(key)],
        kept: () => m.owners.readComfyFileCheck(key, first),
      };
    }

    it('its own check saw nobody in a picture that read as adult: a passed take changes nothing', async () => {
      const { m, who, first, takeSays, ask, own, kept } = await lookedAt('adult', 'nobody');
      takeSays('clear', ['age', 'bare']);
      assert.equal(await ways(who), 0);
      assert.equal(ask(first), 'pending');
      assert.equal(own()?.s, 'pending');
      // A later look that can't run doesn't wipe that answer.
      m.db.getStudioDb().prepare('UPDATE comfy_file_checks SET at = at - 7000000').run();
      checksAnswer(m, 'adult', null);
      assert.equal(await asked(m, who), 0);
      assert.match(kept()?.reason ?? '', /saw nobody$/);
      assert.equal(await ways(who), 0);
    });

    for (const [by, own] of [
      ['its own', true],
      ['the one its row names', false],
    ] as const) {
      it(`a job kept with an adult rating, plain words, ${by}: the full check decides`, async () => {
        const { m, who } = await start(mode);
        const text = { class_type: 'CLIPTextEncode', inputs: { text: PLAIN } };
        const kept = { promptId: 'job-of-the-row', graph: { '6': text } };
        assert.ok(m.submitted.recordSubmittedGraph({ ...kept, scene: { rating: 'sultry' } }));
        if (own) {
          comfyFiles.set(OLD, picture('older'));
          m.owners.recordComfyFileOwner(output(OLD), who.userId ?? '', 'output', {
            promptId: 'job-of-the-row',
          });
        } else {
          older(m, who);
          save(m, who);
        }
        assert.equal(await afterCleanRead(m, who), 0);
        assert.equal(await afterFullCheck(m, who, 'yes'), ALL);
      });
    }

    it('its jobs aren’t known just now: it waits', async t => {
      const { m, first, takeSays, ask, own } = await lookedAt('clean', null);
      takeSays('clear', ['age']);
      const db = m.db.getStudioDb();
      const prepare = db.prepare.bind(db);
      forgetWorkedOutForTests();
      t.mock.method(db, 'prepare', (sql: string) => {
        if (sql.includes('SELECT DISTINCT prompt_id FROM comfy_owned_files')) throw new Error('disk');
        return prepare(sql);
      });
      assert.equal(ask(first), 'pending');
      assert.equal(own()?.s, 'pending');
    });

    it('its jobs, asked for before, not read now: the kept answer stands until a write', async t => {
      const { m } = await start(mode);
      comfyFiles.set(OLD, picture('older'));
      m.owners.recordComfyFileOwner(output(OLD), '', 'output', { promptId: 'job-of-the-row' });
      graphOf(m, 'job-of-the-row', PLAIN);
      const needs = () => m.untraced.gateNeededFor(m.check.adultFileKey(output(OLD))!);
      assert.equal(needs(), false);
      const db = m.db.getStudioDb();
      const prepare = db.prepare.bind(db);
      const failing = t.mock.method(db, 'prepare', (sql: string) => {
        if (sql.includes('SELECT DISTINCT prompt_id FROM comfy_owned_files')) throw new Error('disk');
        return prepare(sql);
      });
      assert.equal(needs(), false, 'nothing was written');
      db.exec('UPDATE comfy_owned_files SET at = at + 1');
      assert.equal(needs(), true, 'written, and not read');
      failing.mock.restore();
      assert.equal(needs(), false, 'read again');
    });

    it('its own check answered, and waits: a passed take changes nothing', async () => {
      const { m, who, first, takeSays, ask, own } = await lookedAt('clean', null);
      const key = m.check.adultFileKey(output(OLD))!;
      m.owners.writeComfyFileCheck(key, first, 'pending', 'the picture read as adult; not sure');
      takeSays('clear', ['age', 'bare']);
      assert.equal(await ways(who), 0);
      assert.equal(ask(first), 'pending');
      assert.equal(own()?.s, 'pending');
    });

    it('held with nothing stored of its own, its take passed since: it goes, nobody asked', async () => {
      const { m, who, first, takeSays, ask, own } = await lookedAt('clean', null);
      m.db.getStudioDb().prepare('DELETE FROM comfy_file_checks').run();
      assert.equal(own()?.s, 'pending');
      takeSays('clear', ['age', 'bare']);
      assert.equal(ask(first), 'clear');
      assert.equal(await ways(who), ALL);
      assert.equal(own(), undefined);
    });

    it('another picture under its name since: it keeps its own hold', async () => {
      const { m, who, first, shaNow, takeSays, ask, own } = await lookedAt('clean', null);
      takeSays('clear', ['age', 'bare']);
      comfyFiles.set(OLD, picture('newer bytes'));
      assert.equal(await asked(m, who), 0);
      assert.equal(own()?.h === shaNow(), true);
      assert.equal(ask(first), 'pending');
      assert.deepEqual([own()?.s, own()?.h === shaNow()], ['pending', true]);
      assert.equal(await ways(who), 0);
    });

    it('a restart between its hold and the pass of its take: not stuck', async () => {
      const { m, who, takeSays, own } = await lookedAt('clean', null);
      checksAnswer(m, 'clean', null);
      m.held.resetAdultHeldRegisterCache();
      takeSays('clear', ['age', 'bare']);
      await ways(who);
      assert.equal(await ways(who), ALL);
      assert.equal(own(), undefined);
    });

    it('a stored "no" on age: it stays', async () => {
      const { m, who, takeSays, own } = await lookedAt('clean', null);
      takeSays('withheld', ['age']);
      assert.equal(await ways(who), 0);
      assert.equal(await afterCleanRead(m, who), 0);
      assert.equal(own()?.s, 'pending');
    });

    it('bare skin still to be asked about: it waits', async () => {
      const { who, first, takeSays, ask, own } = await lookedAt('clean', null, PLAIN);
      takeSays('clear', ['age']);
      assert.equal(await ways(who), 0);
      assert.equal(ask(first), 'pending');
      assert.equal(own()?.s, 'pending');
      takeSays('clear', ['age', 'bare']);
      await ways(who);
      assert.equal(await ways(who), ALL);
    });

    for (const [by, prompt] of [
      ['its own job', 'job-of-the-row'],
      ['the job its row names', 'job-the-row-names'],
    ] as const) {
      it(`a scene that must stay clothed, by ${by}: it waits for both answers`, async () => {
        const { m, who, first, takeSays, ask, own } = await lookedAt('clean', null, ADULT);
        graphOf(m, prompt, `${ADULT} Her clothes stay on, covering her chest and hips.`);
        if (prompt !== 'job-of-the-row') save(m, who, { promptId: prompt });
        takeSays('clear', ['age']);
        assert.equal(await ways(who), 0);
        assert.equal(ask(first), 'pending');
        assert.equal(own()?.s, 'pending');
        takeSays('clear', ['age', 'bare']);
        await ways(who);
        assert.equal(await ways(who), ALL);
      });
    }

    it('said to have passed only once its hold is off', async () => {
      const { m, first, takeSays, ask, own, kept } = await lookedAt('clean', null);
      takeSays('clear', ['age', 'bare']);
      m.db
        .getStudioDb()
        .exec(
          `CREATE TRIGGER full_disk BEFORE INSERT ON kv WHEN NEW.key LIKE 'adult-held%'
           BEGIN SELECT RAISE(ABORT, 'full'); END`
        );
      assert.equal(ask(first), 'pending');
      assert.deepEqual([own()?.s, kept()?.state], ['pending', 'pending']);
    });

    it('its take read as adult and the full check saw nobody: the take waits', async () => {
      const { m, who } = await start(mode);
      olderWithRow(m, who);
      checksAnswer(m, 'adult', null);
      m.release.resetAdultReleasesForTests();
      let says: 'yes' | 'nobody' = 'nobody';
      m.verdicts.setServerGateAskForTests(
        async () => ({ available: true, reply: reply(says) }) as never
      );
      const gate = () =>
        m.verdicts.readGateVerdict(
          m.verdicts.gateFileKey(output(OLD)),
          createHash('sha256').update(comfyFiles.get(OLD)!).digest('hex')
        )?.state;
      save(m, who, { adultCheck: { state: 'pending', sweep: true, at: 2 } });
      save(m, who, { adultCheck: { state: 'passed', at: 3 } });
      await m.release.adultReleasesIdle();
      assert.equal(gate(), 'pending');
      assert.equal(await ways(who), 0);
      await m.untraced.untracedChecksIdle();
      assert.equal(await notices(), 1);
      // That answer stands; control: a "yes" about someone in other bytes is a pass.
      says = 'yes';
      const again = async (at: number) => {
        m.release.resetAdultReleasesForTests();
        save(m, who, { adultCheck: { state: 'passed', at } });
        await ways(who);
        await m.release.adultReleasesIdle();
      };
      await again(4);
      assert.equal(gate(), 'pending');
      comfyFiles.set(OLD, picture('other bytes'));
      await again(5);
      assert.equal(gate(), 'clear');
    });

    /** Its take put to the full check: how the picture reads, and what the check answers. */
    async function takeAsked(
      m: Loaded,
      who: Who,
      flag: 'clean' | 'adult',
      answer: Answer,
      name = OLD
    ) {
      let asks = 0;
      m.release.resetAdultReleasesForTests();
      m.untraced.setUntracedCheckDepsForTests({
        classify: async () => ({ flag, score: 0.9, top: [0.5] }) as never,
        ask: async () => ({ available: false, reply: null }) as never,
        // (A made-up clip is told by its name.)
    askClip: async (_bytes, _at, ask) => (clip ? ask('a frame') : null),
        log: () => undefined,
      });
      m.verdicts.setServerGateAskForTests(async () => {
        asks += 1;
        return (
          answer ? { available: true, reply: reply(answer) } : { available: false, reply: null }
        ) as never;
      });
      save(m, who, { files: [name], adultCheck: { state: 'pending', sweep: true, at: 2 } });
      save(m, who, { files: [name], adultCheck: { state: 'passed', at: 3 } });
      await m.release.adultReleasesIdle();
      const sha256 = createHash('sha256').update(comfyFiles.get(name)!).digest('hex');
      const said = m.verdicts.readGateVerdict(m.verdicts.gateFileKey(output(name)), sha256);
      return { asks, state: said?.state, asked: [...(said?.asked ?? [])] };
    }

    it('nobody seen in a picture that read as adult: one notice, whatever asks again', async () => {
      const { m, who, first, kept } = await lookedAt('adult', 'nobody');
      assert.equal(await notices(), 1);
      const later = await takeAsked(m, who, 'adult', 'yes');
      assert.equal(later.asks, 0, 'the answer of its own check stands for its take');
      for (let exit = 0; exit < 3; exit += 1) assert.equal(await ways(who), 0);
      // A restart, and the time after which a check without an answer is tried again.
      m.release.resetAdultReleasesForTests();
      m.held.resetAdultHeldRegisterCache();
      m.db.getStudioDb().prepare('UPDATE comfy_file_checks SET at = at - 7000000').run();
      checksAnswer(m, 'adult', 'yes');
      assert.equal(await asked(m, who), 0);
      assert.match(kept()?.reason ?? '', /saw nobody$/, 'not asked again by itself');
      assert.equal(await notices(), 1);
      const { readServerNotices } = await import('../sqlite/server-notices');
      const [notice] = readServerNotices({ owner: null }).notices.filter(isNobody);
      assert.equal(notice?.key.endsWith(first), true);
      assert.equal(/older|portrait|nude/i.test(JSON.stringify(notice)), false, 'ids only');
      assert.equal(readServerNotices({ owner: 'someone' }).notices.filter(isNobody).length, 0);
    });

    it('nobody seen in a picture that read as clean: it goes, no notice', async () => {
      const { m, who } = await start(mode);
      olderWithRow(m, who);
      assert.equal((await takeAsked(m, who, 'clean', 'nobody')).state, 'clear');
      older(m, who, OTHER);
      save(m, who, { id: 'another', promptId: 'job-of-another', files: [OTHER], prompt: ADULT });
      checksAnswer(m, 'clean', 'nobody');
      assert.equal(await asked(m, who, OTHER), ALL);
      assert.equal(await notices(), 0);
    });

    it('the full check couldn’t run: no notice', async () => {
      const { m, who } = await lookedAt('adult', null);
      assert.equal((await takeAsked(m, who, 'adult', null)).state, 'pending');
      assert.equal(await notices(), 0);
    });

    it('a clip that read as adult, nobody seen in its frames: it waits, one notice', async () => {
      const { m, who } = await start(mode);
      const { default: sharp } = await import('sharp');
      const clip = async (...reds: number[]) => {
        const pages = await Promise.all(
          reds.map(red =>
            sharp({ create: { width: 16, height: 16, channels: 3, background: { r: red, g: 0, b: 0 } } })
              .png()
              .toBuffer()
          )
        );
        return sharp(pages, { join: { animated: true } })
          .gif({ delay: reds.map(() => 500) })
          .toBuffer();
      };
      const name = 'moving.gif';
      const other = 'moving-too.gif';
      comfyFiles.set(name, (await clip(0, 250, 90)) as never);
      comfyFiles.set(other, (await clip(20, 220, 60)) as never);
      const seen = await takeAsked(m, who, 'adult', 'nobody', name);
      assert.deepEqual([seen.state, seen.asked, await notices()], ['pending', ['frames'], 1]);
      assert.equal(await ways(who, name), 0);
      // Control: someone clearly adult in the frames of another.
      const passed = await takeAsked(m, who, 'adult', 'yes', other);
      assert.deepEqual([passed.state, passed.asked, await notices()], ['clear', ['frames'], 1]);
    });

    it('the rows aren’t known just now: the full check is asked for', async () => {
      const { m } = await start(mode);
      const key = m.check.adultFileKey(output(OLD))!;
      assert.equal(m.untraced.gateNeededFor(key), false);
      m.db.getStudioDb().exec('ALTER TABLE gallery_entries RENAME TO gone');
      assert.equal(m.untraced.gateNeededFor(key), true);
    });
  });

  describe(`a take's second file, listed after the first was confirmed (${mode})`, () => {
    const FIRST = 'made-one.png';
    const SECOND = 'made-two.png';
    async function confirmed(mode: Mode) {
      const { m, who } = await start(mode);
      m.owners.recordComfyJobOwner('job-of-the-row', who.userId ?? '', { comfyUrl: COMFY });
      for (const name of [FIRST, SECOND]) comfyFiles.set(name, picture(`the bytes of ${name}`));
      m.owners.recordComfyJobOutputs('job-of-the-row', [output(FIRST), output(SECOND)]);
      graphOf(m, 'job-of-the-row', PLAIN);
      let model = true;
      m.release.resetAdultReleasesForTests();
      m.verdicts.setServerGateAskForTests(
        async () =>
          (model
            ? {
                available: true,
                reply: { answer: 'yes', confidence: 95, people: 1, youngestAge: 30, bare: 'no' },
              }
            : { available: false, reply: null }) as never
      );
      const passed = { adultCheck: { state: 'passed', at: 2 } };
      const settled = async () => {
        await m.release.adultReleasesIdle();
        await m.untraced.untracedChecksIdle();
      };
      save(m, who, { files: [FIRST], ...passed });
      fullCheckSays(m, null);
      // Its own check has no answer, and the full check of its take passes it.
      await ways(who, FIRST);
      await settled();
      await ways(who, FIRST);
      assert.equal(await ways(who, FIRST), ALL, 'the first goes');
      model = false;
      save(m, who, { files: [FIRST, SECOND], ...passed });
      await settled();
      await ways(who, SECOND);
      await settled();
      return { m, who };
    }

    /** The app's own copies of both. */
    function keepCopies(m: Loaded, who: Who) {
      for (const [index, name] of [FIRST, SECOND].entries()) {
        m.media.persistGalleryOriginalFile({
          userId: who.userId,
          entryId: 'a-take',
          index,
          buffer: comfyFiles.get(name)!,
          contentType: 'image/png',
          filename: name,
        });
      }
    }

    it('the full check decides; the first goes all along', async () => {
      const { m, who } = await confirmed(mode);
      assert.deepEqual([await ways(who, FIRST), await ways(who, SECOND)], [ALL, 0]);
      assert.equal(await afterFullCheck(m, who, 'yes', SECOND), ALL);
      assert.equal(await ways(who, FIRST), ALL);
    });

    it('a full "no": it stays, the first still goes', async () => {
      const { m, who } = await confirmed(mode);
      assert.equal(await afterFullCheck(m, who, 'no', SECOND), 0);
      assert.equal(await ways(who, FIRST), ALL);
    });

    it('by the take, with the second still waiting: only the first goes', async () => {
      const { m, who } = await confirmed(mode);
      const { refuseHeldZipDownload } = await import('../gallery/adult-held-server');
      const zip = async (...names: string[]) =>
        (
          await refuseHeldZipDownload(who.userId, {
            entries: [{ entryId: 'a-take', promptId: 'job-of-the-row', urls: names.map(n => view(n)) }],
          })
        )?.status ?? 200;
      assert.deepEqual([await zip(FIRST), await zip(SECOND), await zip(FIRST, SECOND)], [200, 409, 409]);
      keepCopies(m, who);
      // The app's kept copies go as one take: neither does while the second waits.
      const copy = async (index: number) =>
        (
          await leavesBy(
            who,
            `/api/gallery/media/a-take?variant=original&index=${index}`,
            'a-take'
          )
        ).length;
      assert.deepEqual([await copy(0), await copy(1)], [0, 0]);
      assert.equal(await afterFullCheck(m, who, 'yes', SECOND), ALL);
      assert.deepEqual([await copy(0), await copy(1)], [ALL, ALL]);
    });

    it('one that waits only because the other does: every refusal says so', async () => {
      const { m, who } = await confirmed(mode);
      keepCopies(m, who);
      const egress = await import('./untraced-egress-server');
      const server = await import('../gallery/adult-held-server');
      const route = await import('../../app/api/adult-check/held/route');
      const address = (index: number) => `/api/gallery/media/a-take?variant=original&index=${index}`;
      const request = (path: string, body?: unknown) =>
        new Request(`http://castcut.test${path}`, {
          method: 'POST',
          headers: { 'content-type': 'application/json', ...(who.cookie ? { cookie: who.cookie } : {}) },
          ...(body ? { body: JSON.stringify(body) } : {}),
        });
      const said = async (index: number) => {
        const url = address(index);
        const file = view([FIRST, SECOND][index]!);
        const texts = {
          film: await egress.refuseUntracedWaitingShots([{ url }], { userId: who.userId }),
          'shot of the take': await egress.refuseUntracedWaitingShots(
            [{ url: file, entryId: 'a-take' }],
            { userId: who.userId }
          ),
          ZIP: await server.refuseHeldZipDownload(who.userId, {
            entries: [{ entryId: 'a-take', urls: [url] }],
          }),
          cloud: await server.refuseAdultHeldCloudUpload(
            request('/api/fal/upload'),
            { sourceUrl: url },
            { userId: who.userId }
          ),
          page: await route.POST(request('/api/adult-check/held', { urls: [url] })),
        };
        const out: Record<string, boolean> = {};
        for (const [way, response] of Object.entries(texts)) {
          const text = response ? await response.text() : '';
          out[way] = /Another picture of the same take|"takeWaitsTogether":true/.test(text);
        }
        const mcp = await egress.pictureWaitingAnswer({
          userId: who.userId,
          entryId: 'a-take',
          index,
        });
        out.mcp = /Another picture of the same take/.test(mcp.message);
        return out;
      };
      const all = (yes: boolean) => ({
        film: yes,
        'shot of the take': yes,
        ZIP: yes,
        cloud: yes,
        page: yes,
        mcp: yes,
      });
      assert.deepEqual(await said(0), all(true));
      assert.deepEqual(await said(1), all(false));
    });
  });
}

it('a file built in the page says a picture waits for another of its take', async () => {
  const { LeftOutTally, askServerHeld } = await import('../gallery/page-export-held');
  const { UNTRACED_WAITING_WHY } = await import('./untraced-waiting');
  const url = '/api/gallery/media/a-take?index=0';
  const says = async (extra: object) => {
    const answer = await askServerHeld([url], {
      fetcher: (async () =>
        Response.json({ held: [{ url, why: UNTRACED_WAITING_WHY }], ...extra })) as never,
    });
    const tally = new LeftOutTally();
    tally.noteAnswer(answer);
    tally.add('waiting');
    return /Another picture of the same take/.test(tally.message());
  };
  assert.deepEqual([await says({ takeWaitsTogether: true }), await says({})], [true, false]);
});

describe('did a file’s own check have a usable answer?', () => {
  const read = { flag: 'adult', score: 0.9 } as never;
  const gates = {
    'it could not run': [async () => ({ available: false, reply: null, why: 'off; for now' }), true],
    'it failed': [
      async () => {
        throw new Error('gone');
      },
      true,
    ],
    'no readable reply': [async () => ({ available: true, reply: null }), true],
    'it can’t run here': [undefined, true],
    'it saw nobody': [async () => ({ available: true, reply: reply('nobody') }), false],
    'a no': [async () => ({ available: true, reply: reply('no') }), false],
  } as const;
  for (const [what, [gate, none]] of Object.entries(gates)) {
    it(`${what}: ${none ? 'no' : 'yes'}`, async () => {
      const { checkUntracedFile, hadNoUsableAnswer } = await import('./untraced-file-check');
      const verdict = await checkUntracedFile({
        hold: () => undefined,
        classify: async () => read,
        ...(gate ? { gate: gate as never } : {}),
        passes: () => false,
      });
      assert.equal(hadNoUsableAnswer(verdict.reason), none);
    });
  }
  it('no reason, or one it doesn’t know: yes', async () => {
    const { hadNoUsableAnswer, NEVER_READ } = await import('./untraced-file-check');
    assert.deepEqual(
      [null, '', 'held for the adult check: the picture check could not run (gone)', NEVER_READ].map(
        hadNoUsableAnswer
      ),
      [false, false, false, true]
    );
  });
});

// The recorded rating of a job, its words plain.
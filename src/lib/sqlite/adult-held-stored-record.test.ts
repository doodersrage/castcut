/** The picture check records keep to the stored record, for every reader and every writer. */

import { createHash } from 'node:crypto';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, it, mock } from 'node:test';

import { servicesAbsent } from '../server/absent-services-test-helper';

mock.module('server-only', { defaultExport: {}, namedExports: {} });
servicesAbsent();

const load = createRequire(__filename);
const LIB = path.resolve(__dirname, '..');

type Copy = {
  db: typeof import('./studio-db');
  kv: typeof import('./kv');
  held: typeof import('./adult-held');
  gallery: typeof import('./gallery');
  intents: typeof import('./picture-check-intents');
  seal: typeof import('../gallery/adult-seal-server');
  store: typeof import('../gallery/media-store');
  verdict: typeof import('../adult/server-verdict-server');
  untraced: typeof import('../adult/untraced-file-check-server');
  release: typeof import('../adult/adult-release-server');
};

/** The app's server modules, loaded once more. */
function newCopy(): Copy {
  for (const file of Object.keys(load.cache)) {
    if (file.startsWith(`${LIB}${path.sep}`)) delete load.cache[file];
  }
  return {
    db: load('./studio-db'),
    kv: load('./kv'),
    held: load('./adult-held'),
    gallery: load('./gallery'),
    intents: load('./picture-check-intents'),
    seal: load('../gallery/adult-seal-server'),
    store: load('../gallery/media-store'),
    verdict: load('../adult/server-verdict-server'),
    untraced: load('../adult/untraced-file-check-server'),
    release: load('../adult/adult-release-server'),
  };
}

const file = (name: string) => ({ filename: `${name}.png`, subfolder: '', type: 'output' });
const url = (name: string) => `/api/comfyui/view?filename=${name}.png&subfolder=&type=output`;
const sha = (digit: string) => digit.repeat(64);
/** A picture the checks read, and its own hash. */
const READ = new Uint8Array([1]);
const READ_SHA = createHash('sha256').update(READ).digest('hex');

const take = (id: string, state?: 'pending' | 'withheld' | 'passed') =>
  ({
    id,
    promptId: `p-${id}`,
    prompt: 'a picture',
    comfyUrl: 'http://127.0.0.1:8188',
    status: 'completed',
    queuedAt: 1000,
    completedAt: 2000,
    images: [file(id)],
    ...(state ? { adultCheck: { state, at: 1 } } : {}),
  }) as never;

const wait = () => {
  let done = () => {};
  const promise = new Promise<void>(resolve => (done = resolve));
  return { promise, done };
};

const previousDataDir = process.env.PROMPT_DATA_DIR;
let dir = '';
let one: Copy;
let two: Copy;

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'castcut-two-copies-'));
  process.env.PROMPT_DATA_DIR = dir;
  one = newCopy();
  two = newCopy();
  assert.equal(one.held === two.held, false);
  assert.equal(one.db === two.db, false);
});
afterEach(() => {
  one.db.closeStudioDb();
  two.db.closeStudioDb();
  if (previousDataDir === undefined) delete process.env.PROMPT_DATA_DIR;
  else process.env.PROMPT_DATA_DIR = previousDataDir;
  fs.rmSync(dir, { recursive: true, force: true });
});

/** What is stored now. */
function stored(owner: string | null) {
  const copy = newCopy();
  try {
    const index = copy.held.adultHeldIndexForUser(owner);
    return {
      entries: copy.held.readAdultHeldRegister(owner).entries,
      state: (name: string) => index.state({ url: url(name) }) ?? null,
      entry: (id: string) => index.state({ entryId: id }) ?? null,
      links: copy.kv.readKv<{ links: Record<string, unknown> }>(
        copy.kv.kvScopeForUser(owner),
        copy.held.ADULT_LINKS_KEY
      )?.links,
    };
  } finally {
    copy.db.closeStudioDb();
  }
}

/** The records, read once. */
const warm = (copy: Copy, owner: string | null) => {
  copy.held.adultHeldIndexForUser(owner);
  copy.held.adultHeldIndexAllOwners();
  copy.seal.adultFileChecksActive();
};
const holdFile = (copy: Copy, owner: string | null, name: string) =>
  copy.held.recordAdultHeldClip(owner, { file: file(name), promptId: `p-${name}` }, 'withheld');

type Writer = {
  name: string;
  /** What is there to begin with. */
  before?: (copy: Copy, owner: string | null) => void;
  write: (copy: Copy, owner: string | null) => void;
  /** Is what it wrote stored? */
  wrote: (now: ReturnType<typeof stored>) => boolean;
};

const WRITERS: Writer[] = [
  {
    name: 'a Gallery push',
    write: (copy, owner) => copy.held.recordAdultHeldPush(owner, [take('w', 'withheld')]),
    wrote: now => now.entry('w') === 'withheld',
  },
  {
    name: 'a hold raised',
    write: (copy, owner) => copy.held.raiseAdultHold(owner, 'w', { k: ['e:w'] }),
    wrote: now => now.entry('w') === 'withheld',
  },
  {
    name: 'a hold lifted',
    before: (copy, owner) => copy.held.recordAdultHeldPush(owner, [take('w', 'pending')]),
    write: (copy, owner) => {
      copy.held.liftAdultHolds(owner, ['w'], copy.held.readAdultHeldRegister(owner));
    },
    wrote: now => now.entry('w') === null,
  },
  {
    name: "a run's clip",
    write: (copy, owner) => copy.held.recordAdultHeldClip(owner, { file: file('w') }, 'pending'),
    wrote: now => now.state('w') === 'pending',
  },
  {
    name: 'a file under its own id',
    write: (copy, owner) =>
      copy.held.recordAdultHeldFile(owner, 'untraced:w', { file: file('w') }, 'pending'),
    wrote: now => now.state('w') === 'pending',
  },
  {
    name: 'a picture check',
    write: (copy, owner) =>
      copy.held.recordAdultPictureCheckHold(
        owner,
        { id: 'w', images: [file('w')] },
        { file: file('w'), sha256: sha('a') }
      ),
    wrote: now => now.entry('w') === 'withheld',
  },
  {
    name: "a hold's hash",
    before: (copy, owner) => copy.held.recordAdultHeldPush(owner, [take('w', 'pending')]),
    write: (copy, owner) => {
      copy.held.sealAdultHold(owner, 'w', [{ file: file('w'), sha256: sha('a'), first: true }]);
    },
    wrote: now => now.entries.w?.h === sha('a'),
  },
  {
    name: 'a kept film',
    before: (copy, owner) => holdFile(copy, owner, 'source'),
    write: (copy, owner) =>
      copy.held.recordAdultKeptFilm([owner], 'w', { shots: [{ url: url('source') }] } as never),
    wrote: now => 'keep:w' in (now.links ?? {}),
  },
  {
    name: 'a kept copy',
    before: (copy, owner) => holdFile(copy, owner, 'source'),
    write: (copy, owner) => copy.held.recordAdultKeptCopy(owner, 'w', { file: file('source') }),
    wrote: now => 'kept:w' in (now.links ?? {}),
  },
  {
    name: 'a saved result',
    before: (copy, owner) => holdFile(copy, owner, 'source'),
    write: (copy, owner) => copy.held.recordAdultMadeCopy(owner, 'w', { url: url('source') }),
    wrote: now => 'made:w' in (now.links ?? {}),
  },
  {
    name: 'media made from a picture',
    before: (copy, owner) => holdFile(copy, owner, 'source'),
    write: (copy, owner) => {
      copy.held.recordAdultHeldDerived(owner, { url: url('source') }, [file('w')]);
    },
    wrote: now => Object.keys(now.links ?? {}).some(id => id.startsWith('file:')),
  },
  {
    name: "a tool job's result",
    before: (copy, owner) => {
      holdFile(copy, owner, 'source');
      copy.held.recordAdultJobSources('job-w', owner, [{ url: url('source') }]);
    },
    write: (copy, _owner) => {
      copy.held.linkAdultJobOutputs('job-w', [file('w')]);
    },
    wrote: now => Object.keys(now.links ?? {}).some(id => id.startsWith('file:')),
  },
];

for (const owner of [null, 'ann']) {
  describe(`picture check records (${owner ? 'signed in' : 'sign-in off'})`, () => {
    it('a new record is read as it is stored', () => {
      warm(one, owner);
      warm(two, owner);
      holdFile(one, owner, 'first');
      assert.equal(two.held.adultHeldIndexForUser(owner).state({ url: url('first') }), 'withheld');
      assert.equal(
        two.seal.adultFileVerdict(owner, { file: file('first'), ownedBy: owner }).verdict,
        'refuse'
      );
      assert.equal(two.held.adultHeldIndexAllOwners().held({ url: url('first') }), true);
      holdFile(two, owner, 'second');
      assert.equal(one.held.adultHeldIndexForUser(owner).state({ url: url('second') }), 'withheld');
      assert.equal(one.held.adultPendingCountForUser(owner), 0);
      assert.equal(one.held.adultHeldIndexAllOwners().held({ url: url('second') }), true);
    });

    it('a record taken off is read as it is stored', () => {
      one.held.recordAdultHeldPush(owner, [take('a', 'pending')]);
      warm(one, owner);
      warm(two, owner);
      one.held.liftAdultHolds(owner, ['a'], one.held.readAdultHeldRegister(owner));
      holdFile(two, owner, 'other');
      assert.equal(stored(owner).entry('a'), null);
      assert.equal(one.held.adultHeldIndexForUser(owner).state({ entryId: 'a' }) ?? null, null);
    });

    for (const writer of WRITERS) {
      for (const [order, ways] of [
        ['first order', () => [one, two] as const],
        ['second order', () => [two, one] as const],
      ] as const) {
        it(`${writer.name} after another record: both are stored (${order})`, () => {
          const [other, writes] = ways();
          writer.before?.(one, owner);
          warm(one, owner);
          warm(two, owner);
          holdFile(other, owner, 'other');
          writer.write(writes, owner);
          const now = stored(owner);
          assert.equal(now.state('other'), 'withheld', "the other copy's hold is stored");
          assert.equal(writer.wrote(now), true, 'and its own write');
        });

        it(`${writer.name} before another record: both are stored (${order})`, () => {
          const [other, writes] = ways();
          writer.before?.(one, owner);
          warm(one, owner);
          warm(two, owner);
          writer.write(writes, owner);
          holdFile(other, owner, 'other');
          const now = stored(owner);
          assert.equal(writer.wrote(now), true, 'what it wrote is still stored');
          assert.equal(now.state('other'), 'withheld');
        });
      }
    }

    it("what the server works out from the Gallery's rows keeps to the stored rows", () => {
      warm(one, owner);
      warm(two, owner);
      assert.equal(two.held.galleryRowSpeaksForFile([owner], `f:${'x'}`), false);
      one.gallery.upsertGalleryEntries(owner ?? '', [take('old', 'passed')]);
      assert.equal(two.held.adultHeldIndexForUser(owner).state({ entryId: 'old' }), 'pending');
      assert.equal(two.held.adultHeldIndexAllOwners().held({ entryId: 'old' }), true);
      // One row out, another in.
      two.held.adultHeldIndexForUser(owner);
      one.gallery.removeGalleryEntriesByPromptIds(owner ?? '', ['p-old']);
      one.gallery.upsertGalleryEntries(owner ?? '', [take('new', 'passed')]);
      assert.equal(two.held.adultHeldIndexForUser(owner).state({ entryId: 'new' }), 'pending');
      // The server confirmed it.
      one.verdict.markEntryConfirmed(owner, 'new', sha('b'));
      assert.equal(two.held.adultHeldIndexForUser(owner).state({ entryId: 'new' }) ?? null, null);
      assert.equal(two.held.adultHeldIndexAllOwners().held({ entryId: 'new' }), false);
    });

    it("the seals keep to the stored record", () => {
      warm(one, owner);
      warm(two, owner);
      one.seal.recordAdultSeals(owner, { a: { c: 'missing', t: 1 } }, {
        'f:gone': { id: 'a', m: 1 },
      });
      assert.equal(two.seal.adultFileChecksActive(), true);
      two.seal.recordAdultSeals(owner, { b: { c: 'sealed', h: sha('c'), t: 2 } });
      assert.deepEqual(Object.keys(one.seal.readAdultSeals(owner).entries).sort(), ['a', 'b']);
    });

    it('a transaction undone leaves nothing in memory', () => {
      warm(one, owner);
      assert.throws(() =>
        one.db.withStudioTransaction(() => {
          holdFile(one, owner, 'undone');
          one.gallery.readGalleryEntries(owner ?? '');
          assert.equal(
            one.held.adultHeldIndexForUser(owner).state({ url: url('undone') }),
            'withheld'
          );
          one.held.adultHeldIndexAllOwners();
          throw new Error('undone');
        })
      );
      assert.equal(one.held.adultHeldIndexForUser(owner).state({ url: url('undone') }) ?? null, null);
      assert.equal(one.held.adultHeldIndexAllOwners().held({ url: url('undone') }), false);
      holdFile(one, owner, 'kept');
      assert.equal(stored(owner).state('undone'), null);
      assert.equal(stored(owner).state('kept'), 'withheld');
    });

    it('a database that does not answer: held, and nothing written', () => {
      holdFile(one, owner, 'a');
      warm(two, owner);
      one.db.getStudioDb().exec('ALTER TABLE kv RENAME TO kv_away');
      const quiet = mock.method(console, 'error', () => {});
      try {
        assert.throws(() => two.held.adultHeldIndexForUser(owner), /could not be read/);
        assert.equal(
          two.seal.adultFileVerdict(owner, { file: file('z') }).verdict,
          'refuse'
        );
        assert.throws(() => holdFile(two, owner, 'b'));
      } finally {
        quiet.mock.restore();
        one.db.getStudioDb().exec('ALTER TABLE kv_away RENAME TO kv');
      }
      assert.equal(stored(owner).state('a'), 'withheld');
    });

    const checkedWhile = async (change: (who: string) => void) => {
      const who = owner ?? '';
      one.gallery.upsertGalleryEntries(who, [take('t', 'pending')]);
      one.store.persistGalleryOriginalFile({
        userId: owner,
        entryId: 't',
        index: 0,
        buffer: Buffer.from('a picture'),
        contentType: 'image/png',
        filename: 't.png',
      });
      const asked = wait();
      const answer = wait();
      two.untraced.setUntracedCheckDepsForTests({
        classify: async () => {
          asked.done();
          await answer.promise;
          return { flag: 'clean', score: 0, sha256: sha('d') } as never;
        },
        log: () => {},
      });
      two.verdict.setServerGateAskForTests(
        async () => ({ available: true, reply: { answer: 'yes', youngestAge: 35 } }) as never
      );
      const quiet = mock.method(console, 'info', () => {});
      try {
        two.gallery.upsertGalleryEntries(who, [take('t', 'passed')]);
        await asked.promise;
        change(who);
        answer.done();
        await two.release.adultReleasesIdle();
      } finally {
        quiet.mock.restore();
      }
    };

    it('a record that changed while its check ran: a hold', async () => {
      await checkedWhile(() => one.held.raiseAdultHold(owner, 't', { k: ['e:t'] }));
      assert.equal(stored(owner).entry('t'), 'withheld');
      assert.equal(two.held.adultHeldIndexForUser(owner).state({ entryId: 't' }), 'withheld');
    });

    it('a record that changed while its check ran: a push', async () => {
      await checkedWhile(who => one.gallery.upsertGalleryEntries(who, [take('t', 'pending')]));
      assert.equal(stored(owner).entry('t'), 'pending');
    });

    it('a record that did not change while its check ran', async () => {
      await checkedWhile(() => {});
      assert.equal(stored(owner).entry('t'), null);
      assert.equal(one.held.adultHeldIndexForUser(owner).state({ entryId: 't' }) ?? null, null);
    });
  });
}

describe('several checks of one file', () => {
  it('they keep to the stored answer', async () => {
    const asked = wait();
    const answer = wait();
    const flagged = { flag: 'adult', score: 0.9, top: [], sha256: READ_SHA } as never;
    one.untraced.setUntracedCheckDepsForTests({
      classify: async () => {
        asked.done();
        await answer.promise;
        return { flag: 'clean', score: 0, sha256: READ_SHA } as never;
      },
      log: () => {},
    });
    two.untraced.setUntracedCheckDepsForTests({
      classify: async () => flagged,
      ask: async () => ({ available: true, reply: { answer: 'no' } }) as never,
      askClip: async () => null,
      passes: () => false,
      log: () => {},
    });
    const check = (copy: Copy) =>
      copy.untraced.ensureUntracedFileCheck({
        file: file('u'),
        sha256: READ_SHA,
        load: async () => READ,
        requeue: true,
      });
    check(one);
    await asked.promise;
    check(two);
    await two.untraced.untracedChecksIdle();
    assert.equal(stored(null).state('u'), 'withheld');
    answer.done();
    await one.untraced.untracedChecksIdle();
    assert.equal(stored(null).state('u'), 'withheld');
    assert.equal(check(one), 'withheld');
  });

  it('the record is settled when the last of them ends', async () => {
    const gates = [wait(), wait()];
    const started = [wait(), wait()];
    [one, two].forEach((copy, at) =>
      copy.untraced.setUntracedCheckDepsForTests({
        classify: async () => {
          started[at]!.done();
          await gates[at]!.promise;
          return { flag: 'clean', score: 0, sha256: READ_SHA } as never;
        },
        log: () => {},
      })
    );
    const check = (copy: Copy) =>
      copy.untraced.ensureUntracedFileCheck({
        file: file('v'),
        sha256: READ_SHA,
        load: async () => READ,
        requeue: true,
        traced: true,
      });
    check(one);
    await started[0]!.promise;
    await new Promise(resolve => setTimeout(resolve, 3));
    check(two);
    await started[1]!.promise;
    gates[0]!.done();
    await one.untraced.untracedChecksIdle();
    assert.equal(stored(null).state('v'), 'pending');
    gates[1]!.done();
    await two.untraced.untracedChecksIdle();
    assert.equal(stored(null).state('v'), null);
    assert.equal(check(one), 'clear');
  });

  it('"withheld" and "pending" on the same bytes: "withheld"', () => {
    const held = (copy: Copy, state: 'pending' | 'withheld') =>
      copy.held.recordAdultHeldFile(
        null,
        'untraced:w',
        { file: file('w'), sha256: sha('9') },
        state
      );
    held(one, 'withheld');
    held(two, 'pending');
    assert.equal(stored(null).state('w'), 'withheld');
    held(one, 'pending');
    assert.equal(stored(null).state('w'), 'withheld');
  });

  it('other bytes under the name have their own record', () => {
    const held = (copy: Copy, state: 'pending' | null, digit: string) =>
      copy.held.recordAdultHeldFile(
        null,
        'untraced:n',
        { file: file('n'), sha256: sha(digit) },
        state
      );
    held(one, 'pending', '1');
    held(two, 'pending', '2');
    assert.equal(held(one, null, '1'), true);
    assert.equal(stored(null).entries['untraced:n']?.h, sha('2'));
    assert.equal(held(two, null, '2'), true);
    assert.equal(stored(null).state('n'), null);
  });

  it('two pictures asked about: each has its own record', () => {
    const intent = (entryId: string) => ({
      owner: '',
      entryId,
      index: 0,
      checkKey: `f:${entryId}`,
      sha256: sha('a'),
      file: file(entryId),
    });
    one.intents.recordPictureCheckIntent(intent('a'));
    // Another picture is asked about.
    one.intents.reapplyPictureCheckIntents(() => {
      two.intents.recordPictureCheckIntent(intent('b'));
      return false;
    });
    assert.deepEqual(
      one.intents.readPictureCheckIntents().map(each => each.entryId),
      ['b']
    );
  });
});

describe('several writers', () => {
  it('every record is stored and read', async () => {
    warm(one, null);
    const each = 40;
    const script = (who: string) => `
      const held = require(${JSON.stringify(path.join(__dirname, 'adult-held.ts'))});
      held.adultHeldIndexForUser(null);
      for (let at = 0; at < ${each}; at += 1) {
        const filename = '${who}-' + at + '.png';
        held.recordAdultHeldClip(null, { file: { filename, subfolder: '', type: 'output' } }, 'withheld');
        Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 5);
      }`;
    const run = (who: string) =>
      new Promise<number | null>((resolve, reject) => {
        const child = spawn(process.execPath, ['--import', 'tsx', '-e', script(who)], {
          cwd: process.cwd(),
          stdio: ['ignore', 'ignore', 'inherit'],
        });
        child.once('error', reject);
        child.once('exit', resolve);
      });
    assert.deepEqual(await Promise.all([run('left'), run('right')]), [0, 0]);
    const index = one.held.adultHeldIndexForUser(null);
    const missing = ['left', 'right'].flatMap(who =>
      Array.from({ length: each }, (_, at) => `${who}-${at}`).filter(
        name => index.state({ url: url(name) }) !== 'withheld'
      )
    );
    assert.deepEqual(missing, []);
  });

  for (const owner of [null, 'alice']) {
    it(`new rows get their records at the next question (${owner ? 'sign-in on' : 'sign-in off'})`, () => {
      const scope = one.kv.kvScopeForUser(owner);
      // Everything is read once.
      for (const copy of [one, two]) {
        assert.equal(copy.held.adultHeldIndexForUser(owner).held({ url: url('a') }), false);
        assert.equal(copy.held.adultHeldIndexAllOwners().held({ url: url('a') }), false);
      }
      one.kv.writeKv(scope, one.held.ADULT_HELD_KEY, 'not a list');
      assert.throws(() =>
        one.gallery.upsertGalleryEntries(owner ?? '', [take('a', 'withheld'), take('b', 'pending')])
      );
      one.kv.deleteKv(scope, one.held.ADULT_HELD_KEY);
      assert.equal(two.held.adultHeldIndexAllOwners().held({ url: url('a') }), true);
      assert.equal(two.held.adultHeldIndexForUser(owner).held({ url: url('b') }), true);
      assert.equal(one.held.adultHeldIndexForUser(owner).held({ url: url('a') }), true);
      assert.equal(one.kv.readKv(scope, one.held.ADULT_HOLDS_OWED_KEY), null);
      const stored = Object.entries(one.held.readAdultHeldRegister(owner).entries);
      assert.deepEqual(stored.map(([id, record]) => [id, record.s]), [
        ['a', 'withheld'],
        ['b', 'pending'],
      ]);
    });
  }
});

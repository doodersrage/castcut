/**
 * Sign-in on: a file on record as one account's alone goes by its own check, whatever another
 * account's row names. Each account's hold has the content of its own files only. A hold by content
 * and a refusal count for every account.
 */

import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { describe, it } from 'node:test';
import {
  COMFY,
  comfyFiles,
  fileTimes,
  leavesBy,
  picture,
  pictureCheckAnswers,
  sealRound,
  setUpExits,
  shown,
  signIn,
  tenMinutesLater,
  upload,
  view,
  type Who,
} from './copies-of-held-harness';

setUpExits();

const FILE = 'owner_00001_.png';
const OTHERS = 'other_00001_.png';
const COPY = '/api/gallery/media/owners-row?variant=original';
const ALL = ['page', 'film', 'zip', 'cloud', 'review', 'backup', 'bundle'];
const DAY = 24 * 60 * 60 * 1000;
const out = (filename: string) => ({ filename, subfolder: '', type: 'output' });
/** The server's own read of a picture can't run. */
const NO_READ = {
  scorer: async () => {
    throw new Error('no read in this test');
  },
};
const sha256Of = (filename: string) =>
  createHash('sha256').update(comfyFiles.get(filename)!).digest('hex');

async function load() {
  return {
    owners: await import('../sqlite/comfy-file-owners'),
    storage: await import('../../app/api/storage/route'),
    media: await import('../../app/api/gallery/media/[id]/route'),
    persist: await import('../../app/api/gallery/media/persist/route'),
    check: await import('../gallery/adult-check'),
    seal: await import('../gallery/adult-seal-server'),
    held: await import('../sqlite/adult-held'),
    db: await import('../sqlite/studio-db'),
    gallery: await import('../sqlite/gallery'),
    release: await import('./adult-release-server'),
    classifier: await import('./nudity-classifier-server'),
    verdicts: await import('./server-verdict-server'),
    untraced: await import('./untraced-file-check-server'),
    ownerCtx: await import('../comfyui/file-owner-server'),
  };
}
type Loaded = Awaited<ReturnType<typeof load>>;

const row = (
  id: string,
  promptId: string,
  filename: string,
  extra: Record<string, unknown> = {}
) => ({
  id,
  promptId,
  prompt: 'a street in the rain',
  status: 'completed',
  queuedAt: 1,
  completedAt: 2,
  comfyUrl: COMFY,
  images: [out(filename)],
  ...extra,
});

async function push(m: Loaded, who: Who, entry: unknown): Promise<void> {
  const answer = await m.storage.POST(
    new Request('http://castcut.test/api/storage', {
      method: 'POST',
      headers: { 'content-type': 'application/json', cookie: who.cookie! },
      body: JSON.stringify({
        namespace: 'comfy-gallery',
        data: m.check.galleryEntriesForSync([entry] as never),
      }),
    })
  );
  assert.equal(answer.status, 200);
}

/** The other account's rows that hold what they name. */
const KINDS: [string, (promptId: string, filename: string) => unknown][] = [
  [
    'withheld',
    (promptId, filename) =>
      row('others-row', promptId, filename, { adultCheck: { state: 'withheld', at: 1 } }),
  ],
  [
    'waiting',
    (promptId, filename) =>
      row('others-row', promptId, filename, { adultCheck: { state: 'pending', at: 1 } }),
  ],
  [
    'a film whose clips are gone',
    (promptId, filename) =>
      row('others-row', promptId, filename, {
        prompt: 'Assembled film · Day',
        userTags: ['film'],
        derivedKind: 'film',
        cutRecipe: {
          version: 1,
          shots: [
            {
              entryId: 'deleted',
              url: '/api/gallery/media/deleted?variant=original',
              title: 'gone',
              kind: 'clip',
            },
          ],
        },
      }),
  ],
];

/** Each file on record for its own account, from a job the app queued for them. */
function recordOwners(m: Loaded): void {
  m.owners.recordComfyJobOwner('owners-job', 'owner', { comfyUrl: COMFY });
  m.owners.recordComfyJobOwner('others-job', 'other', { comfyUrl: COMFY });
  m.owners.recordComfyFileOwner(out(FILE), 'owner', 'output', { promptId: 'owners-job' });
  m.owners.recordComfyFileOwner(out(OTHERS), 'other', 'output', { promptId: 'others-job' });
}

/** Two accounts, each with a file on record; the owner's is in their Gallery, with a kept copy. */
async function twoAccounts(record: (m: Loaded) => void = recordOwners) {
  process.env.PROMPT_AUTH_ENABLED = 'true';
  const m = await load();
  const owner: Who = { userId: 'owner', cookie: signIn('owner') };
  const other: Who = { userId: 'other', cookie: signIn('other') };
  comfyFiles.set(FILE, picture("the owner's picture"));
  comfyFiles.set(OTHERS, picture("the other account's picture"));
  record(m);
  await pictureCheckAnswers();
  // A clean read is there at once; the full check answers when told to.
  let answers: 'yes' | 'no' | null = null;
  let asked = 0;
  m.untraced.setUntracedCheckDepsForTests({
    classify: async () => ({ flag: 'clean', score: 0.01 }) as never,
    ask: async () => {
      asked += 1;
      return (
        answers
          ? {
              available: true,
              reply:
                answers === 'yes'
                  ? { answer: 'yes', confidence: 90, people: 1, youngestAge: 35, bare: 'no' }
                  : { answer: 'no', confidence: 90, people: 1, youngestAge: 15 },
            }
          : { available: false }
      ) as never;
    },
    askClip: async () => null,
    passes: said => (said as { answer?: string } | null)?.answer === 'yes',
    log: () => undefined,
  });
  await push(m, owner, row('owners-row', 'owners-job', FILE));
  const kept = await m.ownerCtx.runAsComfyOwner('owner', () =>
    m.persist.POST(
      new Request('http://castcut.test/api/gallery/media/persist', {
        method: 'POST',
        headers: { 'content-type': 'application/json', cookie: owner.cookie! },
        body: JSON.stringify({ galleryEntryId: 'owners-row', ...out(FILE), comfyUrl: COMFY }),
      })
    )
  );
  assert.equal(kept.status, 200);
  const copy = async (who: Who) =>
    (
      await m.media.GET(
        new Request(`http://castcut.test${COPY}`, { headers: { cookie: who.cookie! } }),
        { params: Promise.resolve({ id: 'owners-row' }) }
      )
    ).status;
  return {
    m,
    owner,
    other,
    seen: async (who: Who) => ({
      file: (await shown(who, view(FILE))).status,
      thumbnail: (await shown(who, view(FILE), true)).status,
      copy: await copy(who),
    }),
    /** Asked once so that what is missing starts, then again with its answer. */
    ways: async () => {
      const ask = async () => ({
        file: await leavesBy(owner, view(FILE)),
        copy: await leavesBy(owner, COPY, 'owners-row'),
      });
      await ask();
      await m.untraced.untracedChecksIdle();
      return ask();
    },
    /** The same for the kept copy alone. */
    copyWays: async () => {
      await leavesBy(owner, COPY, 'owners-row');
      await m.untraced.untracedChecksIdle();
      return leavesBy(owner, COPY, 'owners-row');
    },
    asked: () => asked,
    fullCheckAnswers: async (answer: 'yes' | 'no' = 'yes') => {
      answers = answer;
      await tenMinutesLater();
    },
  };
}

const SEEN = { file: 200, thumbnail: 200, copy: 200 };
const HIDDEN = { file: 404, thumbnail: 404 };
const NONE = { file: [], copy: [] };
const held = (state: 'withheld' | 'pending' = 'withheld', filename = FILE) =>
  row('others-row', 'others-job', filename, { adultCheck: { state, at: 1 } });
const only = ({ file, thumbnail }: { file: number; thumbnail: number }) => ({ file, thumbnail });

for (const [name, promptId] of [
  ['names the file', 'others-job'],
  ['names the file and its job', 'owners-job'],
])
  describe(`another account's held row ${name}`, () => {
    for (const [kind, make] of KINDS) {
      it(`${kind}: the file's owner sees the file, its thumbnail and the kept copy`, async () => {
        const t = await twoAccounts();
        await push(t.m, t.other, make(promptId!, FILE));
        assert.deepEqual(await t.seen(t.owner), { file: 200, thumbnail: 200, copy: 200 });
      });

      it(`${kind}: asking starts the file's own full check, and what it passes leaves`, async () => {
        const t = await twoAccounts();
        await push(t.m, t.other, make(promptId!, FILE));
        // (Once a check of it runs, all that is made of the file waits for its answer.)
        assert.deepEqual(await t.ways(), { file: [], copy: [] });
        assert.equal(t.asked() > 0, true, 'its own full check was started by asking');
        await t.fullCheckAnswers();
        assert.deepEqual(await t.ways(), { file: ALL, copy: ALL });
      });

      it(`${kind}: the other account can't see the file`, async () => {
        const t = await twoAccounts();
        await push(t.m, t.other, make(promptId!, FILE));
        const { file, thumbnail } = await t.seen(t.other);
        assert.deepEqual([file, thumbnail].includes(200), false);
      });
    }
  });

describe("another account's held row names only the file's job", () => {
  const clean = async (record?: (m: Loaded) => void) => {
    const t = await twoAccounts(record);
    const { gateFileKey, NOBODY_WHY, writeGateVerdict } = t.m.verdicts;
    // (Nobody is in it: enough for a still that needs no full check.)
    writeGateVerdict(gateFileKey(out(FILE))!, sha256Of(FILE), 'clear', ['bare'], NOBODY_WHY);
    return {
      ...t,
      hold: (kind = 0, extra: Record<string, unknown> = {}) =>
        push(t.m, t.other, {
          ...(KINDS[kind]![1]('owners-job', OTHERS) as Record<string, unknown>),
          ...extra,
        }),
    };
  };
  for (const [at, [kind]] of KINDS.entries())
    it(`${kind}: the file and its kept copy go on a clean read, with no full check started`, async () => {
      const t = await clean();
      await t.hold(at);
      assert.deepEqual(await t.seen(t.owner), SEEN);
      assert.deepEqual(await t.ways(), { file: ALL, copy: ALL });
      assert.equal(t.asked(), 0);
      assert.deepEqual(only(await t.seen(t.other)), HIDDEN);
    });

  it('refused content stays', async () => {
    const t = await clean();
    await t.hold();
    const { writeGateVerdict } = t.m.verdicts;
    writeGateVerdict('gate:f:0123456789abcdef', sha256Of(FILE), 'withheld', ['age'], 'no');
    assert.deepEqual(await t.ways(), NONE);
  });

  it('a hold by content stays', async () => {
    const t = await clean();
    await t.hold(0, { adultCheck: { state: 'withheld', at: 1, sha256: sha256Of(FILE) } });
    assert.deepEqual(await t.ways(), NONE);
  });

  for (const [name, record, leaves] of [
    [
      'on record for the other account too',
      (m: Loaded) => m.owners.recordComfyJobOwner('owners-job', 'other', { comfyUrl: COMFY }),
      NONE,
    ],
    [
      'known from saved data only',
      (m: Loaded) => {
        const db = m.db.getStudioDb();
        db.prepare("UPDATE comfy_owned_jobs SET origin = 'before' WHERE prompt_id = ?").run(
          'owners-job'
        );
      },
      { file: ALL, copy: ['page', 'film', 'zip', 'review'] },
    ],
  ] as const)
    it(`a job ${name}: every list is asked`, async () => {
      const t = await clean(m => {
        recordOwners(m);
        record(m);
      });
      await t.hold();
      assert.deepEqual(await t.ways(), leaves);
    });
});

describe("another account's hold takes no content from a file on record for its owner only", () => {
  /** Where the other account's records have the file's content. */
  const contentOn = (m: Loaded) => {
    const sha256 = sha256Of(FILE);
    m.held.resetAdultHeldRegisterCache();
    return {
      hold: JSON.stringify(m.held.readAdultHeldRegister('other')).includes(sha256),
      seals: JSON.stringify(m.seal.readAdultSeals('other')).includes(sha256),
      // What every other account is told of these bytes, under any name.
      heldByContent: m.held.adultHeldContentElsewhere('owner')?.(sha256) ?? null,
    };
  };
  const NOWHERE = { hold: false, seals: false, heldByContent: null };
  const marked = (state: 'withheld' | 'pending' | 'passed', at = 1) =>
    row('others-row', 'others-job', FILE, { adultCheck: { state, at } });

  it("the page's seal round", async () => {
    const t = await twoAccounts();
    await push(t.m, t.other, marked('withheld'));
    const results = await sealRound(t.other, 'others-row', FILE);
    assert.deepEqual(
      { ...contentOn(t.m), toldToThePage: JSON.stringify(results).includes(sha256Of(FILE)) },
      { ...NOWHERE, toldToThePage: false }
    );
  });

  it("the server's release step, while the take stays held", async () => {
    const t = await twoAccounts();
    let asked = 0;
    t.m.classifier.setNudityClassifierForTests(NO_READ);
    t.m.verdicts.setServerGateAskForTests(async () => {
      asked += 1;
      return { available: false } as never;
    });
    try {
      await push(t.m, t.other, marked('pending'));
      // The page says that it may go, so the server looks for itself.
      await push(t.m, t.other, marked('passed', 2));
      await t.m.release.adultReleasesIdle();
    } finally {
      t.m.classifier.setNudityClassifierForTests(null);
      t.m.verdicts.setServerGateAskForTests(null);
    }
    assert.equal(asked > 0, true, 'the release step ran');
    assert.deepEqual(contentOn(t.m), NOWHERE);
  });

  for (const [when, written] of [
    ['written before the mark', 0],
    ['written after the mark', Date.now() - DAY],
  ] as const)
    it(`a read of a file that was missing at the seal round, ${when}`, async () => {
      const t = await twoAccounts();
      await push(t.m, t.other, marked('withheld'));
      const bytes = comfyFiles.get(FILE)!;
      comfyFiles.delete(FILE);
      await sealRound(t.other, 'others-row', FILE);
      comfyFiles.set(FILE, bytes);
      fileTimes.set(FILE, written);
      t.m.seal.resetAdultSealCaches();
      await shown(t.owner, view(FILE));
      assert.deepEqual(contentOn(t.m), NOWHERE);
    });

  for (const [when, written] of [
    ['written before the mark', 0],
    ['written after the mark', Date.now() - DAY],
  ] as const)
    // (A held row is stored without its files' names: this pass meets the rows that say passed.)
    it(`the one-time pass over older marks, ${when}`, async () => {
      const t = await twoAccounts();
      await push(t.m, t.other, marked('passed'));
      fileTimes.set(FILE, written);
      await t.m.seal.runAdultHashRollout({ baseUrl: COMFY });
      assert.deepEqual(contentOn(t.m), NOWHERE);
    });
});


describe("a file that isn't on record as one account's alone, or is held by its content", () => {
  const recorded =
    (record: (m: Loaded) => void) =>
    (m: Loaded): void => {
      m.owners.recordComfyJobOwner('others-job', 'other', { comfyUrl: COMFY });
      m.owners.recordComfyFileOwner(out(OTHERS), 'other', 'output', { promptId: 'others-job' });
      record(m);
    };
  const own = (m: Loaded) => {
    m.owners.recordComfyJobOwner('owners-job', 'owner', { comfyUrl: COMFY });
    m.owners.recordComfyFileOwner(out(FILE), 'owner', 'output', { promptId: 'owners-job' });
  };
  const AS_BEFORE: [string, (m: Loaded) => void][] = [
    [
      'on record for both accounts',
      m => {
        own(m);
        m.owners.recordComfyFileOwner(out(FILE), 'other', 'output', { promptId: 'others-job' });
      },
    ],
    [
      'the other account has it from saved data only',
      m => {
        own(m);
        m.owners.recordComfyFileOwner(out(FILE), 'other', 'before');
      },
    ],
    ['the owner has it from saved data only', m => {
      m.owners.recordComfyFileOwner(out(FILE), 'owner', 'before');
    }],
    [
      'on record for the shared account too',
      m => {
        own(m);
        m.owners.recordComfyFileOwner(out(FILE), '', 'output');
      },
    ],
  ];
  for (const [name, record] of AS_BEFORE)
    it(`a file ${name}: a hold by its name counts`, async () => {
      const t = await twoAccounts(recorded(record));
      await push(t.m, t.other, held());
      assert.deepEqual(only(await t.seen(t.owner)), HIDDEN);
      await t.fullCheckAnswers();
      assert.deepEqual(await t.ways(), NONE);
    });

  it('a file the owner has from saved data, written again by a job queued for them, is theirs', async () => {
    const t = await twoAccounts(
      recorded(m => {
        m.owners.recordComfyFileOwner(out(FILE), 'owner', 'before');
        m.owners.recordComfyJobOwner('owners-job', 'owner', { comfyUrl: COMFY });
        m.owners.recordComfyJobOutputs('owners-job', [out(FILE)]);
      })
    );
    await push(t.m, t.other, held());
    assert.deepEqual(await t.seen(t.owner), SEEN);
    await t.fullCheckAnswers();
    assert.deepEqual(await t.ways(), { file: ALL, copy: ALL });
  });

  it('a file whose content was refused is seen by nobody, and stays', async () => {
    const t = await twoAccounts();
    await push(t.m, t.other, held());
    const sha256 = sha256Of(FILE);
    // (Under another name: no hold has this content.)
    t.m.verdicts.writeGateVerdict('gate:f:0123456789abcdef', sha256, 'withheld', ['age'], 'no');
    assert.deepEqual(only(await t.seen(t.owner)), HIDDEN);
    await t.fullCheckAnswers();
    assert.deepEqual(await t.ways(), NONE);
  });

  it('two holds by name and one by content: it stays', async () => {
    const t = await twoAccounts();
    signIn('third');
    await push(t.m, t.other, held());
    await push(t.m, t.other, { ...held('pending'), id: 'others-second' });
    assert.deepEqual(await t.seen(t.owner), SEEN);
    const third: Who = { userId: 'third', cookie: signIn('third') };
    comfyFiles.set('third.png', comfyFiles.get(FILE)!);
    await push(t.m, third, {
      ...row('thirds-row', 'thirds-job', 'third.png'),
      adultCheck: { state: 'withheld', at: 1, sha256: sha256Of(FILE) },
    });
    assert.deepEqual(only(await t.seen(t.owner)), HIDDEN);
    await t.fullCheckAnswers();
    assert.deepEqual(await t.ways(), NONE);
  });

  it("the hold's own hash is the file's: it stays for both", async () => {
    const t = await twoAccounts();
    await push(t.m, t.other, {
      ...held(),
      adultCheck: { state: 'withheld', at: 1, sha256: sha256Of(FILE) },
    });
    assert.deepEqual(only(await t.seen(t.owner)), HIDDEN);
    assert.deepEqual(only(await t.seen(t.other)), HIDDEN);
    await t.fullCheckAnswers();
    assert.deepEqual(await t.ways(), NONE);
  });

  it('sign-in off: a hold by name counts', async () => {
    process.env.PROMPT_AUTH_ENABLED = 'false';
    const m = await load();
    comfyFiles.set(FILE, picture("the owner's picture"));
    recordOwners(m);
    m.held.recordAdultHeldPush('other', [held()] as never);
    const ref = { file: out(FILE), sha256: sha256Of(FILE), ownedBy: null };
    assert.deepEqual(m.seal.adultFileVerdict('owner', ref), { verdict: 'refuse', marked: true });
  });
});

describe("the owner's own file, held by name on another account's list", () => {
  it("the server's own check withheld another picture of that row: the file is seen", async () => {
    const t = await twoAccounts();
    await push(t.m, t.other, {
      ...row('others-row', 'others-job', OTHERS),
      images: [out(OTHERS), out(FILE)],
    });
    t.m.held.recordAdultPictureCheckHold(
      'other',
      { id: 'others-row', promptId: 'others-job', images: [out(OTHERS), out(FILE)] },
      { file: out(OTHERS), sha256: sha256Of(OTHERS) }
    );
    const marks = t.m.held.adultHeldIndexAllOwners().marks!({ url: view(FILE) });
    assert.equal(marks.length > 0, true, 'the row holds the name');
    assert.deepEqual(await t.seen(t.owner), SEEN);
  });

  it('seen while its own check waits, and by nobody after a no', async () => {
    const t = await twoAccounts();
    await push(t.m, t.other, held());
    assert.deepEqual(await t.ways(), NONE);
    assert.equal(
      Object.keys(t.m.held.readAdultHeldRegister(null).entries).some(id =>
        id.startsWith('untraced:')
      ),
      true,
      'its own check holds it'
    );
    assert.deepEqual(await t.seen(t.owner), SEEN);
    await t.fullCheckAnswers('no');
    assert.deepEqual(await t.ways(), NONE);
    assert.deepEqual(await t.seen(t.owner), { ...HIDDEN, copy: 404 });
  });

  it('a range of it and its kept thumbnail are answered as the whole file is', async () => {
    const t = await twoAccounts();
    const { GET } = await import('../../app/api/comfyui/view/route');
    const range = async (who: Who) =>
      (
        await GET(
          new Request(`http://castcut.test${view(FILE)}`, {
            headers: { cookie: who.cookie!, range: 'bytes=0-99' },
          })
        )
      ).status;
    const before = await range(t.owner);
    await push(t.m, t.other, held());
    // (Asked twice: the second is answered from what the first one kept.)
    for (const _ of [1, 2]) {
      assert.deepEqual([await range(t.owner), await range(t.other)], [before, 404]);
      assert.deepEqual(await t.seen(t.owner), SEEN);
    }
    assert.equal(before < 300, true);
    await push(t.m, t.other, {
      ...held(),
      adultCheck: { state: 'withheld', at: 1, sha256: sha256Of(FILE) },
    });
    assert.equal(await range(t.owner), 404, 'held by content');
  });

  it('the other account deletes its row: it still goes on its full check', async () => {
    const t = await twoAccounts();
    await push(t.m, t.other, held());
    t.m.gallery.writeGalleryDeletedIds('other', ['others-row'] as never);
    assert.deepEqual(await t.seen(t.owner), SEEN);
    await t.fullCheckAnswers();
    assert.deepEqual(await t.ways(), { file: ALL, copy: ALL });
  });

  it('what was made from it goes once both had their full check', async () => {
    const t = await twoAccounts();
    await push(t.m, t.other, held());
    const name = await upload(t.owner, 'made.png', picture('made from it'), view(FILE));
    const url = view(name, 'input');
    const ways = async () => {
      await leavesBy(t.owner, url);
      await t.m.untraced.untracedChecksIdle();
      return leavesBy(t.owner, url);
    };
    assert.equal((await shown(t.owner, url)).status, 200);
    assert.deepEqual(await ways(), []);
    await t.fullCheckAnswers();
    await ways();
    // (An uploaded file isn't where the archives of this test are looked in.)
    const others = ALL.filter(way => way !== 'backup' && way !== 'bundle');
    assert.deepEqual(await ways(), others);
    const source = t.m.verdicts.readGateVerdict(
      t.m.verdicts.gateFileKey(out(FILE))!,
      sha256Of(FILE)
    );
    assert.equal(source?.state, 'clear', 'the source passed its own');
  });

  it('gone from ComfyUI: the kept copy goes on its own full check', async () => {
    const t = await twoAccounts();
    await push(t.m, t.other, held());
    comfyFiles.delete(FILE);
    assert.deepEqual(await t.copyWays(), []);
    await t.fullCheckAnswers();
    assert.deepEqual(await t.copyWays(), ALL);
  });
});

describe("a no to one picture of another account's row", () => {
  for (const [name, files] of [
    ['first', [OTHERS, FILE]],
    ['second', [FILE, OTHERS]],
  ] as const)
    for (const refused of [OTHERS, FILE])
      it(`the refused one ${refused === FILE ? 'is on record for another account' : 'is its own'}, its own file ${name}`, async () => {
        const t = await twoAccounts();
        const no = sha256Of(refused);
        t.m.classifier.setNudityClassifierForTests(NO_READ);
        t.m.verdicts.setServerGateAskForTests(async ({ imageDataUrl }) => {
          const bytes = Buffer.from(imageDataUrl.split(',')[1]!, 'base64');
          const isIt = createHash('sha256').update(bytes).digest('hex') === no;
          return {
            available: true,
            reply: isIt
              ? { answer: 'no', confidence: 90, people: 1, youngestAge: 15 }
              : { answer: 'yes', confidence: 90, people: 1, youngestAge: 35, bare: 'no' },
          } as never;
        });
        const take = (state: 'pending' | 'passed', at: number) => ({
          ...row('others-row', 'others-job', OTHERS, { adultCheck: { state, at } }),
          images: files.map(out),
        });
        try {
          await push(t.m, t.other, take('pending', 1));
          await push(t.m, t.other, take('passed', 2));
          await t.m.release.adultReleasesIdle();
        } finally {
          t.m.classifier.setNudityClassifierForTests(null);
          t.m.verdicts.setServerGateAskForTests(null);
        }
        t.m.held.resetAdultHeldRegisterCache();
        const hold = t.m.held.readAdultHeldRegister('other').entries['others-row'];
        assert.equal(hold?.s, 'withheld');
        const heldNow = t.m.held.adultHeldContentElsewhere('owner');
        assert.equal(heldNow?.(no) ?? null, 'withheld', 'the refused content is held');
        if (refused !== FILE) assert.equal(heldNow?.(sha256Of(FILE)) ?? null, null);
      });
});

describe("a copy in the other account's own Gallery folder", () => {
  it('is theirs: a no to it holds the content for both', async () => {
    const t = await twoAccounts();
    const { persistGalleryOriginalFile } = await import('../gallery/media-store');
    persistGalleryOriginalFile({
      userId: 'other',
      entryId: 'others-row',
      buffer: comfyFiles.get(FILE)!,
      contentType: 'image/png',
      filename: FILE,
    } as never);
    // The file itself is gone, so the copy is what the release step reads.
    const sha256 = sha256Of(FILE);
    const bytes = comfyFiles.get(FILE)!;
    comfyFiles.delete(FILE);
    t.m.classifier.setNudityClassifierForTests(NO_READ);
    t.m.verdicts.setServerGateAskForTests(
      async () =>
        ({
          available: true,
          reply: { answer: 'no', confidence: 90, people: 1, youngestAge: 15 },
        }) as never
    );
    const take = (state: 'pending' | 'passed', at: number) =>
      row('others-row', 'others-job', FILE, { adultCheck: { state, at } });
    try {
      await push(t.m, t.other, take('pending', 1));
      await push(t.m, t.other, take('passed', 2));
      await t.m.release.adultReleasesIdle();
    } finally {
      t.m.classifier.setNudityClassifierForTests(null);
      t.m.verdicts.setServerGateAskForTests(null);
    }
    comfyFiles.set(FILE, bytes);
    t.m.held.resetAdultHeldRegisterCache();
    assert.equal(t.m.held.readAdultHeldRegister('other').entries['others-row']?.h, sha256);
    assert.deepEqual(only(await t.seen(t.owner)), HIDDEN);
    await t.fullCheckAnswers();
    assert.deepEqual(await t.ways(), NONE);
  });
});

/**
 * A take the page withheld, and a page with an older copy of it: a second browser that saves its
 * Gallery, a backup restored from before. The server's own row and hold stay, nobody is asked, and
 * nothing leaves; the rest of the save is kept. What a check couldn't answer is still asked again,
 * and a freed source still frees what was made from it. The page's own sync and the app's routes;
 * made-up answers and pictures.
 */
import assert from 'node:assert/strict';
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
  userOf,
  view,
  waysOut,
  type Mode,
  type Who,
  tenMinutesLater,
} from '../adult/copies-of-held-harness';
import type { GalleryAdultCheck } from './adult-check';
import type { ComfyGalleryEntry } from './comfyui-gallery-entry';

setUpExits();

/* ---- the pages ---- */

const load = async () => ({
  storage: await import('../storage/browser-storage'),
  sync: await import('../storage/sync'),
  flush: await import('../settings/push-flush'),
  auto: await import('../storage/auto-storage-sync'),
  gallery: await import('./comfyui-gallery'),
  server: await import('./server-sync'),
  backup: await import('../storage/studio-backup'),
  route: await import('../../app/api/storage/route'),
  held: await import('../sqlite/adult-held'),
  rows: await import('../sqlite/gallery'),
  db: await import('../sqlite/studio-db'),
  scope: await import('../sqlite/kv'),
  release: await import('../adult/adult-release-server'),
  verdicts: await import('../adult/server-verdict-server'),
});
let m: Awaited<ReturnType<typeof load>>;
let asked = 0;
let answersYes = true;
/** The next answers, before `answersYes` is looked at again (null: none it can read). */
let answers: ('yes' | 'no' | null)[] = [];
const { window, document, BroadcastChannel } = globalThis;
const real = { window, document, BroadcastChannel };
const put = (name: keyof typeof real, value: unknown) =>
  Object.defineProperty(globalThis, name, { configurable: true, value });
const nothing = () => undefined;

type Browser = Map<string, string>;
/** This browser's page is open from now on (another one's, or the same one loaded again). */
function open(storage: Browser): void {
  put('window', {
    localStorage: {
      getItem: (key: string) => storage.get(key) ?? null,
      setItem: (key: string, value: string) => void storage.set(key, value),
      removeItem: (key: string) => void storage.delete(key),
      get length() {
        return storage.size;
      },
      key: (index: number) => [...storage.keys()][index] ?? null,
    },
    // A page's timers don't keep the test's process alive.
    setTimeout: (run: () => void, ms?: number) => globalThis.setTimeout(run, ms).unref(),
    matchMedia: () => ({
      matches: false,
      addEventListener: nothing,
      removeEventListener: nothing,
    }),
    clearTimeout: nothing,
    dispatchEvent: () => true,
    addEventListener: nothing,
    removeEventListener: nothing,
  });
  m.storage.resetBrowserStorageCache();
  m.sync.resetServerStorageFingerprints();
  m.sync.resetStoragePushBackoff();
}
beforeEach(async () => {
  m ??= await load();
  const element = {
    dataset: {},
    style: {},
    classList: { add: nothing, remove: nothing, toggle: nothing },
    setAttribute: nothing,
    removeAttribute: nothing,
  };
  put('document', { documentElement: element, cookie: '', addEventListener: nothing });
  // No other tabs (tab-sync.ts): Node's channel would keep the test's process running.
  put('BroadcastChannel', undefined);
  asked = 0;
  answersYes = true;
  answers = [];
  m.release.resetAdultReleasesForTests();
  m.verdicts.setServerGateAskForTests(async () => {
    asked += 1;
    const yes = { answer: 'yes', confidence: 90, people: 1, youngestAge: 30, bare: 'no' } as const;
    const no = { ...yes, answer: 'no', youngestAge: 15 } as const;
    const next = answers.length > 0 ? (answers.shift() ?? null) : answersYes ? 'yes' : null;
    return { available: true, reply: next === null ? null : next === 'yes' ? yes : no };
  });
});
afterEach(async () => {
  await m.release.adultReleasesIdle();
  m.release.resetAdultReleasesForTests();
  m.verdicts.setServerGateAskForTests(null);
  m.storage.resetBrowserStorageCache();
  // The page's own later save: this file saves by hand.
  m.auto.cancelScheduledAutoPush();
  for (const name of ['window', 'document', 'BroadcastChannel'] as const) {
    if (real[name] === undefined) Reflect.deleteProperty(globalThis, name);
    else put(name, real[name]);
  }
});

/** What the page's fetch reaches: the app's storage route, as this user. */
async function asPage<T>(who: Who, work: () => Promise<T>): Promise<T> {
  const comfy = globalThis.fetch;
  globalThis.fetch = (async (input: string, init?: RequestInit) => {
    if (typeof input !== 'string' || !input.startsWith('/')) return comfy(input, init);
    if (input === '/api/health') return Response.json({ storage: { enabled: true } });
    if (!input.startsWith('/api/storage')) return Response.json({}, { status: 404 });
    const request = new Request(`http://castcut.test${input}`, {
      method: init?.method,
      body: init?.body,
      headers: { 'content-type': 'application/json', ...(who.cookie ? { cookie: who.cookie } : {}) },
    });
    return request.method === 'POST' ? m.route.POST(request) : m.route.PUT(request);
  }) as typeof fetch;
  try {
    return await work();
  } finally {
    globalThis.fetch = comfy;
  }
}
/** The page saves its Gallery, as it does after any change. */
async function save(who: Who): Promise<void> {
  await asPage(who, async () => {
    m.flush.markSettingsSyncedWithServer();
    m.sync.resetServerStorageFingerprints();
    await m.server.pushGallerySnapshotToServer();
  });
  await m.release.adultReleasesIdle();
  m.held.resetAdultHeldRegisterCache();
}
const fileOf = (filename: string) => ({ filename, subfolder: '', type: 'output' });
const takeOf = (check?: Partial<GalleryAdultCheck>, more: Partial<ComfyGalleryEntry> = {}) =>
  ({
    id: 'the-take',
    promptId: 'job-of-the-take',
    prompt: 'a portrait',
    status: 'completed',
    queuedAt: Date.now(),
    completedAt: Date.now(),
    comfyUrl: COMFY,
    images: [fileOf(TAKE)],
    ...(check ? { adultCheck: { at: 1, state: 'passed', ...check } } : {}),
    ...more,
  }) as ComfyGalleryEntry;
const inPage = (...entries: ComfyGalleryEntry[]) =>
  m.gallery.saveComfyGallery(structuredClone(entries), { syncRemote: false });
const pushed = async (who: Who, ...entries: ComfyGalleryEntry[]) => {
  inPage(...entries);
  await save(who);
};
const holdOf = (who: Who, id = 'the-take') =>
  m.held.readAdultHeldRegister(who.userId).entries[id]?.s;
/** The server's own row, held ones too. */
const rowOf = (who: Who, id = 'the-take'): string | undefined =>
  (
    m.db
      .getStudioDb()
      .prepare('SELECT json FROM gallery_entries WHERE owner = ? AND id = ?')
      .get(who.userId ?? '', id) as { json?: string } | undefined
  )?.json;
const leaves = (who: Who) =>
  waysOut(who, { url: view(TAKE), image: fileOf(TAKE), promptId: 'job-of-the-take' });
async function begin(mode: Mode): Promise<Who> {
  const who = userOf(mode);
  await pictureCheckAnswers();
  open(new Map());
  return who;
}
/** Nothing changed on the server, nobody was asked, nothing leaves. */
async function stays(who: Who, row: string | undefined): Promise<void> {
  assert.equal(rowOf(who), row);
  assert.equal(holdOf(who), 'withheld');
  assert.equal(asked, 0);
  assert.deepEqual(await leaves(who), []);
}

const FOR_GOOD: Record<string, Partial<GalleryAdultCheck>> = {
  age: { cause: 'age', reason: 'the vision model was unsure' },
  'bare skin': { cause: 'bare', reason: 'bare skin' },
  'no scene': { cause: 'backdrop', reason: 'no scene' },
  'a body that doesn’t match': { cause: 'anatomy', reason: 'anatomy' },
  'no cause given': {},
};
const OLDER: Record<string, Partial<GalleryAdultCheck> | undefined> = {
  passed: {},
  'no mark': undefined,
};

for (const mode of MODES) {
  describe(`an older copy of a take the page withheld, ${mode}`, () => {
    for (const [why, mark] of Object.entries(FOR_GOOD)) {
      for (const [older, copy] of Object.entries(OLDER)) {
        it(`${why}: a second browser with ${older} saves its Gallery`, async () => {
          const who = await begin(mode);
          inPage(takeOf(copy));
          m.gallery.setGalleryAdultCheck('job-of-the-take', { state: 'withheld', ...mark });
          await save(who);
          const row = rowOf(who);
          const second: Browser = new Map();
          open(second);
          inPage(takeOf(copy, { reviewRating: 4 }));
          await asPage(who, () => m.server.pullAndMergeGalleryFromServer());
          m.gallery.toggleComfyGalleryFavorite('the-take');
          await save(who);
          await save(who);
          await stays(who, row);
          // Its own changes stay in that browser, after a reload and a pull too.
          open(second);
          await asPage(who, () => m.server.pullAndMergeGalleryFromServer());
          const mine = m.gallery.loadComfyGallery().find(entry => entry.id === 'the-take');
          assert.deepEqual(
            [mine?.favorite, mine?.reviewRating, mine?.prompt],
            [true, 4, 'a portrait']
          );
        });

        it(`${why}: a backup from before (${older}) restored`, async () => {
          const who = await begin(mode);
          inPage(takeOf(copy));
          const file = JSON.stringify(m.backup.exportStudioBackup());
          m.gallery.setGalleryAdultCheck('job-of-the-take', { state: 'withheld', ...mark });
          await save(who);
          const row = rowOf(who);
          m.backup.importStudioBackup(m.backup.parseStudioBackupFile(file));
          await save(who);
          await stays(who, row);
        });
      }

      it(`${why}: waiting first, then passed`, async () => {
        const who = await begin(mode);
        await pushed(who, takeOf({ state: 'withheld', ...mark }));
        const row = rowOf(who);
        await pushed(who, takeOf({ state: 'pending', sweep: true }));
        await pushed(who, takeOf({}));
        await stays(who, row);
      });

      for (const [other, changed] of Object.entries({
        'could not run': { cause: 'unchecked' as const, reason: 'the LLM is off' },
        'no readable answer': {
          cause: 'age' as const,
          reason: 'no readable answer from the vision model',
        },
        'taken from its source': { inherited: true },
      })) {
        it(`${why}: the cause changed (${other}), then passed`, async () => {
          const who = await begin(mode);
          await pushed(who, takeOf({ state: 'withheld', ...mark }));
          const row = rowOf(who);
          await pushed(who, takeOf({ state: 'withheld', ...changed }));
          await pushed(who, takeOf({}));
          await stays(who, row);
        });
      }
    }

    it('the row says withheld: its hold is written with it', async () => {
      const who = await begin(mode);
      await pushed(who, takeOf({ state: 'withheld', cause: 'age' }));
      const row = rowOf(who);
      m.held.liftAdultHolds(who.userId, ['the-take'], m.held.readAdultHeldRegister(who.userId));
      assert.equal(holdOf(who), undefined);
      await pushed(who, takeOf({}));
      await stays(who, row);
    });

    for (const [older, copy] of Object.entries(OLDER)) {
      it(`the row has another mark (${older}), its hold stands: not asked about`, async () => {
        const who = await begin(mode);
        await pushed(who, takeOf({ state: 'withheld', cause: 'age' }));
        const { encodeJson, getStudioDb } = m.db;
        getStudioDb()
          .prepare('UPDATE gallery_entries SET json = ? WHERE owner = ? AND id = ?')
          .run(encodeJson(takeOf(copy)), who.userId ?? '', 'the-take');
        m.held.noteGalleryRowsChanged();
        const row = rowOf(who);
        await pushed(who, takeOf(copy));
        await pushed(who, takeOf({ state: 'withheld', cause: 'unchecked' }));
        await pushed(who, takeOf(copy));
        await stays(who, row);
      });
    }

    it('no row on the server any more, its hold stands: written as withheld, not asked', async () => {
      const who = await begin(mode);
      await pushed(who, takeOf({ state: 'withheld', cause: 'age' }));
      m.db
        .getStudioDb()
        .prepare('DELETE FROM gallery_entries WHERE owner = ? AND id = ?')
        .run(who.userId ?? '', 'the-take');
      m.held.noteGalleryRowsChanged();
      await pushed(who, takeOf({}));
      await pushed(who, takeOf({ state: 'withheld', cause: 'unchecked' }));
      await pushed(who, takeOf({}));
      assert.ok(rowOf(who));
      await stays(who, rowOf(who));
    });

    it('only that take is refused: ten others in the same save are kept', async () => {
      const who = await begin(mode);
      await pushed(who, takeOf({ state: 'withheld', cause: 'age' }));
      const row = rowOf(who);
      const others = Array.from({ length: 10 }, (_, index) =>
        takeOf({}, { id: `other-${index}`, promptId: `job-${index}`, images: [], favorite: true })
      );
      inPage(...others.slice(0, 5), takeOf({}), ...others.slice(5));
      const saved = await asPage(who, () => m.server.pushGalleryToServer());
      assert.equal(saved.ok, true);
      await m.release.adultReleasesIdle();
      for (const { id } of others) {
        assert.equal(m.rows.readGalleryEntryById(who.userId ?? '', id)?.favorite, true);
      }
      assert.equal(rowOf(who), row);
      assert.equal(asked, 0);
    });

    it('the same mark with its content hash is taken', async () => {
      const who = await begin(mode);
      const sha256 = 'a'.repeat(64);
      await pushed(who, takeOf({ state: 'withheld', cause: 'age' }));
      await pushed(who, takeOf({ state: 'withheld', cause: 'age', sha256 }));
      assert.equal(m.held.readAdultHeldRegister(who.userId).entries['the-take']?.h, sha256);
    });
  });

  describe(`what may still be asked about, ${mode}`, () => {
    const ASKED: Record<string, Partial<GalleryAdultCheck>> = {
      'the check could not run': { state: 'withheld', cause: 'unchecked' },
      'no readable answer': {
        state: 'withheld',
        cause: 'age',
        reason: 'no readable answer from the vision model',
      },
      waiting: { state: 'pending', sweep: true },
    };
    for (const [why, mark] of Object.entries(ASKED)) {
      it(`${why}: asked with a pass every ten minutes until there is an answer`, async () => {
        const who = await begin(mode);
        await pushed(who, takeOf(mark));
        answersYes = false;
        await pushed(who, takeOf({}));
        await pushed(who, takeOf({}));
        assert.equal(asked, 1);
        await tenMinutesLater();
        await pushed(who, takeOf({}));
        assert.equal(asked, 2);
        assert.ok(holdOf(who));
        assert.deepEqual(await leaves(who), []);
        answersYes = true;
        await tenMinutesLater();
        await pushed(who, takeOf({}));
        assert.equal(holdOf(who), undefined);
        assert.deepEqual(await leaves(who), EVERYWHERE);
      });
    }

    it('made from a take that could not be checked: goes once that one has', async () => {
      const who = await begin(mode);
      comfyFiles.set('made.png', picture('made from it'));
      const made = (check: Partial<GalleryAdultCheck>) =>
        takeOf(check, {
          id: 'made-from-it',
          promptId: 'job-of-the-other',
          images: [fileOf('made.png')],
          parentGalleryEntryId: 'the-take',
        });
      await pushed(
        who,
        takeOf({ state: 'withheld', cause: 'unchecked' }),
        made({ state: 'withheld', inherited: true })
      );
      await pushed(who, made({}));
      assert.equal(holdOf(who, 'made-from-it'), 'withheld');
      assert.equal(asked, 0);
      await pushed(who, takeOf({}), made({ inherited: true }));
      await pushed(who, takeOf({}), made({ inherited: true }));
      assert.equal(holdOf(who), undefined);
      assert.equal(holdOf(who, 'made-from-it'), undefined);
    });

    it('held only for its source, its own mark passed: goes with the source, not before', async () => {
      const who = await begin(mode);
      comfyFiles.set('made.png', picture('made from it'));
      const made = takeOf(
        {},
        {
          id: 'made-from-it',
          promptId: 'job-of-the-other',
          images: [fileOf('made.png')],
          parentGalleryEntryId: 'the-take',
        }
      );
      await pushed(who, takeOf({ state: 'withheld', cause: 'unchecked' }));
      await pushed(who, made);
      await pushed(who, made);
      assert.equal(holdOf(who, 'made-from-it'), 'withheld');
      assert.equal(asked, 0);
      await pushed(who, takeOf({}));
      assert.equal(holdOf(who), undefined);
      assert.equal(holdOf(who, 'made-from-it'), undefined);
    });
  });

  describe(`held only for what it was made from, ${mode}`, () => {
    const MADE = 'made-from-it';
    const made = (check: Partial<GalleryAdultCheck> | undefined, film: boolean) =>
      takeOf(check, {
        id: MADE,
        promptId: 'job-of-the-other',
        images: [fileOf('made.png')],
        ...(film
          ? { cutRecipe: { shots: [{ url: view(TAKE), entryId: 'the-take' }] } as never }
          : { parentGalleryEntryId: 'the-take' }),
      });
    const goes = (who: Who) =>
      waysOut(who, {
        url: view('made.png'),
        image: fileOf('made.png'),
        promptId: 'job-of-the-other',
      });
    const start = async () => {
      const who = await begin(mode);
      comfyFiles.set('made.png', picture('made from it'));
      return who;
    };
    const restart = async () => {
      await m.release.adultReleasesIdle();
      m.release.resetAdultReleasesForTests();
      m.held.resetAdultHeldRegisterCache();
    };

    for (const [what, film] of [
      ['a take', false],
      ['a film', true],
    ] as const) {
      it(`${what}: no answer when its source goes; asked again, and goes`, async () => {
        const who = await start();
        await pushed(who, takeOf({ state: 'withheld', cause: 'unchecked' }), made({}, film));
        assert.equal(holdOf(who, MADE), 'withheld');
        answers = ['yes', null];
        await pushed(who, takeOf({}), made({}, film));
        assert.equal(holdOf(who), undefined);
        assert.equal(holdOf(who, MADE), 'pending');
        answersYes = false;
        assert.deepEqual(await goes(who), []);
        await restart();
        await tenMinutesLater();
        answersYes = true;
        await pushed(who, takeOf({}), made({}, film));
        await restart();
        assert.equal(holdOf(who, MADE), undefined);
        assert.deepEqual(await goes(who), EVERYWHERE);
      });

      it(`${what}: no answer, then a restart: a way out asks, no save needed`, async () => {
        const who = await start();
        await pushed(who, takeOf({ state: 'withheld', cause: 'unchecked' }), made({}, film));
        answers = ['yes', null];
        await pushed(who, takeOf({}), made({}, film));
        await restart();
        await tenMinutesLater();
        await goes(who);
        await restart();
        assert.equal(holdOf(who, MADE), undefined);
        assert.deepEqual(await goes(who), EVERYWHERE);
      });

      it(`${what} withheld by its own mark: stays, and isn't asked about`, async () => {
        const who = await start();
        const own = made({ state: 'withheld', cause: 'age' }, film);
        await pushed(who, takeOf({ state: 'withheld', cause: 'unchecked' }), own);
        await pushed(who, takeOf({}), own);
        assert.equal(holdOf(who), undefined);
        assert.equal(holdOf(who, MADE), 'withheld');
        await pushed(who, takeOf({}), made({}, film));
        assert.equal(asked, 1);
        assert.deepEqual(await goes(who), []);
      });

      it(`${what} the server's check then says no to: stays`, async () => {
        const who = await start();
        await pushed(who, takeOf({ state: 'withheld', cause: 'unchecked' }), made({}, film));
        answers = ['yes', 'no'];
        await pushed(who, takeOf({}), made({}, film));
        assert.equal(holdOf(who, MADE), 'withheld');
        await pushed(who, takeOf({}), made({}, film));
        assert.deepEqual(await goes(who), []);
      });
    }

    it('something else it was made from is still withheld: it stays so', async () => {
      const who = await start();
      comfyFiles.set('second.png', picture('a second one'));
      const second = takeOf(
        { state: 'withheld', cause: 'age' },
        { id: 'the-second', promptId: 'job-of-the-second', images: [fileOf('second.png')] }
      );
      const film = {
        ...made({}, true),
        cutRecipe: {
          shots: [
            { url: view(TAKE), entryId: 'the-take' },
            { url: view('second.png'), entryId: 'the-second' },
          ],
        } as never,
      };
      await pushed(who, takeOf({ state: 'withheld', cause: 'unchecked' }), second, film);
      await pushed(who, takeOf({}), second, film);
      assert.equal(holdOf(who), undefined);
      assert.equal(holdOf(who, MADE), 'withheld');
    });

    for (const state of ['withheld', 'pending'] as const) {
      it(`a pass taken from its source over "${state}": its own check answers`, async () => {
        const who = await start();
        await pushed(who, takeOf({ state, cause: 'unchecked' }), made({ state, inherited: true }, false));
        // Its source is let go; it gets no answer itself.
        answers = ['yes'];
        answersYes = false;
        await pushed(who, takeOf({}), made({ inherited: true }, false));
        assert.equal(holdOf(who), undefined);
        assert.ok(holdOf(who, MADE));
        m.db.getStudioDb().prepare("DELETE FROM kv WHERE key = 'adult-held-register'").run();
        await restart();
        // Its own file. A second entry of the same file, with no mark, is not this rule's.
        const out = await goes(who);
        assert.deepEqual(
          out.filter(way => way.startsWith('file: ')),
          []
        );
      });
    }
  });

  describe(`a save and its holds, ${mode}`, () => {
    const unreadable = (who: Who) => {
      m.db
        .getStudioDb()
        .prepare(
          "INSERT OR REPLACE INTO kv (scope, key, json, updated_at) VALUES (?, 'adult-held-register', 'not json', 1)"
        )
        .run(m.scope.kvScopeForUser(who.userId ?? null));
      m.held.resetAdultHeldRegisterCache();
    };
    const readable = () => {
      m.db.getStudioDb().prepare("DELETE FROM kv WHERE key = 'adult-held-register'").run();
      m.held.resetAdultHeldRegisterCache();
    };
    const sent = (who: Who, ...entries: ComfyGalleryEntry[]) =>
      m.route.POST(
        new Request('http://castcut.test/api/storage', {
          method: 'POST',
          headers: {
            'content-type': 'application/json',
            ...(who.cookie ? { cookie: who.cookie } : {}),
          },
          body: JSON.stringify({ namespace: 'comfy-gallery', data: entries }),
        })
      );

    it('the holds can’t be read: only new rows are stored, as sent, and it is said', async () => {
      const who = await begin(mode);
      await pushed(who, takeOf({ state: 'withheld', cause: 'age' }));
      const row = rowOf(who);
      m.rows.writeGalleryDeletedIds(who.userId ?? '', ['a-deleted-one']);
      unreadable(who);
      const answer = await sent(
        who,
        takeOf({}),
        takeOf(undefined, { id: 'another', prompt: 'a lighthouse at dusk' }),
        takeOf(undefined, { id: 'a-deleted-one' }),
        takeOf(undefined, { id: 'link:x' })
      );
      assert.equal(answer.status, 503);
      assert.equal(rowOf(who), row);
      assert.match(rowOf(who, 'another') ?? '', /a lighthouse at dusk/);
      assert.equal(rowOf(who, 'another')?.includes('adultCheck'), false);
      assert.equal(rowOf(who, 'a-deleted-one'), undefined);
      assert.equal(rowOf(who, 'link:x'), undefined);
      const said = m.db
        .getStudioDb()
        .prepare(
          "SELECT count(*) AS n FROM server_notices WHERE key LIKE 'adult-register-unreadable:%'"
        )
        .get() as { n: number };
      assert.equal(said.n, 1);
    });

    it('the holds can be read again: the next save writes them', async () => {
      const who = await begin(mode);
      unreadable(who);
      const take = takeOf({ state: 'withheld', cause: 'age' });
      assert.equal((await sent(who, take)).status, 503);
      assert.match(rowOf(who) ?? '', /"withheld"/);
      readable();
      assert.equal((await sent(who, take)).status, 200);
      assert.equal(holdOf(who), 'withheld');
      assert.equal(asked, 0);
      assert.deepEqual(await leaves(who), []);
    });

    it('what is asked about is asked once the save is stored', async () => {
      const who = await begin(mode);
      await pushed(who, takeOf({ state: 'pending', sweep: true }));
      const open: boolean[] = [];
      m.held.onAdultReleaseAsked(() => void open.push(m.db.studioDbInTransaction()));
      try {
        await pushed(who, takeOf({}));
      } finally {
        m.held.onAdultReleaseAsked(
          m.release.queueAdultReleases,
          m.release.queueUnconfirmedRelease,
          m.release.queueHeldRecordRelease
        );
      }
      assert.deepEqual(open, [false]);
    });

    it('a refused take is counted in the answer', async () => {
      const who = await begin(mode);
      await pushed(who, takeOf({ state: 'withheld', cause: 'age' }));
      const answer = m.rows.upsertGalleryEntries(who.userId ?? '', [
        takeOf({}),
        takeOf(undefined, { id: 'another', promptId: 'another-job', images: [] }),
      ]);
      assert.deepEqual(answer, { refusedDeleted: 0, refusedHeld: 1 });
    });
  });
}

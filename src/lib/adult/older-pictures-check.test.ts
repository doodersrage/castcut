/**
 * The adult check asked beforehand about the older stills in the Gallery: what it asks about, when it
 * waits, and that it goes on where it stopped. ComfyUI, the picture check and the model are
 * stand-ins, and so is what says whether the machine is idle. Made-up files only.
 */

import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { afterEach, beforeEach, describe, it } from 'node:test';
import {
  MODES,
  comfyFiles,
  leavesBy,
  picture,
  setUpExits,
  shown,
  userOf,
  view,
  type Who,
} from './copies-of-held-harness';

setUpExits();

const load = async () => ({
  older: await import('./older-pictures-check-server'),
  untraced: await import('./untraced-file-check-server'),
  owners: await import('../sqlite/comfy-file-owners'),
  gallery: await import('../sqlite/gallery'),
  graphs: await import('../sqlite/submitted-graphs'),
  verdicts: await import('./server-verdict-server'),
  db: await import('../sqlite/studio-db'),
  check: await import('../gallery/adult-check'),
  egress: await import('./untraced-egress-server'),
  ready: await import('./picture-check-ready-server'),
});
let m: Awaited<ReturnType<typeof load>>;

/** The contents the model was asked about, in order; and whether it was asked quietly. */
let asked: string[] = [];
let quiet: boolean[] = [];
let answers: boolean | 'unusable' = true;
let onAsk: () => void = () => undefined;
/** The model server never replies about this one. */
let refused: string | null = null;
/** Of this one it says that nobody is in it, and never replies to the question after that. */
let half: string | null = null;
const sum = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex');
const nameOf = (hash: string) => [...comfyFiles].find(([, bytes]) => sum(bytes) === hash)?.[0];

beforeEach(async () => {
  m = await load();
  m.older.resetOlderPicturesForTests();
  m.ready.setPictureCheckReadyForTests(true);
  [asked, quiet, answers, onAsk] = [[], [], true, () => undefined];
  [refused, half] = [null, null];
  m.untraced.setUntracedCheckDepsForTests({
    classify: async () => ({ flag: 'clean', score: 0.01 }) as never,
    ask: async (image, clothed, _ordinary, quietly) => {
      const name = nameOf(sum(Buffer.from(image.split(',')[1]!, 'base64')));
      asked.push(name ?? 'not known');
      quiet.push(quietly === true);
      onAsk();
      if (half !== null && name === half)
        return (clothed
          ? { available: true, reply: { answer: 'unsure', confidence: 50, people: 0, bare: 'no' } }
          : { available: false, reply: null, why: 'none' }) as never;
      const reply = { answer: 'yes', confidence: 95, people: 1, youngestAge: 30, bare: 'no' };
      return (
        answers && name !== refused
          ? { available: true, reply: answers === true ? reply : null }
          : { available: false, reply: null, why: 'none' }
      ) as never;
    },
    askClip: async () => null,
    log: () => undefined,
  });
});
afterEach(async () => {
  await m.older.olderPicturesGoing();
  m.older.resetOlderPicturesForTests();
  m.ready.setPictureCheckReadyForTests(null);
});

/** A finished take: its file, its job's words, and its row. */
function take(who: Who, name: string, at: number, words = 'A woman reads a book in a garden.') {
  const file = { filename: name, subfolder: '', type: 'output' };
  comfyFiles.set(name, picture(`the bytes of ${name}`));
  m.owners.recordComfyFileOwner(file, who.userId ?? '', 'output', { promptId: `job-of-${name}` });
  m.graphs.recordSubmittedGraph({
    promptId: `job-of-${name}`,
    graph: { '6': { class_type: 'CLIPTextEncode', inputs: { text: words } } },
  } as never);
  m.gallery.upsertGalleryEntries(who.userId ?? '', [
    {
      ...{ id: `row-${name}`, promptId: `job-of-${name}`, prompt: words, status: 'completed' },
      ...{ queuedAt: at, completedAt: at, images: [file] },
    } as never,
  ]);
}
const NAMES = ['a.png', 'b.png', 'c.png'];
const begin = (mode: (typeof MODES)[number]) => {
  const who = userOf(mode);
  for (const [at, name] of NAMES.entries()) take(who, name, at + 10);
  return who;
};
/** Run it to its end, or until it has slept this often. */
async function run(
  stand: { idle?: () => Promise<boolean>; model?: () => string | undefined } = {},
  sleeps = 50
) {
  const deps = await m.older.olderPicturesDeps({
    idle: stand.idle ?? (async () => true),
    model: stand.model ?? (() => 'a-model'),
  });
  let slept = 0;
  const lines: string[] = [];
  m.older.startOlderPicturesCheck(deps, {
    sleep: async () => {
      lines.push(m.older.olderPicturesLine());
      slept += 1;
      if (slept > sleeps) throw new Error('stopped by the test');
    },
  });
  const error = console.error;
  console.error = () => undefined;
  try {
    await m.older.olderPicturesGoing();
  } finally {
    console.error = error;
  }
  return { slept, lines };
}
const ALL_WAYS = ['page', 'film', 'zip', 'cloud', 'review', 'backup', 'bundle'];

for (const mode of MODES)
  describe(`the older pictures, asked about beforehand (${mode})`, () => {
    it('each once, newest first; then they go at once', async () => {
      const who = begin(mode);
      await run();
      assert.deepEqual(asked, ['c.png', 'b.png', 'a.png']);
      assert.equal(quiet.every(Boolean), true, 'ComfyUI keeps its memory');
      const { state, checked, total } = m.older.olderPicturesStatus();
      assert.deepEqual([state, checked, total], ['done', 3, 3]);
      assert.deepEqual(await leavesBy(who, view('a.png')), ALL_WAYS);
      assert.equal(asked.length, 3);
    });

    for (const under of ['its own name', 'another name'])
      it(`two answers that differ on record under ${under}: not asked again, and it stays shown`, async () => {
        const who = begin(mode);
        const own = m.check.adultFileKey({ filename: 'b.png', subfolder: '', type: 'output' })!;
        const key = m.verdicts.gateKeyOf(under === 'its own name' ? own : 'f:another-name');
        const why = `asked=age,bare|${m.verdicts.GATE_AGE_UNSETTLED_WHY}`;
        m.owners.writeComfyFileCheck(key, sum(comfyFiles.get('b.png')!), 'pending', why);
        // Under its own name, that is known before the picture is read.
        const deps = await m.older.olderPicturesDeps();
        const it = (await deps.list()).find(({ key }) => key === own)!;
        assert.equal(deps.answered(it), under === 'its own name');
        await run();
        assert.deepEqual(asked, ['c.png', 'a.png']);
        const { state, checked, total } = m.older.olderPicturesStatus();
        assert.deepEqual([state, checked, total], ['done', 3, 3]);
        assert.equal((await shown(who, view('b.png'))).status, 200);
        assert.deepEqual(await leavesBy(who, view('b.png')), []);
        assert.equal(asked.length, 2);
        const refusals = m.db
          .getStudioDb()
          .prepare("SELECT COUNT(*) AS n FROM comfy_file_checks WHERE state = 'withheld'")
          .get() as { n: number };
        assert.equal(refusals.n, 0, 'nothing is refused');
      });

    it('ComfyUI is busy after the first: it waits, and goes on after', async () => {
      begin(mode);
      let busy = 0;
      onAsk = () => (busy = 2);
      const seen: number[] = [];
      const { lines } = await run({
        idle: async () => {
          if (busy === 0) return true;
          seen.push(asked.length);
          busy -= 1;
          return false;
        },
      });
      // (Nothing was asked while it was busy.)
      assert.deepEqual(seen, [1, 1, 2, 2]);
      assert.equal(asked.length, 3);
      assert.match(lines[0]!, /^Checking older pictures: 1 of 3 \(goes on once ComfyUI/);
    });

    it('stopped after one, started again: it goes on, and asks nothing twice', async () => {
      begin(mode);
      let left = 1;
      await run({ idle: async () => left-- > 0 }, 0);
      assert.deepEqual(asked, ['c.png']);
      // As after a restart: only what is stored is left.
      m.db.closeStudioDb();
      m.older.resetOlderPicturesForTests();
      await run();
      assert.deepEqual(asked, ['c.png', 'b.png', 'a.png']);
      const { checked, total } = m.older.olderPicturesStatus();
      assert.deepEqual([checked, total], [3, 3]);
      await run();
      assert.equal(asked.length, 3);
    });

    it('no vision model named: nothing is asked, and it says what it needs', async () => {
      begin(mode);
      const { lines } = await run({ model: () => undefined }, 1);
      assert.deepEqual(asked, []);
      assert.match(lines[0]!, /needs a vision model named in the settings/);
    });

    it('no answer it can use: each is asked about once, and left for its way out', async () => {
      begin(mode);
      answers = 'unusable';
      const { slept } = await run();
      assert.deepEqual(asked, ['c.png', 'b.png', 'a.png']);
      const { state, checked, unread, total } = m.older.olderPicturesStatus();
      assert.deepEqual([state, checked, unread, total, slept], ['done', 0, 3, 3, 0]);
    });

    describe('no reply comes', () => {
      const minute = 60_000;
      /** Run it with time passing, at most this many waits; how it stood at the last of them. */
      const pass = async (most = 100, onWait: (at: number) => void | Promise<void> = () => {}) => {
        const deps = await m.older.olderPicturesDeps({
          ...{ idle: async () => true, model: () => 'a-model' },
        });
        const waits: number[] = [];
        const lines: string[] = [];
        let last = m.older.olderPicturesStatus();
        m.older.startOlderPicturesCheck(deps, {
          sleep: async ms => {
            waits.push(ms);
            lines.push(m.older.olderPicturesLine());
            last = m.older.olderPicturesStatus();
            if (waits.length > most) throw new Error('stopped by the test');
            m.db.getStudioDb().prepare('UPDATE comfy_file_checks SET at = at - ?').run(ms);
            await onWait(waits.length);
          },
        });
        const error = console.error;
        console.error = () => undefined;
        try {
          await m.older.olderPicturesGoing();
        } finally {
          console.error = error;
        }
        return { waits, lines, last, ended: m.older.olderPicturesStatus().state === 'done' };
      };
      const noticeUp = async () =>
        (await import('./adult-check-model-server')).adultModelMissing();

      it('for a while: it stays on the picture, says so, and goes on', async () => {
        begin(mode);
        answers = false;
        const { waits, lines, ended } = await pass(100, at => void (answers = at >= 2));
        assert.deepEqual(asked, ['c.png', 'c.png', 'c.png', 'b.png', 'a.png']);
        assert.deepEqual([waits, ended], [[minute, minute], true]);
        assert.match(lines[0]!, /^Checking older pictures: 0 of 3 \(waits for the vision model/);
        const { checked, unread } = m.older.olderPicturesStatus();
        assert.deepEqual([checked, unread], [3, 0]);
      });

      it('one of three is refused: the others are checked, and it ends', async () => {
        begin(mode);
        refused = 'c.png';
        const { ended } = await pass();
        assert.deepEqual(asked, ['c.png', 'c.png', 'c.png', 'b.png', 'a.png']);
        const { checked, unread } = m.older.olderPicturesStatus();
        assert.deepEqual([ended, checked, unread, await noticeUp()], [true, 2, 1, false]);
      });

      it('the last of three is refused: it ends too, and no notice stays', async () => {
        begin(mode);
        refused = 'a.png';
        const { ended, last } = await pass();
        // (Nothing else was answered after its first silence: it waits for that.)
        assert.deepEqual([ended, last.checked, last.unread], [false, 2, 0]);
        m.older.resetOlderPicturesForTests();
        m.db.getStudioDb().exec('UPDATE comfy_file_checks SET at = at - 600000');
        const who = userOf(mode);
        const again = await pass(100, async at => {
          if (at !== 5) return;
          // Someone asks for another one meanwhile, and the model answers that.
          take(who, 'other.png', 99);
          await leavesBy(who, view('other.png'));
          await m.untraced.untracedChecksIdle();
        });
        assert.equal(again.ended, true);
        assert.equal(m.older.olderPicturesStatus().unread, 1);
        assert.equal(await noticeUp(), false);
      });

      it('to anything: it never ends, gives none up, and says it waits', async () => {
        begin(mode);
        answers = false;
        const { ended, last, waits, lines } = await pass(20);
        assert.deepEqual([ended, last.checked, last.unread], [false, 0, 0]);
        assert.deepEqual(asked.slice(0, 9), [
          ...Array(3).fill('c.png'),
          ...Array(3).fill('b.png'),
          ...Array(3).fill('a.png'),
        ]);
        assert.deepEqual(waits.slice(0, 9), Array(9).fill(minute));
        // Only those set aside are left: every ten minutes, each in its turn.
        assert.equal(waits.slice(9).every(ms => ms === 10 * minute), true, waits.join(' '));
        assert.deepEqual(asked.slice(9, 13), ['c.png', 'b.png', 'a.png', 'c.png']);
        assert.equal(lines.every(line => /waits for the vision model/.test(line)), true);
        assert.equal(await noticeUp(), true);
      });

      it('to the only one: it waits at the slower pace', async () => {
        take(userOf(mode), 'c.png', 10);
        refused = 'c.png';
        const { ended, last, waits } = await pass(6);
        assert.deepEqual([ended, last.unread], [false, 0]);
        assert.deepEqual(waits, [...Array(3).fill(minute), ...Array(4).fill(10 * minute)]);
      });

      it('to its second question only: it is the picture, so it ends and no notice stays', async () => {
        take(userOf(mode), 'c.png', 10);
        half = 'c.png';
        const { ended } = await pass();
        const { checked, unread } = m.older.olderPicturesStatus();
        assert.deepEqual([ended, checked, unread, await noticeUp()], [true, 0, 1, false]);
      });

      it('another check was silent about it a moment ago: that is no try either', async () => {
        const who = begin(mode);
        answers = false;
        await leavesBy(who, view('c.png'));
        await m.untraced.untracedChecksIdle();
        const { ended } = await pass(100, () => void (answers = true));
        assert.equal(ended, true);
        const { checked, unread } = m.older.olderPicturesStatus();
        assert.deepEqual([checked, unread], [3, 0]);
      });
    });

    it('each picture has the same key, by its name or with nothing kept beside it', async () => {
      const who = userOf(mode);
      const fs = await import('node:fs');
      const { keptFileRef } = await import('./kept-media-address');
      const media = await import('../gallery/media-store');
      const { keptGalleryFolder } = await import('../gallery/kept-files');
      const where = (entryId: string, index = 0) => ({ userId: who.userId, entryId, index });
      for (const id of ['named', 'bare']) {
        m.gallery.upsertGalleryEntries(who.userId ?? '', [
          {
            ...{ id, promptId: `job-of-${id}`, prompt: 'A garden', status: 'completed' },
            ...{ queuedAt: 1, completedAt: 1, images: [] },
          } as never,
        ]);
        for (const index of [0, 1])
          media.persistGalleryOriginalFile({
            ...{ ...where(id, index), buffer: picture(id), filename: `${id}-${index}.png` },
          });
      }
      const folder = keptGalleryFolder(where('bare'))!;
      fs.rmSync(`${folder}/original.meta.json`);
      fs.writeFileSync(`${folder}/original-1.meta.json`, 'not that');
      const keys = ['named', 'bare'].flatMap(id =>
        [0, 1].map(index => {
          const name = media.readGalleryOriginalFile(where(id, index))!.filename ?? '';
          return m.check.adultFileKey(keptFileRef(who.userId ?? '', id, index, name));
        })
      );
      const read = fs.default.readFileSync;
      const whole: string[] = [];
      fs.default.readFileSync = ((file: never, ...rest: never[]) => {
        if (/original(-\d+)?$/.test(String(file))) whole.push(String(file));
        return (read as (...all: unknown[]) => unknown)(file, ...rest);
      }) as never;
      const { stillsOfEntry } = await import('./kept-copy-server');
      try {
        const listed = ['named', 'bare'].flatMap(id => stillsOfEntry(who.userId ?? '', id));
        assert.deepEqual(
          listed.map(({ key }) => key),
          keys
        );
        assert.equal(whole.length, 0, 'no picture is read whole');
      } finally {
        fs.default.readFileSync = read;
      }
    });

    it('only stills that need the question are in it', async () => {
      const who = begin(mode);
      take(who, 'clip.mp4', 20);
      take(who, 'words.png', 21, 'A nude woman, explicit.');
      const file = { filename: 'mine.png', subfolder: '', type: 'output' };
      comfyFiles.set('mine.png', picture('mine'));
      m.owners.recordComfyFileOwner(file, who.userId ?? '', 'upload');
      m.gallery.upsertGalleryEntries(who.userId ?? '', [
        {
          ...{ id: 'mine', promptId: 'upload-mine', prompt: '', status: 'completed' },
          ...{ queuedAt: 30, completedAt: 30, images: [file], tool: 'upload' },
        } as never,
      ]);
      const { list } = await m.older.olderPicturesDeps();
      const listed = (await list()).map(each => each.entryId);
      assert.equal(listed.includes('row-clip.mp4') || listed.includes('mine'), false);
      assert.deepEqual(listed.filter(id => id !== 'row-words.png'), [
        'row-c.png',
        'row-b.png',
        'row-a.png',
      ]);
    });

    it('a backup and the Gallery say how far it is, and the backup how many it left out', async () => {
      const who = begin(mode);
      const { POST } = await import('../../app/api/storage/media-backup/route');
      const { GET } = await import('../../app/api/adult-check/route');
      const headers = {
        'content-type': 'application/json',
        ...(who.cookie ? { cookie: who.cookie } : {}),
      };
      const told = async () => {
        const body = JSON.stringify({
          comfyFiles: NAMES.map(filename => ({ filename, subfolder: '', type: 'output' })),
        });
        const url = 'http://castcut.test/api/storage/media-backup';
        const backup = await POST(new Request(url, { method: 'POST', headers, body }));
        const { message, untracedWaitingLeftOut } = (await backup.json()) as Record<string, unknown>;
        const { olderPictures } = (await (await GET()).json()) as { olderPictures?: string };
        return { message, untracedWaitingLeftOut, olderPictures };
      };
      let left = 1;
      let said: Awaited<ReturnType<typeof told>> | null = null;
      const deps = await m.older.olderPicturesDeps({
        idle: async () => left-- > 0,
        model: () => 'a-model',
      });
      m.older.startOlderPicturesCheck(deps, {
        sleep: async () => {
          said ??= await told();
          left = 5;
        },
      });
      await m.older.olderPicturesGoing();
      assert.equal(said!.untracedWaitingLeftOut, 2);
      assert.match(String(said!.message), /^2 pictures are waiting .*1 of 3 so far\.$/);
      assert.match(String(said!.olderPictures), /^Checking older pictures: 1 of 3/);
      assert.deepEqual(await told(), {
        message: undefined,
        untracedWaitingLeftOut: undefined,
        olderPictures: undefined,
      });
    });

    it('a picture that waits says how far it is', async () => {
      begin(mode);
      let said = '';
      onAsk = () => (said ||= m.ready.checkStateNote());
      await run();
      assert.equal(said, 'Older pictures are being checked while ComfyUI is idle: 0 of 3 so far.');
      assert.equal(m.ready.checkStateNote(), '');
    });
  });

describe('the server’s own look at whether it may go on', () => {
  const now = Date.now();
  let queue: object;
  let ended: number;
  let sent: string[];
  const real = globalThis.fetch;
  beforeEach(() => {
    userOf('sign-in off');
    [queue, ended, sent] = [{ queue_running: [], queue_pending: [] }, now - 11 * 60_000, []];
    globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
      const url = String(input instanceof Request ? input.url : input);
      sent.push(`${init?.method ?? 'GET'} ${new URL(url).pathname}`);
      if (url.endsWith('/queue')) return Response.json(queue);
      const messages = [['execution_success', { timestamp: ended }]];
      return Response.json({ job: { status: { messages } } });
    }) as typeof fetch;
  });
  afterEach(() => {
    globalThis.fetch = real;
  });
  const idle = async () => (await m.older.olderPicturesDeps()).idle();

  it('idle for ten minutes: yes; it only looks', async () => {
    assert.equal(await idle(), true);
    assert.deepEqual([...new Set(sent)].sort(), ['GET /history', 'GET /queue']);
  });
  it('a job runs, or ended nine minutes ago: no', async () => {
    queue = { queue_running: [1], queue_pending: [] };
    assert.equal(await idle(), false);
    queue = { queue_running: [], queue_pending: [] };
    ended = now - 9 * 60_000;
    assert.equal(await idle(), false);
  });
  it('a language model call is going: no', async () => {
    const count = globalThis as { __castcutLlmInFlight?: number };
    const before = count.__castcutLlmInFlight;
    count.__castcutLlmInFlight = 1;
    try {
      assert.equal(await idle(), false);
    } finally {
      count.__castcutLlmInFlight = before;
    }
  });
  it('a picture someone asked for is being checked: no, and yes after', async () => {
    let done = () => {};
    const waits = new Promise<void>(resolve => (done = resolve));
    m.untraced.setUntracedCheckDepsForTests({
      classify: async () => {
        await waits;
        return { flag: 'clean', score: 0.01 } as never;
      },
      log: () => undefined,
    });
    const bytes = picture('asked for');
    m.untraced.ensureUntracedFileCheck({
      ...{ file: { filename: 'x.png', subfolder: '', type: 'output' }, sha256: sum(bytes) },
      ...{ mime: 'image/png', load: async () => bytes },
    });
    const meanwhile = await idle();
    done();
    await m.untraced.untracedChecksIdle();
    assert.equal(meanwhile, false);
    assert.equal(await idle(), true);
  });
});

describe('a large Gallery', () => {
  it('its rows are read one at a time; one saved meanwhile is seen', async () => {
    const who = begin('sign-in off');
    const { StatementSync } = await import('node:sqlite');
    const { galleryRowsListing, readRowsNamingFilesAhead } = await import('../sqlite/adult-held');
    const listing = () =>
      NAMES.map(filename => {
        const key = m.check.adultFileKey({ filename, subfolder: '', type: 'output' })!;
        return galleryRowsListing(key).map(({ id }) => id);
      });
    const all = StatementSync.prototype.all;
    const whole: string[] = [];
    StatementSync.prototype.all = function (this: { sourceSQL: string }, ...given: never[]) {
      if (/\bjson\b.* FROM gallery_entries/.test(this.sourceSQL)) whole.push(this.sourceSQL);
      return (all as (...rest: never[]) => never).apply(this, given);
    } as never;
    try {
      const { list } = await m.older.olderPicturesDeps();
      assert.deepEqual(
        (await list()).map(({ entryId }) => entryId),
        ['row-c.png', 'row-b.png', 'row-a.png']
      );
      assert.deepEqual(whole, []);
      assert.deepEqual(listing(), [['row-a.png'], ['row-b.png'], ['row-c.png']]);
      assert.deepEqual(whole, []);
    } finally {
      StatementSync.prototype.all = all;
    }
    take(who, 'd.png', 40);
    let turns = 0;
    await readRowsNamingFilesAhead('', async () => {
      turns += 1;
      if (turns === 4) take(who, 'a.png', 50, 'Another one.');
      if (turns === 4) take(who, 'e.png', 51);
    });
    const key = m.check.adultFileKey({ filename: 'e.png', subfolder: '', type: 'output' })!;
    assert.deepEqual(
      galleryRowsListing(key).map(({ id }) => id),
      ['row-e.png']
    );
  });

  it('other requests are answered while it looks which have an answer', async () => {
    userOf('sign-in off');
    let looked = 0;
    let turns = 0;
    let goesOn = true;
    const tick = () => {
      if (looked > 0 && looked < 200) turns += 1;
      if (goesOn) setImmediate(tick);
    };
    setImmediate(tick);
    m.older.startOlderPicturesCheck({
      list: async () =>
        Array.from({ length: 200 }, (_, index) => ({
          ...{ owner: '', entryId: `e${index}`, index: 0, key: `k${index}`, file: null },
        })),
      answered: () => {
        const until = performance.now() + 2;
        while (performance.now() < until);
        looked += 1;
        return true;
      },
      ask: async () => true,
      model: () => 'a-model',
      idle: async () => true,
      replies: () => 0,
      modelAnswers: () => undefined,
    });
    await m.older.olderPicturesGoing();
    goesOn = false;
    assert.equal(looked, 200);
    assert.ok(turns >= 5, String(turns));
  });
});

describe('the question itself, put by the server’s own idea', () => {
  for (const quiet of [true, false])
    it(`no room for the model: ComfyUI is ${quiet ? 'never' : 'otherwise'} asked to let go of memory`, async () => {
      userOf('sign-in off');
      const address = process.env.LLM_API_BASE_URL;
      // (Nothing listens on port 1; and nothing gets past the stand-in below.)
      process.env.LLM_API_BASE_URL = 'http://127.0.0.1:1/v1';
      const comfy = process.env.COMFYUI_API_URL;
      process.env.COMFYUI_API_URL = 'http://127.0.0.1:1';
      const before = process.env.LLM_VISION_MODEL;
      process.env.LLM_VISION_MODEL = 'the-named-one';
      const real = globalThis.fetch;
      const sent: string[] = [];
      const models: string[] = [];
      globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
        const { pathname, host } = new URL(String(input instanceof Request ? input.url : input));
        sent.push(host === '127.0.0.1:1' ? pathname : `another address: ${host}`);
        if (pathname === '/queue') return Response.json({ queue_running: [], queue_pending: [] });
        if (!pathname.includes('completions')) return Response.json({});
        models.push(String((JSON.parse(String(init?.body)) as { model?: string }).model));
        return new Response('CUDA error: out of memory', { status: 500 });
      }) as typeof fetch;
      try {
        const { askAdultAppearanceVision } = await import('./adult-appearance-gate-server');
        const imageDataUrl = `data:image/png;base64,${picture('x').toString('base64')}`;
        const said = await askAdultAppearanceVision({ imageDataUrl, clothed: true, quiet });
        assert.equal(said.reply, null);
        assert.deepEqual([...new Set(models)], ['the-named-one']);
        assert.equal(sent.includes('/free'), !quiet, sent.join(' '));
        assert.ok(!sent.some(each => each.startsWith('another')), sent.join(' '));
      } finally {
        if (address === undefined) delete process.env.LLM_API_BASE_URL;
        else process.env.LLM_API_BASE_URL = address;
        if (comfy === undefined) delete process.env.COMFYUI_API_URL;
        else process.env.COMFYUI_API_URL = comfy;
        globalThis.fetch = real;
        if (before === undefined) delete process.env.LLM_VISION_MODEL;
        else process.env.LLM_VISION_MODEL = before;
      }
    });
});

describe('has ComfyUI been idle for ten minutes?', () => {
  const at = 1_000_000_000;
  const comfy = (queue: object | null, ended?: number) =>
    (async (input: string) => {
      if (String(input).endsWith('/queue'))
        return queue ? Response.json(queue) : new Response('no', { status: 500 });
      const messages = ended ? [['execution_success', { timestamp: ended }]] : [];
      return Response.json(ended ? { job: { status: { messages } } } : {});
    }) as unknown as typeof fetch;
  const nothing = { queue_running: [], queue_pending: [] };
  const MIN = 60_000;
  const ask = (queue: object | null, ended?: number, now = at) =>
    m.older.comfyIdleLongEnough('http://made-up', now, comfy(queue, ended));

  it('a job runs or waits: no', async () => {
    assert.equal(await ask({ queue_running: [1], queue_pending: [] }, at - 60 * MIN), false);
    assert.equal(await ask({ queue_running: [], queue_pending: [1] }, at - 60 * MIN), false);
  });
  it('by when its last job ended', async () => {
    assert.equal(await ask(nothing, at - 9 * MIN), false);
    assert.equal(await ask(nothing, at - 11 * MIN), true);
  });
  it('no job on its list: seen idle for as long', async () => {
    assert.equal(await ask(nothing), false);
    assert.equal(await ask(nothing, undefined, at + 9 * MIN), false);
    assert.equal(await ask(nothing, undefined, at + 11 * MIN), true);
  });
  it('it doesn’t answer: not known, and the time starts again', async () => {
    assert.equal(await ask(nothing), false);
    assert.equal(await ask(null, undefined, at + 9 * MIN), null);
    assert.equal(await ask(nothing, undefined, at + 11 * MIN), false);
  });
});

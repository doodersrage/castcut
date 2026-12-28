/**
 * What a backup and a ZIP keep in memory while they ask what their files were made from
 * (comfyui/source-reads-server.ts), and what is kept until the database changes: the links and the
 * answers.
 */
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { beforeEach, describe, it } from 'node:test';

import {
  archive,
  COMFY,
  comfyFiles,
  MODES,
  otherComfys,
  picture,
  pictureCheckAnswers,
  setUpExits,
  TAKE,
  userOf,
  view,
  withholdTake,
  type Who,
} from './copies-of-held-harness';

setUpExits();

const ref = (filename: string) => ({ filename, subfolder: '', type: 'output' });
const sum = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex');
const names = (count: number, start = 'f') =>
  Array.from({ length: count }, (_, index) => `${start}${index}.png`);

/** How often each file was asked for, and what a row does as one is. */
const asks = new Map<string, number>();
let onAsk: (name: string, nth: number, host: string) => void = () => {};
const asked = (name: string) => asks.get(name) ?? 0;
beforeEach(() => {
  asks.clear();
  onAsk = () => {};
  const comfy = globalThis.fetch;
  globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(input instanceof Request ? input.url : String(input));
    if (url.pathname === '/view' && init?.method !== 'HEAD') {
      const name = url.searchParams.get('filename')!;
      asks.set(name, asked(name) + 1);
      onAsk(name, asked(name), url.host);
    }
    return comfy(input, init);
  }) as typeof fetch;
});
const noAnswer = () => {
  throw new DOMException('The operation was aborted due to timeout', 'TimeoutError');
};

async function own(who: Who, name: string): Promise<void> {
  const { recordComfyFileOwner } = await import('../sqlite/comfy-file-owners');
  if (!comfyFiles.has(name)) comfyFiles.set(name, picture(name));
  recordComfyFileOwner(ref(name), who.userId ?? '', 'output', { promptId: `job-of-${name}` });
}
/** `file` was made from what is at `source`. */
async function made(who: Who, file: string, source: string, address = view(source)): Promise<void> {
  const { recordAdultHeldDerived } = await import('../sqlite/adult-held');
  await own(who, file);
  await own(who, source);
  recordAdultHeldDerived(who.userId, { url: address }, [ref(file)], [address]);
}
async function sayNo(name: string, bytes: Uint8Array): Promise<void> {
  const { gateFileKey, writeGateVerdict } = await import('./server-verdict-server');
  writeGateVerdict(gateFileKey(ref(name))!, sum(bytes), 'withheld', ['age'], 'no');
}

const EXITS = {
  backup: async (who: Who, files: readonly string[], _newRows = true) => {
    const tar = await archive(who, { comfyFiles: files.map(ref) });
    return {
      sent: files.filter(name => tar.includes(`comfy/output/${name}`)),
      waiting: Number(/"untracedWaitingLeftOut": (\d+)/.exec(tar)?.[1] ?? 0),
      missing: Number(/"comfyMissing": (\d+)/.exec(tar)?.[1] ?? 0),
    };
  },
  ZIP: async (who: Who, files: readonly string[], newRows = true) => {
    const zip = await import('../gallery/archive-job');
    const { upsertGalleryEntries } = await import('../sqlite/gallery');
    const ownerId = who.userId ?? '_global';
    const entries = files.map(name => ({
      id: `take-${name}`,
      promptId: `job-of-${name}`,
      prompt: 'a room',
      status: 'completed',
      queuedAt: 1,
      comfyUrl: '',
      images: [ref(name)],
    }));
    if (newRows) upsertGalleryEntries(who.userId ?? '', entries as never);
    const { id } = zip.createGalleryArchiveJob({ ownerId, total: files.length });
    await zip.runGalleryArchiveJob(id, entries as never);
    const job = zip.readGalleryArchiveJob(id)!;
    const left = new Set(job.leftOut?.ids ?? []);
    return {
      sent: files.filter(name => !left.has(`take-${name}`)),
      waiting: left.size,
      missing: 0,
    };
  },
};
/** A backup is two pieces of work: what it will leave out, then the file. */
const WORKS = { backup: 2, ZIP: 1 };

/** Every check has its answer: asked until they all go. */
async function settled(exit: keyof typeof EXITS, who: Who, files: readonly string[]) {
  await pictureCheckAnswers();
  for (let tries = 0; tries < 4; tries += 1) {
    const { sent } = await EXITS[exit](who, files);
    await pictureCheckAnswers();
    if (sent.length === files.length) {
      asks.clear();
      return;
    }
  }
  throw new Error('they never went');
}

for (const mode of MODES) {
  for (const exit of ['backup', 'ZIP'] as const) {
    describe(`a ${exit} and what its files were made from (${mode})`, () => {
      const send = (who: Who, files: readonly string[]) => EXITS[exit](who, files);

      it('a source they share is read once, and each file once', async () => {
        const who = userOf(mode);
        const files = names(12);
        for (const name of files) await made(who, name, 'source.png');
        await settled(exit, who, files);
        assert.deepEqual((await send(who, files)).sent, files);
        assert.equal(asked('source.png'), WORKS[exit]);
      });

      it('an answer about the source comes in on the way', async () => {
        const who = userOf(mode);
        const files = names(4);
        for (const name of files) await made(who, name, 'source.png');
        await settled(exit, who, files);
        const { gateFileKey, writeGateVerdict } = await import('./server-verdict-server');
        onAsk = (name, nth) => {
          // (As the archive itself is made.)
          if (name !== 'f1.png' || nth !== WORKS[exit]) return;
          const at = gateFileKey(ref('elsewhere.png'))!;
          writeGateVerdict(at, sum(comfyFiles.get('source.png')!), 'withheld', ['age'], 'no');
        };
        // (A backup asks again as each file is written.)
        const sent = exit === 'backup' ? ['f0.png'] : ['f0.png', 'f1.png'];
        assert.deepEqual((await send(who, files)).sent, sent);
        assert.equal(asked('source.png') <= WORKS[exit], true);
      });

      it('a hold on the source comes in on the way', async () => {
        const who = userOf(mode);
        const files = names(4);
        for (const name of files) await made(who, name, TAKE);
        await settled(exit, who, files);
        onAsk = (name, nth) => {
          if (name === 'f1.png' && nth === WORKS[exit]) withholdTake(who, true);
        };
        assert.deepEqual((await send(who, files)).sent, ['f0.png']);
      });

      it('a file that is another one’s source is read for itself', async () => {
        const who = userOf(mode);
        await made(who, 'b.png', 'a.png');
        await settled(exit, who, ['b.png', 'a.png']);
        const bad = picture('another picture');
        await sayNo('elsewhere.png', bad);
        // (A backup's first piece of work reads neither of them to send it.)
        onAsk = name => {
          if (name === 'b.png') comfyFiles.set('a.png', bad);
        };
        const { sent } = await send(who, ['b.png', 'a.png']);
        assert.equal(sent.includes('a.png'), false);
      });

      for (const count of [25, 100]) {
        it(`one source that doesn’t answer, ${count} files: asked once`, async () => {
          const who = userOf(mode);
          const files = names(count);
          for (const name of files) await made(who, name, 'source.png');
          await pictureCheckAnswers();
          onAsk = name => {
            if (name === 'source.png') noAnswer();
          };
          const result = await send(who, files);
          assert.deepEqual([result.sent, result.waiting, result.missing], [[], count, 0]);
          assert.equal(asked('source.png'), WORKS[exit]);
        });
      }

      it('100 sources on a ComfyUI that doesn’t answer: two waits at most', async () => {
        const who = userOf(mode);
        const files = names(100);
        for (const [index, name] of files.entries()) await made(who, name, `source${index}.png`);
        await pictureCheckAnswers();
        let waits = 0;
        onAsk = () => {
          waits += 1;
          noAnswer();
        };
        const result = await send(who, files);
        assert.deepEqual([result.sent, result.waiting, result.missing], [[], 100, 0]);
        assert.equal(waits > 0 && waits <= 2 * WORKS[exit], true, `${waits} waits`);
      });

      it('100 sources on another ComfyUI that doesn’t answer: two waits at most', async () => {
        const other = 'http://127.0.0.1:8199';
        otherComfys.add(new URL(other).host);
        process.env.COMFYUI_POOL = `${COMFY},${other}`;
        try {
          const who = userOf(mode);
          const files = names(100);
          for (const [index, name] of files.entries()) {
            const source = `source${index}.png`;
            const address = `${view(source)}&comfyUrl=${encodeURIComponent(other)}`;
            await made(who, name, source, address);
          }
          await pictureCheckAnswers();
          let waits = 0;
          onAsk = (_name, _nth, host) => {
            if (host !== new URL(other).host) return;
            waits += 1;
            noAnswer();
          };
          const result = await send(who, files);
          assert.deepEqual([result.sent, result.waiting, result.missing], [[], 100, 0]);
          assert.equal(waits, 2 * WORKS[exit]);
        } finally {
          delete process.env.COMFYUI_POOL;
        }
      });

      it('the next one asks afresh', async () => {
        const who = userOf(mode);
        const files = names(3);
        for (const name of files) await made(who, name, 'source.png');
        await settled(exit, who, files);
        onAsk = name => {
          if (name === 'source.png') noAnswer();
        };
        // (It passed under this content: they wait.)
        assert.deepEqual((await send(who, files)).sent, []);
        onAsk = () => {};
        assert.deepEqual((await send(who, files)).sent, files);
        const bad = picture('another picture');
        await sayNo('elsewhere.png', bad);
        comfyFiles.set('source.png', bad);
        assert.deepEqual((await send(who, files)).sent, []);
      });

      it('the first time: each is read once, and asked about once', async () => {
        const who = userOf(mode);
        const files = names(3);
        for (const [index, name] of files.entries()) await made(who, name, `source${index}.png`);
        const checks = new Map<string, number>();
        await pictureCheckAnswers(bytes => {
          const content = sum(bytes);
          checks.set(content, (checks.get(content) ?? 0) + 1);
          return false;
        });
        // (A backup's first piece of work is its first try.)
        const first = (await send(who, files)).sent;
        if (exit === 'ZIP') assert.deepEqual(first, []);
        await (await import('./untraced-file-check-server')).untracedChecksIdle();
        assert.deepEqual((await send(who, files)).sent, files);
        await (await import('./untraced-file-check-server')).untracedChecksIdle();
        assert.deepEqual([checks.size, ...new Set(checks.values())], [6, 2]);
      });
    });
  }
}

describe('what is remembered of a source', () => {
  type Reader = { kind: 'user'; id: string };
  async function reader() {
    const { readComfyFileFor } = await import('../comfyui/file-read-server');
    const memory = await import('../comfyui/source-reads-server');
    let loads = 0;
    const read = async (
      who: Reader | { kind: 'local' },
      name: string,
      load: () => Promise<{ bytes: Uint8Array }> = async () => ({ bytes: comfyFiles.get(name)! }),
      full = false
    ) => {
      try {
        await readComfyFileFor(
          who,
          ref(name),
          { comfyUrl: COMFY, leaving: true, madeFrom: { full, bare: false } },
          () =>
            memory.askComfy(COMFY, async () => {
              loads += 1;
              return load();
            })
        );
        return 'read';
      } catch (error) {
        return (error as Error).name;
      }
    };
    return { ...memory, read, loads: () => loads };
  }

  it('two accounts’ readers don’t share an answer', async () => {
    userOf('sign-in on');
    const { recordComfyFileOwner, COMFY_OWNER_SHARED } =
      await import('../sqlite/comfy-file-owners');
    comfyFiles.set('ours.png', picture('ours'));
    recordComfyFileOwner(ref('ours.png'), COMFY_OWNER_SHARED, 'output');
    await pictureCheckAnswers();
    const { read, loads, withSourceReads } = await reader();
    const alice = { kind: 'user', id: 'alice' } as const;
    const bob = { kind: 'user', id: 'bob' } as const;
    await read(alice, 'ours.png');
    await pictureCheckAnswers();
    const before = loads();
    await withSourceReads(async () => {
      assert.deepEqual(
        [await read(alice, 'ours.png'), await read(alice, 'ours.png'), loads() - before],
        ['read', 'SourceMayGo', 1]
      );
      assert.deepEqual([await read(bob, 'ours.png'), loads() - before], ['read', 2]);
    });
  });

  it('a check asked for from memory', async () => {
    const who = userOf('sign-in off');
    await own(who, 's.png');
    const old = comfyFiles.get('s.png')!;
    await pictureCheckAnswers();
    const { read, withSourceReads } = await reader();
    const { untracedChecksIdle } = await import('./untraced-file-check-server');
    const { gateFileKey, readGateVerdict } = await import('./server-verdict-server');
    const local = { kind: 'local' } as const;
    await read(local, 's.png');
    await untracedChecksIdle();
    // Long enough ago for another check to start.
    const { getStudioDb } = await import('../sqlite/studio-db');
    getStudioDb().exec('UPDATE comfy_file_checks SET at = 1');
    const { nobodyInThem } = await import('./clean-stills-harness');
    await nobodyInThem();
    await withSourceReads(async () => {
      assert.equal(await read(local, 's.png'), 'read');
      comfyFiles.set('s.png', picture('another picture'));
      assert.equal(await read(local, 's.png', undefined, true), 'ComfyFileRefused');
      await untracedChecksIdle();
      assert.equal(readGateVerdict(gateFileKey(ref('s.png')), sum(old))?.asked.has('age'), false);
      assert.equal(await read(local, 's.png', undefined, true), 'ComfyFileRefused');
    });
  });

  it('an answer in between starts the count again; an error status is an answer', async () => {
    const who = userOf('sign-in off');
    for (const name of names(6)) await own(who, name);
    await pictureCheckAnswers();
    const { read, comfySilent, withSourceReads } = await reader();
    const local = { kind: 'local' } as const;
    const slow = async () => noAnswer() as never;
    const failed = async () => {
      throw new Error('ComfyUI view returned HTTP 500');
    };
    await withSourceReads(async () => {
      await read(local, 'f0.png', slow);
      await read(local, 'f1.png', failed);
      await read(local, 'f2.png', slow);
      assert.equal(comfySilent(COMFY), false);
      // Asked again: only no answer and what was read are remembered.
      assert.equal(await read(local, 'f1.png', failed), 'Error');
      await read(local, 'f3.png', slow);
      await read(local, 'f4.png', slow);
      assert.equal(comfySilent(COMFY), true);
      assert.equal(await read(local, 'f5.png'), 'ComfyDidNotAnswer');
    });
    assert.equal(comfySilent(COMFY), false);
  });
});

describe('the links and the answers, kept in memory until the database changes', () => {
  const content = sum(new TextEncoder().encode('some picture'));
  /** Is the link there? Is the answer? */
  async function told() {
    const { adultFileSources } = await import('../sqlite/adult-held');
    const { refusedContents } = await import('./server-verdict-server');
    return [adultFileSources(null, view('f.png')).length > 0, refusedContents().has(content)];
  }
  async function write() {
    const { recordAdultHeldDerived } = await import('../sqlite/adult-held');
    const { writeGateVerdict } = await import('./server-verdict-server');
    recordAdultHeldDerived(null, { url: view('s.png') }, [ref('f.png')], [view('s.png')]);
    writeGateVerdict('gate:f:elsewhere', content, 'withheld', ['age'], 'no');
  }
  const db = async () => (await import('../sqlite/studio-db')).getStudioDb();

  it('written by this connection: seen at the next question', async () => {
    userOf('sign-in off');
    assert.deepEqual([await told(), await told()], [[false, false], [false, false]]);
    await write();
    assert.deepEqual(await told(), [true, true]);
  });

  it('written in a transaction: seen inside it, and gone with it', async () => {
    userOf('sign-in off');
    await told();
    (await db()).exec('BEGIN IMMEDIATE');
    await write();
    assert.deepEqual([await told(), await told()], [[true, true], [true, true]]);
    (await db()).exec('ROLLBACK');
    assert.deepEqual(await told(), [false, false]);
  });

  it('written by another connection: seen at the next question', async () => {
    userOf('sign-in off');
    await told();
    await write();
    assert.deepEqual(await told(), [true, true]);
    const [{ file }] = (await db()).prepare('PRAGMA database_list').all() as [{ file: string }];
    const other = new DatabaseSync(file);
    try {
      other.exec("DELETE FROM kv WHERE key = 'adult-derived-links'; DELETE FROM comfy_file_checks");
      assert.deepEqual(await told(), [false, false]);
    } finally {
      other.close();
    }
  });

  it('that can’t be read: said each time, and read again as soon as they can be', async () => {
    userOf('sign-in off');
    const { refusedContents } = await import('./server-verdict-server');
    await write();
    (await db()).exec('ALTER TABLE comfy_file_checks RENAME TO away');
    assert.throws(() => refusedContents());
    assert.throws(() => refusedContents());
    (await db()).exec('ALTER TABLE away RENAME TO comfy_file_checks');
    assert.equal(refusedContents().has(content), true);
  });

  for (const [what, spoil] of [
    ['links', "UPDATE kv SET json = 'not a record' WHERE key = 'adult-derived-links'"],
    ['answers', 'ALTER TABLE comfy_file_checks RENAME TO away'],
  ] as const) {
    for (const exit of ['backup', 'ZIP'] as const) {
      it(`the ${what} can’t be read (${exit})`, async () => {
        const who = userOf('sign-in off');
        const files = names(2);
        for (const name of files) await made(who, name, 'source.png');
        await settled(exit, who, files);
        (await db()).exec(spoil);
        // A backup may not even start.
        const { sent } = await EXITS[exit](who, files, false).catch((error: Error) => {
          assert.equal(exit === 'backup' && /503/.test(error.message), true, error.message);
          return { sent: [] };
        });
        assert.deepEqual(sent, []);
        if (what === 'links') return;
        // It isn't remembered: read again as soon as it can be.
        (await db()).exec('ALTER TABLE away RENAME TO comfy_file_checks');
        assert.deepEqual((await EXITS[exit](who, files)).sent, files);
      });
    }
  }
});

/**
 * What a Pictures backup says is in it: the number of files really in the archive, with those that
 * are gone, those that couldn't be read and those left out each said apart. The real route and
 * archive; a stand-in ComfyUI and made-up files.
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { describe, it } from 'node:test';
import {
  COMFY,
  comfyFiles,
  failsOnce,
  MODES,
  picture,
  pictureCheckAnswers,
  setUpExits,
  signIn,
  userOf,
  type Mode,
  type Who,
} from '../adult/copies-of-held-harness';

setUpExits();

const ref = (filename: string) => ({ filename, subfolder: '', type: 'output' });
const route = () => import('../../app/api/storage/media-backup/route');
const server = () => import('./media-backup-server');
const headersOf = (who: Who) => ({
  'content-type': 'application/json',
  ...(who.cookie ? { cookie: who.cookie } : {}),
});
/** The app's own copy of a ComfyUI file. */
const keepCopy = async (name: string, bytes: Uint8Array) => {
  const { keepComfyInputCopy } = await import('../comfyui/input-store-server');
  assert.ok(keepComfyInputCopy(ref(name) as never, bytes));
};

/** These files are this account's. */
async function own(who: Who, names: readonly string[]): Promise<void> {
  const { recordComfyFileOwner } = await import('../sqlite/comfy-file-owners');
  for (const name of names) {
    recordComfyFileOwner(ref(name), who.userId ?? '', 'output', { promptId: `job-of-${name}` });
  }
}

async function start(who: Who, names: readonly string[]) {
  const { POST } = await route();
  const answer = await POST(
    new Request('http://castcut.test/api/storage/media-backup', {
      method: 'POST',
      headers: headersOf(who),
      body: JSON.stringify({ comfyFiles: names.map(ref) }),
    })
  );
  assert.equal(answer.status, 200);
  return (await answer.json()) as { url: string; comfyFiles: number; message?: string };
}
async function get(who: Who, url: string): Promise<Response> {
  const { GET } = await route();
  return GET(new Request(`http://castcut.test${url}`, { headers: headersOf(who) }));
}
async function result(who: Who, url: string) {
  const answer = await get(who, `${url}&result=1`);
  const body = (await answer.json()) as { state?: string; message?: string };
  return { status: answer.status, state: body.state, message: body.message };
}

/** The files in an archive, by name, with their size. */
function filesIn(tar: Buffer): Map<string, number> {
  const files = new Map<string, number>();
  for (let at = 0; at + 512 <= tar.length && tar[at] !== 0; ) {
    const text = (from: number, length: number) =>
      tar.toString('latin1', at + from, at + from + length).split('\0')[0]!;
    const size = parseInt(text(124, 12), 8);
    files.set(text(0, 100), size);
    at += 512 + Math.ceil(size / 512) * 512;
  }
  return files;
}
async function backup(who: Who, names: readonly string[]) {
  const started = await start(who, names);
  const file = await get(who, started.url);
  assert.equal(file.status, 200);
  const files = filesIn(Buffer.from(await file.arrayBuffer()));
  return {
    started,
    comfy: [...files].filter(([name]) => name.startsWith('comfy/')).map(([name]) => name.slice(13)),
    files,
    ...(await result(who, started.url)),
  };
}
/** Whatever has to be asked about first has passed. */
async function passed(who: Who, names: readonly string[]): Promise<void> {
  await pictureCheckAnswers();
  for (let round = 0; round < 2; round += 1) {
    await backup(who, names);
    await pictureCheckAnswers();
  }
}

/** ComfyUI answers for this file with this status. */
function answersWith(name: string, status: number): void {
  const before = globalThis.fetch;
  globalThis.fetch = (async (input: string, init?: RequestInit) =>
    new URL(String(input)).searchParams.get('filename') === name
      ? new Response('no', { status })
      : before(input, init)) as typeof fetch;
}

const SAYS = 'The server has written the file, with ';

for (const mode of MODES satisfies readonly Mode[]) {
  describe(`what a Pictures backup says is in it (${mode})`, () => {
    it('gone files are not counted, a saved copy of one is', async () => {
      const who = userOf(mode);
      const there = ['one.png', 'two.png', 'copied.png'];
      const names = [...there, 'gone-1.png', 'gone-2.png'];
      for (const name of names) comfyFiles.set(name, picture(name));
      await own(who, names);
      await keepCopy('copied.png', picture('copied.png'));
      await passed(who, names);
      for (const name of ['copied.png', 'gone-1.png', 'gone-2.png']) comfyFiles.delete(name);

      const made = await backup(who, names);
      assert.deepEqual(made.comfy.sort(), [...there].sort());
      assert.equal(made.state, 'done');
      assert.equal(
        made.message,
        `${SAYS}3 ComfyUI pictures, 0 Gallery files in it. Let your browser finish saving it. 2 ComfyUI pictures are not in it: not found in ComfyUI for this account, or empty.`
      );
    });

    it('an empty file is no picture: the saved copy goes, else it is said', async () => {
      const who = userOf(mode);
      const names = ['one.png', 'empty.png', 'empty-copied.png'];
      for (const name of names) comfyFiles.set(name, picture(name));
      await own(who, names);
      const copy = picture('empty-copied.png');
      await keepCopy('empty-copied.png', copy);
      await passed(who, names);
      comfyFiles.set('empty.png', Buffer.alloc(0));
      comfyFiles.set('empty-copied.png', Buffer.alloc(0));

      const made = await backup(who, names);
      assert.deepEqual(made.comfy.sort(), ['empty-copied.png', 'one.png']);
      assert.equal(made.files.get('comfy/output/empty-copied.png'), copy.length);
      assert.match(made.message!, /with 2 ComfyUI pictures, /);
      assert.match(made.message!, / 1 ComfyUI picture is not in it: not found in ComfyUI for this account, or empty\./);
    });

    it('an empty saved copy is no picture either', async () => {
      const who = userOf(mode);
      const names = ['one.png', 'gone.png', 'empty.png'];
      for (const name of names) comfyFiles.set(name, picture(name));
      await own(who, names);
      await passed(who, names);
      const { comfyInputCopyPath } = await import('../comfyui/input-store-server');
      for (const name of ['gone.png', 'empty.png']) {
        await keepCopy(name, picture(name));
        fs.writeFileSync(comfyInputCopyPath(ref(name) as never)!, '');
      }
      comfyFiles.delete('gone.png');
      comfyFiles.set('empty.png', Buffer.alloc(0));

      const made = await backup(who, names);
      assert.deepEqual(made.comfy, ['one.png']);
      assert.match(made.message!, /with 1 ComfyUI picture, .* 2 ComfyUI pictures are not in it: /);
    });

    it('a picture that passes its check after the start is in it, and not said to be left out', async () => {
      const who = userOf(mode);
      const names = ['passes.png', 'no.png'];
      const { recordComfyFileOwner, writeComfyFileCheck } = await import('../sqlite/comfy-file-owners');
      const { adultFileKey } = await import('../gallery/adult-check');
      const { sha256Hex } = await import('../gallery/adult-seal-server');
      for (const name of names) {
        comfyFiles.set(name, picture(name));
        recordComfyFileOwner(ref(name), who.userId ?? '', 'upload');
      }
      writeComfyFileCheck(adultFileKey(ref('no.png'))!, sha256Hex(picture('no.png')), 'withheld', 'answered');
      const started = await start(who, names);
      assert.match(started.message!, /^1 .* 1 /);
      await pictureCheckAnswers();
      const files = filesIn(Buffer.from(await (await get(who, started.url)).arrayBuffer()));
      assert.deepEqual(
        [...files.keys()].filter(name => name.startsWith('comfy/')),
        ['comfy/output/passes.png']
      );
      const { message } = await result(who, started.url);
      const { leftOutOfBackupMessage } = await server();
      assert.ok(
        message!.endsWith(
          ` ${leftOutOfBackupMessage({ adultHeldLeftOut: 1 })}`
        )
      );
      assert.match(message!, /with 1 ComfyUI picture, /);
      assert.ok(!message!.includes(started.message!));
    });

    it('no answer, or an error, is said as not read and never as gone', async () => {
      const who = userOf(mode);
      const names = ['one.png', 'error.png', 'silent.png'];
      for (const name of names) comfyFiles.set(name, picture(name));
      await own(who, names);
      await passed(who, names);
      answersWith('error.png', 500);
      const started = await start(who, names);
      failsOnce.add('silent.png');
      const comfy = filesIn(Buffer.from(await (await get(who, started.url)).arrayBuffer()));
      assert.ok(comfy.has('comfy/output/one.png'));
      assert.equal([...comfy.keys()].filter(name => name.startsWith('comfy/')).length, 1);
      const { message } = await result(who, started.url);
      assert.match(message!, /with 1 ComfyUI picture, /);
      assert.match(message!, / 2 ComfyUI pictures couldn’t be read, so they are not in it\. /);
      assert.doesNotMatch(message!, /gone/);
    });

    it('a saved copy used for an empty file has the same check: withheld and waiting stay out', async () => {
      const who = userOf(mode);
      const names = ['one.png', 'no.png', 'not-asked.png'];
      const { recordComfyFileOwner, writeComfyFileCheck } = await import('../sqlite/comfy-file-owners');
      const { adultFileKey } = await import('../gallery/adult-check');
      const { sha256Hex } = await import('../gallery/adult-seal-server');
      for (const name of names) {
        comfyFiles.set(name, picture(name));
        await keepCopy(name, picture(name));
        recordComfyFileOwner(ref(name), who.userId ?? '', 'upload');
      }
      // The third has no answer yet, and gets none in this test.
      for (const [name, state] of [['one.png', 'clear'], ['no.png', 'withheld']] as const) {
        writeComfyFileCheck(adultFileKey(ref(name))!, sha256Hex(picture(name)), state, 'answered');
      }
      for (const how of ['there', 'gone', 'empty'] as const) {
        for (const name of names) {
          if (how === 'empty') comfyFiles.set(name, Buffer.alloc(0));
          if (how === 'gone') comfyFiles.delete(name);
        }
        const made = await backup(who, names);
        assert.deepEqual([how, made.comfy], [how, ['one.png']]);
        assert.match(made.message!, /with 1 ComfyUI picture, /);
        assert.doesNotMatch(made.message!, /not found in ComfyUI|couldn’t be read/);
        // The start's own words on both, as today.
        assert.match(made.started.message!, /^1 .* 1 /);
        assert.ok(made.message!.endsWith(made.started.message!));
      }
    });
  });
}

describe('how a download came out', () => {
  it("is told to nobody but the account that started it", async () => {
    const alice = userOf('sign-in on');
    const bob: Who = { userId: 'bob', cookie: signIn('bob') };
    const started = await start(alice, ['gone.png']);
    const states = async () => [
      (await result(alice, started.url)).state,
      (await result(bob, started.url)).status,
      (await result({ userId: null }, started.url)).status,
    ];
    assert.deepEqual(await states(), ['waiting', 404, 401]);
    await (await get(alice, started.url)).arrayBuffer();
    assert.deepEqual(await states(), ['done', 404, 401]);
  });

  it('two at once each keep their own numbers', async () => {
    const who = userOf('sign-in off');
    const names = ['one.png', 'two.png', 'three.png'];
    for (const name of names) comfyFiles.set(name, picture(name));
    await own(who, names);
    await passed(who, names);
    const few = await start(who, ['one.png', 'gone.png']);
    const many = await start(who, names);
    assert.notEqual(few.url, many.url);
    const [a, b] = await Promise.all([get(who, few.url), get(who, many.url)]);
    await Promise.all([b.arrayBuffer(), a.arrayBuffer()]);
    assert.match((await result(who, few.url)).message!, /with 1 ComfyUI picture, .* 1 ComfyUI picture is not in it/);
    const all = (await result(who, many.url)).message!;
    assert.match(all, /with 3 ComfyUI pictures, /);
    assert.doesNotMatch(all, /not in it/);
  });

  it('a download that is stopped is not said to be whole', async () => {
    const who = userOf('sign-in off');
    const big = Buffer.concat([picture('big'), Buffer.alloc(4 * 1024 * 1024, 1)]);
    const kept = path.join(process.env.PROMPT_DATA_DIR!, 'identity', '_global');
    fs.mkdirSync(kept, { recursive: true });
    fs.writeFileSync(path.join(kept, 'lock'), big);
    const { mediaBackupDownload, readMediaBackupResult } = await server();
    const { linkIdentityLock } = await import('../adult/kept-copy-server');
    linkIdentityLock('_global', {}, big);
    const reader = mediaBackupDownload('stopped', {
      owner: who.userId ?? '_global',
      comfyUrl: COMFY,
      comfyFiles: [],
      reader: { kind: 'local' },
    }).getReader();
    await reader.read();
    assert.deepEqual(readMediaBackupResult('stopped', '_global'), { state: 'writing' });
    await reader.cancel();
    for (let tries = 0; tries < 50; tries += 1) {
      if (readMediaBackupResult('stopped', '_global')?.state !== 'writing') break;
      await new Promise(resolve => setTimeout(resolve, 10));
    }
    assert.deepEqual(readMediaBackupResult('stopped', '_global'), { state: 'stopped' });
  });

  it('a download cancelled before its first piece is stopped, not still being written', async () => {
    userOf('sign-in off');
    const { mediaBackupDownload, readMediaBackupResult } = await server();
    await mediaBackupDownload('never read', {
      owner: '_global',
      comfyUrl: COMFY,
      comfyFiles: [],
      reader: { kind: 'local' },
    }).cancel();
    await new Promise(resolve => setTimeout(resolve, 50));
    assert.deepEqual(readMediaBackupResult('never read', '_global'), { state: 'stopped' });
  });

  it('says what is left out by the finished file’s own numbers when they differ', async () => {
    const { mediaBackupResultMessage, leftOutOfBackupMessage } = await server();
    const kept = { galleryFiles: 0, identityFiles: 0, comfyFiles: 1, comfyMissing: 0 };
    const said = { message: 'The start’s words.', held: 1, notChecked: 2, waiting: 0 };
    const says = (counts: object) =>
      mediaBackupResultMessage(
        { counts: { ...kept, ...counts }, comfyUnread: 0, keptUnread: 0, keptDamaged: 0 },
        said
      );
    assert.match(says({ adultHeldLeftOut: 1, couldNotCheckLeftOut: 2 }), / The start’s words\.$/);
    // Fewer couldn't be checked: said as they are now, and the withheld one stays said.
    for (const adultHeldLeftOut of [0, 1]) {
      const now = says({ adultHeldLeftOut, couldNotCheckLeftOut: 1 });
      assert.doesNotMatch(now, /The start’s words/);
      assert.ok(
        now.endsWith(leftOutOfBackupMessage({ adultHeldLeftOut: 1, couldNotCheckLeftOut: 1 }))
      );
    }
  });

  it('is kept for an hour, and only so many', async () => {
    userOf('sign-in off');
    const { mediaBackupDownload, readMediaBackupResult, MEDIA_BACKUP_RESULTS_MAX } = await server();
    const run = async (id: string) =>
      new Response(
        mediaBackupDownload(id, {
          owner: '_global',
          comfyUrl: COMFY,
          comfyFiles: [],
          reader: { kind: 'local' },
        })
      ).arrayBuffer();
    await run('first');
    assert.equal(readMediaBackupResult('first', '_global')?.state, 'done');
    for (let at = 0; at < MEDIA_BACKUP_RESULTS_MAX; at += 1) await run(`more-${at}`);
    assert.equal(readMediaBackupResult('first', '_global'), null);
    assert.equal(readMediaBackupResult('more-0', '_global')?.state, 'done');
    const now = Date.now;
    try {
      Date.now = () => now() + 61 * 60_000;
      assert.equal(readMediaBackupResult('more-0', '_global'), null);
    } finally {
      Date.now = now;
    }
  });
});

/**
 * A Pictures backup and a Cast bundle ask the adult check's lists again as each file is written, and
 * an editor project asks them before it is sent. Made-up pictures only.
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync, StatementSync } from 'node:sqlite';
import { after, before, describe, it, type TestContext } from 'node:test';
import {
  COMFY,
  comfyFiles,
  MODES,
  picture,
  setUpExits,
  userOf,
  view,
  type Who,
} from '../adult/copies-of-held-harness';
import { stillHasNobody } from '../adult/clean-stills-harness';

setUpExits();

async function load() {
  return {
    backup: await import('./media-backup-server'),
    held: await import('../sqlite/adult-held'),
    heldServer: await import('../gallery/adult-held-server'),
    owners: await import('../sqlite/comfy-file-owners'),
    check: await import('../gallery/adult-check'),
    seal: await import('../gallery/adult-seal-server'),
    gallery: await import('../sqlite/gallery'),
    media: await import('../gallery/media-store'),
    kept: await import('../adult/kept-copy-server'),
    submitted: await import('../sqlite/submitted-graphs'),
    verdicts: await import('../adult/server-verdict-server'),
  };
}
let m: Awaited<ReturnType<typeof load>>;
before(async () => {
  m = await load();
  m.verdicts.setServerGateAskForTests((async () => ({ available: false, reply: null })) as never);
});
after(() => m.verdicts.setServerGateAskForTests(null));

const file = (name: string) => ({
  filename: `${name}.png`,
  subfolder: '',
  type: 'output' as const,
});
const key = (name: string) => m.check.adultFileKey(file(name))!;
/** Its bytes: many, for a name with "large" in it. */
const body = (name: string) => picture(name.includes('large') ? name.padEnd(300_000) : name);
const sha = (name: string) => m.seal.sha256Hex(body(name));

/** A take that may go: its job's picture, checked, in the Gallery, with its kept copies. */
function take(who: Who, name: string, pictures: readonly string[] = [name], more: object = {}) {
  const owner = who.userId ?? '';
  for (const each of pictures) {
    comfyFiles.set(file(each).filename, body(each));
    m.owners.recordComfyFileOwner(file(each), owner, 'output', { promptId: `job-${name}` });
    stillHasNobody(m.owners, key(each), sha(each));
  }
  m.submitted.recordSubmittedGraph({
    promptId: `job-${name}`,
    graph: { '1': { class_type: 'CLIPTextEncode', inputs: { text: 'a garden' } } },
    scene: { rating: 'pg13' },
  } as never);
  save(who, name, pictures, more);
  for (const [index, each] of pictures.entries()) {
    m.media.persistGalleryOriginalFile({
      userId: who.userId,
      entryId: name,
      index,
      buffer: body(each),
      contentType: 'image/png',
      filename: file(each).filename,
    });
  }
}
function save(who: Who, name: string, pictures: readonly string[] = [name], more: object = {}) {
  m.gallery.upsertGalleryEntries(
    who.userId ?? '',
    m.check.galleryEntriesForSync([
      {
        id: name,
        promptId: `job-${name}`,
        prompt: 'a garden',
        status: 'completed',
        queuedAt: 1,
        completedAt: 2,
        comfyUrl: COMFY,
        images: pictures.map(file),
        ...more,
      } as never,
    ]) as never
  );
}

/** The names in the archive being made. */
let seen: string[] = [];
/** What the last archive's own list says. */
let last: import('./media-backup-server').MediaBackupReport | null = null;
/** The names in an archive; `during` runs while the first file whose name has `from` is sent. */
async function names(
  who: Who,
  comfy: readonly string[],
  from = '',
  during: () => void = () => undefined,
  /** A Cast bundle of these takes. */
  bundle?: readonly string[]
): Promise<string[]> {
  const found: string[] = (seen = []);
  let done = !from;
  let sending = false;
  for await (const piece of m.backup.mediaBackupTar({
    owner: who.userId ?? '_global',
    comfyUrl: COMFY,
    comfyFiles: comfy.map(file),
    ...(bundle ? { galleryEntryIds: [...bundle] } : {}),
    report: made => {
      last = made;
    },
    reader: who.userId ? { kind: 'user', id: who.userId } : { kind: 'local' },
  })) {
    const header = Buffer.from(piece);
    // (The first piece of the file itself: its header is out.)
    if (sending) {
      sending = false;
      done = true;
      during();
      continue;
    }
    if (header.length !== 512 || header.toString('latin1', 257, 262) !== 'ustar') continue;
    const name = header.toString('utf8', 0, 100).split('\0')[0]!;
    if (name !== 'castcut-media-backup.json') found.push(name);
    if (!done && name.includes(from)) sending = true;
  }
  assert.equal(done, true);
  return found;
}
const has = (list: readonly string[], part: string) => list.some(name => name.includes(part));

const withheldBy: Record<string, (who: Who, name: string) => void> = {
  'its take is withheld': (who, name) =>
    save(who, name, [name], { adultCheck: { state: 'withheld', at: 2, sha256: sha(name) } }),
  'its file is held': (who, name) =>
    m.held.recordAdultHeldFile(who.userId, `file:${key(name)}`, { file: file(name) }, 'withheld'),
  'its content is refused': (_who, name) =>
    m.owners.writeComfyFileCheck(key(name), sha(name), 'withheld', 'made up'),
  'its job turns out to need the full check': (_who, name) =>
    m.submitted.recordSubmittedGraph({
      promptId: `job-${name}`,
      graph: { '1': { class_type: 'CLIPTextEncode', inputs: { text: 'a garden' } } },
      scene: { rating: 'explicit' },
    } as never),
  'it is linked to a picture that is held': (who, name) => {
    m.held.recordAdultHeldFile(who.userId, `file:${key('c')}`, { file: file('c') }, 'withheld');
    m.held.recordAdultHeldDerived(who.userId, { url: view('c.png') }, [file(name)], view('c.png'));
  },
};

for (const mode of MODES) {
  describe(`a backup asks the lists again as each file is written (${mode})`, () => {
    it('everything that may go is in it', async () => {
      const who = userOf(mode);
      for (const name of ['a', 'b', 'c']) take(who, name);
      const all = await names(who, ['a', 'b']);
      for (const part of ['/a/', '/b/', 'comfy/output/a.png', 'comfy/output/b.png'])
        assert.equal(has(all, part), true, part);
    });
    for (const [what, write] of Object.entries(withheldBy)) {
      it(`a kept copy follows them: ${what}`, async () => {
        const who = userOf(mode);
        for (const name of ['a', 'b', 'c']) take(who, name);
        const got = await names(who, [], '/a/', () => write(who, 'b'));
        assert.equal(has(got, '/b/'), false);
      });
      it(`a ComfyUI file follows them: ${what}`, async () => {
        const who = userOf(mode);
        for (const name of ['a', 'b', 'c']) take(who, name);
        const got = await names(who, ['a', 'b'], 'comfy/output/a.png', () => write(who, 'b'));
        assert.equal(has(got, 'comfy/output/b.png'), false);
      });
    }
    it('a film follows its shots', async () => {
      const who = userOf(mode);
      for (const name of ['a', 'b', 'c']) take(who, name);
      take(who, 'film', ['film'], {
        promptId: 'film-film',
        cutRecipe: { shots: [{ url: view('c.png') }] },
      });
      assert.equal(has(await names(who, []), '/film/'), true);
      const got = await names(who, [], '/a/', () => withheldBy['its file is held']!(who, 'c'));
      assert.equal(has(got, '/film/'), false);
    });
    it('the identity lock follows what it was saved from', async () => {
      const who = userOf(mode);
      for (const name of ['a', 'c']) take(who, name);
      m.media.persistIdentityFile({
        userId: who.userId,
        buffer: picture('c'),
        contentType: 'image/png',
      } as never);
      m.kept.linkIdentityLock(who.userId, { url: view('c.png') }, picture('c'));
      assert.equal(has(await names(who, []), 'identity/'), true);
      const got = await names(who, [], '/a/', () => withheldBy['its file is held']!(who, 'c'));
      assert.equal(has(got, 'identity/'), false);
    });
    it('each picture of a take is asked about', async () => {
      const who = userOf(mode);
      take(who, 'a', ['a1', 'a2']);
      assert.equal(pictures(await names(who, [])), 2);
      const got = await names(who, [], '/a/original', () =>
        save(who, 'a', ['a1', 'a2'], { adultCheck: { state: 'withheld', at: 2 } })
      );
      assert.equal(pictures(got), 1);
    });
  });
}

describe('a backup asks the other accounts’ lists again as well', () => {
  for (const [what, from, part, comfy] of [
    ['the kept copy', '/a/', '/b/', []],
    ['the ComfyUI file', 'comfy/output/a.png', 'comfy/output/b.png', ['a', 'b']],
  ] as const) {
    for (const [how, hash] of [
      ['by its name', false],
      ['by its content', true],
    ] as const) {
      it(`${what} follows them: held there ${how}`, async () => {
        const who = userOf('sign-in on');
        for (const name of ['a', 'b']) take(who, name);
        const got = await names(who, comfy, from, () =>
          m.held.recordAdultHeldFile(
            'bob',
            `file:${key('b')}`,
            { file: file('b'), ...(hash ? { sha256: sha('b') } : {}) },
            'withheld'
          )
        );
        assert.equal(has(got, part), false);
      });
    }
  }
});

describe('what another account’s list holds', () => {
  for (const [how, sha256] of [
    ['by its name', undefined],
    ['by its content', 'b'],
    ['by what it was before', 'another'],
  ] as const) {
    it(`${how}: asked once or again, the answer is the same`, async () => {
      const who = userOf('sign-in on');
      for (const name of ['a', 'b']) take(who, name);
      m.held.recordAdultHeldFile(
        'bob',
        `file:${key('b')}`,
        { file: file('b'), ...(sha256 ? { sha256: sha(sha256) } : {}) },
        'withheld'
      );
      const isIn = (got: string[]) => [has(got, '/b/'), has(got, 'comfy/output/b.png')];
      // Its kept copy has other content than what was held: it goes the first time. Asking starts the
      // file's own full check, and the kept copy waits for that from then on.
      if (sha256 === 'another') {
        assert.deepEqual(isIn(await names(who, ['a', 'b'])), [true, false]);
      }
      const made: unknown[] = [];
      for (const during of [
        () => undefined,
        () => m.owners.writeComfyFileCheck('f:0000000000000003', sha('x'), 'clear', 'made up'),
      ]) {
        const got = await names(who, ['a', 'b'], '/a/', during);
        assert.deepEqual(isIn(got), [false, false]);
        made.push([got.sort(), last!.counts]);
      }
      assert.deepEqual(made[1], made[0]);
    });
  }
  for (const [how, sha256] of [
    ['by its old content', 'b'],
    ['by its name', undefined],
  ] as const) {
    for (const written of [false, true]) {
      it(`${how}, with another picture there now: left out (asked ${written ? 'again' : 'once'})`, async () => {
        const who = userOf('sign-in on');
        for (const name of ['a', 'b']) take(who, name);
        m.held.recordAdultHeldFile(
          'bob',
          `file:${key('b')}`,
          { file: file('b'), ...(sha256 ? { sha256: sha(sha256) } : {}) },
          'withheld'
        );
        comfyFiles.set(file('b').filename, picture('another'));
        const got = await names(who, ['a', 'b'], '/a/', () => {
          if (written) m.owners.writeComfyFileCheck('f:0000000000000003', sha('x'), 'clear', 'made up');
        });
        assert.deepEqual(
          [has(got, 'comfy/output/a.png'), has(got, 'comfy/output/b.png')],
          [true, false]
        );
      });
    }
  }
});

/** Reads of the database whose text has one of these fail from now on. */
function readsFail(t: TestContext, words: RegExp) {
  for (const how of ['get', 'all'] as const) {
    const real = StatementSync.prototype[how] as (...args: unknown[]) => unknown;
    t.mock.method(StatementSync.prototype, how, function (this: StatementSync, ...args: unknown[]) {
      if (words.test(this.sourceSQL) || args.some(arg => words.test(String(arg)))) {
        throw new Error('disk I/O error');
      }
      return Reflect.apply(real, this, args);
    });
  }
}
/** How many of take a's originals are in it. */
const pictures = (list: string[]) =>
  list.filter(name => /\/a\/original(-\d+)?$/.test(name)).length;
const kept = (who: Who, name: string) =>
  path.join(
    process.env.PROMPT_DATA_DIR!,
    'gallery-media',
    who.userId ?? '_global',
    name,
    'original'
  );

for (const mode of MODES) {
  describe(`how a backup asks again (${mode})`, () => {
    const made = (names: readonly string[]) => {
      const who = userOf(mode);
      for (const name of names) take(who, name);
      return who;
    };
    it('the archive’s own list counts what is left out, and the rest is in it', async () => {
      const who = made(['a', 'b', 'c']);
      const got = await names(who, ['a', 'c'], '/a/', () =>
        withheldBy['its file is held']!(who, 'b')
      );
      assert.deepEqual(
        [has(got, '/b/'), has(got, '/c/'), has(got, 'comfy/output/c.png')],
        [false, true, true]
      );
      const { adultHeldLeftOut = 0, untracedWaitingLeftOut = 0, comfyFiles } = last!.counts;
      assert.deepEqual([adultHeldLeftOut + untracedWaitingLeftOut, comfyFiles], [1, 2]);
      // (The start said that nothing was left out.)
      const said = { held: 0, notChecked: 0, waiting: 0, message: '' } as never;
      assert.match(m.backup.mediaBackupResultMessage(last!, said), /1 withheld item was left out/);
    });
    it('what was written can’t be told: the rest of a take counts as not checked', async t => {
      const who = userOf(mode);
      take(who, 'a', ['a1', 'a2']);
      await names(who, []);
      const got = await names(who, [], '/a/original', () => readsFail(t, /data_version|total_changes/));
      assert.deepEqual([pictures(got), last!.counts.couldNotCheckLeftOut], [1, 1]);
    });
    it('a take that is only partly in it counts as left out', async () => {
      const who = userOf(mode);
      take(who, 'a', ['a1', 'a2']);
      await names(who, [], '/a/original', () =>
        m.held.recordAdultHeldFile(who.userId, `file:${key('a2')}`, { file: file('a2') }, 'withheld')
      );
      assert.equal(last!.counts.adultHeldLeftOut, 1);
    });
    it('the holds that wait in memory are asked too', async () => {
      const who = userOf(mode);
      take(who, 'a', ['a1', 'a2']);
      // (Judged before, so that judging writes nothing now.)
      assert.equal(pictures(await names(who, [])), 2);
      const got = await names(who, [], '/a/original', () =>
        m.held.oweInMemory(
          who.userId,
          [{ id: 'a', images: [file('a2')], adultCheck: { state: 'withheld', at: 2 } } as never],
          () => false
        )
      );
      (globalThis as { __castcutHoldsOwed?: Map<string, unknown> }).__castcutHoldsOwed?.clear();
      assert.equal(pictures(got), 1);
    });
    it('what another process writes is seen', async t => {
      const who = userOf(mode);
      take(who, 'a', ['a1', 'a2']);
      await names(who, []);
      const { file: at } = (await import('../sqlite/studio-db'))
        .getStudioDb()
        .prepare('PRAGMA database_list')
        .get() as { file: string };
      const got = await names(who, [], '/a/original', () => {
        const other = new DatabaseSync(at);
        other.exec("INSERT INTO schema_meta (key, value) VALUES ('made-up', '1')");
        other.close();
        // Whether it is judged shows in this: it can't be read what it is judged by.
        readsFail(t, /^(?![^]*(data_version|total_changes|users))/);
      });
      assert.equal(pictures(got), 1);
    });
    it('a large file is sent whole, and the rest goes on', async () => {
      const who = userOf(mode);
      take(who, 'a', ['large1', 'large2']);
      take(who, 'b');
      const got = await names(who, ['b'], '/a/original', () => withheldBy['its take is withheld']!(who, 'a'));
      assert.deepEqual(
        [pictures(got), has(got, '/b/'), has(got, 'comfy/output/b.png')],
        [1, true, true]
      );
      assert.deepEqual([last!.keptDamaged, last!.counts.adultHeldLeftOut], [0, 1]);
    });
    it('a kept file is judged as what it is when it is sent', async () => {
      const who = made(['a', 'b']);
      m.owners.writeComfyFileCheck('f:0000000000000001', sha('refused'), 'withheld', 'made up');
      assert.equal(has(await names(who, []), '/b/'), true);
      const got = await names(who, [], '/a/', () => {
        fs.writeFileSync(kept(who, 'b'), picture('refused'));
      });
      assert.equal(has(got, '/b/'), false);
    });
    it('so is each picture of a take', async () => {
      const who = userOf(mode);
      take(who, 'a', ['a1', 'a2']);
      m.owners.writeComfyFileCheck('f:0000000000000001', sha('refused'), 'withheld', 'made up');
      let other = '';
      const got = await names(who, [], '/a/original', () => {
        for (const name of ['original', 'original-1']) {
          const at = path.join(path.dirname(kept(who, 'a')), name);
          // (Which of the two went first is the disk's order.)
          if (!seen.some(each => each.endsWith(`/a/${name}`))) {
            other = name;
            fs.writeFileSync(at, picture('refused'));
          }
        }
      });
      assert.equal(got.some(name => name.endsWith(`/a/${other}`)), false);
    });
    for (const [what, words] of [
      ['whether anything was written', /data_version|total_changes/],
      ['the held list', /adult-held/],
    ] as const) {
      it(`${what} can’t be read: the rest counts as not checked`, async t => {
        const who = made(['a', 'b', 'c']);
        const got = await names(who, ['a', 'b'], '/a/', () => {
          m.owners.writeComfyFileCheck('f:0000000000000002', sha('x'), 'clear', 'made up');
          readsFail(t, words);
        });
        assert.deepEqual([has(got, '/b/'), has(got, '/c/'), has(got, 'comfy/')], [false, false, false]);
        assert.equal((last!.counts.couldNotCheckLeftOut ?? 0) >= 4, true);
      });
    }
    const kinds: typeof withheldBy = {
      ...withheldBy,
      'it is held by its name in another list': () =>
        m.held.recordAdultHeldFile('bob', `file:${key('b')}`, { file: file('b') }, 'withheld'),
    };
    for (const how of Object.keys(kinds)) {
      it(`asked again once ComfyUI has answered: ${how}`, async () => {
        const who = made(['b', 'c']);
        const answer = globalThis.fetch;
        let written = false;
        globalThis.fetch = (async (...args: Parameters<typeof fetch>) => {
          const response = await answer(...args);
          if (!written && String(args[0]).includes('b.png')) {
            written = true;
            kinds[how]!(who, 'b');
          }
          return response;
        }) as typeof fetch;
        // (None of the kept copies: they are judged by reading it too.)
        const got = await names(who, ['b'], '', undefined, []);
        assert.deepEqual([written, has(got, 'comfy/output/b.png')], [true, false]);
      });
    }
    it('a film asks again about all its shots', async () => {
      const who = userOf(mode);
      for (const name of ['x', 'y']) {
        comfyFiles.set(file(name).filename, picture(name));
        m.owners.recordComfyFileOwner(file(name), who.userId ?? '', 'upload');
        stillHasNobody(m.owners, key(name), sha(name));
      }
      take(who, 'film', ['film'], {
        promptId: 'film-film',
        cutRecipe: { shots: [{ url: view('x.png') }, { url: view('y.png') }] },
      });
      assert.equal(has(await names(who, []), '/film/'), true);
      const answer = globalThis.fetch;
      let written = false;
      globalThis.fetch = (async (...args: Parameters<typeof fetch>) => {
        if (!written && String(args[0]).includes('y.png')) {
          written = true;
          withheldBy['its file is held']!(who, 'x');
        }
        return answer(...args);
      }) as typeof fetch;
      const got = await names(who, []);
      assert.deepEqual([written, has(got, '/film/')], [true, false]);
    });
    for (const how of ['its file is held', 'its take is withheld']) {
      it(`a Cast bundle asks again as well: ${how}`, async () => {
        const who = made(['a', 'b', 'c']);
        assert.equal(has(await names(who, [], '', undefined, ['a', 'b']), '/b/'), true);
        const got = await names(who, ['c'], '/a/', () => withheldBy[how]!(who, 'b'), ['a', 'b']);
        assert.deepEqual([has(got, '/b/'), has(got, 'comfy/output/c.png')], [false, true]);
      });
    }
  });
}

// (Off again: only once there are no accounts, which is written to the database.)
it('whether sign-in is on is part of what is asked', async t => {
  const who = userOf('sign-in off');
  take(who, 'a', ['a1', 'a2']);
  // (Judged before, so that judging writes nothing now.)
  await names(who, []);
  // Whether it is judged shows in this: from here on, it can't be read what it is judged by.
  const unread = () => readsFail(t, /^(?![^]*(data_version|total_changes|FROM (users|groups|sessions)))/);
  const same = await names(who, [], '/a/original', unread);
  t.mock.restoreAll();
  const switched = await names(who, [], '/a/original', () => {
    process.env.PROMPT_AUTH_ENABLED = 'true';
    unread();
  });
  assert.deepEqual([pictures(same), pictures(switched)], [2, 1]);
});

for (const mode of MODES) {
  describe(`an editor project asks the lists before it is sent (${mode})`, () => {
    const packed = async (during: (who: Who) => void) => {
      const who = userOf(mode);
      for (const name of ['x', 'y']) take(who, name);
      const { filmTempOsDir } = await import('../video/server-encode');
      const projects = () =>
        fs.existsSync(filmTempOsDir())
          ? fs.readdirSync(filmTempOsDir()).filter(name => name.startsWith('project-'))
          : [];
      const firstShotIsIn = () =>
        projects().some(name => fs.readdirSync(path.join(filmTempOsDir(), name, 'media')).length);
      const answer = globalThis.fetch;
      let written = false;
      globalThis.fetch = (async (...args: Parameters<typeof fetch>) => {
        if (!written && String(args[0]).includes('y.png') && firstShotIsIn()) {
          written = true;
          during(who);
        }
        return answer(...args);
      }) as typeof fetch;
      const { POST } = await import('../../app/api/cut/export-project/route');
      const response = await POST(
        new Request('http://castcut.test/api/cut/export-project', {
          method: 'POST',
          headers: {
            'content-type': 'application/json',
            ...(who.cookie ? { cookie: who.cookie } : {}),
          },
          body: JSON.stringify({
            name: 'made up',
            shots: ['x', 'y'].map(name => ({ url: view(`${name}.png`), kind: 'still', durSec: 1 })),
          }),
        })
      );
      const bytes = Buffer.from(await response.arrayBuffer());
      const zip = response.status === 200 && bytes.subarray(0, 2).toString() === 'PK';
      const left = () => projects().length;
      for (let tries = 0; left() && tries < 40; tries += 1) {
        await new Promise(resolve => setTimeout(resolve, 25));
      }
      return { written, zip, status: response.status, left: left() };
    };
    it('one that may go is sent', async () => {
      const made = await packed(() => undefined);
      assert.deepEqual(made, { written: true, zip: true, status: 200, left: 0 });
    });
    for (const how of Object.keys(withheldBy)) {
      it(`${how}: refused, and what was packed is removed`, async () => {
        const made = await packed(who => withheldBy[how]!(who, 'x'));
        assert.deepEqual(made, { written: true, zip: false, status: 409, left: 0 });
      });
    }
  });
}

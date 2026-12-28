/**
 * Two accounts have the same picture, and one makes a result from it: each way out asks every list.
 */

import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { describe, it, mock } from 'node:test';
import {
  comfyFiles,
  EVERYWHERE,
  letGo,
  picture,
  pictureCheckAnswers,
  SENDERS,
  setUpExits,
  signIn,
  TAKE,
  upload,
  userOf,
  view,
  waysOut,
  withholdTake,
  type Made,
  type Who,
} from './copies-of-held-harness';
import { NOT_CHECKED_WHY, UNTRACED_UNREAD_WHY, UNTRACED_WAITING_WHY } from './untraced-waiting';

mock.module('next/headers', { namedExports: { headers: async () => new Headers() } });
setUpExits();

const KEPT = '/api/gallery/media/the-result?variant=original';

/** This account's result, made from its own copy of a picture another account has too. */
async function made(who: Who): Promise<Made> {
  await pictureCheckAnswers();
  const image = await upload(who, 'copy.png', comfyFiles.get(TAKE)!);
  const result = await SENDERS['the queue'](who, image);
  assert.ok(result);
  await waysOut(who, result);
  return result;
}

/** The refusal of a picture sent up for a cloud engine from this address, if any. */
async function uploadedForCloud(
  who: Who,
  sourceUrl: string,
  more: { moreSourceUrls?: string[]; originalRef?: Made['image'] } = {}
): Promise<Response | null> {
  const { refuseAdultHeldCloudUpload } = await import('../gallery/adult-held-server');
  return refuseAdultHeldCloudUpload(
    new Request('http://castcut.test/api/fal/upload', { method: 'POST' }),
    { sourceUrl, ...more },
    { userId: who.userId }
  );
}

/** The other account, whose copy of the same picture has another name. */
const other = (): Who => ({ userId: 'bob', cookie: signIn('bob') });
const itsCopyHeld = (state: 'withheld' | 'pending' = 'withheld') =>
  withholdTake(other(), true, ['b-take.png'], state);

/** The ways out that read one address or entry, by the server's own routes. */
const OTHERS: Record<string, (who: Who, result: Made) => Promise<boolean>> = {
  'a clip for a cloud engine': async (who, result) => {
    const { readParentClip } = await import('../cloud/parent-clip-server');
    return readParentClip(result.url, 'http://castcut.test', who.userId).then(
      () => true,
      () => false
    );
  },
  'a kept clip for a cloud engine': async who => {
    const { readParentClip } = await import('../cloud/parent-clip-server');
    return readParentClip(KEPT, 'http://castcut.test', who.userId).then(
      () => true,
      () => false
    );
  },
  'the MCP picture route': async who => {
    const tokens = await import('../auth/mcp-tokens-server');
    const { GET } = await import('../../app/api/mcp/gallery/[id]/media/route');
    const token = tokens.createMcpToken({
      userId: who.userId ?? '',
      label: 'a client',
      scopes: ['read:media'],
    } as never) as { plaintext: string };
    const ask = async () => {
      const answer = await GET(
        new Request('http://castcut.test/api/mcp/gallery/the-result/media?variant=original', {
          headers: { authorization: `Bearer ${token.plaintext}` },
        }),
        { params: Promise.resolve({ id: 'the-result' }) }
      );
      return answer.status === 200;
    };
    // Its picture check runs when it is first asked for.
    await ask();
    await pictureCheckAnswers();
    return ask();
  },
  'the account export': async who => {
    const { filename } = (await accountExport(who)).ordered;
    return typeof filename === 'string' && exported(who, filename).includes('the-result');
  },
  'the scheduled export': async who => {
    const { listUsers, updateUserProfile } = await import('../auth/store');
    updateUserProfile(who.userId!, { exportEnabled: true } as never);
    assert.ok(listUsers().some(user => user.id === who.userId && user.exportEnabled));
    const { runServerUserMaintenance } = await import('../server/server-user-maintenance');
    fs.rmSync(exportsOf(who), { recursive: true, force: true });
    await runServerUserMaintenance();
    const files = fs.existsSync(exportsOf(who)) ? fs.readdirSync(exportsOf(who)) : [];
    return files.some(file => exported(who, file).includes('the-result'));
  },
};
async function accountExport(who: Who) {
  const { POST } = await import('../../app/api/storage/export/route');
  const answer = await POST(
    new Request('http://castcut.test/api/storage/export', {
      method: 'POST',
      headers: { 'content-type': 'application/json', cookie: who.cookie ?? '' },
      body: '{}',
    })
  );
  return { status: answer.status, ordered: (await answer.json()) as Record<string, unknown> };
}
const exportsOf = (who: Who) =>
  path.join(process.env.PROMPT_DATA_DIR!, 'users', who.userId!, 'exports');
const exported = (who: Who, file: string) =>
  fs.readFileSync(path.join(exportsOf(who), file), 'utf8');

const all = async (who: Who, result: Made) => {
  const out = await waysOut(who, result);
  for (const [name, goes] of Object.entries(OTHERS)) if (await goes(who, result)) out.push(name);
  return out;
};

/** A Pictures backup with this file and every kept copy: ordered, then read. */
async function backup(who: Who, result: Made, more: Record<string, unknown> = {}) {
  const { POST, GET } = await import('../../app/api/storage/media-backup/route');
  const headers = { 'content-type': 'application/json', cookie: who.cookie ?? '' };
  const answer = await POST(
    new Request('http://castcut.test/api/storage/media-backup', {
      method: 'POST',
      headers,
      body: JSON.stringify({ comfyFiles: [result.image], ...more }),
    })
  );
  const ordered = (await answer.json()) as Record<string, unknown> & { url?: string };
  return {
    status: answer.status,
    ordered,
    download: async () => {
      const got = await GET(new Request(`http://castcut.test${ordered.url}`, { headers }));
      return { status: got.status, text: Buffer.from(await got.arrayBuffer()).toString('latin1') };
    },
  };
}
const counts = (archived: string): Record<string, number> =>
  JSON.parse(/"counts": (\{[^}]*\})/.exec(archived)![1]!) as Record<string, number>;
const forget = async () => {
  (await import('../sqlite/adult-held')).resetAdultHeldRegisterCache();
  (await import('../gallery/adult-seal-server')).resetAdultSealCaches();
};

/** The other account's list (or what goes with it) doesn't read, until what this returns puts it back. */
async function spoilTheOtherList(key = 'adult-held-register'): Promise<() => Promise<void>> {
  const { getStudioDb } = await import('../sqlite/studio-db');
  const { deleteKv } = await import('../sqlite/kv');
  const db = getStudioDb();
  const row = db
    .prepare("SELECT json FROM kv WHERE scope = 'user:bob' AND key = ?")
    .get(key) as { json: string } | undefined;
  const write = async (json: string | undefined) => {
    if (json === undefined) deleteKv('user:bob', key);
    else {
      db.prepare("INSERT OR REPLACE INTO kv VALUES ('user:bob', ?, ?, 1)").run(key, json);
    }
    await forget();
  };
  await write('not json');
  return () => write(row?.json);
}

describe('a result made from a picture two accounts have', () => {
  it('nothing held', async () => {
    const who = userOf('sign-in on');
    const result = await made(who);
    other();
    assert.deepEqual(await all(who, result), [
      ...EVERYWHERE,
      ...Object.keys(OTHERS),
    ]);
  });

  for (const state of ['withheld', 'pending'] as const) {
    it(`the other account’s copy is ${state}`, async () => {
      const who = userOf('sign-in on');
      const result = await made(who);
      itsCopyHeld(state);
      assert.deepEqual(await all(who, result), []);
    });
  }

  it('the other account’s copy is let go', async () => {
    const who = userOf('sign-in on');
    const result = await made(who);
    itsCopyHeld();
    assert.deepEqual(await all(who, result), []);
    letGo(other());
    assert.deepEqual(await all(who, result), [
      ...EVERYWHERE,
      ...Object.keys(OTHERS),
    ]);
  });

  it('a backup counts it, with a reason', async () => {
    const who = userOf('sign-in on');
    const result = await made(who);
    itsCopyHeld();
    await forget();
    const { status, ordered, download } = await backup(who, result);
    assert.equal(status, 200);
    // The file and the copy kept of it.
    assert.equal(ordered.adultHeldLeftOut, 2);
    assert.equal(ordered.comfyFiles, 0);
    assert.match(String(ordered.message), /^2 withheld items left out/);
    const archived = await download();
    assert.equal(counts(archived.text).adultHeldLeftOut, 2);
    assert.equal(archived.text.includes('gallery-media/the-result/'), false);
    assert.equal(/bob|the-take|b-take/.test(JSON.stringify(ordered) + archived.text), false);
  });

  it('a backup is judged as it is written', async () => {
    const who = userOf('sign-in on');
    const result = await made(who);
    const { ordered, download } = await backup(who, result);
    assert.equal(ordered.adultHeldLeftOut, undefined);
    itsCopyHeld();
    await forget();
    const archived = await download();
    assert.equal(archived.status, 200);
    assert.equal(archived.text.includes(`comfy/output/${result.image.filename}`), false);
    assert.equal(archived.text.includes('gallery-media/the-result/'), false);
    assert.equal(counts(archived.text).adultHeldLeftOut, 2);
  });

  for (const [what, key] of [
    ['list', 'adult-held-register'],
    ['list of links', 'adult-derived-links'],
    ['note of holds to record', 'adult-holds-owed'],
  ] as const)
  it(`the other ${what} can’t be read, and then it can`, async () => {
    const who = userOf('sign-in on');
    const result = await made(who);
    const before = await backup(who, result);
    itsCopyHeld();
    const logged = mock.method(console, 'error', () => {});
    const mend = await spoilTheOtherList(key);
    const orders = {
      'the backup': () => backup(who, result),
      'a Cast bundle': () => backup(who, result, { galleryEntryIds: ['the-result'] }),
      'the account export': () => accountExport(who),
    };
    for (const [name, order] of Object.entries(orders)) {
      const { status, ordered } = await order();
      assert.equal(status, 503, name);
      assert.match(String(ordered.error), /could not be read[^]*Try again later/, name);
      assert.equal(/bob/.test(JSON.stringify(ordered)), false, name);
    }
    assert.equal((await before.download()).status, 503);
    assert.equal(fs.existsSync(exportsOf(who)), false, 'nothing was written');
    const { updateUserProfile } = await import('../auth/store');
    updateUserProfile(who.userId!, { exportEnabled: true } as never);
    const { runServerUserMaintenance } = await import('../server/server-user-maintenance');
    const run = await runServerUserMaintenance();
    assert.deepEqual([run.exportsWritten, run.exportsSkipped], [0, 1]);
    // The server's log says which list, for whoever repairs it.
    const lines = logged.mock.calls.map(call => String(call.arguments[0]));
    logged.mock.restore();
    assert.equal(lines.some(line => line.includes('list: user:bob')), true);
    for (const [name, goes] of Object.entries(OTHERS)) {
      assert.equal(await goes(who, result), false, name);
    }

    await mend();
    letGo(other());
    await forget();
    assert.equal((await before.download()).status, 200);
    for (const [name, order] of Object.entries(orders)) {
      assert.equal((await order()).status, 200, name);
    }
    const again = await runServerUserMaintenance();
    assert.deepEqual([again.exportsWritten, again.exportsSkipped], [1, 0]);
  });
});

describe('a list that can’t be read', () => {
  const told = async (owner: string | null, admin = false) => {
    const { readServerNotices } = await import('../sqlite/server-notices');
    return readServerNotices({ owner, admin, sinceAt: 0 }).notices.filter(notice =>
      notice.key.startsWith('adult-')
    );
  };

  for (const gone of [false, true]) {
    it(`administrators are told whose it is, everyone else that there is one${gone ? ' (a deleted account’s)' : ''}`, async () => {
      const who = userOf('sign-in on');
      const result = await made(who);
      itsCopyHeld();
      if (gone) (await import('../auth/store')).deleteUser('bob');
      mock.method(console, 'error', () => {});
      await spoilTheOtherList();
      assert.equal((await backup(who, result)).status, 503);
      assert.equal((await backup(who, result)).status, 503);
      const [everyone, ...more] = await told('alice');
      assert.equal(more.length, 0);
      assert.equal(/bob/.test(JSON.stringify(everyone)), false);
      const forAdmins = (await told('an-admin', true)).filter(each => each.key !== everyone!.key);
      assert.equal(forAdmins.length, 1);
      const body = String(forAdmins[0]!.body);
      assert.equal(body.includes(gone ? 'deleted account' : 'the account “bob”'), true);
      assert.match(body, /wait for everyone\. Copy the whole data folder before/);
      assert.equal((await told(null)).length, 2, 'with sign-in off, the one user is told both');
      mock.restoreAll();
    });
  }

  it('a deleted account’s list', async () => {
    const who = userOf('sign-in on');
    const result = await made(who);
    assert.notEqual((await all(who, result)).length, 0);
    itsCopyHeld();
    (await import('../auth/store')).deleteUser('bob');
    await forget();
    assert.deepEqual(await all(who, result), []);
  });
});

describe('the exports, with a file known by its name', () => {
  it('say how many were left out, and write the rest', async () => {
    const who = userOf('sign-in on');
    const result = await made(who);
    const { upsertGalleryEntries } = await import('../sqlite/gallery');
    const row = { prompt: 'a street', status: 'completed', queuedAt: 1 };
    upsertGalleryEntries('alice', [
      {
        ...row,
        id: 'gone-one',
        promptId: 'job-gone',
        images: [{ filename: 'gone.png', subfolder: '', type: 'output' }],
      } as never,
    ]);
    const { recordAdultHeldFile } = await import('../sqlite/adult-held');
    other();
    recordAdultHeldFile(
      'bob',
      'a-record',
      { file: { filename: 'gone.png', subfolder: '', type: 'output' } },
      'withheld'
    );
    await forget();
    const { status, ordered } = await accountExport(who);
    assert.equal(status, 200);
    assert.equal(ordered.couldNotCheckLeftOut, 1);
    assert.match(String(ordered.message), /^1 could not be checked, so it was left out\.$/);
    const written = exported(who, String(ordered.filename));
    assert.equal(written.includes('gone-one'), false);
    assert.equal(written.includes(result.promptId), true);
    assert.equal((JSON.parse(written) as { couldNotCheckLeftOut?: number }).couldNotCheckLeftOut, 1);
  });
});

describe('a cloud upload that names more than one picture', () => {
  for (const held of [false, true]) {
    it(held ? 'one of them is held' : 'none is held', async () => {
      const who = userOf('sign-in on');
      const result = await made(who);
      const own = view((await upload(who, 'own.png', picture('its own'))).split(' ')[0]!, 'input');
      // Its own picture check has let that one go.
      await uploadedForCloud(who, own);
      await pictureCheckAnswers();
      if (held) itsCopyHeld();
      for (const more of [{ moreSourceUrls: [result.url] }, { originalRef: result.image }]) {
        const refused = await uploadedForCloud(who, own, more);
        assert.equal(refused?.status ?? 200, held ? 409 : 200, Object.keys(more)[0]);
        if (refused) assert.equal(/bob|b-take/.test(await refused.text()), false);
      }
    });
  }
});

describe('the identity lock saved from such a result', () => {
  for (const held of [false, true]) {
    it(held ? 'the picture is held' : 'the picture is not held', async () => {
      const who = userOf('sign-in on');
      const result = await made(who);
      const { linkIdentityLock } = await import('./kept-copy-server');
      const { persistIdentityFile } = await import('../gallery/media-store');
      const bytes = picture('a face');
      linkIdentityLock(who.userId, { url: result.url }, bytes);
      persistIdentityFile({ userId: who.userId, buffer: bytes, contentType: 'image/png' } as never);
      if (held) itsCopyHeld();
      await forget();
      const archived = await (await backup(who, result)).download();
      assert.equal(/identity\/[^"]*\0/.test(archived.text), !held);
      const cloud = await uploadedForCloud(who, '/api/gallery/media/identity');
      assert.equal(cloud === null, !held);
    });
  }
});

/** What a page is told of these addresses before it builds a file from them. */
async function pageAnswer(who: Who, urls: string[]) {
  const { POST } = await import('../../app/api/adult-check/held/route');
  const answer = await POST(
    new Request('http://castcut.test/api/adult-check/held', {
      method: 'POST',
      headers: { 'content-type': 'application/json', cookie: who.cookie ?? '' },
      body: JSON.stringify({ urls }),
    })
  );
  return { status: answer.status, body: (await answer.json()) as Record<string, unknown> };
}

describe('what a page is told before it builds a file', () => {
  for (const state of ['withheld', 'pending'] as const) {
    it(`names the address it sent, the other copy ${state}`, async () => {
      const who = userOf('sign-in on');
      const result = await made(who);
      itsCopyHeld(state);
      await forget();
      for (const url of [result.url, KEPT]) {
        assert.deepEqual(await pageAnswer(who, [url]), { status: 200, body: { held: [{ url }] } });
      }
    });
  }

  it('says that it could not be checked', async () => {
    const who = userOf('sign-in on');
    const result = await made(who);
    const { recordAdultHeldFile } = await import('../sqlite/adult-held');
    other();
    // A record that knows a name only, of a file on record for both accounts.
    const { recordComfyFileOwner } = await import('../sqlite/comfy-file-owners');
    recordComfyFileOwner(result.image, 'bob', 'output');
    recordAdultHeldFile('bob', 'a-record', { file: result.image }, 'withheld');
    await forget();
    const { url } = result;
    const { body } = await pageAnswer(who, [url, KEPT]);
    assert.deepEqual(
      body.held,
      [url, KEPT].map(each => ({ url: each, why: NOT_CHECKED_WHY }))
    );
    const { heldReasonOf, LeftOutTally } = await import('../gallery/page-export-held');
    const answer = { held: new Map([[url, NOT_CHECKED_WHY]]), checkNote: '' };
    const reason = heldReasonOf(answer, [url], { marksOnly: [url] });
    assert.ok(reason);
    const tally = new LeftOutTally();
    tally.add(reason);
    assert.equal(tally.message(), '1 item left out — it could not be checked.');
  });

  it('names a file of this account only until its own full check has passed', async () => {
    const who = userOf('sign-in on');
    const result = await made(who);
    const { recordAdultHeldFile } = await import('../sqlite/adult-held');
    other();
    recordAdultHeldFile('bob', 'a-record', { file: result.image }, 'withheld');
    const { nobodyInThem } = await import('./clean-stills-harness');
    await nobodyInThem();
    await forget();
    const urls = [result.url, KEPT];
    const { body } = await pageAnswer(who, [result.url]);
    assert.deepEqual(body.held, [{ url: result.url, why: UNTRACED_WAITING_WHY }]);
    await pictureCheckAnswers();
    assert.deepEqual((await pageAnswer(who, urls)).body, { held: [] });
  });

  it('is the same for another account’s picture', async () => {
    const who = userOf('sign-in on');
    const bob = other();
    const result = await made(bob);
    const urls = [result.url, KEPT];
    await pageAnswer(who, urls);
    await pictureCheckAnswers();
    const before = await Promise.all(urls.map(url => pageAnswer(who, [url])));
    withholdTake(bob, true, ['b-take.png']);
    await forget();
    // Its own account.
    assert.deepEqual((await pageAnswer(bob, urls)).body.held, urls.map(url => ({ url })));
    for (const [index, url] of urls.entries()) {
      const unread = { held: [{ url, why: UNTRACED_UNREAD_WHY }] };
      assert.deepEqual(before[index], { status: 200, body: unread }, `not held: ${url}`);
      assert.deepEqual(await pageAnswer(who, [url]), before[index], `held: ${url}`);
    }
  });

  it('is the same for an address no account here has a picture at', async () => {
    const who = userOf('sign-in on');
    other();
    const url = '/api/gallery/media/only-in-the-page?variant=original';
    const before = await pageAnswer(who, [url]);
    assert.deepEqual(before, { status: 200, body: { held: [] } });
    const { recordAdultHeldFile } = await import('../sqlite/adult-held');
    const file = { filename: 'b-take.png', subfolder: '', type: 'output' };
    recordAdultHeldFile('bob', 'only-in-the-page', { file }, 'withheld');
    await forget();
    assert.deepEqual(await pageAnswer(who, [url]), before);
  });

  it('is no answer while a list can’t be read', async () => {
    const who = userOf('sign-in on');
    const result = await made(who);
    itsCopyHeld();
    const mend = await spoilTheOtherList();
    assert.equal((await pageAnswer(who, [result.url])).status, 503);
    await mend();
    assert.equal((await pageAnswer(who, [result.url])).status, 200);
  });
});

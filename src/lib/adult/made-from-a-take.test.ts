/**
 * What was made from a take follows it: held as strictly, and let go again when the server passes
 * the take.
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, it, mock } from 'node:test';

mock.module('server-only', { defaultExport: {}, namedExports: {} });
mock.module('next/headers', { namedExports: { headers: async () => new Headers() } });

import { adultFileKey, type GalleryAdultCheckState } from '../gallery/adult-check';
import type { ComfyGalleryEntry } from '../gallery/comfyui-gallery-entry';
import { servicesAbsent } from '../server/absent-services-test-helper';
import { serverConfirmed } from './server-release-test-helper';

servicesAbsent();

const file = (name: string) => ({ filename: `${name}.png`, subfolder: '', type: 'output' });
const view = (name: string) =>
  `/api/comfyui/view?filename=${name}.png&subfolder=&type=output`;
type Extra = Partial<ComfyGalleryEntry> & { state?: GalleryAdultCheckState };
const take = (id: string, { state = 'passed', ...extra }: Extra = {}) =>
  ({
    id,
    promptId: `job-${id}`,
    prompt: 'private words',
    comfyUrl: 'http://127.0.0.1:8188',
    status: 'completed',
    queuedAt: 1,
    completedAt: 2,
    images: [file(id)],
    adultCheck: { state, at: 1 },
    ...extra,
  }) as ComfyGalleryEntry;
const adultKey = (name: string) => adultFileKey(file(name))!;
const from = (parent: string) => ({ parentGalleryEntryId: parent });
const film = (id: string, shot: Record<string, unknown>) =>
  take(id, {
    derivedKind: 'film',
    cutRecipe: { version: 1, shots: [{ title: 'Kitchen', ...shot }] },
  } as unknown as Extra);

let tempDir = '';
const saved = {
  PROMPT_DATA_DIR: process.env.PROMPT_DATA_DIR,
  PROMPT_AUTH_ENABLED: process.env.PROMPT_AUTH_ENABLED,
};
const load = async () => ({
  db: await import('../sqlite/studio-db'),
  gallery: await import('../sqlite/gallery'),
  held: await import('../sqlite/adult-held'),
  heldServer: await import('../gallery/adult-held-server'),
});
beforeEach(async () => {
  const m = await load();
  m.db.closeStudioDb();
  m.held.resetAdultHeldRegisterCache();
  tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'castcut-made-from-'));
  process.env.PROMPT_DATA_DIR = tempDir;
  delete process.env.PROMPT_AUTH_ENABLED;
});
afterEach(async () => {
  const m = await load();
  m.db.closeStudioDb();
  m.held.resetAdultHeldRegisterCache();
  for (const [key, value] of Object.entries(saved)) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
  fs.rmSync(tempDir, { recursive: true, force: true });
});

/** Rows as they are after the server confirmed every pass. */
async function stored(...rows: ComfyGalleryEntry[]) {
  const m = await load();
  m.gallery.upsertGalleryEntries('', rows);
  serverConfirmed('', ...rows.map(row => row.id));
  const refused = async (shot: { url?: string; entryId?: string; title?: string }) => {
    const response = await m.heldServer.refuseHeldShotsFor(null, [shot]);
    return response ? ((await response.json()) as { error: string }).error : null;
  };
  /** The server passes A: its row and every hold on it. */
  const pass = (id = 'A') => {
    // Its row says so (a page's own pass never takes a withheld mark off).
    m.db
      .getStudioDb()
      .prepare('UPDATE gallery_entries SET json = ? WHERE id = ?')
      .run(JSON.stringify(take(id)), id);
    m.held.noteGalleryRowsChanged();
    m.held.liftAdultHolds(null, [id], m.held.readAdultHeldRegister(null));
    serverConfirmed('', id);
  };
  const mark = (state: GalleryAdultCheckState, id = 'A') =>
    m.gallery.upsertGalleryEntries('', [take(id, { state })]);
  const state = (entryId: string) => m.held.adultHeldIndexForUser(null).state({ entryId });
  return { ...m, refused, pass, mark, state };
}

describe('B made from A, and A withheld', () => {
  const films: [string, Record<string, unknown>][] = [
    ['its entry', { entryId: 'B' }],
    ['its address only', { url: view('B') }],
    ['its kept copy’s address only', { url: '/api/gallery/media/B' }],
    ['a picture over a shot', { url: view('other'), pipUrl: view('B') }],
    ['a shot’s still only', { url: view('clip'), stillEntryId: 'job-B' }],
  ];
  for (const [name, shot] of films) {
    it(`a film entry that names B by ${name}`, async () => {
      const s = await stored(take('A'), take('B', from('A')), take('other'), film('F', shot));
      assert.equal(await s.refused({ entryId: 'F' }), null, 'before');
      s.mark('withheld');
      assert.ok(await s.refused({ entryId: 'F' }));
      assert.ok(await s.refused({ url: view('F') }), 'by its file');
      assert.equal(await s.refused({ entryId: 'other' }), null, 'what was not made from it goes');
      s.pass();
      assert.equal(await s.refused({ entryId: 'F' }), null, 'passed: it goes again');
    });
  }

  it('a tool’s file made from B, and a take made from that file', async () => {
    const s = await stored(take('A'), take('B', from('A')), take('C'), film('F', { url: view('C') }));
    const link = (source: string, name: string) =>
      s.held.recordAdultHeldDerived(null, { entryId: source }, [file(name)]);
    link('B', 'tool');
    s.held.recordAdultHeldDerived(null, { url: view('tool') }, [file('C')]);
    assert.equal(await s.refused({ url: view('tool') }), null, 'before');
    s.mark('withheld');
    assert.ok(await s.refused({ url: view('tool') }));
    assert.ok(await s.refused({ entryId: 'F' }), 'a film of a take of that file');
    // Linked after the hold was worked out.
    link('B', 'late');
    assert.ok(await s.refused({ url: view('late') }));
    s.pass();
    for (const name of ['tool', 'late', 'F']) assert.equal(await s.refused({ url: view(name) }), null);
  });

  for (const [name, hold] of [
    ['file', { k: ['f'] }],
    ['job', { k: [], p: 'job-A' }],
  ] as const) {
    it(`B itself, when A is held by its ${name} only`, async () => {
      const s = await stored(take('A'), take('B', from('A')), film('F', { url: view('B') }));
      const k = hold.k.map(() => adultKey('A'));
      s.held.raiseAdultHold(null, 'other-record', { ...('p' in hold ? { p: hold.p } : {}), k });
      assert.equal(s.state('B'), 'withheld');
      assert.equal(s.state('F'), 'withheld');
      s.held.liftAdultHolds(null, ['other-record'], s.held.readAdultHeldRegister(null));
      assert.equal(s.state('B'), null);
    });
  }

  it('a withheld file, another picture under its name now: what was made from it is held', async () => {
    // Which content the take had when B was made isn't known here: in doubt it stays in.
    const now = { state: 'passed' as const, at: 1, sha256: 'b'.repeat(64) };
    const s = await stored(take('A', { adultCheck: now }), take('B', from('A')));
    s.held.raiseAdultHold(null, 'old', { k: [adultKey('A')], h: 'a'.repeat(64) });
    assert.equal(s.state('B'), 'withheld');
  });

  it('takes that name each other: held together, and let go together', async () => {
    const s = await stored(take('A', from('C')), take('B', from('A')), take('C', from('B')));
    s.mark('withheld');
    for (const id of ['A', 'B', 'C']) assert.equal(s.state(id), 'withheld');
    s.pass();
    for (const id of ['A', 'B', 'C']) assert.equal(s.state(id), null);
  });
});

it('a source row that isn’t known just now: what was made from it waits', async () => {
  const s = await stored(take('A'), take('B', from('A')), film('F', { stillEntryId: 'job-A' }));
  s.db.getStudioDb().prepare("UPDATE gallery_entries SET json = '{broken' WHERE id = 'A'").run();
  s.held.noteGalleryRowsChanged();
  assert.deepEqual([s.state('B'), s.state('F')], ['pending', 'pending']);
});

it('an account’s own list: its takes follow a hold in the shared one, not another account’s', async () => {
  const m = await load();
  m.gallery.upsertGalleryEntries('', [take('A')]);
  m.gallery.upsertGalleryEntries('one', [take('B', from('A')), film('F', { url: view('B') })]);
  m.gallery.upsertGalleryEntries('two', [take('Z')]);
  serverConfirmed('', 'A');
  serverConfirmed('one', 'B', 'F');
  serverConfirmed('two', 'Z');
  m.gallery.upsertGalleryEntries('', [take('A', { state: 'withheld' })]);
  const of = (user: string, entryId: string) =>
    m.held.adultHeldIndexForUser(user).state({ entryId });
  assert.deepEqual([of('one', 'B'), of('one', 'F'), of('two', 'Z')], ['withheld', 'withheld', null]);
});

it('a tool’s file made from A by its entry, and A held by its file or its job only', async () => {
  for (const hold of [{ k: [adultKey('A')] }, { k: [], p: 'job-A' }]) {
    const s = await stored(take('A'));
    s.held.recordAdultHeldDerived(null, { entryId: 'A' }, [file('tool')]);
    assert.equal(await s.refused({ url: view('tool') }), null, 'before');
    s.held.raiseAdultHold(null, 'other-record', hold);
    assert.ok(await s.refused({ url: view('tool') }));
    s.held.liftAdultHolds(null, ['other-record'], s.held.readAdultHeldRegister(null));
    assert.equal(await s.refused({ url: view('tool') }), null, 'let go with it');
  }
});

it('a shared take held by its file only: an account’s results of it, by entry, are held', async () => {
  const m = await load();
  m.gallery.upsertGalleryEntries('', [take('A')]);
  m.gallery.upsertGalleryEntries('one', [take('B', from('A')), take('Z')]);
  serverConfirmed('', 'A');
  serverConfirmed('one', 'B', 'Z');
  m.held.recordAdultHeldDerived('one', { entryId: 'A' }, [file('tool')]);
  m.held.raiseAdultHold('', 'other-record', { k: [adultKey('A')] });
  const index = m.held.adultHeldIndexForUser('one');
  assert.equal(index.state({ entryId: 'B' }), 'withheld');
  assert.equal(index.state({ url: view('tool') }), 'withheld');
  assert.equal(index.state({ entryId: 'Z' }), null);
});

it('a hidden take: what was made from it is held as it is', async () => {
  for (const state of ['withheld', 'pending'] as const) {
    const s = await stored(take('A'), take('B', from('A')), film('F', { url: view('A') }), take('Z'));
    const row = JSON.stringify(take('A', { state }));
    s.db.getStudioDb().prepare("UPDATE gallery_entries SET json = ? WHERE id = 'A'").run(row);
    s.held.noteGalleryRowsChanged();
    assert.deepEqual(s.held.readAdultHeldRegister(null).entries, {}, 'no record');
    assert.deepEqual([s.state('B'), s.state('F'), s.state('Z')], [state, state, null]);
    s.pass();
    assert.deepEqual([s.state('B'), s.state('F')], [null, null]);
  }
});

it('one record id in two lists: every name, job and content of both counts', async () => {
  const m = await load();
  m.gallery.upsertGalleryEntries('one', [
    film('by-file', { url: view('X') }),
    film('by-job', { stillEntryId: 'job-X' }),
    take('Z'),
  ]);
  serverConfirmed('one', 'by-file', 'by-job', 'Z');
  const content = 'c'.repeat(64);
  m.held.recordAdultHeldDerived('one', { url: '/api/gallery/media/none', sha256: content }, [
    file('by-content'),
  ]);
  m.held.raiseAdultHold('one', 'same-id', { k: [adultKey('other')], p: 'job-other', h: 'a'.repeat(64) });
  m.held.raiseAdultHold('', 'same-id', { k: [adultKey('X')], p: 'job-X', h: content });
  const index = m.held.adultHeldIndexForUser('one');
  assert.deepEqual(
    [{ entryId: 'by-file' }, { entryId: 'by-job' }, { url: view('by-content') }, { entryId: 'Z' }].map(
      ref => index.state(ref)
    ),
    ['withheld', 'withheld', 'withheld', null]
  );
});

it('an old pass made from another: it still waits', async () => {
  const m = await load();
  const own = { state: 'passed' as const, at: 1, sha256: 'a'.repeat(64) };
  m.gallery.upsertGalleryEntries('', [take('A'), take('B', { ...from('A'), adultCheck: own })]);
  const ask = () =>
    m.held.adultHeldIndexForUser(null).state({ url: view('B'), sha256: 'b'.repeat(64) });
  assert.equal(ask(), 'pending');
  serverConfirmed('', 'A', 'B');
  assert.equal(ask(), null);
});

it('the links aren’t known just now: everything waits', async () => {
  const s = await stored(take('A'), take('B'));
  s.db
    .getStudioDb()
    .prepare('INSERT OR REPLACE INTO kv (scope, key, json, updated_at) VALUES (?, ?, ?, 1)')
    .run('global', s.held.ADULT_LINKS_KEY, '{broken');
  s.held.resetAdultHeldRegisterCache();
  assert.match((await s.refused({ entryId: 'B' })) ?? '', /could not be read/);
  assert.deepEqual(s.held.readAdultHeldRegister(null).entries, {}, 'no hold written for it');
});

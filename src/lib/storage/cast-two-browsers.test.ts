/**
 * One browser's real store and sync modules against the server's real merge (#644), with another
 * browser saving the same Cast in between.
 */
import assert from 'node:assert/strict';
import { after, before, beforeEach, describe, it } from 'node:test';
import type { CharacterRecord } from '../character/os';
import { mergeStudioExtrasPushWithEdits, withMergedRecordLists } from './record-list-sync';
import { installSyncTestBrowser, settleSync, type SyncTestServer } from './sync-test-browser';

let server: SyncTestServer;
let os: typeof import('../character/os');
let bases: typeof import('../character/cast-sync-bases');
let sync: typeof import('./sync');
let extras: typeof import('../app/studio-extras');
let storage: typeof import('./browser-storage');
let auto: typeof import('./auto-storage-sync');
let tray: typeof import('../app/system-tray-messages');

const ID = 'wren';
const KEY = 'comfy-prompt-characters-v1';
type Bio = NonNullable<CharacterRecord['bio']>;
const wren = (updatedAt: number, bio: Partial<Bio> = {}): CharacterRecord => ({
  id: ID,
  name: 'Wren',
  characterName: 'Wren',
  version: 1,
  updatedAt,
  bio: { name: 'Wren', look: 'ink coat', personality: 'dry', catchphrase: 'notes first', ...bio },
});
const here = () => os.getCharacter(ID)!;
const there = () =>
  (server.store.get('studio-extras') as { characters: CharacterRecord[] }).characters.find(
    entry => entry.id === ID
  )!;
const stored = () => os.readStore().syncBases ?? {};
const edit = (bio: Partial<Bio>) =>
  os.upsertCharacter({ ...here(), bio: { ...here().bio!, ...bio } });
const push = () => sync.syncNamespaceToServer('studio-extras', extras.collectStudioExtras());
/** Another browser, up to date with the server, saves a change of its own. */
const other = (change: (record: CharacterRecord) => CharacterRecord) => {
  const was = there();
  const { data } = mergeStudioExtrasPushWithEdits(
    { characters: [{ ...change(was), updatedAt: was.updatedAt + 5 }] },
    server.store.get('studio-extras') as object,
    { [ID]: [was] }
  );
  server.store.set('studio-extras', JSON.parse(JSON.stringify(data)));
};
const otherBio = (bio: Partial<Bio>) =>
  other(record => ({ ...record, bio: { ...record.bio!, ...bio } }));
const questions = () =>
  (bases.castSyncState().clashes[ID] ?? []).map(clash => [clash.path.join('.'), clash.value]);

before(async () => {
  server = installSyncTestBrowser({ merge: true });
  os = await import('../character/os');
  sync = await import('./sync');
  extras = await import('../app/studio-extras');
  bases = await import('../character/cast-sync-bases');
  storage = await import('./browser-storage');
  auto = await import('./auto-storage-sync');
  tray = await import('../app/system-tray-messages');
});
after(() => server.restore());

beforeEach(() => {
  server.onSaved.run = null;
  server.posts.length = 0;
  sync.resetServerStorageFingerprints();
  bases.resetCastSyncState();
  tray.clearSystemTrayMessages();
  const start = os.normalizeCharacterRecord(wren(1000));
  server.store.set('studio-extras', { characters: [start], updatedAt: 1000 });
  os.applySyncedCast({ characters: [start], characterRemovedIds: [], characterRemovedAt: {} });
});

describe('the starting version', () => {
  it('is the Cast before the first edit, whatever is edited after', () => {
    const start = here();
    edit({ personality: 'shy' });
    edit({ personality: 'loud' });
    assert.deepEqual(stored(), { [ID]: [start] });
  });

  it('isn’t kept for a save that changes nothing, a write from sync or a removed Cast', () => {
    os.upsertCharacter({ ...here(), updatedAt: 9_000 });
    assert.deepEqual(stored(), {});
    edit({ personality: 'shy' });
    os.applySyncedCast({ characters: [here()] });
    assert.deepEqual(stored(), {});
    edit({ personality: 'loud' });
    extras.applyStudioExtras({ updatedAt: 1, characters: [here()] });
    assert.deepEqual(stored(), {});
    edit({ personality: 'warm' });
    const removed = here();
    os.removeCharacter(ID);
    assert.deepEqual(stored(), {});
    os.restoreCharacterRecord(removed);
    assert.deepEqual(stored(), {});
  });

  it('is never part of the Cast that is synced, or of the data pushed', async () => {
    edit({ personality: 'shy' });
    assert.doesNotMatch(JSON.stringify(extras.collectStudioExtras()), /syncBases|castBases/);
    await push();
    assert.deepEqual(Object.keys(server.posts[0]!.castBases as object), [ID]);
    assert.doesNotMatch(JSON.stringify(server.posts[0]!.data), /syncBases|castBases/);
    assert.doesNotMatch(JSON.stringify([...server.store]), /syncBases|castBases/);
  });

  it('a store from before it, or with one that can’t be read, loads', () => {
    const raw = storage.readBrowserValue<object>(KEY)!;
    assert.equal('syncBases' in raw, false);
    storage.writeBrowserValue(KEY, { ...raw, syncBases: { [ID]: 'x', other: [null] } });
    assert.equal(here().bio?.personality, 'dry');
    assert.deepEqual(stored(), {});
  });
});

describe('two browsers, one Cast', () => {
  it('different fields: both kept, inside the bible too; this page says there is more', async () => {
    otherBio({ personality: 'warm' });
    edit({ catchphrase: 'tea first' });
    await push();
    assert.deepEqual(there().bio, { ...wren(0).bio, personality: 'warm', catchphrase: 'tea first' });
    assert.deepEqual(questions(), []);
    assert.deepEqual(stored(), {});
    // The open page keeps what it shows until it is loaded again.
    assert.equal(here().bio?.personality, 'dry');
    assert.deepEqual([...bases.castSyncState().newer], [ID]);
    extras.mergeServerRecordListsIntoLocal(server.store.get('studio-extras') as never);
    assert.deepEqual(here().bio, there().bio);
    assert.equal(bases.castSyncState().newer.size, 0);
  });

  it('the same field: neither is lost, asked once in the tray, and again on the next load', async () => {
    otherBio({ personality: 'warm' });
    edit({ personality: 'shy' });
    await push();
    assert.equal(there().bio?.personality, 'warm');
    assert.equal(here().bio?.personality, 'shy');
    assert.deepEqual(questions(), [['bio.personality', 'warm']]);
    edit({ catchphrase: 'tea first' });
    await push();
    assert.deepEqual(questions(), [['bio.personality', 'warm']]);
    assert.equal(there().bio?.catchphrase, 'tea first');
    const notices = tray.getSystemTrayMessages().filter(entry => entry.href?.endsWith(ID));
    assert.deepEqual(
      notices.map(entry => [entry.text, entry.actionLabel]),
      [['"Wren" was also changed in another browser. Choose what to keep.', 'Choose']]
    );
    // The page closes unanswered.
    bases.resetCastSyncState();
    extras.mergeServerRecordListsIntoLocal(server.store.get('studio-extras') as never);
    assert.equal(here().bio?.personality, 'shy');
    assert.deepEqual(questions(), [['bio.personality', 'warm']]);
  });

  it('“Keep this browser’s” puts mine on the server', async () => {
    otherBio({ personality: 'warm' });
    edit({ personality: 'shy' });
    await push();
    bases.answerCastClash(ID, bases.castSyncState().clashes[ID]![0]!, 'mine');
    assert.deepEqual(questions(), []);
    await push();
    assert.equal(there().bio?.personality, 'shy');
    assert.deepEqual(questions(), []);
    assert.deepEqual(stored(), {});
  });

  it('“Use the other one” takes the server’s here', async () => {
    otherBio({ personality: 'warm' });
    edit({ personality: 'shy' });
    await push();
    bases.answerCastClash(ID, bases.castSyncState().clashes[ID]![0]!, 'other');
    assert.equal(here().bio?.personality, 'warm');
    await push();
    assert.equal(there().bio?.personality, 'warm');
    assert.deepEqual(questions(), []);
    assert.deepEqual(stored(), {});
  });

  it('asks again when the server’s changed after the question', async () => {
    otherBio({ personality: 'warm' });
    edit({ personality: 'shy' });
    await push();
    otherBio({ personality: 'fierce' });
    bases.answerCastClash(ID, bases.castSyncState().clashes[ID]![0]!, 'mine');
    await push();
    assert.equal(there().bio?.personality, 'fierce');
    assert.deepEqual(questions(), [['bio.personality', 'fierce']]);
  });

  it('a lost answer, then another edit of the same text: no question about my own', async () => {
    edit({ personality: 'shy' });
    server.onSaved.run = () => {
      throw new TypeError('Failed to fetch');
    };
    assert.equal(await push(), false);
    server.onSaved.run = null;
    edit({ personality: 'loud' });
    await push();
    assert.equal(there().bio?.personality, 'loud');
    assert.deepEqual(questions(), []);
    assert.deepEqual(stored(), {});
  });

  it('an edit while the push is on its way starts from the copy sent', async () => {
    edit({ personality: 'shy' });
    server.onSaved.run = () => edit({ personality: 'loud' });
    await push();
    server.onSaved.run = null;
    assert.deepEqual(stored()[ID]!.map(base => base.bio?.personality), ['shy']);
    otherBio({ catchphrase: 'tea first' });
    await push();
    assert.deepEqual(questions(), []);
    assert.deepEqual([there().bio?.personality, there().bio?.catchphrase], ['loud', 'tea first']);
  });

  it('the bookkeeping isn’t a Cast update and schedules nothing', async () => {
    edit({ personality: 'shy' });
    let told = 0;
    const stop = os.subscribeCharacters(() => (told += 1));
    await push();
    stop();
    assert.equal(told, 0);
  });

  it('a server from before this answers without the Cast: the starting version stays', async () => {
    edit({ personality: 'shy' });
    const { answered } = bases.castPushCompanion(extras.collectStudioExtras());
    answered({ ok: true });
    assert.equal(stored()[ID]!.length, 2);
  });

  it('the whole startup: offline edits here and there, then a reload', async () => {
    otherBio({ personality: 'warm', look: 'red coat' });
    edit({ catchphrase: 'tea first', look: 'green coat' });
    // An edit made while the pull runs is kept as it is (withLocalWritesPreserved): this was before.
    await new Promise(resolve => setTimeout(resolve, 5));
    await auto.autoPullStorageIfEmpty();
    await settleSync();
    assert.deepEqual(here().bio, {
      name: 'Wren',
      look: 'green coat',
      personality: 'warm',
      catchphrase: 'tea first',
    });
    assert.deepEqual(questions(), [['bio.look', 'red coat']]);
    await push();
    assert.deepEqual(there().bio, {
      name: 'Wren',
      look: 'red coat',
      personality: 'warm',
      catchphrase: 'tea first',
    });
  });
});

describe('without a starting version', () => {
  it('the lists merge exactly as before, and a damaged one counts as none', () => {
    const a = { characters: [wren(5, { look: 'a' })], characterRemovedIds: ['x'] };
    const b = { characters: [wren(5, { look: 'b' }), { ...wren(9), id: 'rook' }] };
    const plain = withMergedRecordLists(a, b);
    assert.equal(plain.characters.find(entry => entry.id === ID)?.bio?.look, 'a');
    for (const broken of [undefined, null, 'x', [], { [ID]: 'x' }, { [ID]: [{ id: 'rook' }] }]) {
      assert.deepEqual(mergeStudioExtrasPushWithEdits(a, b, broken).data, plain);
    }
  });
});

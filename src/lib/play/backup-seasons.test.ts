/**
 * Export backup left out Short's seasons without a word, and restoring a file from a browser with
 * no film in progress cleared the progress here (#675). The app's real sections, as Castcut
 * registers them.
 */
import assert from 'node:assert/strict';
import { after, beforeEach, describe, it } from 'node:test';
import './features';
import { readBrowserValue, resetBrowserStorageCache, writeBrowserValue } from '../storage/browser-storage';
import {
  exportStudioBackup,
  importStudioBackup,
  parseStudioBackupFile,
} from '../storage/studio-backup';
import { cancelScheduledAutoPush } from '../storage/auto-storage-sync';
import { loadPlayCampaignState, savePlayCampaignState } from './campaign';
import { loadPlaySeriesStore, PLAY_SERIES_KEY, savePlaySeriesStore, type PlaySeries } from './series';

const g = globalThis as unknown as Record<string, unknown>;
const saved = { window: g.window, document: g.document, BroadcastChannel: g.BroadcastChannel };

function newBrowser(): void {
  // No other tabs here, and an open channel would keep the test process running.
  g.BroadcastChannel = undefined;
  const store = () => {
    const values = new Map<string, string>();
    return {
      getItem: (key: string) => values.get(key) ?? null,
      setItem: (key: string, value: string) => void values.set(key, value),
      removeItem: (key: string) => void values.delete(key),
      key: (index: number) => [...values.keys()][index] ?? null,
      get length() {
        return values.size;
      },
    };
  };
  g.window = {
    localStorage: store(),
    sessionStorage: store(),
    setTimeout: () => 0,
    clearTimeout: () => {},
    addEventListener: () => {},
    dispatchEvent: () => true,
    matchMedia: () => ({ matches: false, addEventListener: () => {}, removeEventListener: () => {} }),
  };
  const element = { dataset: {}, style: {}, setAttribute() {}, classList: { toggle() {}, add() {}, remove() {} } };
  g.document = { cookie: '', documentElement: element, addEventListener: () => {} };
  resetBrowserStorageCache();
}

const episode = (n: number, extra = {}) => ({
  id: `e${n}`,
  cutAt: n,
  filename: `film-${n}.mp4`,
  galleryEntryId: `g${n}`,
  ...extra,
});
const season = (id: string, extra: Partial<PlaySeries> = {}): PlaySeries => ({
  id,
  characterId: 'wren',
  title: `Season ${id}`,
  createdAt: 1,
  updatedAt: 1,
  episodes: [episode(1)],
  ...extra,
});
const put = (...series: PlaySeries[]) => savePlaySeriesStore({ version: 1, series });
const here = () => loadPlaySeriesStore().series;
const ids = () => here().map(entry => entry.id).sort();
/** The file, written and read back as a download is. */
const file = () => parseStudioBackupFile(JSON.stringify(exportStudioBackup()));

describe('a backup and Short’s seasons (#675)', () => {
  beforeEach(newBrowser);
  after(() => {
    cancelScheduledAutoPush();
    Object.assign(g, saved);
  });

  it('a new browser gets the seasons and the film progress from the file', () => {
    put(season('a', { closedAt: 5, stitchedEntryId: 'reel' }), season('b'));
    savePlayCampaignState({ version: 1, characterId: 'wren', stepIndex: 2, updatedAt: 5 });
    const was = here();
    const backup = file();
    newBrowser();
    assert.deepEqual(importStudioBackup(backup), []);
    assert.deepEqual(here(), was);
    assert.equal(loadPlayCampaignState()?.stepIndex, 2);
  });

  it('an older file, without seasons, leaves the ones here', () => {
    const { parts: _parts, ...older } = file() as unknown as Record<string, unknown>;
    put(season('a'));
    const was = here();
    importStudioBackup(parseStudioBackupFile(JSON.stringify(older)));
    assert.deepEqual(here(), was);
  });

  it('a file from a browser with none clears neither the seasons nor the film progress', () => {
    const none = file();
    put(season('a'));
    savePlayCampaignState({ version: 1, characterId: 'wren', stepIndex: 2, updatedAt: 5 });
    importStudioBackup(none);
    assert.deepEqual(ids(), ['a']);
    assert.equal(loadPlayCampaignState()?.stepIndex, 2);
  });

  it('a season only here stays, one only in the file is added', () => {
    put(season('file'));
    const backup = file();
    put(season('here'));
    importStudioBackup(backup);
    assert.deepEqual(ids(), ['file', 'here']);
  });

  it('the same season in both: every episode, and the title of the one changed last', () => {
    put(season('a', { title: 'Old', updatedAt: 1, episodes: [episode(1), episode(2)] }));
    const older = file();
    put(season('a', { title: 'New', updatedAt: 9, episodes: [episode(1, { theme: 'rain' }), episode(3)] }));
    const newer = file();

    importStudioBackup(older);
    const [mine] = here();
    assert.equal(mine!.title, 'New');
    assert.deepEqual(
      mine!.episodes.map(entry => [entry.id, entry.theme]),
      [
        ['e1', 'rain'],
        ['e2', undefined],
        ['e3', undefined],
      ]
    );
    // Restored twice: the same.
    importStudioBackup(older);
    assert.deepEqual(here(), [mine]);

    // The other way round, the file is the newer one.
    put(season('a', { title: 'Old', updatedAt: 1, episodes: [episode(1), episode(2)] }));
    importStudioBackup(newer);
    assert.deepEqual(here(), [mine]);
  });

  it('one film filed under two ids is one episode', () => {
    put(season('a', { episodes: [episode(1)] }));
    const backup = file();
    put(season('a', { episodes: [episode(1, { id: 'other' })] }));
    importStudioBackup(backup);
    assert.equal(here()[0]!.episodes.length, 1);
  });

  it('past the limits, everything here stays, and what was left out is said', () => {
    const many = (prefix: string, count: number) =>
      Array.from({ length: count }, (_, n) => season(`${prefix}${n}`, { createdAt: n }));
    put(...many('file', 4));
    const seasons = file();
    put(...many('here', 22));
    const said = importStudioBackup(seasons);
    assert.equal(here().length, 24);
    assert.equal(ids().filter(id => id.startsWith('here')).length, 22);
    assert.deepEqual(
      ids().filter(id => id.startsWith('file')),
      ['file2', 'file3'],
      'the newest of the file’s'
    );
    assert.deepEqual(said, [
      '2 seasons from the file weren’t added: Short keeps 24, and the ones here stay.',
    ]);

    const episodes = (from: number, count: number) =>
      Array.from({ length: count }, (_, n) => episode(from + n));
    put(season('a', { episodes: episodes(100, 3) }));
    const more = file();
    put(season('a', { episodes: episodes(1, 38) }));
    assert.deepEqual(importStudioBackup(more), [
      '1 episode from the file wasn’t added: a season keeps 40, and the ones here stay.',
    ]);
    const kept = here()[0]!.episodes.map(entry => entry.cutAt);
    assert.deepEqual(kept, [...Array.from({ length: 38 }, (_, n) => n + 1), 101, 102]);
  });

  it('seasons that can’t be read in a file change nothing', () => {
    put(season('a'));
    const was = here();
    for (const playSeries of [null, 'x', { version: 2 }, { version: 1, series: [null, { id: 3 }] }]) {
      importStudioBackup({ ...file(), parts: { playSeries } } as never);
      assert.deepEqual(here(), was);
    }
    importStudioBackup({ ...file(), parts: 'x' } as never);
    assert.deepEqual(here(), was);
  });

  it('stays a version 5 file, with nothing new in what is sent to the server', () => {
    put(season('a'));
    const backup = file();
    assert.equal(backup.version, 5);
    assert.equal(JSON.stringify((backup as { extras?: unknown }).extras).includes('Season a'), false);
    assert.ok(readBrowserValue(PLAY_SERIES_KEY));
    writeBrowserValue(PLAY_SERIES_KEY, null);
  });
});

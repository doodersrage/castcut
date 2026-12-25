/**
 * The pictures, clips and film of a Short's season (#691): once the board moved on, nothing said
 * they were used, so the Gallery's cap and Archive & purge could take them. The app's real
 * sources, as Castcut registers them.
 */
import assert from 'node:assert/strict';
import { after, before, describe, it } from 'node:test';
import './features';
import { capGalleryEntriesForLocalStorage } from '../gallery/cap';
import type { ComfyGalleryEntry } from '../gallery/comfyui-gallery-entry';
import {
  collectGalleryProtectedEntryIds,
  collectGalleryReferencedEntryIds,
  galleryEntryIsReferenced,
  galleryReferenceTokens,
  partitionGalleryForArchivePurge,
} from '../gallery/protected-ids';
import { galleryUsageIndex } from '../gallery/usage';
import {
  galleryNotUsedEntries,
  galleryRemovePlanFrom,
  refreshGalleryUsage,
} from '../gallery/usage-client';
import { cancelScheduledAutoPush } from '../storage/auto-storage-sync';
import { resetBrowserStorageCache } from '../storage/browser-storage';
import { reopenEpisodeDayPatch } from '../day/episode-snapshot';
import { productionReferenceValues } from './gallery-references';
import { playGalleryUseRecords } from './gallery-usage';
import { savePlaySeriesStore } from './series';

const entry = (id: string, at: number, extra: Partial<ComfyGalleryEntry> = {}) =>
  ({
    id,
    promptId: `job-${id}`,
    prompt: id,
    status: 'completed',
    queuedAt: at,
    completedAt: at,
    images: [{ filename: `${id}.png`, subfolder: '', type: 'output' }],
    ...extra,
  }) as ComfyGalleryEntry;

/** Oldest first: what the season uses is what a clean-up would take first. */
const entries = [
  entry('poster', 1),
  entry('still', 2),
  entry('clip', 3),
  entry('episode-film', 4, { derivedKind: 'film' }),
  entry('reel', 5, { derivedKind: 'film' }),
  entry('loose', 6),
];
const ofSeason = ['clip', 'episode-film', 'poster', 'still'];

const g = globalThis as unknown as Record<string, unknown>;
const saved = { window: g.window, document: g.document, fetch: g.fetch, bc: g.BroadcastChannel };

describe('a Short’s season uses its pictures (#691)', () => {
  before(() => {
    const values = new Map<string, string>();
    const storage = {
      getItem: (key: string) => values.get(key) ?? null,
      setItem: (key: string, value: string) => void values.set(key, value),
      removeItem: (key: string) => void values.delete(key),
      key: (index: number) => [...values.keys()][index] ?? null,
      get length() {
        return values.size;
      },
    };
    g.BroadcastChannel = undefined;
    g.window = {
      localStorage: storage,
      sessionStorage: storage,
      setTimeout: () => 0,
      clearTimeout: () => {},
      addEventListener: () => {},
      dispatchEvent: () => true,
    };
    g.document = { cookie: '', addEventListener: () => {} };
    resetBrowserStorageCache();
    // The board has moved on: only the season names these.
    savePlaySeriesStore({
      version: 1,
      series: [
        {
          id: 's1',
          characterId: 'wren',
          title: 'Wren · Season 1',
          createdAt: 1,
          updatedAt: 1,
          stitchedEntryId: 'reel',
          episodes: [
            {
              id: 'e1',
              cutAt: 1,
              filename: 'loose.png',
              galleryEntryId: 'episode-film',
              posterUrl: '/api/comfyui/view?filename=poster.png&type=output',
              day: {
                slots: [],
                stills: [
                  {
                    slotId: 'morning',
                    promptId: 'job-still',
                    status: 'completed',
                    imageUrl: '/api/gallery/media/still',
                    clipPromptId: 'job-clip',
                    clipUrl: '/api/gallery/media/clip',
                    clipStatus: 'completed',
                  },
                ],
              },
            },
          ],
        },
      ],
    });
  });
  after(() => {
    cancelScheduledAutoPush();
    Object.assign(g, { window: saved.window, document: saved.document, fetch: saved.fetch });
    g.BroadcastChannel = saved.bc;
  });

  const ids = (list: Iterable<{ id: string }>) => [...list].map(item => item.id).sort();

  it('they count as used by the film, so they keep their graph', () => {
    assert.deepEqual([...collectGalleryReferencedEntryIds(entries)].sort(), ofSeason);
  });

  it('Archive & purge leaves them', () => {
    const { protected: kept, purgeable } = partitionGalleryForArchivePurge(entries, []);
    assert.deepEqual(ids(kept), ofSeason);
    assert.deepEqual(ids(purgeable), ['loose', 'reel']);
  });

  it('the Gallery’s size limit takes another file first', () => {
    const { evicted } = capGalleryEntriesForLocalStorage(
      entries,
      4,
      collectGalleryProtectedEntryIds(entries, [])
    );
    assert.deepEqual(ids(evicted), ['loose', 'reel']);
  });

  it('removing one by hand names the season, and it isn’t listed as not used', async () => {
    // The server's answer: seasons never reach it, so it knows of no use.
    g.fetch = async () => Response.json({ available: true, complete: true, records: [] });
    const answer = await refreshGalleryUsage();
    const plan = galleryRemovePlanFrom([entries[1]!, entries[5]!], answer);
    assert.equal(plan.kind, 'used');
    assert.deepEqual(plan.kind === 'used' && plan.used.map(item => [item.entry.id, item.uses]), [
      [
        'still',
        [
          {
            kind: 'reference',
            label: 'Wren · Season 1, episode 1',
            href: '/characters/wren?media=films',
          },
        ],
      ],
    ]);
    assert.deepEqual(ids(galleryNotUsedEntries(entries, answer)), ['loose']);
  });
});

describe('the short kept aside by "Open this short again" (#691)', () => {
  // As the Cast page opens an episode: the short on the board is put aside, not dropped.
  const day = reopenEpisodeDayPatch({
    day: {
      slots: [],
      stills: [
        {
          slotId: 'morning',
          promptId: 'job-still',
          status: 'completed',
          imageUrl: '/api/gallery/media/still',
          clipPromptId: 'job-clip',
          clipUrl: '/api/gallery/media/clip',
          clipStatus: 'completed',
        },
      ],
    },
    castId: 'wren',
    activeCastId: 'wren',
    snapshot: { slots: [], stills: [] },
    label: 'Wren · Season 1, episode 1',
    now: 1,
  });

  it('its pictures and clips stay through the clean-ups', () => {
    const tokens = galleryReferenceTokens(productionReferenceValues({ day }));
    assert.deepEqual(
      entries.filter(item => galleryEntryIsReferenced(item, tokens)).map(item => item.id),
      ['still', 'clip']
    );
  });

  it('removing one by hand names it', () => {
    const records = playGalleryUseRecords({ settings: { tools: { day } }, extras: null });
    const uses = galleryUsageIndex(entries, records);
    assert.deepEqual([...uses.keys()].sort(), ['clip', 'still']);
    assert.deepEqual(uses.get('still'), [
      { kind: 'reference', label: 'The short kept aside', href: '/day?character=wren' },
    ]);
  });
});

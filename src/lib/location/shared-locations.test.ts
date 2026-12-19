/**
 * Cast item 4, PR 1b (read first, no data): a Cast member's own home and workplace, once they are
 * Locations she owns, are hers. They are not listed, offered, searched or matched by name as
 * ordinary Locations, and a change on her Places gives the Cast record the say again. Nothing
 * makes such a Location yet (that is the import, a later release), so each test uses fixture
 * records; each fails without this change.
 */
import assert from 'node:assert/strict';
import { afterEach, beforeEach, describe, it } from 'node:test';
import { readFileSync } from 'node:fs';
import { resetBrowserStorageCache, writeBrowserValue } from '../storage/browser-storage';
import { getCharacter, upsertCharacter } from '../character/os';
import { castWithPlace, resolveCastPlace } from '../cast/places';
import { castPlaceRefusal, changeCastPlace } from '../cast/place-writes';
import { resolvePlaces } from '../day/script-cast';
import { searchProduction } from '../play/production-search';
import { matchScore } from '../search/global-search';
import {
  LOCATIONS_STORAGE_KEY,
  loadLocations,
  locationForPlace,
  locationFromSetting,
  sharedLocations,
  type LocationRecord,
} from './records';

function installWindow() {
  const storage = new Map<string, string>();
  const original = (globalThis as { window?: unknown }).window;
  (globalThis as { window?: unknown }).window = {
    localStorage: {
      getItem: (key: string) => storage.get(key) ?? null,
      setItem: (key: string, value: string) => void storage.set(key, value),
      removeItem: (key: string) => void storage.delete(key),
      get length() {
        return storage.size;
      },
      key: (index: number) => [...storage.keys()][index] ?? null,
    },
    dispatchEvent: () => true,
    addEventListener: () => undefined,
    removeEventListener: () => undefined,
    setTimeout: globalThis.setTimeout.bind(globalThis),
    clearTimeout: globalThis.clearTimeout.bind(globalThis),
  };
  return () => {
    (globalThis as { window?: unknown }).window = original;
  };
}

const CAFE: LocationRecord = {
  id: 'loc-cafe',
  name: 'Corner café',
  setting: 'INT',
  look: 'green tiled counter',
  aliases: [],
  createdAt: 1,
};
/** Her home, as the import will write it: named after her design. */
const HERS: LocationRecord = {
  id: 'loc-home-cast-wren',
  name: 'Brick loft',
  setting: 'INT',
  look: 'white-painted brick walls, honey oak floorboards',
  aliases: [],
  createdAt: 2,
  castId: 'cast-wren',
  kind: 'home',
  rooms: { kitchen: 'sage-green cabinets' },
};
/** A home whose Cast was removed: an ordinary Location again (owner, 2026-12-10). */
const ORPHAN: LocationRecord = {
  ...HERS,
  id: 'loc-home-cast-gone',
  name: 'Bright Scandi flat',
  castId: 'cast-gone',
};
const ALL = [CAFE, HERS, ORPHAN];

describe('sharedLocations: her own places are not listed (Cast item 4)', () => {
  it('leaves out a Location whose Cast is on the Cast, keeps the rest in order', () => {
    assert.deepEqual(
      sharedLocations(ALL, ['cast-wren', 'cast-other']).map(entry => entry.id),
      ['loc-cafe', 'loc-home-cast-gone']
    );
  });

  it('keeps one whose Cast was removed, and the one a shot is already set in', () => {
    assert.deepEqual(
      sharedLocations(ALL, []).map(entry => entry.id),
      ALL.map(entry => entry.id)
    );
    assert.deepEqual(
      sharedLocations(ALL, ['cast-wren'], HERS.id).map(entry => entry.id),
      ALL.map(entry => entry.id)
    );
  });

  it('a new place from a photo may take a name only her own home has', () => {
    const shared = sharedLocations(ALL, ['cast-wren']);
    assert.equal(locationFromSetting('brick loft, morning', 'x.png', shared).name, 'Brick loft');
    assert.equal(locationFromSetting('corner café', 'x.png', shared).name, 'Corner café 2');
  });
});

describe('name matching skips her own places (Cast item 4, question A)', () => {
  it('a script place called as her design matches nothing, as before', () => {
    assert.equal(locationForPlace('Brick loft', ALL), undefined);
    assert.equal(locationForPlace('the brick loft', [HERS]), undefined);
    assert.equal(locationForPlace('corner cafe', ALL)?.id, 'loc-cafe');
  });

  it("Script's place reading is the same with or without her Location", () => {
    const places = ['BRICK LOFT', 'KITCHEN', 'CORNER CAFE', 'BRIGHT SCANDI FLAT'];
    assert.deepEqual(resolvePlaces(places, undefined, ALL), resolvePlaces(places, undefined, [CAFE]));
  });
});

describe('the wiring of every list, picker and search', () => {
  // The components need a React tree; this checks each one filters through the helper, and the
  // helper's behaviour is tested above.
  const read = (file: string) => readFileSync(new URL(`../../${file}`, import.meta.url), 'utf8');
  const cases: Array<[string, RegExp]> = [
    ['components/location/LocationsSection.tsx', /useSharedLocations\(useLocations\(\)\)/],
    [
      'components/day-planner/DaySlotEditor.tsx',
      /useSharedLocations\(locations \?\? \[\], slot\.locationId\)[\s\S]*listedLocations\.map/,
    ],
    ['components/day-planner/SceneScriptParts.tsx', /listedFor\(place\.locationId\)\.map/],
    [
      'components/day-planner/SettingPhotoField.tsx',
      /locationFromSetting\(slot\.location, kept\.photo, taken\)/,
    ],
    ['hooks/useProductionNext.ts', /useSharedLocations\(useLocations\(\)\)/],
  ];
  for (const [file, wired] of cases) {
    it(file, () => assert.match(read(file), wired));
  }
});

describe('with a browser store', () => {
  let restore: () => void;
  beforeEach(() => {
    restore = installWindow();
    resetBrowserStorageCache();
  });
  afterEach(() => {
    resetBrowserStorageCache();
    restore();
  });

  const seed = () => {
    upsertCharacter({
      id: 'cast-wren',
      name: 'Wren Shared',
      version: 1,
      updatedAt: 1,
      places: { home: { design: 'scandi' } },
    } as Parameters<typeof upsertCharacter>[0]);
    writeBrowserValue(LOCATIONS_STORAGE_KEY, ALL);
  };

  it('search finds ordinary Locations and an orphaned home, never her own home', () => {
    seed();
    const groups = (query: string) =>
      searchProduction(query, matchScore)
        .filter(result => result.group === 'Locations')
        .map(result => result.label);
    assert.deepEqual(groups('brick'), []);
    assert.deepEqual(groups('scandi'), ['Bright Scandi flat']);
    assert.deepEqual(groups('corner'), ['Corner café']);
  });

  it('a change on her Places saves the Cast record, then her Location (PR 2: both kept)', () => {
    seed();
    assert.equal(resolveCastPlace(getCharacter('cast-wren'), 'home', loadLocations())?.label, 'Brick loft');
    const result = changeCastPlace(
      'cast-wren',
      'home',
      record => castWithPlace(record, 'home', { design: 'old-flat' }),
      []
    );
    assert.deepEqual(result.character?.places, { home: { design: 'old-flat' } });
    assert.deepEqual(
      loadLocations().map(entry => [entry.id, entry.name]),
      [
        ['loc-cafe', 'Corner café'],
        ['loc-home-cast-wren', 'Cozy old flat'],
        ['loc-home-cast-gone', 'Bright Scandi flat'],
      ]
    );
    // Her Location and the Cast record say the same: the edit shows.
    assert.equal(
      resolveCastPlace(getCharacter('cast-wren'), 'home', loadLocations())?.label,
      'Cozy old flat'
    );
  });

  it('refused, with nothing saved, while a Scene is set in her Location', () => {
    seed();
    let saved = false;
    const result = changeCastPlace(
      'cast-wren',
      'home',
      record => {
        saved = true;
        return castWithPlace(record, 'home', { off: true });
      },
      [{ name: '2A KITCHEN', slot: { locationId: HERS.id } }]
    );
    assert.deepEqual(result, { refusedBy: ['2A KITCHEN'] });
    // The change was worked out, but nothing was saved.
    assert.equal(saved, true);
    assert.deepEqual(getCharacter('cast-wren')?.places, { home: { design: 'scandi' } });
    assert.equal(loadLocations().length, 3);
    assert.equal(
      castPlaceRefusal(result.refusedBy!, true),
      'Not turned off: 2A KITCHEN is set here. Set it somewhere else first.'
    );
    assert.equal(
      castPlaceRefusal(['1A', '3B'], false),
      'Not changed: 1A, 3B are set here. Set them somewhere else first.'
    );
  });

  it('Off without a Location of her own: the Cast record alone', () => {
    seed();
    const result = changeCastPlace(
      'cast-wren',
      'work',
      record => castWithPlace(record, 'work', { off: true }),
      []
    );
    assert.deepEqual(result.character?.places, { home: { design: 'scandi' }, work: { off: true } });
    assert.equal(loadLocations().length, 3);
  });
});

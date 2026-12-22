import assert from 'node:assert/strict';
import { afterEach, beforeEach, describe, it } from 'node:test';
import { resetBrowserStorageCache } from '../storage/browser-storage';
import { mergeRecordList, recordListSpec } from '../storage/record-list-sync';
import {
  LOCATIONS_LIMIT,
  deleteLocation,
  loadLocations,
  locationForPlace,
  locationFromSetting,
  normalizeLocation,
  normalizeLocations,
  placeKey,
  replaceLocations,
  restoreLocationPhoto,
  saveLocation,
  shotPlacePhoto,
  withLocation,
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

const cafe = {
  id: 'loc-cafe',
  name: 'Corner café',
  setting: 'INT' as const,
  look: 'green tiled counter, brass espresso machine, chalkboard menu, round marble tables',
  aliases: ['cafe', 'The Café'],
};

describe('location records (M8 T1)', () => {
  let restore: () => void = () => {};
  beforeEach(() => {
    restore = installWindow();
    resetBrowserStorageCache();
  });
  afterEach(() => restore());

  it('keeps a record: tidy words, place names as keys, inside unless outdoors', () => {
    const location = normalizeLocation({
      ...cafe,
      name: '  Corner   café ',
      setting: 'somewhere',
      aliases: ['cafe', 'The Café', '', 'CAFE', 42],
      createdAt: 5,
    });
    assert.deepEqual(location, {
      id: 'loc-cafe',
      name: 'Corner café',
      setting: 'INT',
      look: cafe.look,
      aliases: ['cafe'],
      createdAt: 5,
    });
    assert.equal(normalizeLocation({ id: 'x', name: ' ' }), null, 'no name');
    assert.equal(normalizeLocation({ name: 'Bar' }), null, 'no id');
    assert.equal(normalizeLocation({ ...cafe, setting: 'EXT' })?.setting, 'EXT');
    assert.equal(placeKey('  The CAFÉ, downtown! '), 'cafe downtown');
  });

  it('a list keeps each id once, within the limit', () => {
    const many = Array.from({ length: LOCATIONS_LIMIT + 5 }, (_, index) => ({
      id: `loc-${index}`,
      name: `Place ${index}`,
    }));
    assert.equal(normalizeLocations(many).length, LOCATIONS_LIMIT);
    assert.deepEqual(
      normalizeLocations([cafe, { ...cafe, name: 'Another' }, null]).map(entry => entry.name),
      ['Corner café']
    );
    assert.deepEqual(normalizeLocations('nope'), []);
  });

  it('saves, edits in place (keeping when it was made), and finds one by a script place', () => {
    const saved = saveLocation(cafe, 100);
    assert.equal(saved?.createdAt, 100);
    saveLocation({ id: 'loc-bar', name: 'Hotel bar', look: 'dark wood' }, 200);
    const edited = saveLocation({ ...cafe, look: 'blue tiles' }, 300);
    assert.equal(edited?.createdAt, 100);
    assert.deepEqual(
      loadLocations().map(entry => [entry.id, entry.look]),
      [
        ['loc-cafe', 'blue tiles'],
        ['loc-bar', 'dark wood'],
      ]
    );
    assert.equal(saveLocation({ id: 'loc-x', name: '' }), null);
    const all = loadLocations();
    assert.equal(locationForPlace('THE CAFE', all)?.id, 'loc-cafe', 'an alias');
    assert.equal(locationForPlace('corner café', all)?.id, 'loc-cafe', 'its name');
    assert.equal(locationForPlace('hotel bar', all)?.id, 'loc-bar');
    assert.equal(locationForPlace('library', all), undefined);
    assert.equal(locationForPlace('', all), undefined);
  });

  it('refuses to delete a location a Scene is set in, and says which', () => {
    saveLocation(cafe);
    const scenes = [
      { name: '6A CAFE', slot: { locationId: 'loc-cafe' } },
      { name: '7A CAFE', slot: { locationId: 'loc-cafe' } },
      { name: '1A KITCHEN', slot: {} },
    ];
    assert.deepEqual(deleteLocation('loc-cafe', scenes), {
      deleted: false,
      usedBy: ['6A CAFE', '7A CAFE'],
    });
    assert.equal(loadLocations().length, 1);
    assert.deepEqual(deleteLocation('loc-cafe', scenes.slice(2)), { deleted: true, usedBy: [] });
    assert.deepEqual(loadLocations(), []);
    assert.deepEqual(deleteLocation('loc-cafe', []), { deleted: false, usedBy: [] });
  });

  it('adds its look to a Setting, once; its name leads when there are no words (M8 T2)', () => {
    const location = { name: 'Corner café', look: 'green tiled counter, brass espresso machine' };
    assert.equal(
      withLocation('at the counter by the window.', location),
      'at the counter by the window, at Corner café: green tiled counter, brass espresso machine'
    );
    assert.equal(
      withLocation('', location),
      'Corner café: green tiled counter, brass espresso machine'
    );
    const once = withLocation('at the counter', location);
    assert.equal(withLocation(once, location), once);
    assert.equal(withLocation('at the counter', { ...location, look: ' ' }), 'at the counter');
  });

  it('reads a synced copy, dropping what is not a location', () => {
    replaceLocations([cafe, { id: 'bad' }, 'x']);
    assert.deepEqual(
      loadLocations().map(entry => entry.id),
      ['loc-cafe']
    );
    replaceLocations('not a list');
    assert.equal(loadLocations().length, 1);
  });

  it('merges across devices per record: the newer edit wins, a deleted one stays gone', () => {
    const spec = recordListSpec('locations');
    const phone = [
      { ...cafe, look: 'phone edit', updatedAt: 9 },
      { id: 'loc-bar', name: 'Hotel bar', updatedAt: 2 },
    ];
    const desk = [
      { ...cafe, look: 'desk edit', updatedAt: 5 },
      { id: 'loc-park', name: 'The park', updatedAt: 3 },
    ];
    const merged = mergeRecordList(spec, phone, desk, { 'loc-park': 8 }) as Array<{
      id: string;
      look?: string;
    }>;
    assert.deepEqual(merged.map(entry => entry.id).sort(), ['loc-bar', 'loc-cafe']);
    assert.equal(merged.find(entry => entry.id === 'loc-cafe')?.look, 'phone edit');
  });
});

describe('a photo added beside a Setting', () => {
  it('becomes a location named from the Setting, outdoors when its words say so', () => {
    const made = locationFromSetting('sunlit café terrace, late afternoon', 'p.png', [], 1);
    assert.equal(made.name, 'Sunlit café terrace');
    assert.equal(made.setting, 'EXT');
    assert.equal(made.look, '');
    assert.equal(made.photo, 'p.png');
    assert.equal(locationFromSetting('her small kitchen at night', 'p.png', []).setting, 'INT');
    // A name taken gets a number; no words, a plain name.
    assert.equal(
      locationFromSetting('Kitchen', 'p.png', [{ name: 'kitchen' }, { name: 'Kitchen 2' }]).name,
      'Kitchen 3'
    );
    assert.equal(locationFromSetting('  ', 'p.png', []).name, 'Place from a photo');
  });

  it('is the shot’s place photo; the Cast’s room only when the shot has no location', () => {
    const cafe = { id: 'loc-1', name: 'Cafe', setting: 'INT' as const, look: '', aliases: [], photo: 'cafe.png', createdAt: 1 };
    const beach = { ...cafe, id: 'loc-2', name: 'Beach', setting: 'EXT' as const, photo: 'beach.png' };
    const bare = { ...cafe, id: 'loc-3', photo: undefined };
    const home = () => ({ filename: 'living-room.png' });
    assert.deepEqual(shotPlacePhoto('loc-1', [cafe], home), { filename: 'cafe.png', locationName: 'Cafe' });
    assert.deepEqual(shotPlacePhoto(undefined, [cafe], home), { filename: 'living-room.png' });
    // Set somewhere with no photo: none — never a room of her home instead.
    assert.equal(shotPlacePhoto('loc-3', [bare], home), null);
    assert.equal(shotPlacePhoto('loc-gone', [], home), null);
    // "The room shown in Image N" prompts: not an outdoor place.
    assert.equal(shotPlacePhoto('loc-2', [beach], home, { indoorsOnly: true }), null);
    assert.deepEqual(shotPlacePhoto('loc-2', [beach], home)?.filename, 'beach.png');
  });
});

describe('restoreLocationPhoto (Remove picture Undo)', () => {
  let restore: () => void = () => {};
  beforeEach(() => {
    restore = installWindow();
    resetBrowserStorageCache();
  });
  afterEach(() => restore());

  it('puts the picture back and keeps a name or look edited since', () => {
    saveLocation({ ...cafe, photo: 'cafe.png' });
    saveLocation({ ...loadLocations()[0]!, photo: undefined });
    saveLocation({ ...loadLocations()[0]!, name: 'The new café', look: 'all white now' });
    assert.equal(restoreLocationPhoto(cafe.id, 'cafe.png'), 'restored');
    const back = loadLocations()[0]!;
    assert.equal(back.photo, 'cafe.png');
    assert.equal(back.name, 'The new café');
    assert.equal(back.look, 'all white now');
  });

  it('keeps a new picture added since, and does not bring a deleted location back', () => {
    saveLocation({ ...cafe, photo: 'new.png' });
    assert.equal(restoreLocationPhoto(cafe.id, 'old.png'), 'replaced');
    assert.equal(loadLocations()[0]!.photo, 'new.png');
    deleteLocation(cafe.id, []);
    assert.equal(restoreLocationPhoto(cafe.id, 'old.png'), 'gone');
    assert.equal(loadLocations().length, 0);
  });
});

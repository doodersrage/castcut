/**
 * Location records (M8 T1, ROADMAP §5.3): a place the film goes back to — the corner café, her
 * sister's flat — described once and named by every shot set there, so the engine draws the same
 * room each time instead of a new one from a word (V3 and T5: both café shots, both library shots
 * were different rooms). A record has a fixed look in words (as a Cast's home design does,
 * cast/places.ts), the script place names it answers to, and optionally a picture of it.
 *
 * Kept in browser storage and synced in studio-extras as `locations`, merged per record across
 * devices like the other record lists (record-list-sync.ts). A Cast's home and workplace stay
 * where they are (Cast → Places); a location is for everywhere else.
 */
import {
  BROWSER_STORAGE_HEALTH_EVENT,
  readBrowserValue,
  writeBrowserValue,
} from '@/lib/storage/browser-storage';
import { recordListSpec } from '../storage/record-list-sync';
import { trackRecordListWrite } from '../storage/record-tombstones';

export const LOCATIONS_STORAGE_KEY = 'castcut-locations-v1';
export const LOCATIONS_CHANGED_EVENT = 'castcut-locations-changed';
export const LOCATIONS_LIMIT = 200;
export const LOCATION_NAME_MAX = 80;
export const LOCATION_LOOK_MAX = 600;
export const LOCATION_ALIAS_MAX = 60;
export const LOCATION_ALIASES_LIMIT = 12;

export type LocationSetting = 'INT' | 'EXT';

/** A Cast member's own place (Cast item 4): her home or her workplace. */
export type LocationOwnedKind = 'home' | 'work';

/** The rooms an owned home or workplace can describe (cast/places.ts HomeRoom and WorkRoom). */
export const LOCATION_ROOMS: readonly string[] = [
  'bedroom',
  'bathroom',
  'kitchen',
  'living room',
  'hallway',
  'balcony',
  'desk',
  'meeting room',
];
export const LOCATION_ROOM_WORDS_MAX = 300;

export type LocationRecord = {
  id: string;
  name: string;
  /** Inside or outdoors. */
  setting: LocationSetting;
  /** What every shot of it shares: walls, floor, windows, the pieces that make it this place. */
  look: string;
  /** Script place names it answers to ("corner cafe", "the cafe"), lower case. */
  aliases: string[];
  /** Its picture, a ComfyUI input file (a render of the empty place, or the user's photo). */
  photo?: string;
  createdAt: number;
  /** Last edit (record-list-sync: the newest copy wins across devices). */
  updatedAt?: number;
  /**
   * Cast item 4 (read first, written by a later release): the Cast member whose own place this
   * is. An id that is not on the Cast means no owner; nothing is rewritten when a Cast goes.
   */
  castId?: string;
  /** Which of her places it is: her home or her workplace. */
  kind?: LocationOwnedKind;
  /** Each room's own pieces ("kitchen" → "sage-green cabinets…"), as a home design has them. */
  rooms?: Record<string, string>;
  /** A photo per room ("kitchen" → a ComfyUI input file), as the Cast's room photos are kept. */
  roomPhotos?: Record<string, string>;
};

const text = (value: unknown, max: number) =>
  typeof value === 'string' ? value.replace(/\s+/g, ' ').trim().slice(0, max) : '';

/** A place name as aliases are matched: lower case, no article, no punctuation. */
export function placeKey(name: string | null | undefined): string {
  return (name ?? '')
    .toLowerCase()
    .normalize('NFKD')
    .replace(/[̀-ͯ]/g, '')
    .replace(/[^a-z0-9 ]+/g, ' ')
    .replace(/\b(the|a|an)\b/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

export function newLocationId(now = Date.now()): string {
  return `loc-${now.toString(36)}${Math.random().toString(36).slice(2, 6)}`;
}

/** A room map (words or photos) from untrusted input: known rooms only, empty ones dropped. */
function roomMap(raw: unknown, max: number): Record<string, string> | undefined {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return undefined;
  const out: Record<string, string> = {};
  for (const room of LOCATION_ROOMS) {
    const value = text((raw as Record<string, unknown>)[room], max);
    if (value) out[room] = value;
  }
  return Object.keys(out).length ? out : undefined;
}

/** The owner fields, only those present and valid (a record without them is left as it was). */
function ownedFields(
  entry: Record<string, unknown>
): Pick<LocationRecord, 'castId' | 'kind' | 'rooms' | 'roomPhotos'> {
  const castId = text(entry.castId, 120);
  const kind = entry.kind === 'home' || entry.kind === 'work' ? entry.kind : undefined;
  const rooms = roomMap(entry.rooms, LOCATION_ROOM_WORDS_MAX);
  const roomPhotos = roomMap(entry.roomPhotos, 240);
  return {
    ...(castId ? { castId } : {}),
    ...(kind ? { kind } : {}),
    ...(rooms ? { rooms } : {}),
    ...(roomPhotos ? { roomPhotos } : {}),
  };
}

export function normalizeLocation(raw: unknown): LocationRecord | null {
  if (!raw || typeof raw !== 'object') return null;
  const entry = raw as Record<string, unknown>;
  const id = text(entry.id, 80);
  const name = text(entry.name, LOCATION_NAME_MAX);
  if (!id || !name) return null;
  const aliases = [
    ...new Set(
      (Array.isArray(entry.aliases) ? entry.aliases : [])
        .map(alias => placeKey(text(alias, LOCATION_ALIAS_MAX)))
        .filter(Boolean)
    ),
  ].slice(0, LOCATION_ALIASES_LIMIT);
  const photo = text(entry.photo, 240);
  const createdAt =
    typeof entry.createdAt === 'number' && Number.isFinite(entry.createdAt)
      ? entry.createdAt
      : Date.now();
  return {
    id,
    name,
    setting: entry.setting === 'EXT' ? 'EXT' : 'INT',
    look: text(entry.look, LOCATION_LOOK_MAX),
    aliases,
    ...(photo ? { photo } : {}),
    createdAt,
    ...(typeof entry.updatedAt === 'number' && Number.isFinite(entry.updatedAt)
      ? { updatedAt: entry.updatedAt }
      : {}),
    ...ownedFields(entry),
  };
}

/**
 * Her own home or workplace among the Locations (Cast item 4): the first owned by this Cast id
 * with that kind. None today: until a later release moves Cast Places here, every Cast's place
 * is read from the Cast record (cast/places.ts), as before.
 */
export function ownedLocation(
  castId: string | null | undefined,
  kind: LocationOwnedKind,
  locations: readonly LocationRecord[] | null | undefined
): LocationRecord | undefined {
  const id = castId?.trim();
  if (!id || !locations?.length) return undefined;
  return locations.find(location => location.castId === id && location.kind === kind);
}

/**
 * The Locations to list, pick from and search (Cast item 4): every one except a Cast member's own
 * home or workplace while she is still on the Cast. Hers are hers, reached through her home and
 * work (cast/places.ts), never offered for another Cast's shot. One whose Cast was removed (an
 * unknown castId) is an ordinary Location again and stays. `keepId`: the one a shot is already
 * set in, kept so a picker still shows it. Lookups by id keep the full list.
 */
export function sharedLocations(
  locations: readonly LocationRecord[],
  castIds: Iterable<string>,
  keepId?: string | null
): LocationRecord[] {
  const owners = new Set([...castIds].map(id => id.trim()).filter(Boolean));
  const keep = keepId?.trim();
  return locations.filter(
    location => !location.castId || !owners.has(location.castId) || location.id === keep
  );
}

/** Records from storage or sync: valid ones, each id once (the first kept), within the limit. */
export function normalizeLocations(raw: unknown): LocationRecord[] {
  if (!Array.isArray(raw)) return [];
  const seen = new Set<string>();
  const out: LocationRecord[] = [];
  for (const entry of raw) {
    const location = normalizeLocation(entry);
    if (!location || seen.has(location.id)) continue;
    seen.add(location.id);
    out.push(location);
    if (out.length >= LOCATIONS_LIMIT) break;
  }
  return out;
}

export function loadLocations(): LocationRecord[] {
  if (typeof window === 'undefined') return [];
  try {
    return normalizeLocations(readBrowserValue<unknown>(LOCATIONS_STORAGE_KEY));
  } catch {
    return [];
  }
}

function writeAll(entries: LocationRecord[], options: { fromSync?: boolean } = {}): void {
  const limited = entries.slice(0, LOCATIONS_LIMIT);
  const next = options.fromSync
    ? limited
    : trackRecordListWrite(recordListSpec('locations'), loadLocations(), limited);
  if (typeof window === 'undefined') return;
  try {
    writeBrowserValue(LOCATIONS_STORAGE_KEY, next);
    window.dispatchEvent(new Event(LOCATIONS_CHANGED_EVENT));
  } catch {
    /* quota / private mode */
  }
}

/** Add a location, or replace the one with its id. Null when it isn't valid (no name). */
export function saveLocation(
  input: Omit<LocationRecord, 'createdAt' | 'aliases' | 'setting' | 'look'> &
    Partial<Pick<LocationRecord, 'createdAt' | 'aliases' | 'setting' | 'look'>>,
  now = Date.now()
): LocationRecord | null {
  const all = loadLocations();
  const previous = all.find(entry => entry.id === input.id);
  const location = normalizeLocation({
    ...previous,
    ...input,
    createdAt: previous?.createdAt ?? input.createdAt ?? now,
  });
  if (!location) return null;
  writeAll(
    previous ? all.map(entry => (entry.id === location.id ? location : entry)) : [...all, location]
  );
  return location;
}

/**
 * Undo for Remove picture: puts `photo` back on the location as it is now, so a name, look or
 * other edit made since stays. "gone" when the location was deleted since (it is not brought
 * back); "replaced" when it has another picture since (that one is kept).
 */
export function restoreLocationPhoto(
  id: string,
  photo: string,
  now = Date.now()
): 'restored' | 'present' | 'replaced' | 'gone' {
  const current = loadLocations().find(entry => entry.id === id);
  if (!current) return 'gone';
  if (current.photo === photo) return 'present';
  if (current.photo) return 'replaced';
  return saveLocation({ ...current, photo }, now) ? 'restored' : 'gone';
}

/**
 * A picture that took a while (rendered or uploaded) goes onto the location as it is stored now,
 * so what was edited meanwhile stays. "gone" when it was deleted meanwhile (it is not brought
 * back). For a rendered one, `over` is the location the render started from: "replaced" when it
 * has got another picture since, which stays. A photo the user picked always goes on.
 */
export function keepLocationPhoto(
  id: string,
  photo: string,
  over?: Pick<LocationRecord, 'photo'>
): 'kept' | 'replaced' | 'gone' {
  const current = loadLocations().find(entry => entry.id === id);
  if (!current) return 'gone';
  if (over && current.photo && current.photo !== over.photo) return 'replaced';
  return saveLocation({ ...current, photo }) ? 'kept' : 'gone';
}

/** What uses a location: the Scenes whose shot is set there (by name, for the refusal). */
export function locationUsers(
  id: string,
  scenes: ReadonlyArray<{ name: string; slot?: { locationId?: string } | null }>
): string[] {
  return scenes.filter(scene => scene.slot?.locationId === id).map(scene => scene.name);
}

/**
 * Delete a location — refused while a Scene uses it (its shot would lose its place without
 * saying so). Returns the Scenes in the way, empty when it was deleted.
 */
export function deleteLocation(
  id: string,
  scenes: Parameters<typeof locationUsers>[1]
): { deleted: boolean; usedBy: string[] } {
  const usedBy = locationUsers(id, scenes);
  if (usedBy.length) return { deleted: false, usedBy };
  const all = loadLocations();
  if (!all.some(entry => entry.id === id)) return { deleted: false, usedBy: [] };
  writeAll(all.filter(entry => entry.id !== id));
  return { deleted: true, usedBy: [] };
}

/** The location a script place name answers to (its name or one of its aliases), if any. */
export function locationForPlace(
  place: string | null | undefined,
  locations: readonly LocationRecord[]
): LocationRecord | undefined {
  const key = placeKey(place);
  if (!key) return undefined;
  // A Cast member's own home or workplace is never matched by name: a script place called
  // "Brick loft" matched nothing before her places became Locations, and still doesn't (her home
  // is reached as 'home' / 'work').
  return locations.find(
    location =>
      !location.castId && (placeKey(location.name) === key || location.aliases.includes(key))
  );
}

/**
 * The Setting with its location's look, as a Cast's home is added to a room of it (cast/places.ts
 * `withCastPlace`): "at the counter by the window, at Corner café: green tiled counter, brass
 * espresso machine". No words of its own: "Corner café: …". No look: the Setting as it is.
 */
export function withLocation(
  setting: string | null | undefined,
  location: Pick<LocationRecord, 'name' | 'look'>
): string {
  const words = setting?.trim() ?? '';
  const look = location.look.trim();
  if (!look) return words || location.name;
  if (!words) return `${location.name}: ${look}`;
  const head = `at ${location.name}:`;
  if (words.includes(head)) return words;
  return `${words.replace(/[.\s]+$/, '')}, ${head} ${look}`;
}

/** Server pull (studio-extras). */
export function replaceLocations(entries: unknown): void {
  if (!Array.isArray(entries)) return;
  writeAll(normalizeLocations(entries), { fromSync: true });
}

export function subscribeLocations(onChange: () => void): () => void {
  if (typeof window === 'undefined') return () => {};
  const handler = () => onChange();
  window.addEventListener(LOCATIONS_CHANGED_EVENT, handler);
  window.addEventListener('storage', handler);
  window.addEventListener(BROWSER_STORAGE_HEALTH_EVENT, handler);
  return () => {
    window.removeEventListener(LOCATIONS_CHANGED_EVENT, handler);
    window.removeEventListener('storage', handler);
    window.removeEventListener(BROWSER_STORAGE_HEALTH_EVENT, handler);
  };
}

/** Words that put a Setting outdoors (a new location's INT/EXT, which the user can change). */
const OUTDOOR_WORDS =
  /\b(beach|sea|shore|street|park|garden|terrace|balcony|rooftop|roof|pool|forest|woods|field|meadow|mountain|lake|river|outdoors?|outside|courtyard|patio|deck|yard|harbou?r|pier|dock|desert|trail|square|market)\b/i;

/**
 * A new location for a photo added beside a Setting (Day and Scene): named by the Setting's first
 * phrase ("sunlit café terrace, late afternoon" → "Sunlit café terrace"), with no look of its own —
 * the Setting's words already say it, and the photo shows it. A name already taken gets a number.
 */
export function locationFromSetting(
  setting: string | null | undefined,
  photo: string,
  taken: readonly Pick<LocationRecord, 'name'>[],
  now = Date.now()
): Omit<LocationRecord, 'createdAt' | 'aliases' | 'look'> & { look: string } {
  const words = (setting ?? '').replace(/\s+/g, ' ').trim();
  const phrase = words
    .split(/[,.;:—–(]/)[0]!
    .trim()
    .slice(0, LOCATION_NAME_MAX - 6);
  const base = phrase ? phrase[0]!.toUpperCase() + phrase.slice(1) : 'Place from a photo';
  const names = new Set(taken.map(entry => placeKey(entry.name)));
  let name = base;
  for (let n = 2; names.has(placeKey(name)); n += 1) name = `${base} ${n}`;
  return {
    id: newLocationId(now),
    name,
    setting: OUTDOOR_WORDS.test(words) ? 'EXT' : 'INT',
    look: '',
    photo,
  };
}

/**
 * The photo of the place a shot is set in: its location's when it is set in one (none when that
 * location has no photo — never a room of the Cast's home instead), else the Cast's room photo
 * (`castPhoto`). `indoorsOnly`: the prompts that say "the room shown in Image N" (adult and
 * group stills) skip an outdoor location's photo.
 */
export function shotPlacePhoto(
  locationId: string | null | undefined,
  locations: readonly LocationRecord[],
  castPhoto: () => { filename: string } | null,
  options: { indoorsOnly?: boolean } = {}
): { filename: string; locationName?: string } | null {
  const id = locationId?.trim();
  if (!id) return castPhoto();
  const location = locations.find(entry => entry.id === id);
  if (!location?.photo) return null;
  if (options.indoorsOnly && location.setting === 'EXT') return null;
  return { filename: location.photo, locationName: location.name };
}

/** Whether a place photo has anyone in it (the duo-still-check counts: a body or a face). */
export function photoShowsPeople(counts: {
  people?: number | null;
  faces?: number | null;
}): boolean {
  return (counts.people ?? 0) > 0 || (counts.faces ?? 0) > 0;
}

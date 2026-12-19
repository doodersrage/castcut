/**
 * Cast item 4, PR 2: a Cast member's home and workplace (Cast → Places, kept on her Cast record)
 * as Locations she owns. Pure: the conversion, the check that it reads back the same, and the
 * plan of what the one-time import creates (cast/place-import-client.ts runs it in the browser;
 * scripts/locations-import-dry-run.mts counts it on a copy of an install's data).
 *
 * Only a place that was changed, or has room photos, becomes a Location (owner, 2026-12-10): one
 * left unset keeps the design picked from her id, worked out as before. A place turned off has
 * none: her own Location always wins over "off" (cast/places.ts resolveCastPlace).
 *
 * The Cast record is never rewritten: it keeps `places` and `placePhotos` as the way back, and
 * the Cast page writes both from now on.
 */
import {
  HOME_ROOM_NAMES,
  WORK_ROOM_NAMES,
  castPlacePhotoFor,
  normalizeCastPlaces,
  resolveCastPlace,
  withCastPlace,
  type CastPlaceKind,
  type CastPlaces,
} from './places';
import {
  LOCATIONS_LIMIT,
  normalizeLocation,
  ownedLocation,
  type LocationRecord,
} from '../location/records';

/** The longest Location id kept (records.ts normalizeLocation cuts ids at 80). */
export const LOCATION_ID_MAX = 80;

/** Her home's or workplace's fixed id: the same on every device, so the sync merges them. */
export function ownedLocationId(castId: string, kind: CastPlaceKind): string {
  return `loc-${kind}-${castId.trim()}`;
}

type CastLike = {
  id?: string;
  places?: CastPlaces | unknown;
  placePhotos?: Record<string, string> | unknown;
};

export type CastPlaceSkip =
  /** Turned off: no Location (hers would win over "off"). */
  | 'off'
  /** She already owns one of that kind. */
  | 'alreadyOwned'
  /** Its fixed id was deleted before (a deletion record): not made again. */
  | 'deletedBefore'
  /** The Locations list is full. */
  | 'limit'
  /** `loc-<kind>-<castId>` would be longer than an id may be; never cut short. */
  | 'idTooLong'
  /** It would not read back byte for byte the same (or a room photo it can't carry). */
  | 'mismatch'
  /** Made, but writing it failed (the import's run only). */
  | 'notSaved';

const roomsOf = (kind: CastPlaceKind): readonly string[] =>
  kind === 'home' ? HOME_ROOM_NAMES : WORK_ROOM_NAMES;

/** Settings that read as each room of her home or workplace (cast/places.ts placeRoomOfSetting). */
const PROBES: Record<CastPlaceKind, readonly string[]> = {
  home: [
    'sunlit bedroom',
    'bathroom, steam on the mirror',
    'warm kitchen with a pot on the stove',
    'living room sofa',
    'hallway by the coat hooks',
    'balcony at dusk',
    'at home',
  ],
  work: ['open-plan office', 'meeting room with a whiteboard', 'office kitchen'],
};

const PROBE_LEADS = ['woman', 'man'] as const;

/** Her photo keys of one kind ("home:kitchen"), with their trimmed file names. */
function photosOfKind(cast: CastLike, kind: CastPlaceKind): Array<[string, string]> {
  const photos = cast.placePhotos;
  if (!photos || typeof photos !== 'object' || Array.isArray(photos)) return [];
  return Object.entries(photos as Record<string, unknown>).flatMap(([key, value]) =>
    key.startsWith(`${kind}:`) && typeof value === 'string' && value.trim()
      ? [[key.slice(kind.length + 1), value.trim()] as [string, string]]
      : []
  );
}

/** A Cast as the readers take it (its places through their normaliser). */
function readable(cast: CastLike): {
  id?: string;
  places?: CastPlaces;
  placePhotos?: Record<string, string>;
} {
  const photos = cast.placePhotos;
  return {
    id: typeof cast.id === 'string' ? cast.id : undefined,
    places: normalizeCastPlaces(cast.places),
    placePhotos:
      photos && typeof photos === 'object' && !Array.isArray(photos)
        ? (Object.fromEntries(
            Object.entries(photos as Record<string, unknown>).filter(
              ([, value]) => typeof value === 'string'
            )
          ) as Record<string, string>)
        : undefined,
  };
}

/** Keys in a fixed order, so two room maps compare by what they say. */
const sortedJson = (value: unknown) =>
  JSON.stringify(value, (_key, entry: unknown) =>
    entry && typeof entry === 'object' && !Array.isArray(entry)
      ? Object.fromEntries(
          Object.entries(entry as Record<string, unknown>).sort(([a], [b]) => a.localeCompare(b))
        )
      : entry
  );

/**
 * Whether every reader gives the same with her Location as with her Cast record alone: the place
 * (label, look, rooms), its words on a Setting in each room (woman and man lead), and the room
 * photo picked there.
 */
export function castPlaceReadsSame(
  cast: CastLike,
  kind: CastPlaceKind,
  location: LocationRecord
): boolean {
  const entry = readable(cast);
  const owned = [location];
  if (
    sortedJson(resolveCastPlace(entry, kind)) !== sortedJson(resolveCastPlace(entry, kind, owned))
  ) {
    return false;
  }
  return PROBES[kind].every(
    setting =>
      PROBE_LEADS.every(
        lead => withCastPlace(setting, entry, lead) === withCastPlace(setting, entry, lead, owned)
      ) &&
      JSON.stringify(castPlacePhotoFor(entry, setting)) ===
        JSON.stringify(castPlacePhotoFor(entry, setting, owned))
  );
}

/**
 * Her home or workplace as a Location she owns: named as the Cast page names it (a design's label,
 * "Own description"), its look and rooms, and her room photos of that kind. Null when there is
 * nothing to carry (left unset, no photos); a skip when it can't or mustn't be one.
 */
export function castPlaceAsLocation(
  cast: CastLike,
  kind: CastPlaceKind,
  now: number
): { location: LocationRecord } | { skip: CastPlaceSkip } | null {
  const entry = readable(cast);
  const castId = entry.id?.trim();
  if (!castId) return null;
  const choice = entry.places?.[kind];
  const photos = photosOfKind(cast, kind);
  if (choice && 'off' in choice) return { skip: 'off' };
  if (!choice && photos.length === 0) return null;
  const id = ownedLocationId(castId, kind);
  if (id.length > LOCATION_ID_MAX || castId.length > 120) return { skip: 'idTooLong' };
  // A photo of a room this place doesn't have can't be carried: the place stays on the Cast.
  if (photos.some(([room]) => !roomsOf(kind).includes(room))) return { skip: 'mismatch' };
  const resolved = resolveCastPlace(entry, kind);
  if (!resolved) return { skip: 'off' };
  const location = normalizeLocation({
    id,
    name: resolved.label,
    setting: 'INT',
    look: resolved.style,
    aliases: [],
    createdAt: now,
    updatedAt: now,
    castId,
    kind,
    rooms: Object.fromEntries(
      roomsOf(kind).flatMap(room => (resolved.rooms[room] ? [[room, resolved.rooms[room]]] : []))
    ),
    ...(photos.length ? { roomPhotos: Object.fromEntries(photos) } : {}),
  });
  if (
    !location ||
    location.id !== id ||
    photos.some(([room, file]) => location.roomPhotos?.[room] !== file) ||
    !castPlaceReadsSame(cast, kind, location)
  ) {
    return { skip: 'mismatch' };
  }
  return { location };
}

export type CastPlaceImportCounts = {
  /** Locations made: homes, workplaces, and the room photos they carry. */
  created: { home: number; work: number; roomPhotos: number };
  /** Places not made into a Location, by why (each one stays on the Cast record). */
  skipped: Record<CastPlaceSkip, number>;
};

export function emptyImportCounts(): CastPlaceImportCounts {
  return {
    created: { home: 0, work: 0, roomPhotos: 0 },
    skipped: {
      off: 0,
      alreadyOwned: 0,
      deletedBefore: 0,
      limit: 0,
      idTooLong: 0,
      mismatch: 0,
      notSaved: 0,
    },
  };
}

/**
 * What the import makes: for each Cast still on the Cast, her home and workplace that were
 * changed or have photos, unless she owns one of that kind already, its id was deleted, the list
 * is full, or it would not read back the same. Safe to run again (it makes nothing twice).
 */
export function planCastPlaceImport(input: {
  characters: readonly CastLike[];
  removedIds?: readonly string[];
  locations: readonly LocationRecord[];
  /** Deleted Location ids (record tombstones' `locations`): id → when. */
  deleted?: Record<string, number> | null;
  now: number;
}): { create: LocationRecord[]; counts: CastPlaceImportCounts } {
  const counts = emptyImportCounts();
  const removed = new Set((input.removedIds ?? []).map(id => id.trim()));
  const deleted = input.deleted ?? {};
  const create: LocationRecord[] = [];
  let total = input.locations.length;
  const seen = new Set<string>();
  for (const cast of input.characters) {
    const castId = typeof cast.id === 'string' ? cast.id.trim() : '';
    if (!castId || removed.has(castId) || seen.has(castId)) continue;
    seen.add(castId);
    for (const kind of ['home', 'work'] as const) {
      const made = castPlaceAsLocation(cast, kind, input.now);
      if (!made) continue;
      if ('skip' in made) {
        counts.skipped[made.skip] += 1;
        continue;
      }
      const { location } = made;
      if (
        ownedLocation(castId, kind, input.locations) ||
        input.locations.some(l => l.id === location.id)
      ) {
        counts.skipped.alreadyOwned += 1;
        continue;
      }
      if (Object.prototype.hasOwnProperty.call(deleted, location.id)) {
        counts.skipped.deletedBefore += 1;
        continue;
      }
      if (total >= LOCATIONS_LIMIT) {
        counts.skipped.limit += 1;
        continue;
      }
      total += 1;
      create.push(location);
      counts.created[kind] += 1;
      counts.created.roomPhotos += Object.keys(location.roomPhotos ?? {}).length;
    }
  }
  return { create, counts };
}

/** How many places a count says were left on the Cast for a reason the user should know. */
export function importProblems(counts: CastPlaceImportCounts): number {
  const { limit, idTooLong, mismatch, notSaved } = counts.skipped;
  return limit + idTooLong + mismatch + notSaved;
}

/** The import's report in words, for the notification (null when there is nothing to say). */
export function importReport(
  counts: CastPlaceImportCounts
): { title: string; body: string } | null {
  const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;
  const { home, work } = counts.created;
  const problems = importProblems(counts);
  if (!home && !work && !problems) return null;
  const parts: string[] = [];
  if (home || work) {
    const which = [
      home ? plural(home, 'home', 'homes') : '',
      work ? plural(work, 'workplace', 'workplaces') : '',
    ]
      .filter(Boolean)
      .join(' and ');
    const one = home + work === 1;
    parts.push(
      `${which} from Cast → Places ${one ? 'is' : 'are'} now kept as ${one ? 'a Location' : 'Locations'} too. ${one ? 'It stays' : 'They stay'} on the Cast page, where ${one ? 'it is' : 'they are'} still edited, and stills come out as before.`
    );
  }
  if (problems) {
    const why = [
      counts.skipped.mismatch
        ? `${plural(counts.skipped.mismatch, 'would', 'would')} not have come out the same`
        : '',
      counts.skipped.limit ? `${counts.skipped.limit} didn't fit: the Locations list is full` : '',
      counts.skipped.idTooLong
        ? `${counts.skipped.idTooLong} belong${counts.skipped.idTooLong === 1 ? 's' : ''} to a Cast member whose id is too long`
        : '',
      counts.skipped.notSaved ? `${counts.skipped.notSaved} couldn't be saved` : '',
    ].filter(Boolean);
    parts.push(
      `${plural(problems, 'place stays', 'places stay')} on the Cast page as before (${why.join('; ')}).`
    );
  }
  return {
    title:
      home || work ? 'Homes and workplaces are now Locations' : 'Homes and workplaces not moved',
    body: parts.join(' '),
  };
}

'use client';

import { useEffect, useMemo, useState } from 'react';
import { loadCharacters, subscribeCharacters } from '@/lib/character/os';
import {
  loadLocations,
  sharedLocations,
  subscribeLocations,
  type LocationRecord,
} from '@/lib/location/records';

/** The location records, kept current (M8). Empty on the server render; read after mount. */
export function useLocations(): LocationRecord[] {
  const [locations, setLocations] = useState<LocationRecord[]>([]);
  useEffect(() => {
    const read = () => setLocations(loadLocations());
    read();
    return subscribeLocations(read);
  }, []);
  return locations;
}

/** The ids on the Cast, kept current. Empty on the server render; read after mount. */
export function useCastIds(): string[] {
  const [ids, setIds] = useState<string[]>([]);
  useEffect(() => {
    const read = () =>
      setIds(previous => {
        const next = loadCharacters().map(character => character.id);
        return next.join('\n') === previous.join('\n') ? previous : next;
      });
    read();
    return subscribeCharacters(read);
  }, []);
  return ids;
}

/**
 * `locations` as a list, picker or search shows them (Cast item 4): a Cast member's own home and
 * workplace left out while she is on the Cast (records.ts sharedLocations).
 */
export function useSharedLocations(
  locations: readonly LocationRecord[],
  keepId?: string | null
): LocationRecord[] {
  const castIds = useCastIds();
  return useMemo(() => sharedLocations(locations, castIds, keepId), [castIds, keepId, locations]);
}

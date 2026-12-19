/**
 * Cast → Places writes (Cast item 4, PR 2): a change on the Cast page (a design, own words, off,
 * a room photo) is saved on the Cast record first, as before, and then on her own Location of
 * that kind — made on her first change, kept in step after. Both hold the same place: a build
 * from before reads the Cast record, this one reads her Location first, and they agree.
 *
 * Turned off (or back to the design picked from her id, with no photos): no Location, as the
 * import makes none, so hers is removed. Refused, with nothing saved anywhere, while a Scene's
 * shot is set in it (as deleting a Location is).
 */
import { getCharacter, upsertCharacter, type CharacterRecord } from '../character/os';
import {
  deleteLocation,
  loadLocations,
  locationUsers,
  ownedLocation,
  saveLocation,
} from '../location/records';
import { castPlaceAsLocation } from './place-import';
import type { CastPlaceKind } from './places';

type Scenes = Parameters<typeof locationUsers>[1];

/** The stores a change writes (a test swaps one for a failing one). */
export type CastPlaceStores = {
  upsertCharacter: typeof upsertCharacter;
  saveLocation: typeof saveLocation;
  deleteLocation: typeof deleteLocation;
};

const STORES: CastPlaceStores = { upsertCharacter, saveLocation, deleteLocation };

/**
 * Apply `change` to her Cast record and her own Location of that kind. `refusedBy`: the Scenes
 * set in her Location, when the change would remove it (nothing saved). Throws when a write
 * fails (the Cast record is written first); the caller says the change wasn't saved.
 */
export function changeCastPlace(
  castId: string,
  kind: CastPlaceKind,
  change: (character: CharacterRecord) => CharacterRecord,
  scenes: Scenes,
  options: { now?: number; stores?: Partial<CastPlaceStores> } = {}
): { character?: CharacterRecord; refusedBy?: string[] } {
  const stores = { ...STORES, ...options.stores };
  const character = getCharacter(castId.trim());
  if (!character) return {};
  const now = options.now ?? Date.now();
  const next = change(character);
  const owned = ownedLocation(character.id, kind, loadLocations());
  const made = castPlaceAsLocation(next, kind, now);
  const location = made && 'location' in made ? made.location : null;
  if (owned && !location) {
    const usedBy = locationUsers(owned.id, scenes);
    if (usedBy.length) return { refusedBy: usedBy };
  }
  stores.upsertCharacter(next);
  const saved = getCharacter(character.id);
  if (!saved) throw new Error('The change could not be saved.');
  if (location) {
    const kept = stores.saveLocation({
      ...location,
      id: owned?.id ?? location.id,
      createdAt: owned?.createdAt ?? now,
      ...(owned?.aliases.length ? { aliases: owned.aliases } : {}),
    });
    if (!kept) {
      throw new Error(
        owned
          ? "Saved on the Cast record, but this place's Location couldn't be updated, so stills still use the old place."
          : "Saved on the Cast record, but this place's Location couldn't be made."
      );
    }
  } else if (owned) {
    const result = stores.deleteLocation(owned.id, scenes);
    if (!result.deleted) {
      throw new Error(
        "Saved on the Cast record, but this place's Location couldn't be removed, so stills still use the old place."
      );
    }
  }
  return { character: saved };
}

/** The refusal's words when a change to her place would take away a Location a Scene uses. */
export function castPlaceRefusal(usedBy: readonly string[], off: boolean): string {
  const one = usedBy.length === 1;
  return `${off ? 'Not turned off' : 'Not changed'}: ${usedBy.join(', ')} ${one ? 'is' : 'are'} set here. Set ${one ? 'it' : 'them'} somewhere else first.`;
}

import {
  castFullMessage,
  castHasRoom,
  loadCharacters,
  roleplaySessionIdForCast,
} from '../character/os';
import { characterFromRoleplaySession } from '../play/cast';
import type { RoleplayToolCache } from '../play/settings';
import { snapshotRoleplaySession } from './roleplay-library';

/**
 * Why this Story can't have pictures or clips made: it has no Cast of its own, and the Cast is full
 * (#626). They are drawn with the Story's own Cast: queued without it, they took the face, LoRAs
 * and voice of whoever was the active Cast. Null when it has one, or can get one. Saves nothing.
 */
export function storyCastRefusal(cache: RoleplayToolCache): string | null {
  if (castHasRoom()) return null;
  const session = snapshotRoleplaySession(cache);
  const lead = session && characterFromRoleplaySession(session);
  if (!session || !lead) return null;
  const has = loadCharacters().some(
    entry => entry.id === lead.id || roleplaySessionIdForCast(entry.id) === session.id
  );
  return has ? null : castFullMessage(lead.name);
}

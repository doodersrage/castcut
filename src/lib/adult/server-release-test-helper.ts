/**
 * Tests: a stand-in for the server's own release step (adult-release-server.ts, P3 2026-12-20).
 * Since P3 a page's `passed` mark only asks the server to look; the hold comes off when the
 * server's own check of the bytes passes. Tests written before P3 that push a pass and expect the
 * hold gone use this to stand for that server pass: every release the push asks for is granted,
 * and a passed row is confirmed as the server's release step would confirm it. The release step
 * itself (reading the bytes, asking its own checks) is tested in gallery/adult-page-pass.test.ts.
 */

import { liftAdultHolds, onAdultReleaseAsked, readAdultHeldRegister } from '../sqlite/adult-held';
import { markEntryConfirmed } from './server-verdict-server';

/** The server's check passes whatever a push asks it to release. Returns: undo. */
export function serverPassesEveryAsk(): () => void {
  onAdultReleaseAsked(
    (owner, asks) => {
      // A clip the server's own run withheld keeps its hold: its withheld verdict sticks.
      const register = readAdultHeldRegister(owner || null);
      const entries = register.entries;
      const granted = asks.filter(
        ask => !(ask.id.startsWith('clip:') && entries[ask.id]?.s === 'withheld')
      );
      liftAdultHolds(
        owner,
        granted.map(ask => ask.id),
        register
      );
      serverConfirmed(owner, ...new Set(granted.map(ask => ask.entryId)));
    },
    () => {}
  );
  return () => onAdultReleaseAsked(null, null);
}

/** The server's release step confirmed this Gallery entry's own pass (its marker row). */
export function serverConfirmed(owner: string | null | undefined, ...entryIds: string[]): void {
  for (const entryId of entryIds) markEntryConfirmed(owner, entryId, 'server-check-stand-in');
}

/** Run `push` (a Gallery push asking for releases) with the server's check passing them. */
export function withServerPass<T>(push: () => T): T {
  const undo = serverPassesEveryAsk();
  try {
    return push();
  } finally {
    undo();
  }
}

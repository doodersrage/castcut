/**
 * "My packs": the player's own pose packs — a Day's slot poses saved by name and applied to any
 * Day later (day-pose-packs.ts). Stored like My poses and synced with them (studio-extras), and
 * like them without a limit (#765).
 */

import {
  BROWSER_STORAGE_HEALTH_EVENT,
  readBrowserValue,
  writeBrowserValue,
} from '@/lib/storage/browser-storage';
import type { DaySlot } from '@/lib/day/planner';
import {
  normalizePosePack,
  POSE_PACK_ENTRIES_MAX,
  POSE_PACK_NAME_MAX,
  posePackFromSlots,
  type PosePack,
} from '@/lib/day/pose-packs';

import { findSaved, freeName, sameContent } from '../storage/free-name';
import { recordListSpec } from '../storage/record-list-sync';
import { trackRecordListWrite } from '../storage/record-tombstones';

export const MY_POSE_PACKS_STORAGE_KEY = 'comfy-my-pose-packs-v1';
export const MY_POSE_PACKS_CHANGED_EVENT = 'comfy-my-pose-packs-changed';

function newId(): string {
  const tail =
    typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
      ? crypto.randomUUID()
      : `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
  return `mine-${tail}`;
}

function normalizeMine(raw: unknown): PosePack | null {
  const pack = normalizePosePack(raw);
  return pack ? { ...pack, mine: true } : null;
}

export function loadMyPosePacks(): PosePack[] {
  if (typeof window === 'undefined') return [];
  try {
    const parsed = readBrowserValue<unknown>(MY_POSE_PACKS_STORAGE_KEY);
    if (!Array.isArray(parsed)) return [];
    return parsed.map(normalizeMine).filter((pack): pack is PosePack => Boolean(pack));
  } catch {
    return [];
  }
}

function writeAll(packs: PosePack[], options: { fromSync?: boolean } = {}): PosePack[] {
  const next = options.fromSync
    ? packs
    : trackRecordListWrite(recordListSpec('myPosePacks'), loadMyPosePacks(), packs);
  if (typeof window !== 'undefined') {
    try {
      writeBrowserValue(MY_POSE_PACKS_STORAGE_KEY, next);
      window.dispatchEvent(new Event(MY_POSE_PACKS_CHANGED_EVENT));
    } catch {
      /* quota / private mode */
    }
  }
  return next;
}

/**
 * Save the Day's slot poses as a pack (newest first). A name already used gets a number
 * ("Gym day 2"); the pack that has it stays as it is (#765). The same poses saved again under
 * their name add nothing: the pack already there is returned.
 */
export function saveMyPosePack(slots: readonly DaySlot[], name: string): PosePack {
  const packs = loadMyPosePacks();
  const wanted = posePackFromSlots(slots, name, newId());
  if (!wanted) throw new Error('Pick a pose on at least one moment first.');
  const there = findSaved(packs, wanted.name, POSE_PACK_NAME_MAX, entry =>
    sameContent(entry.entries, wanted.entries)
  );
  if (there) return there;
  const used = packs.map(entry => entry.name);
  const pack = { ...wanted, name: freeName(used, wanted.name, POSE_PACK_NAME_MAX) };
  writeAll([pack, ...packs]);
  return pack;
}

/** What a pack leaves out of a short with `posed` poses, to say after a message; '' for none. */
function cutOffNote(posed: number): string {
  if (posed <= POSE_PACK_ENTRIES_MAX) return '';
  return ` A pack keeps only the first ${POSE_PACK_ENTRIES_MAX} of this short’s ${posed} poses`;
}

/** What Save says: `already` when these poses were in `pack` before, `posed` as the short has. */
export function savedPackMessage(pack: PosePack, already: boolean, posed: number): string {
  const note = cutOffNote(posed);
  const count = pack.entries.length;
  if (!already) {
    const poses = `${count} pose${count === 1 ? '' : 's'}`;
    return `Saved “${pack.name}” (${poses}) to My packs.${note && `${note}.`}`;
  }
  return note
    ? `The first ${count} poses are already in My packs as “${pack.name}”.${note}, so only those were compared.`
    : `These poses are already in My packs as “${pack.name}”.`;
}

export function removeMyPosePack(id: string): void {
  writeAll(loadMyPosePacks().filter(pack => pack.id !== id));
}

/** Server pull (studio-extras). */
export function replaceMyPosePacks(packs: unknown): void {
  if (!Array.isArray(packs)) return;
  writeAll(
    packs.map(normalizeMine).filter((pack): pack is PosePack => Boolean(pack)),
    { fromSync: true }
  );
}

export function subscribeMyPosePacks(onChange: () => void): () => void {
  if (typeof window === 'undefined') return () => {};
  const handler = () => onChange();
  window.addEventListener(MY_POSE_PACKS_CHANGED_EVENT, handler);
  window.addEventListener('storage', handler);
  window.addEventListener(BROWSER_STORAGE_HEALTH_EVENT, handler);
  return () => {
    window.removeEventListener(MY_POSE_PACKS_CHANGED_EVENT, handler);
    window.removeEventListener('storage', handler);
    window.removeEventListener(BROWSER_STORAGE_HEALTH_EVENT, handler);
  };
}

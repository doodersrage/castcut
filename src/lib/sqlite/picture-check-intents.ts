/**
 * Pictures an MCP client asked for whose picture check is still to answer (untraced-egress-server
 * keptPictureLeaving): kept in the server's store, so a withheld answer holds the Gallery entry
 * (recordAdultPictureCheckHold) whenever it comes — after a restart too, and with no second ask.
 * One per entry, in the shared kv scope: { v: 1, intents: { "<owner>\0<entryId>": intent } }.
 * The check queue settles them when it stores an answer (untraced-file-check-server.ts); start-up
 * and the next ask settle those whose answer is already stored, and start the rest again.
 */

import { recordAdultPictureCheckHold } from './adult-held';
import { readComfyFileCheck } from './comfy-file-owners';
import { readGalleryEntries, readGalleryEntryById } from './gallery';
import { readKv, writeKv } from './kv';
import { inStudioWrite } from './studio-db';

const SCOPE = 'global';
const KEY = 'picture-check-intents';

type FileRef = { filename: string; subfolder: string; type: string };

export type PictureCheckIntent = {
  /** The Gallery owner ('' with sign-in off). */
  owner: string;
  entryId: string;
  /** Which of its pictures. */
  index: number;
  /** The check's record (untracedCheckKey) and the checked bytes' sha256. */
  checkKey: string;
  sha256: string;
  /** The file it was checked as. */
  file: FileRef;
  t: number;
};

type Stored = { v: 1; intents: Record<string, PictureCheckIntent> };

const keyOf = (owner: string, entryId: string) => `${owner}\u0000${entryId}`;

function isIntent(value: unknown): value is PictureCheckIntent {
  const v = value as Partial<PictureCheckIntent> | null;
  return (
    !!v &&
    typeof v === 'object' &&
    typeof v.owner === 'string' &&
    typeof v.entryId === 'string' &&
    !!v.entryId &&
    typeof v.index === 'number' &&
    typeof v.checkKey === 'string' &&
    typeof v.sha256 === 'string' &&
    !!v.file &&
    typeof v.file.filename === 'string'
  );
}

function read(): Stored {
  const raw = readKv<{ intents?: unknown }>(SCOPE, KEY);
  const intents: Stored['intents'] = {};
  const all = raw?.intents;
  if (all && typeof all === 'object') {
    for (const [key, value] of Object.entries(all as Record<string, unknown>)) {
      if (isIntent(value)) intents[key] = value;
    }
  }
  return { v: 1, intents };
}

/** Keep the intent to hold this entry if its check withholds it. Throws when it can't be kept. */
export function recordPictureCheckIntent(intent: Omit<PictureCheckIntent, 't'>): void {
  inStudioWrite(() => {
    const stored = read();
    const key = keyOf(intent.owner, intent.entryId);
    const known = stored.intents[key];
    if (known && known.checkKey === intent.checkKey && known.sha256 === intent.sha256) return;
    stored.intents[key] = { ...intent, t: Date.now() };
    writeKv(SCOPE, KEY, stored);
  });
}

/** Every intent kept. */
export function readPictureCheckIntents(): PictureCheckIntent[] {
  return Object.values(read().intents);
}

/** The takes made from an entry, theirs and so on (by their Gallery parent), loops ignored. */
export function takesMadeFrom<T extends { id: string; parentGalleryEntryId?: string }>(
  rows: readonly T[],
  entryId: string
): T[] {
  const children = new Map<string, T[]>();
  for (const row of rows) {
    const parent = row.parentGalleryEntryId?.trim();
    if (!parent || !row.id) continue;
    const list = children.get(parent) ?? [];
    list.push(row);
    children.set(parent, list);
  }
  const seen = new Set([entryId]);
  const found: T[] = [];
  const queue = [entryId];
  for (let next = queue.shift(); next !== undefined; next = queue.shift()) {
    for (const child of children.get(next) ?? []) {
      if (seen.has(child.id)) continue;
      seen.add(child.id);
      found.push(child);
      queue.push(child.id);
    }
  }
  return found;
}

/**
 * Hold a Gallery entry the server's picture check withheld (recordAdultPictureCheckHold), with the
 * takes already made from it. Throws when it can't be written.
 */
export function holdPictureCheckedEntry(
  userId: string | null,
  entryId: string,
  checked: { file: { filename?: string; subfolder?: string; type?: string }; sha256: string }
): void {
  const owner = userId?.trim() && userId !== '_global' ? userId.trim() : '';
  const row = readGalleryEntryById(owner, entryId);
  recordAdultPictureCheckHold(
    owner,
    row ?? { id: entryId },
    checked,
    takesMadeFrom(readGalleryEntries(owner), entryId)
  );
}

/**
 * Settle the intents one answer is about: withheld holds each entry and drops its intent; clear
 * drops it; anything else keeps it. An entry that can't be held keeps its intent (settled again
 * at start-up or on the next ask). Returns those still kept, of these. Never throws.
 */
function settle(
  matches: (intent: PictureCheckIntent) => 'withheld' | 'clear' | 'keep'
): PictureCheckIntent[] {
  return inStudioWrite(() => settleStored(read(), matches));
}

function settleStored(
  stored: Stored,
  matches: (intent: PictureCheckIntent) => 'withheld' | 'clear' | 'keep'
): PictureCheckIntent[] {
  const kept: PictureCheckIntent[] = [];
  let changed = false;
  for (const [key, intent] of Object.entries(stored.intents)) {
    const answer = matches(intent);
    if (answer === 'keep') {
      kept.push(intent);
      continue;
    }
    if (answer === 'withheld') {
      try {
        holdPictureCheckedEntry(intent.owner || null, intent.entryId, intent);
      } catch (error) {
        console.error('[file-owner] a withheld picture could not be held yet:', error);
        kept.push(intent);
        continue;
      }
    }
    delete stored.intents[key];
    changed = true;
  }
  if (changed) writeKv(SCOPE, KEY, stored);
  return kept;
}

/** The check queue stored an answer for this file and these bytes: settle what waited on it. */
export function settlePictureCheckIntents(
  checkKey: string,
  sha256: string,
  state: 'clear' | 'pending' | 'withheld'
): void {
  try {
    settle(intent =>
      intent.checkKey === checkKey && intent.sha256 === sha256 && state !== 'pending'
        ? state
        : 'keep'
    );
  } catch (error) {
    console.error('[file-owner] picture check intents could not be settled:', error);
  }
}

/**
 * Start-up and the next ask: settle every intent whose answer is already stored, and give the
 * rest (no answer yet) to `resume`, which starts its check again; one whose picture is gone
 * (`resume` says false) is dropped. Never throws.
 */
export function reapplyPictureCheckIntents(resume: (intent: PictureCheckIntent) => boolean): void {
  try {
    const waiting = settle(intent => {
      const state = readComfyFileCheck(intent.checkKey, intent.sha256)?.state;
      return state === 'withheld' || state === 'clear' ? state : 'keep';
    });
    const gone: PictureCheckIntent[] = [];
    for (const intent of waiting) {
      let found = true;
      try {
        found = resume(intent);
      } catch (error) {
        console.error('[file-owner] a picture check could not be started again:', error);
      }
      if (!found) gone.push(intent);
    }
    if (gone.length === 0) return;
    inStudioWrite(() => {
      const stored = read();
      for (const intent of gone) {
        const key = keyOf(intent.owner, intent.entryId);
        // Only the one that was looked at is removed.
        if (JSON.stringify(stored.intents[key]) === JSON.stringify(intent)) {
          delete stored.intents[key];
        }
      }
      writeKv(SCOPE, KEY, stored);
    });
  } catch (error) {
    console.error('[file-owner] picture check intents could not be read again:', error);
  }
}

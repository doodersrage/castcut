/**
 * The names of the browser-storage keys this browser wrote while its pushes were held — the
 * pull-first mark (reset-pull-first.ts) or a failed startup pull (sync-status pullFailedAt) — and
 * so never sent. When the next start takes the server's copy first, it says which of those it
 * replaced (#411). Key names only, never values; at most HELD_EDITS_MAX.
 *
 * Raw localStorage (listed in browser-storage's RAW_LOCALSTORAGE_KEYS): read on the very next
 * load, before IndexedDB has hydrated. Missing (an older build set the mark) or unreadable reads
 * as null: the start can't tell what was held, and says so in a hedged line.
 */
export const HELD_EDITS_KEY = 'castcut-held-edit-keys-v1';
export const HELD_EDITS_MAX = 200;

function storage(): Storage | null {
  try {
    return typeof window === 'undefined' ? null : window.localStorage;
  } catch {
    return null;
  }
}

/** The held key names, or null when there is no readable list. */
export function readHeldEdits(): string[] | null {
  try {
    const raw = storage()?.getItem(HELD_EDITS_KEY);
    if (raw == null) return null;
    const parsed = JSON.parse(raw) as unknown;
    return Array.isArray(parsed) && parsed.every(name => typeof name === 'string') ? parsed : null;
  } catch {
    return null;
  }
}

function writeHeldEdits(names: readonly string[]): void {
  try {
    storage()?.setItem(HELD_EDITS_KEY, JSON.stringify(names));
  } catch {
    // private mode / quota: the next start then says the hedged line
  }
}

/** A key written while pushes are held. */
export function noteHeldEdit(key: string): void {
  if (key === HELD_EDITS_KEY) return;
  const names = readHeldEdits() ?? [];
  if (names.includes(key) || names.length >= HELD_EDITS_MAX) return;
  writeHeldEdits([...names, key]);
}

/**
 * Pushes are held from now on: an empty list where there is none (`fresh`: always empty — after
 * "Reset local data", nothing held before it is left to replace).
 */
export function startHeldEdits(options: { fresh?: boolean } = {}): void {
  if (options.fresh || readHeldEdits() === null) writeHeldEdits([]);
}

/** A pull completed: nothing is held any more. */
export function clearHeldEdits(): void {
  try {
    storage()?.removeItem(HELD_EDITS_KEY);
  } catch {
    // ignore
  }
}

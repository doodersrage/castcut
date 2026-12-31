/**
 * What the production uses (M0 audit 2026-10-25, R1b): renders a feature still shows or cuts — a
 * Scene's takes, a Day slot's still, a Story beat's takes, a shot added in Cut. Their Gallery
 * entries keep their stored graph past the 30-day and 8 MB rules, and stay through the local cap
 * and Archive & purge (protected-ids.ts). Features register a source at app start
 * (docs/architecture-boundaries.md); the Gallery never imports them, and with none registered
 * nothing changes.
 *
 * A source returns the prompt ids, entry ids and media URLs it holds, as found.
 */

import { pushSystemTrayMessage } from '../app/system-tray-messages';

export type GalleryReferenceSource = () => Iterable<string | null | undefined>;

type RegisteredSource = { source: GalleryReferenceSource; label: string };

const sources: RegisteredSource[] = [];
const warnedCapKeys = new Set<string>();

export function registerGalleryReferenceSource(
  source: GalleryReferenceSource,
  label = 'a list of used pictures'
): void {
  if (!sources.some(entry => entry.source === source)) sources.push({ source, label });
}

/** Reads every registered source and reports which lists failed to read (#1079). */
export function readGalleryReferenceValues(): { values: Set<string>; failed: string[] } {
  const values = new Set<string>();
  const failed: string[] = [];
  for (const { source, label } of sources) {
    try {
      for (const value of source()) {
        const trimmed = typeof value === 'string' ? value.trim() : '';
        if (trimmed) values.add(trimmed);
      }
    } catch {
      failed.push(label);
    }
  }
  return { values, failed };
}

/** Every value the registered sources hold now (trimmed, one each). */
export function collectGalleryReferenceValues(): Set<string> {
  return readGalleryReferenceValues().values;
}

export function unreadReferenceListsMessage(failed: readonly string[]): string {
  const what = failed.join(', ');
  return `Couldn’t read ${what}, so nothing was removed. Reload the page and try again.`;
}

/** Notifies once per distinct set of failed lists when the size limit skips trimming (#1079). */
export function notifyUnreadReferenceListsOnce(failed: readonly string[]): void {
  if (failed.length === 0) return;
  const key = [...failed].sort().join('|');
  if (warnedCapKeys.has(key)) return;
  warnedCapKeys.add(key);
  pushSystemTrayMessage({
    text: unreadReferenceListsMessage(failed),
    tone: 'warning',
    ttlMs: 0,
    always: true,
  });
}

export function clearGalleryReferenceSourcesForTests(): void {
  sources.length = 0;
}

export function resetUnreadReferenceWarningsForTests(): void {
  warnedCapKeys.clear();
}

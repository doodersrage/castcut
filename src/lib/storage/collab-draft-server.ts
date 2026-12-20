/**
 * A collab draft never carries anything from a held or pending picture (2026-12-10). The server
 * checks every picture a draft names — the sources the page says its text came from (a Gallery
 * picture handed to Refine, say) and any picture address written in the text — with the checks
 * the Gallery and the file readers use: the held list (adult-held), the file seals, and the
 * Gallery row's own mark. One held, pending or withheld picture, or a check that can't run, and
 * the whole draft is dropped: none of its text is kept or sent to the room.
 *
 * The server keeps no text of a held take (adult-check.ts), so text from one that names no
 * picture can't be recognised here; the page names its sources for that.
 */

import { adultHeldIndexFor } from '@/lib/gallery/adult-held-server';
import { adultFileVerdict } from '@/lib/gallery/adult-seal-server';
import type { AdultMediaRef } from '@/lib/gallery/adult-check';
import { galleryEntryIdAdultMarks, isGalleryEntryIdHidden } from '@/lib/sqlite/gallery';
import { isServerStorageEnabled } from './server-storage';
import type { CollabDraftFields } from './collab-presence';

export const COLLAB_DRAFT_FIELD_KEYS = [
  'hints',
  'model',
  'detail',
  'instruction',
  'positive',
  'negative',
] as const satisfies readonly (keyof CollabDraftFields)[];

const MAX_TEXT = 20_000;
const MAX_SOURCES = 8;
const MAX_REF = 2_000;

/** The known text fields only, strings only, capped. Anything else a page sends is dropped. */
export function normalizeCollabDraftFields(raw: unknown): CollabDraftFields | undefined {
  if (!raw || typeof raw !== 'object') return undefined;
  const record = raw as Record<string, unknown>;
  const fields: CollabDraftFields = {};
  for (const key of COLLAB_DRAFT_FIELD_KEYS) {
    const value = record[key];
    if (typeof value === 'string') fields[key] = value.slice(0, MAX_TEXT);
  }
  return Object.keys(fields).length ? fields : undefined;
}

function refString(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined;
  const trimmed = value.trim();
  return trimmed ? trimmed.slice(0, MAX_REF) : undefined;
}

/** The pictures a page says the draft's text came from: url / entryId / promptId, capped. */
export function normalizeCollabDraftSources(raw: unknown): AdultMediaRef[] {
  if (!Array.isArray(raw)) return [];
  const refs: AdultMediaRef[] = [];
  for (const entry of raw.slice(0, MAX_SOURCES)) {
    if (!entry || typeof entry !== 'object') continue;
    const record = entry as Record<string, unknown>;
    const ref: AdultMediaRef = {};
    const url = refString(record.url);
    const entryId = refString(record.entryId);
    const promptId = refString(record.promptId);
    if (url) ref.url = url;
    if (entryId) ref.entryId = entryId;
    if (promptId) ref.promptId = promptId;
    if (url || entryId || promptId) refs.push(ref);
  }
  return refs;
}

// A Gallery copy's address, or any address naming an engine file (…?filename=…).
const PICTURE_ADDRESS = /\S*(?:\/api\/gallery\/media\/|[?&]filename=)\S*/g;

/** Picture addresses written in a draft's text. */
export function pictureRefsInText(text: string): AdultMediaRef[] {
  const refs: AdultMediaRef[] = [];
  for (const match of text.matchAll(PICTURE_ADDRESS)) {
    const url = match[0].replace(/^[("'<[]+|[)"'>\],.;]+$/g, '');
    if (url) refs.push({ url: url.slice(0, MAX_REF) });
  }
  return refs;
}

function entryIdOf(ref: AdultMediaRef): string | null {
  if (ref.entryId) return ref.entryId;
  if (!ref.url) return null;
  try {
    const url = new URL(ref.url, 'http://castcut.local');
    const media = /^\/api\/gallery\/media\/([^/]+)\/?$/.exec(url.pathname);
    return media?.[1] ? decodeURIComponent(media[1]) : null;
  } catch {
    return null;
  }
}

function fileOf(ref: AdultMediaRef): { filename: string; subfolder: string; type: string } | null {
  if (!ref.url) return null;
  try {
    const url = new URL(ref.url, 'http://castcut.local');
    const filename = url.searchParams.get('filename')?.trim();
    if (!filename) return null;
    return {
      filename,
      subfolder: url.searchParams.get('subfolder') ?? '',
      type: url.searchParams.get('type') || 'output',
    };
  } catch {
    return null;
  }
}

/**
 * Is this picture held, pending or withheld for anyone — or can't that be told? The author's held
 * list (own and shared), every owner's marks and seals on the file, and the Gallery row's mark.
 */
export function collabPictureHeld(userId: string | null, ref: AdultMediaRef): boolean {
  try {
    const index = adultHeldIndexFor(userId);
    if (index.unreadable || index.held(ref)) return true;
    const entryId = entryIdOf(ref);
    const file = fileOf(ref);
    const owner = userId ?? '';
    const rowMarks =
      entryId && isServerStorageEnabled() ? galleryEntryIdAdultMarks(owner, entryId) : [];
    if (entryId && isServerStorageEnabled() && isGalleryEntryIdHidden(owner, entryId)) return true;
    if (entryId || file) {
      // Marked at all (pending, withheld, unchecked; an unreadable seal counts): not for a draft,
      // even to its own owner's other tabs.
      if (adultFileVerdict(userId, { file, entryId }, rowMarks).marked) return true;
    }
    return false;
  } catch {
    return true;
  }
}

export type CollabDraftText = {
  draft: string;
  fields?: CollabDraftFields;
  sources: AdultMediaRef[];
};

/**
 * The draft as it may go to the room, or null when it names a picture that may not: the whole
 * draft is dropped (its text may have come from that picture).
 */
export function collabDraftWithoutHeld<T extends CollabDraftText>(
  userId: string | null,
  input: T
): Omit<T, 'sources'> | null {
  const texts = [input.draft, ...Object.values(input.fields ?? {})].filter(
    (value): value is string => typeof value === 'string' && value.length > 0
  );
  const refs = [...input.sources, ...texts.flatMap(pictureRefsInText)];
  if (refs.some(ref => collabPictureHeld(userId, ref))) return null;
  const { sources: _sources, ...rest } = input;
  void _sources;
  return rest;
}

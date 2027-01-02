/**
 * Server: why a shot stays held, where the server knows it: its scene was sent to stay clothed and
 * the server's own check saw bare skin (server-verdict-server.ts). Said in a refusal, by shot.
 */

import {
  adultMediaKeys,
  adultRefKeys,
  type AdultMediaRef,
  galleryRowAsRead,
} from '@/lib/gallery/adult-check';
import type { ComfyGalleryEntry } from '@/lib/gallery/comfyui-gallery-entry';
import { decodeJson, getStudioDb } from '@/lib/sqlite/studio-db';
import {
  GATE_BARE_PENDING_WHY,
  fileJobIdsByKey,
  gateKeptKey,
  gateKeyOf,
  sceneMustStayClothed,
} from './server-verdict-server';

/** Kept pictures of one take looked at. */
const KEPT_MAX = 8;

/** Did the server's last answer about this key say bare skin? */
function sawBareSkin(gateKey: string): boolean {
  const row = getStudioDb()
    .prepare(
      'SELECT state, reason FROM comfy_file_checks WHERE file_key = ? ORDER BY at DESC, rowid DESC LIMIT 1'
    )
    .get(gateKey) as { state?: string; reason?: string | null } | undefined;
  // The take waits for it, or was withheld for it.
  return row?.state !== 'clear' && (row?.reason ?? '').endsWith(`|${GATE_BARE_PENDING_WHY}`);
}

/** A Gallery row as read: a held one names no files, but has their keys and its job. */
function storedRow(owner: string, id: string): ComfyGalleryEntry | null {
  const row = getStudioDb()
    .prepare('SELECT json FROM gallery_entries WHERE owner = ? AND id = ?')
    .get(owner, id) as { json?: string } | undefined;
  return typeof row?.json === 'string'
    ? galleryRowAsRead(decodeJson<ComfyGalleryEntry>(row.json))
    : null;
}

/** The jobs that made this picture, by the server's own records, and the keys of its checks. */
function jobsOf(
  ref: AdultMediaRef,
  owners: readonly string[]
): { jobs: (string | undefined)[]; gateKeys: string[] } {
  const keys = adultRefKeys(ref);
  const files = new Set(keys.filter(key => key.startsWith('f:')));
  const gateKeys: string[] = [];
  const jobs: (string | undefined)[] = [];
  for (const id of new Set(keys.filter(key => key.startsWith('e:')).map(key => key.slice(2)))) {
    for (const owner of new Set(owners)) {
      const row = storedRow(owner, id);
      if (!row) continue;
      for (const key of adultMediaKeys(row)) files.add(key);
      jobs.push(row.promptId);
      for (let at = 0; at < KEPT_MAX; at += 1) gateKeys.push(gateKeptKey(owner, id, at));
    }
  }
  for (const key of files) {
    gateKeys.push(gateKeyOf(key));
    jobs.push(...fileJobIdsByKey(key));
  }
  return { jobs, gateKeys };
}

/**
 * Is this picture of a Suggestive scene: by the rating its job was sent with, or by its coverage
 * line? `owners` as below. Never throws. False is also "not known" (no job, or none with a rating
 * kept): never read it as "no, this scene may show bare skin".
 */
export function isOfSuggestiveScene(ref: AdultMediaRef, owners: readonly string[]): boolean {
  try {
    return sceneMustStayClothed(jobsOf(ref, owners).jobs);
  } catch {
    return false;
  }
}

/**
 * Was this picture's scene sent to stay clothed, and did the server's check see bare skin on it?
 * `owners`: whose take it may be ('' without sign-in). Never throws (not known: false).
 */
export function clothedSceneShowsBareSkin(ref: AdultMediaRef, owners: readonly string[]): boolean {
  try {
    const { jobs, gateKeys } = jobsOf(ref, owners);
    return sceneMustStayClothed(jobs) && gateKeys.some(sawBareSkin);
  } catch {
    return false;
  }
}

/** The sentence for these shots, by title; empty for none. */
export function bareSkinNote(titles: readonly string[]): string {
  if (titles.length === 0) return '';
  if (titles.length === 1) {
    return `${titles[0]} was meant to stay clothed, and the picture shows bare skin.`;
  }
  const named = titles.slice(0, 6);
  const more = titles.length - named.length;
  const last = more > 0 ? `${more} more` : named.pop()!;
  return `${named.join(', ')} and ${last} were meant to stay clothed, and the pictures show bare skin.`;
}

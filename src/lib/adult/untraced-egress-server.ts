import 'server-only';

/**
 * Media no one could be traced to (a ComfyUI file, or another engine's output with no owner
 * record) on its way out of the app — a film or Cut render, an editor package, an editor project.
 * The 2026-12-08 rule treats it as an unknown source: held for its picture check
 * (untraced-file-check-server.ts) and only sent out once that check let it go. The read that
 * sends it out refuses it too (fetchFilmShotBytes `leaving`); this asks first, for the whole
 * list, so the refusal says how many shots wait and why instead of naming none.
 *
 * Each shot here that might be untraced is read once through the same check (which starts its
 * check if it hasn't run): nothing is sent anywhere.
 */

import { apiError } from '@/lib/api/response';
import type { AdultMediaRef, AdultShotLike } from '@/lib/gallery/adult-check';
import { comfyFileOwners } from '@/lib/sqlite/comfy-file-owners';
import { readGalleryEntryById } from '@/lib/sqlite/gallery';
import { engineFileUntraced, isOwnedEngineId } from '@/lib/engine/engine-file-owner-server';
import { isComfyFileRefused, type ComfyReader } from '@/lib/comfyui/file-read-server';
import { fetchFilmShotBytes } from '@/lib/video/shot-fetch';
import { UNTRACED_RETRY_AFTER_MS } from './untraced-file-check-server';

const ENGINE_VIEW = /^\/api\/(fal|replicate|runway|luma|diffusers|grok|gemini|openai)\/view\/?$/;

/**
 * Might this address name a file no one could be traced to? (An engine view with no owner
 * record; a ComfyUI view whose file has none, or only the untraced one.) Cheap: the owner tables
 * only. An address that can't be read is not a file of either kind (false). Never throws.
 */
export function mayBeUntracedAddress(raw: string | null | undefined): boolean {
  const trimmed = raw?.trim();
  if (!trimmed || trimmed.startsWith('data:')) return false;
  let url: URL;
  try {
    url = new URL(trimmed, 'http://castcut.local');
  } catch {
    return false;
  }
  const filename = url.searchParams.get('filename')?.trim();
  if (!filename) return false;
  const file = {
    filename,
    subfolder: url.searchParams.get('subfolder') ?? '',
    type: url.searchParams.get('type')?.trim() || 'output',
  };
  try {
    const engine = ENGINE_VIEW.exec(url.pathname)?.[1];
    if (engine) return isOwnedEngineId(engine) && engineFileUntraced(engine, file);
    if (/\/view\/?$/.test(url.pathname)) {
      const rows = comfyFileOwners(file);
      return rows.length === 0 || rows.every(row => row.origin === 'untraced');
    }
  } catch {
    // The owner tables can't be read: read it (below), where the check fails closed.
    return true;
  }
  return false;
}

/** "3 shots are waiting for the picture check…" (the refusal's text; neutral, no file names). */
export function untracedWaitingMessage(count: number, what = 'film'): string {
  const minutes = Math.round(UNTRACED_RETRY_AFTER_MS / 60_000);
  return (
    `This ${what} can't leave the app yet: ${count} ${count === 1 ? 'shot is' : 'shots are'} ` +
    'waiting for the picture check (the app couldn’t tell who made them). They can leave once it ' +
    `passes. It runs in the background; if it couldn’t run, it is tried again when the shot is used after ${minutes} minutes. Heal & ready counts what is waiting.`
  );
}

/**
 * How many of these shots (and extra media) are waiting for the picture check before they may
 * leave. Read as `reader` / `userId` would read them for the route (the owner rule first: a shot
 * the reader can't have is the route's own refusal, not counted here).
 */
export async function countUntracedWaiting(
  refs: readonly (AdultShotLike | AdultMediaRef)[],
  who: { userId?: string | null; reader?: ComfyReader; requestOrigin?: string }
): Promise<number> {
  const urls = new Set<string>();
  for (const ref of refs) {
    for (const url of [ref.url, (ref as AdultShotLike).pipUrl]) {
      if (url && mayBeUntracedAddress(url)) urls.add(url.trim());
    }
  }
  let waiting = 0;
  for (const url of urls) {
    try {
      await fetchFilmShotBytes({
        url,
        ...(who.userId !== undefined ? { userId: who.userId } : {}),
        ...(who.reader !== undefined ? { reader: who.reader } : {}),
        ...(who.requestOrigin ? { requestOrigin: who.requestOrigin } : {}),
        leaving: true,
      });
    } catch (error) {
      if (isComfyFileRefused(error) && error.reason === 'waiting') waiting += 1;
      // Anything else (refused for its owner or its mark, gone, unreachable): the route's own
      // read answers it, as before.
    }
  }
  return waiting;
}

/**
 * A 409 when any of these shots waits for the picture check (with how many and why); null when
 * none does. `what`: "film", "editor package", "editor project".
 */
export async function refuseUntracedWaitingShots(
  refs: readonly (AdultShotLike | AdultMediaRef)[],
  who: { userId?: string | null; reader?: ComfyReader; requestOrigin?: string },
  what = 'film'
): Promise<Response | null> {
  const waiting = await countUntracedWaiting(refs, who);
  if (waiting === 0) return null;
  return apiError(untracedWaitingMessage(waiting, what), 409, { untracedWaiting: waiting });
}

/**
 * A kept film (a Gallery entry) about to be shared (a review link): refused while a shot in the
 * cut it keeps waits for its picture check (as adult-held-server.ts adultHeldFilmRefusal refuses a
 * held one). Null when it may go.
 */
export async function untracedFilmShareRefusal(
  userId: string | null | undefined,
  entryId: string,
  what = 'review link'
): Promise<Response | null> {
  let shots: readonly AdultShotLike[] = [];
  try {
    const owner = userId?.trim() && userId !== '_global' ? userId.trim() : '';
    const film =
      readGalleryEntryById(owner, entryId) ?? (owner ? readGalleryEntryById('', entryId) : null);
    shots = film?.cutRecipe?.shots ?? [];
  } catch {
    shots = [];
  }
  if (shots.length === 0) return null;
  return refuseUntracedWaitingShots(shots, { userId: userId ?? null }, what);
}

/**
 * Of these addresses, the ones waiting for their picture check (/api/adult-check/held: a page
 * building a file in the browser asks before it packs anything).
 */
export async function untracedWaitingAddresses(
  urls: readonly string[],
  who: { userId?: string | null }
): Promise<Set<string>> {
  const waiting = new Set<string>();
  for (const url of urls) {
    if (!mayBeUntracedAddress(url)) continue;
    if ((await countUntracedWaiting([{ url }], who)) > 0) waiting.add(url);
  }
  return waiting;
}

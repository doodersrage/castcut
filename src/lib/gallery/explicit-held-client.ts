/**
 * The page's side of pictures held as explicit (adult/explicit-check.ts): the administrator's list
 * and decisions (/api/adult-check/explicit), and applying decisions to this browser's Gallery.
 */

import { isGalleryEntryExplicitHeld, releasedExplicitMark } from './adult-check';
import {
  explicitDecisionChanges,
  normalizeExplicitDecisions,
  normalizeExplicitFileOutcomes,
  type ExplicitFileOutcome,
} from './explicit-decisions';
import type { ComfyGalleryEntry } from './comfyui-gallery-entry';

export type ExplicitHeldListItem = {
  id: string;
  kind: 'still' | 'clip';
  promptId?: string;
  reason?: string;
  age?: 'passed' | 'failed' | 'unknown';
  /** Not confirmed: the explicit check couldn't run on it (the picture check off as well). */
  unchecked?: boolean;
  at: number;
  owner: string | null;
  preview: string | null;
  /** Only in this browser (server storage off): decided here. */
  local?: boolean;
};

/** The administrator's list; `storage: false` when the server keeps none (use the Gallery's own). */
export async function fetchExplicitHeld(): Promise<
  | { ok: true; items: ExplicitHeldListItem[] }
  | { ok: false; storage: false }
  | { ok: false; error: string }
> {
  try {
    const response = await fetch('/api/adult-check/explicit', { credentials: 'same-origin' });
    const data = (await response.json().catch(() => ({}))) as {
      items?: ExplicitHeldListItem[];
      storage?: boolean;
      error?: string;
    };
    if (response.status === 409 && data.storage === false) return { ok: false, storage: false };
    if (!response.ok) return { ok: false, error: data.error ?? `HTTP ${response.status}` };
    return { ok: true, items: Array.isArray(data.items) ? data.items : [] };
  } catch (error) {
    return { ok: false, error: error instanceof Error ? error.message : 'no answer' };
  }
}

/** The administrator's Release or Delete (`files`: what a Delete did with each file). */
export async function postExplicitDecision(
  action: 'release' | 'delete',
  id: string
): Promise<{ ok: true; files: ExplicitFileOutcome[] } | { ok: false; error: string }> {
  try {
    const response = await fetch('/api/adult-check/explicit', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      credentials: 'same-origin',
      body: JSON.stringify({ action, id }),
    });
    const data = (await response.json().catch(() => ({}))) as { error?: string; files?: unknown };
    if (response.ok) return { ok: true, files: normalizeExplicitFileOutcomes(data.files) };
    return { ok: false, error: data.error ?? `HTTP ${response.status}` };
  } catch (error) {
    return { ok: false, error: error instanceof Error ? error.message : 'no answer' };
  }
}

/** This browser's explicit holds, as the administrator's list shows them (server storage off). */
export function localExplicitHeldItems(
  entries: readonly ComfyGalleryEntry[],
  thumbUrl: (entry: ComfyGalleryEntry) => string | null
): ExplicitHeldListItem[] {
  return entries.filter(isGalleryEntryExplicitHeld).map(entry => ({
    id: entry.id,
    kind: /\.(?:mp4|webm|mov|mkv|m4v)$/i.test(entry.images?.[0]?.filename ?? '') ? 'clip' : 'still',
    ...(entry.promptId ? { promptId: entry.promptId } : {}),
    ...(entry.adultCheck?.reason ? { reason: entry.adultCheck.reason } : {}),
    age: entry.adultCheck?.explicit?.age === 'passed' ? 'passed' : 'unknown',
    at: entry.adultCheck?.at ?? entry.queuedAt,
    owner: null,
    preview: thumbUrl(entry),
    local: true,
  }));
}

/**
 * Apply the administrator's decisions on this user's own pictures to this browser's Gallery.
 * Returns how many entries changed. Never throws.
 */
export async function applyOwnExplicitDecisions(): Promise<number> {
  try {
    const gallery = await import('./comfyui-gallery');
    const held = gallery.loadComfyGallery().filter(isGalleryEntryExplicitHeld);
    if (held.length === 0) return 0;
    const response = await fetch('/api/adult-check/explicit?mine=1', {
      credentials: 'same-origin',
    });
    if (!response.ok) return 0;
    const data = (await response.json().catch(() => ({}))) as { decisions?: unknown };
    const changes = explicitDecisionChanges(held, normalizeExplicitDecisions(data.decisions));
    for (const { promptId, mark } of changes.release) {
      if (!gallery.setGalleryAdultCheck(promptId, mark) || mark.state !== 'passed') continue;
      // Shown again: its kept copies, as a page gate's pass writes them.
      const entry = gallery.loadComfyGallery().find(item => item.promptId === promptId);
      if (entry) {
        const client = await import('./comfyui-gallery-client');
        void client.persistCompletedGalleryMedia(entry);
      }
    }
    if (changes.remove.length) gallery.removeComfyGalleryEntries(changes.remove);
    return changes.release.length + changes.remove.length;
  } catch {
    return 0;
  }
}

/** Server storage off: the administrator (the local user) decides in this browser alone. */
export async function decideLocalExplicitHold(
  action: 'release' | 'delete',
  entryId: string
): Promise<boolean> {
  const gallery = await import('./comfyui-gallery');
  const entry = gallery.loadComfyGallery().find(item => item.id === entryId);
  if (!entry || !isGalleryEntryExplicitHeld(entry)) return false;
  if (action === 'delete') {
    gallery.removeComfyGalleryEntries([entry.id]);
    return true;
  }
  return gallery.setGalleryAdultCheck(
    entry.promptId,
    releasedExplicitMark(entry.adultCheck, { by: 'local', at: Date.now() })
  );
}

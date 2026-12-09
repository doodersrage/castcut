/**
 * Server: a picture held for the adult check — pending, withheld, or a legacy 'unchecked' mark in
 * the register (sqlite/adult-held.ts) or on its Gallery row — never goes to an LLM the server
 * isn't configured to use (2026-12-08). A route or job that sends a picture to a vision model
 * with a hosted provider picked in the page (OpenRouter, Groq) asks here first: a held picture is
 * then asked about on the server's own LLM instead (serverOwnLlmOptions), never the page's.
 * Ordinary pictures keep the page's pick. The adult check itself always uses the server's own
 * LLM (adult-appearance-gate-server.ts). Server code (it reads the studio database); no
 * 'server-only' import, so the checks' own unit tests load it as they are.
 */

import { createHash } from 'node:crypto';
import {
  adultHoldAllIndex,
  type AdultHeldIndex,
  type AdultMediaRef,
} from '@/lib/gallery/adult-check';
import { adultHeldIndexAllOwners, reportAdultRegisterUnreadable } from '@/lib/sqlite/adult-held';
import { galleryEntryIdAdultMarks } from '@/lib/sqlite/gallery';
import {
  serverOwnLlmOptions,
  usesPageLlmProvider,
  type LlmRequestOptions,
} from '@/lib/llm/request-options';

/**
 * A picture as a route has it: a data URL (or bare base64), its bytes, an address the app serves
 * (`/api/comfyui/view?…`, `/api/gallery/media/<id>`, a ComfyUI `/view?…`), or a reference.
 */
export type LlmPicture = string | Uint8Array | AdultMediaRef | null | undefined;

export type HeldPictureDeps = {
  /** Every owner's register (default: adultHeldIndexAllOwners). */
  index?: AdultHeldIndex;
  /** A Gallery row's own mark (default: galleryEntryIdAdultMarks). */
  entryHeld?: (entryId: string) => boolean;
};

const sha256Of = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex');

/** The bytes a data URL or bare base64 string carries (null: not one). */
function inlineBytes(value: string): Buffer | null {
  const trimmed = value.trim();
  const comma = trimmed.startsWith('data:') ? trimmed.indexOf(',') : -1;
  const raw = comma >= 0 ? trimmed.slice(comma + 1) : trimmed;
  if (comma < 0 && (raw.length < 64 || !/^[A-Za-z0-9+/=\s]+$/.test(raw.slice(0, 256)))) {
    return null;
  }
  try {
    const bytes = Buffer.from(raw, 'base64');
    return bytes.length > 0 ? bytes : null;
  } catch {
    return null;
  }
}

function referenceOf(picture: LlmPicture): AdultMediaRef | null {
  if (!picture) return null;
  if (picture instanceof Uint8Array) return { sha256: sha256Of(picture) };
  if (typeof picture === 'string') {
    const bytes = inlineBytes(picture);
    if (bytes) return { sha256: sha256Of(bytes) };
    const url = picture.trim();
    return url ? { url } : null;
  }
  return picture;
}

function defaultIndex(): AdultHeldIndex {
  try {
    return adultHeldIndexAllOwners();
  } catch (error) {
    // Row missing = nothing held; a register that can't be read holds every picture (the
    // server's own LLM is asked), and is logged.
    reportAdultRegisterUnreadable(error, 'a picture for an LLM');
    return adultHoldAllIndex();
  }
}

function defaultEntryHeld(userId: string | null | undefined) {
  return (entryId: string): boolean => {
    try {
      return galleryEntryIdAdultMarks(userId?.trim() || '', entryId).some(
        mark => mark.state !== 'passed'
      );
    } catch {
      return false;
    }
  };
}

/** The Gallery entry id an address or reference names, if any. */
function entryIdOf(ref: AdultMediaRef): string | null {
  if (ref.entryId?.trim()) return ref.entryId.trim();
  const url = ref.url?.trim();
  if (!url || url.startsWith('data:')) return null;
  try {
    const media = /^\/api\/gallery\/media\/([^/]+)\/?$/.exec(
      new URL(url, 'http://castcut.local').pathname
    );
    return media?.[1] ? decodeURIComponent(media[1]) : null;
  } catch {
    return null;
  }
}

/** Is any of these pictures held for the adult check (pending, withheld or unchecked)? */
export function heldPictureAmong(
  pictures: readonly LlmPicture[],
  userId?: string | null,
  deps: HeldPictureDeps = {}
): boolean {
  const refs = pictures.map(referenceOf).filter((ref): ref is AdultMediaRef => ref !== null);
  if (refs.length === 0) return false;
  const index = deps.index ?? defaultIndex();
  const entryHeld = deps.entryHeld ?? defaultEntryHeld(userId);
  return refs.some(ref => {
    const state = index && index.size > 0 ? index.state(ref) : null;
    if (state && state !== 'passed') return true;
    const entryId = entryIdOf(ref);
    return entryId ? entryHeld(entryId) : false;
  });
}

/**
 * The LLM options to send these pictures with: the page's own when none is held or the page
 * already uses the server's LLM; the server's own (serverOwnLlmOptions) when a held picture would
 * otherwise go to a hosted provider the page picked.
 */
export function llmForPictures(
  llm: LlmRequestOptions | undefined,
  pictures: readonly LlmPicture[],
  userId?: string | null,
  deps: HeldPictureDeps = {}
): LlmRequestOptions | undefined {
  if (!usesPageLlmProvider(llm)) return llm;
  return heldPictureAmong(pictures, userId, deps) ? serverOwnLlmOptions(llm) : llm;
}

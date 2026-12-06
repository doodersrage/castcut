/**
 * The adult-appearance gate's mark on a gallery entry (adult-appearance-gate.ts). An adult Day /
 * Story still is registered `pending`; until the gate passes it, and for good once the gate
 * withholds it, the entry is hidden everywhere: the Gallery grid, films, exports and sync (the
 * server deletes its row and keeps none of its text). Pure — shared by client and server.
 */

import type { ComfyGalleryEntry } from './comfyui-gallery-entry';
import {
  adultCheckSignalReason,
  adultCheckSignals,
  type AdultCheckSignal,
} from '../adult/adult-check-needed';

export type GalleryAdultCheckState =
  /** Queued as an adult still; not checked yet. Hidden. */
  | 'pending'
  /** The vision model read every person as clearly adult. */
  | 'passed'
  /**
   * Stored before 2026-12-06, when a still with no vision model was let through unchecked. No
   * longer written. Read as withheld until the Gallery's re-check (adult-recheck.ts) looks at it
   * when the LLM is free: a pass shows it, anything else keeps it withheld with the reason.
   */
  | 'unchecked'
  /** Did not read as clearly adult. Hidden for good. */
  | 'withheld';

export type GalleryAdultCheck = {
  state: GalleryAdultCheckState;
  /** This take used the stronger age sentence (the one requeue after a withheld take). */
  strong?: boolean;
  /**
   * This take used the strong coverage line (the one requeue after the gate saw bare skin on a
   * clothed-mood still — clothed-coverage.ts).
   */
  covered?: boolean;
  /**
   * This take is the one redo of a still that came back with no scene (still-backdrop.ts): a
   * second such take is withheld for good. On the entry, so a reload still knows (the page kept
   * it in memory only, and a reloaded page could redo it again).
   */
  backdrop?: boolean;
  /** This take is the one redo after its anatomy didn't match (anatomy-check.ts). */
  anatomy?: boolean;
  /**
   * Pending with no page gate to check it (the Generate page, a batch, a requeue, an import —
   * adult-check-needed.ts): the Gallery's own re-check (adult-recheck.ts) looks at it once it
   * has a picture and the LLM is free.
   */
  sweep?: boolean;
  /** Passed but flagged for review: the anatomy redo still didn't match. */
  flag?: 'anatomy';
  /** Why it was withheld / passed, in a few words. */
  reason?: string;
  /**
   * What a withheld take failed on: the age read, bare skin on a clothed-mood still, or no scene
   * (the Cast plate on white, a white void — still-backdrop.ts), or a body that doesn't match who
   * it should be (anatomy-check.ts; the take is hidden while its redo renders).
   */
  cause?: 'age' | 'bare' | 'backdrop' | 'anatomy' | 'unchecked';
  at: number;
};

type WithAdultCheck = { adultCheck?: GalleryAdultCheck | null };

/**
 * Pending, withheld or a legacy 'unchecked' mark (withheld until re-checked — 2026-12-06): never
 * shown, filmed, exported or synced.
 */
export function isGalleryEntryHidden(entry: WithAdultCheck | null | undefined): boolean {
  const state = entry?.adultCheck?.state;
  return state === 'pending' || state === 'withheld' || state === 'unchecked';
}

/**
 * Waiting for the Gallery's own re-check (adult-recheck.ts): a legacy 'unchecked' mark, a pending
 * one no page gate owns (`sweep`), or a take withheld only because the check could not run (cause
 * 'unchecked', #97) — re-checked when the LLM is free, released or kept withheld on the result.
 */
export function isGalleryEntryAwaitingRecheck(entry: WithAdultCheck | null | undefined): boolean {
  const check = entry?.adultCheck;
  return (
    check?.state === 'unchecked' ||
    (check?.state === 'pending' && check.sweep === true) ||
    (check?.state === 'withheld' && check.cause === 'unchecked')
  );
}

/** The prompt ids of entries the adult check holds or withheld (never shown on a card). */
export function heldGalleryPromptIds(
  entries: ReadonlyArray<WithAdultCheck & { promptId?: string }>
): Set<string> {
  const held = new Set<string>();
  for (const entry of entries) {
    const id = entry.promptId?.trim();
    if (id && isGalleryEntryHidden(entry)) held.add(id);
  }
  return held;
}

/**
 * The adult mark as a held card reads it: a legacy 'unchecked' mark is held like a pending one
 * (the card says Checking… until the re-check settles it), never shown.
 */
export function galleryAdultHoldState(
  check: GalleryAdultCheck | null | undefined
): Exclude<GalleryAdultCheckState, 'unchecked'> | undefined {
  if (!check) return undefined;
  return check.state === 'unchecked' ? 'pending' : check.state;
}

/**
 * The pending mark for a picture that needs the adult check and has no page gate to check it
 * (adult-check-needed.ts): the Gallery's re-check looks at it. Undefined when it doesn't need one.
 */
export function sweepAdultCheck(
  signals: readonly AdultCheckSignal[],
  now = Date.now()
): GalleryAdultCheck | undefined {
  if (!signals.length) return undefined;
  return { state: 'pending', sweep: true, reason: adultCheckSignalReason(signals), at: now };
}

export function isGalleryEntryWithheld(entry: WithAdultCheck | null | undefined): boolean {
  return entry?.adultCheck?.state === 'withheld';
}

/** The entries that may be shown, filmed or exported. */
export function withoutHiddenGalleryEntries<T extends WithAdultCheck>(entries: readonly T[]): T[] {
  return entries.filter(entry => !isGalleryEntryHidden(entry));
}

/**
 * What a sync push sends: hidden entries go as a bare stub (id, prompt id, the mark) so the
 * server deletes any copy it holds — never their prompt, images or URLs.
 */
export function galleryEntriesForSync(entries: readonly ComfyGalleryEntry[]): ComfyGalleryEntry[] {
  return entries.map(entry =>
    isGalleryEntryHidden(entry)
      ? {
          id: entry.id,
          promptId: entry.promptId,
          prompt: '',
          comfyUrl: '',
          status: entry.status,
          queuedAt: entry.queuedAt,
          ...(entry.completedAt ? { completedAt: entry.completedAt } : {}),
          images: [],
          adultCheck: entry.adultCheck,
        }
      : entry
  );
}

/**
 * A job made from a hidden entry's picture (soft pass, refine, upscale, clip) is hidden too: a
 * withheld parent makes it withheld, a pending one pending (the gate checks it when it lands).
 * A fresh render that only names the entry as its lineage (a variation, text-to-video) is not.
 */
export function inheritedAdultCheck(
  parent: WithAdultCheck | null | undefined,
  derivedKind?: ComfyGalleryEntry['derivedKind'],
  now = Date.now()
): GalleryAdultCheck | undefined {
  if (derivedKind === 'variation' || derivedKind === 't2v') return undefined;
  const state = parent?.adultCheck?.state;
  if (state === 'withheld')
    return { state: 'withheld', reason: 'derived from a withheld still', at: now };
  if (state === 'pending') {
    return {
      state: 'pending',
      strong: parent?.adultCheck?.strong,
      ...(parent?.adultCheck?.covered ? { covered: true } : {}),
      ...(parent?.adultCheck?.backdrop ? { backdrop: true } : {}),
      at: now,
    };
  }
  return undefined;
}

/**
 * The adult mark of a picture brought in from outside this install — an upload, a Cast bundle,
 * a ComfyUI history import (adult-check-needed.ts): a withheld mark stays withheld; any other
 * adult mark it carries (a 'passed' one too) can't be shown to be this app's own, so it is held
 * for the Gallery's re-check; with no mark, adult words — or no words at all — hold it too.
 * `prompt` is the words it really carries (not a file name standing in for them).
 */
export function importedEntryAdultCheck(
  input: {
    prompt?: string | null;
    workflowJson?: string | null;
    tool?: string | null;
    adultCheck?: GalleryAdultCheck | null;
  },
  now = Date.now()
): GalleryAdultCheck | undefined {
  if (input.adultCheck?.state === 'withheld') return input.adultCheck;
  return sweepAdultCheck(
    adultCheckSignals({
      prompt: input.prompt,
      graph: input.workflowJson,
      tool: input.tool,
      parent: input.adultCheck ? { adultCheck: input.adultCheck } : null,
      external: true,
    }),
    now
  );
}

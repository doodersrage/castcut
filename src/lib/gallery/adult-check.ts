/**
 * The adult-appearance gate's mark on a gallery entry (adult-appearance-gate.ts). An adult Day /
 * Story still is registered `pending`; until the gate passes it, and for good once the gate
 * withholds it, the entry is hidden everywhere: the Gallery grid, films, exports and sync (the
 * server deletes its row and keeps none of its text). Pure — shared by client and server.
 */

import { SERVER_CHECK_HOLD_WHY } from '../adult/untraced-waiting';
import { engineFileType, engineOfViewPath } from '../engine/engine-view-type';
import type { ComfyGalleryEntry } from './comfyui-gallery-entry';
import {
  adultCheckSignalReason,
  adultCheckSignals,
  type AdultCheckSignal,
} from '../adult/adult-check-needed';
import { nudityReadReason, type NudityRead } from '../adult/nudity-classifier';
import { galleryJobOutcome } from './stalled-recovery';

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
  /**
   * sha256 (hex) of the bytes of the picture this mark is about — its first file, as ComfyUI
   * serves it (adult-seal.ts). A mark applies to that content only: a file that later carries
   * the same name with other bytes (ComfyUI's counter restarts after its output folder is
   * cleaned) is a new picture and goes through the gate. Missing on marks from before
   * 2026-12-06 until the hash rollout seals them.
   */
  sha256?: string;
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
  /**
   * Held while the picture check reads it (nudity-classifier.ts): a take with no other reason
   * for the adult check is held from the moment it is added until the classifier has read its
   * picture. A clean read takes this mark off (the take then has none); a flag — or no read —
   * turns it into a `sweep` mark with `picture`, and the Gallery's re-check runs the full gate.
   */
  classify?: boolean;
  /**
   * What the picture check read when it asked for the gate (a clip: its top frames, seconds). On
   * an import held for the full check anyway, a 'clean' read too: it only orders the queue.
   */
  picture?: { flag: 'adult' | 'unknown' | 'clean'; score?: number; frames?: number[] };
  /**
   * Brought in from outside (a ComfyUI history import or claim, an upload, a Gallery import, a
   * Cast transfer — picture-check.ts importedEntryAdultMark): while pending it is shown to its
   * owner in their own Gallery with a Checking… badge (never anywhere else, never leaves the
   * app), and its checks wait while a run renders (2026-12-07).
   */
  imported?: boolean;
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
  /**
   * The mark was taken from the picture this one was made from (inheritedAdultCheck), not given
   * by its own check: it follows that picture's later mark (propagateAdultCheck).
   */
  inherited?: boolean;
  at: number;
};

export type WithAdultCheck = { adultCheck?: GalleryAdultCheck | null; status?: string };

/**
 * Pending, withheld or a legacy 'unchecked' mark (withheld until re-checked — 2026-12-06): never
 * shown, filmed, exported or synced. A job still queued or rendering that is held only for the
 * picture check (nudity-classifier.ts) is not hidden yet: it has no picture to read or show, and
 * its card shows progress as before; it is hidden from the moment it lands until it is read.
 */
export function isGalleryEntryHidden(entry: WithAdultCheck | null | undefined): boolean {
  const check = entry?.adultCheck;
  const state = check?.state;
  if (
    state === 'pending' &&
    check?.classify &&
    !check.sweep &&
    (entry?.status === 'pending' || entry?.status === 'running')
  ) {
    return false;
  }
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

/** An import still held for its checks (pending, `imported`). */
export function isGalleryEntryPendingImport(entry: WithAdultCheck | null | undefined): boolean {
  const check = entry?.adultCheck;
  return check?.state === 'pending' && check.imported === true;
}

/**
 * Shown to its owner in their own Gallery while held (with a Checking… badge): an import whose
 * only hold is its own pending mark — never one made from a held or withheld take. Everywhere
 * else (films, exports, sync, other users) it stays hidden: isGalleryEntryHidden is unchanged.
 */
export function isGalleryEntryOwnerVisiblePending(
  entry: AdultMarked,
  parentOf: AdultParentLookup
): boolean {
  if (!isGalleryEntryPendingImport(entry)) return false;
  return !isGalleryEntryHiddenIn({ ...entry, adultCheck: undefined }, parentOf);
}

/** The prompt ids of entries the adult check holds or withheld (never shown on a card). */
export function heldGalleryPromptIds(entries: ReadonlyArray<AdultMarked>): Set<string> {
  const held = new Set<string>();
  const parentOf = adultParentLookup(entries);
  for (const entry of entries) {
    const id = entry.promptId?.trim();
    if (id && isGalleryEntryHiddenIn(entry, parentOf)) held.add(id);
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

/** Held only while the picture check reads it (`classify`): no gate has been asked for yet. */
export function isGalleryEntryAwaitingPictureCheck(
  entry: WithAdultCheck | null | undefined
): boolean {
  const check = entry?.adultCheck;
  return check?.state === 'pending' && check.classify === true;
}

/** The hold a take with no other reason for the adult check gets until its picture is read. */
export function pictureCheckHold(now = Date.now()): GalleryAdultCheck {
  return { state: 'pending', classify: true, reason: 'held while the picture is read', at: now };
}

/**
 * A new picture's own read (2026-12-08, the user: decide from the picture itself): a take made
 * from another — a clip, an extend, a restyle, a lip-sync, an edit — is new imagery, so the mark
 * it inherits never stands in for its own read. An inherited 'passed' or 'unchecked' mark gives
 * way to `hold` (the picture-check hold): it is read on its own frames, a clean read takes the
 * hold off (a still that is 'unchecked' still holds it up the chain — adultEntryMayLeave), a flag
 * sends it to the adult re-check. A stricter inherited mark (pending, withheld) still wins, and a
 * mark of its own (a page gate that looked at this picture, a legacy 'unchecked') stands. No
 * `hold` (the check is off, a failed job, a film of its shots): the mark is unchanged.
 */
export function withOwnPictureRead(
  mark: GalleryAdultCheck | undefined,
  hold: GalleryAdultCheck | undefined
): GalleryAdultCheck | undefined {
  if (!hold) return mark;
  if (!mark) return hold;
  if (!mark.inherited) return mark;
  return mark.state === 'passed' || mark.state === 'unchecked' ? hold : mark;
}

/**
 * The mark after the picture check read a held take: undefined for a clean read (the hold comes
 * off — 'clean' never adds or removes anything else); a pending `sweep` mark with the read for a
 * flag or no read, so the Gallery's re-check runs the full gate (a clip: on its top frames).
 */
export function adultCheckAfterPictureRead(
  read: Pick<NudityRead, 'flag' | 'score' | 'top' | 'why' | 'sha256'>,
  now = Date.now()
): GalleryAdultCheck | undefined {
  // The one decision (adult-check-needed.ts): 'adult' or 'unknown' asks for the check.
  if (read.flag === 'clean' || adultCheckSignals({ pictureFlag: read.flag }).length === 0) {
    return undefined;
  }
  const sha256 = normalizeAdultSha256(read.sha256);
  return {
    state: 'pending',
    sweep: true,
    reason: nudityReadReason(read),
    picture: {
      flag: read.flag,
      ...(typeof read.score === 'number' ? { score: read.score } : {}),
      ...(read.top?.length ? { frames: read.top.slice(0, 4) } : {}),
    },
    ...(sha256 ? { sha256 } : {}),
    at: now,
  };
}

export function isGalleryEntryWithheld(entry: WithAdultCheck | null | undefined): boolean {
  return entry?.adultCheck?.state === 'withheld';
}

/** The entries that may be shown, filmed or exported. */
export function withoutHiddenGalleryEntries<T extends AdultMarked>(
  entries: readonly T[],
  all: readonly AdultMarked[] = entries
): T[] {
  const parentOf = adultParentLookup(all);
  return entries.filter(entry => !isGalleryEntryHiddenIn(entry, parentOf));
}

/**
 * What a sync push sends: hidden entries go as a bare stub (id, prompt id, the mark), never with
 * their prompt, images or URLs. The server keeps the details its own row has (hiddenOverStoredRow).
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
          // Fingerprints of its files, never their names: the server refuses to send them out.
          ...(adultMediaKeys(entry).length ? { adultMediaKeys: adultMediaKeys(entry) } : {}),
        }
      : entry
  );
}

/** Does a row say more than a stub does? */
function hasDetails(entry: ComfyGalleryEntry): boolean {
  return Boolean(entry.prompt?.trim() || entry.images?.length || entry.comfyUrl?.trim());
}

/**
 * The row the server writes for a hidden entry: its stub, or, over a row that has its details, those
 * details with the stub's mark, job, status and times, and the files both name. That copy may be the only
 * one left once the browser that sent the stub is cleared. Nothing reads it while it is hidden.
 */
export function hiddenOverStoredRow(
  entry: ComfyGalleryEntry,
  stored: ComfyGalleryEntry | null
): ComfyGalleryEntry {
  const stub = galleryEntriesForSync([entry])[0]!;
  if (!stored || !hasDetails(stored)) return stub;
  const keys = [...new Set([...adultMediaKeys(stored), ...adultMediaKeys(stub)])];
  return {
    ...stored,
    ...(stub.promptId?.trim() ? { promptId: stub.promptId } : {}),
    status: stub.status,
    queuedAt: stub.queuedAt ?? stored.queuedAt,
    ...(stub.completedAt ? { completedAt: stub.completedAt } : {}),
    adultCheck: stub.adultCheck,
    ...(keys.length ? { adultMediaKeys: keys } : {}),
  };
}

/** What a row says of what it was made with. */
type RowWords = { prompt?: string; workflowJson?: string; tool?: string; adultTarget?: boolean };

/**
 * A stored row as the server's own rules read it: a hidden one as its stub, whatever details are
 * kept in it, so that it speaks for no file. Two facts stay, which can only make a check ask more:
 * the picture it was made from, and that its words, graph or tool read as adult (said as
 * `adultTarget`, on this copy alone).
 */
export function galleryRowAsRead<T extends WithAdultCheck>(row: T): T {
  if (!isGalleryEntryHidden(row)) return row;
  const entry = row as unknown as ComfyGalleryEntry;
  const words = row as RowWords;
  const adult = adultCheckSignals({
    prompt: words.prompt,
    graph: words.workflowJson,
    tool: words.tool,
    adultTarget: words.adultTarget,
  });
  return {
    ...galleryEntriesForSync([entry])[0]!,
    ...(entry.parentGalleryEntryId ? { parentGalleryEntryId: entry.parentGalleryEntryId } : {}),
    ...(adult.length > 0 ? { adultTarget: true } : {}),
  } as unknown as T;
}

/** A take in a job list outside the Gallery (the tray, the Queue), as that list may show it. */
export type ListedGalleryJob = ComfyGalleryEntry & {
  /** The Gallery hides this take: show its place and progress only — no words, no pictures. */
  adultHidden?: true;
};

/**
 * A hidden take's status line, in fixed words only: the engine's own message can quote what the
 * take was made from (ComfyUI's error text names a node's inputs), so only what became of it is
 * kept — in words the Queue reads the same way (a cancel stays a cancel, galleryJobOutcome).
 */
function hiddenStatusMessage(entry: ComfyGalleryEntry): string | undefined {
  switch (galleryJobOutcome(entry)) {
    case 'cancelled':
      return 'Cancelled';
    case 'timed-out':
      return 'Timed out waiting for the engine';
    case 'lost':
      return 'Job not found';
    case 'failed':
      return 'Failed';
    default:
      return undefined;
  }
}

/**
 * Takes as a job list outside the Gallery shows them (the tray, the Queue): one the Gallery hides
 * (held, withheld, unchecked, or made from such a take; `all` is where its sources are looked up)
 * keeps its place — status, progress and Cancel — but none of its prompt, pictures, live preview
 * or the engine's own words about it. Others are returned as they are.
 */
export function galleryJobsAsListed(
  entries: readonly ComfyGalleryEntry[],
  all: readonly AdultMarked[] = entries
): ListedGalleryJob[] {
  const parentOf = adultParentLookup(all);
  return entries.map(entry =>
    isGalleryEntryHiddenIn(entry, parentOf)
      ? {
          id: entry.id,
          promptId: entry.promptId,
          ...(entry.clientId ? { clientId: entry.clientId } : {}),
          prompt: '',
          comfyUrl: entry.comfyUrl,
          status: entry.status,
          ...(hiddenStatusMessage(entry) ? { statusMessage: hiddenStatusMessage(entry) } : {}),
          ...(entry.queuePosition != null ? { queuePosition: entry.queuePosition } : {}),
          ...(entry.progressValue != null ? { progressValue: entry.progressValue } : {}),
          ...(entry.progressMax != null ? { progressMax: entry.progressMax } : {}),
          ...(entry.progressNode ? { progressNode: entry.progressNode } : {}),
          queuedAt: entry.queuedAt,
          ...(entry.completedAt ? { completedAt: entry.completedAt } : {}),
          ...(entry.model ? { model: entry.model } : {}),
          images: [],
          adultCheck: entry.adultCheck,
          adultHidden: true,
        }
      : entry
  );
}

/* ------------------------------------------------------------------------------------------ *
 * What happens to a take after it has a mark (2026-12-06, the user): a withheld take can't leave
 * the app — not in a Cast file, a Story export, a Cut or film, a package, a review share, an
 * editor export, a ZIP, a backup or an upload to a cloud engine — and the mark and the withheld
 * state are inherited by everything made from a take.
 * ------------------------------------------------------------------------------------------ */

/** What the walk up a take's sources needs of an entry. */
export type AdultMarked = WithAdultCheck & {
  id?: string;
  promptId?: string;
  parentGalleryEntryId?: string;
  /** A film's cut: each shot is a source too (one held shot holds the film). */
  cutRecipe?: {
    shots?: readonly { entryId?: string; url?: string; pipUrl?: string; stillEntryId?: string }[];
  } | null;
};

/** The entry a parent id names, if it is known. */
export type AdultParentLookup = (id: string) => AdultMarked | null | undefined;

export const ADULT_STATE_RANK: Record<GalleryAdultCheckState, number> = {
  passed: 0,
  unchecked: 1,
  pending: 2,
  withheld: 3,
};

/** The entries by id, for the walk up a take's sources. */
export function adultParentLookup(entries: readonly AdultMarked[]): AdultParentLookup {
  const byId = new Map<string, AdultMarked>();
  for (const entry of entries) if (entry.id) byId.set(entry.id, entry);
  return id => byId.get(id);
}

/** One entry's own mark keeps it in the app: pending, withheld, or (stored before) unchecked. */
function ownMarkKeepsIn(entry: AdultMarked): boolean {
  return isGalleryEntryHidden(entry);
}

/**
 * Hidden, its sources looked up with `parentOf`: its own mark, or one up the chain it was made
 * from — a clip, upscale or film made before 2026-12-06 of a take now held, withheld or stored
 * 'unchecked' is hidden too. Read on display only: nothing stored changes.
 */
export function isGalleryEntryHiddenIn(
  entry: AdultMarked | null | undefined,
  parentOf?: AdultParentLookup
): boolean {
  if (!entry) return false;
  if (isGalleryEntryHidden(entry)) return true;
  return parentOf ? !adultEntryMayLeave(entry, parentOf) : false;
}

/** The ids of the takes an entry was made from: its parent, and a film's shots. */
function sourceIdsOf(entry: AdultMarked): string[] {
  const ids: string[] = [];
  const parentId = entry.parentGalleryEntryId?.trim();
  if (parentId) ids.push(parentId);
  for (const shot of entry.cutRecipe?.shots ?? []) {
    const id = shot?.entryId?.trim();
    if (id) ids.push(id);
  }
  return ids;
}

/**
 * Every mark on an entry and on the takes it was made from, however long the chain. Each is
 * visited once, so a broken parent link that loops ends.
 */
function marksUpTheChain(entry: AdultMarked, parentOf?: AdultParentLookup): AdultMarked[] {
  if (!parentOf) return [entry];
  const found: AdultMarked[] = [entry];
  const seen = new Set<string>(entry.id ? [entry.id] : []);
  const next = sourceIdsOf(entry).reverse();
  while (next.length > 0) {
    const id = next.pop()!;
    if (seen.has(id)) continue;
    seen.add(id);
    const node = parentOf(id);
    if (!node) continue;
    found.push(node);
    next.push(...sourceIdsOf(node).reverse());
  }
  return found;
}

/**
 * The one test every route that sends a take out of the app asks: may it leave? Not when its own
 * mark — or the mark of any picture it was made from (its parent, that one's parent…, a film's
 * shots) — is pending, withheld or a stored 'unchecked'. Without a lookup only its own counts.
 */
export function adultEntryMayLeave(
  entry: AdultMarked | null | undefined,
  parentOf?: AdultParentLookup
): boolean {
  if (!entry) return true;
  return !marksUpTheChain(entry, parentOf).some(ownMarkKeepsIn);
}

/** The entries that may leave the app (adultEntryMayLeave, sources looked up among `all`). */
export function adultEntriesThatMayLeave<T extends AdultMarked>(
  entries: readonly T[],
  all: readonly AdultMarked[] = entries
): T[] {
  const parentOf = adultParentLookup(all);
  return entries.filter(entry => adultEntryMayLeave(entry, parentOf));
}

/** The gate's reason when the vision model gave nothing it could read (adult-appearance-gate.ts). */
const NO_READABLE_ANSWER = 'no readable answer from the vision model';

/**
 * A mark a later check may still change: the check could not run or gave no readable answer, or
 * the mark was taken from the picture this one was made from (it follows that picture).
 */
function markMayBeAskedAgain(check: GalleryAdultCheck | null | undefined): boolean {
  return (
    check?.inherited === true ||
    check?.cause === 'unchecked' ||
    check?.reason?.trim() === NO_READABLE_ANSWER
  );
}

/** Withheld by a check of its own that answered (age, bare skin, no scene, a body), or unsaid. */
function withheldForGood(check: GalleryAdultCheck | null | undefined): boolean {
  return check?.state === 'withheld' && !markMayBeAskedAgain(check);
}

/**
 * What a pushed Gallery row may do to the server's own row of that take. `stored`: that row (null:
 * none); `hold`: its hold on the server. A push is a page's word, and a page can have an older copy
 * (another browser, a restored backup):
 * - null: refused. The take was withheld for good, and the push says anything else. The row, its
 *   mark and its hold stay as they are, and nobody is asked about it. So too when only the hold
 *   says so; with no row at all, one is written
 *   that says withheld.
 * - else the row to write: as pushed, except that a pass over a withheld mark that may be asked
 *   about again still says so, for as long as the hold stands.
 */
export function pushedOverStoredRow<T extends AdultMarked>(
  entry: T,
  stored: AdultMarked | null,
  hold: GalleryAdultCheckState | undefined
): T | null {
  const own = stored?.adultCheck;
  const again = markMayBeAskedAgain(own);
  const pushed = entry.adultCheck;
  if (withheldForGood(own) || (hold === 'withheld' && !again)) {
    if (!withheldForGood(pushed)) {
      return stored
        ? null
        : { ...entry, adultCheck: { state: 'withheld', at: pushed?.at ?? Date.now() } };
    }
    return withheldForGood(own) && own!.cause !== pushed!.cause ? null : entry;
  }
  const waits = again && hold === 'withheld' && pushed?.state !== 'withheld';
  // A pass taken from another picture says nothing of this one while it is held: the server's own
  // check has to answer.
  if (!waits && !(hold && pushed?.state === 'passed' && pushed.inherited)) return entry;
  const { inherited: _source, ...mark } = pushed ?? { state: 'passed', at: own!.at };
  return { ...entry, adultCheck: { ...mark, cause: 'unchecked' } };
}

/** The strictest of two marks (withheld › pending › unchecked › passed); a tie keeps `own`. */
export function strictestAdultCheck(
  own: GalleryAdultCheck | null | undefined,
  inherited: GalleryAdultCheck | null | undefined
): GalleryAdultCheck | undefined {
  if (!own) return inherited ?? undefined;
  if (!inherited) return own;
  return ADULT_STATE_RANK[inherited.state] > ADULT_STATE_RANK[own.state] ? inherited : own;
}

/** Does `next` hold a take back more than its own mark? (Withheld for good over asked again, too.) */
export function isStricterAdultCheck(
  next: GalleryAdultCheck | null | undefined,
  own: GalleryAdultCheck | null | undefined
): boolean {
  if (!next || next.state === 'passed') return false;
  return strictestAdultCheck(own, next) !== own || (withheldForGood(next) && !withheldForGood(own));
}

/** The strictest mark on a picture or any picture it was made from (undefined: none has one). */
export function effectiveAdultCheck(
  entry: AdultMarked | null | undefined,
  parentOf?: AdultParentLookup
): GalleryAdultCheck | undefined {
  if (!entry) return undefined;
  let mark: GalleryAdultCheck | undefined;
  for (const node of marksUpTheChain(entry, parentOf)) {
    mark = strictestAdultCheck(mark, node.adultCheck ?? undefined);
  }
  return mark;
}

/**
 * The mark a take made from `parent` starts with — every kind (a clip, an extend, an upscale, a
 * crop, an edit or fixed area, a copy, a variation, a text-to-video of it, a voice or restyle
 * result): the source's own mark, or its sources' when stricter. A withheld source makes it
 * withheld, a pending one pending (it follows the source's verdict), a stored 'unchecked' one
 * unchecked, a passed one passed. A check of its own, when one runs, is combined with it by
 * strictestAdultCheck — so new imagery is never less strict than the picture it came from.
 * `derivedKind` is kept for callers; it no longer exempts anything.
 */
export function inheritedAdultCheck(
  parent: AdultMarked | null | undefined,
  derivedKind?: ComfyGalleryEntry['derivedKind'],
  now = Date.now(),
  parentOf?: AdultParentLookup
): GalleryAdultCheck | undefined {
  void derivedKind;
  const source = effectiveAdultCheck(parent, parentOf);
  if (!source) return undefined;
  if (source.state === 'withheld')
    return { state: 'withheld', reason: 'derived from a withheld still', inherited: true, at: now };
  if (source.state === 'pending') {
    return {
      state: 'pending',
      strong: source.strong,
      ...(source.covered ? { covered: true } : {}),
      ...(source.backdrop ? { backdrop: true } : {}),
      inherited: true,
      at: now,
    };
  }
  if (source.state === 'unchecked')
    return {
      state: 'unchecked',
      reason: 'derived from an unchecked still',
      inherited: true,
      at: now,
    };
  return { state: 'passed', reason: 'derived from a passed still', inherited: true, at: now };
}

/**
 * The mark a new entry is stored with: its own (the gate's pending, a fix that passed) combined
 * with what it inherits from `parentGalleryEntryId` among `all`. Undefined: no mark either way.
 */
export function adultCheckForNewEntry(
  input: {
    adultCheck?: GalleryAdultCheck | null;
    parentGalleryEntryId?: string;
    derivedKind?: ComfyGalleryEntry['derivedKind'];
    cutRecipe?: AdultMarked['cutRecipe'];
  },
  all: readonly AdultMarked[],
  now = Date.now()
): GalleryAdultCheck | undefined {
  const parentOf = adultParentLookup(all);
  // Its sources: the parent, and a film's shots (the strictest of them).
  const sources = { parentGalleryEntryId: input.parentGalleryEntryId, cutRecipe: input.cutRecipe };
  const inherited =
    input.parentGalleryEntryId?.trim() || input.cutRecipe?.shots?.length
      ? inheritedAdultCheck(sources, input.derivedKind, now, parentOf)
      : undefined;
  return strictestAdultCheck(input.adultCheck ?? undefined, inherited);
}

/**
 * A film or master cut made of many takes: the strictest mark among them (one withheld shot makes
 * the film withheld). Undefined when none has a mark.
 */
export function adultCheckForCompilation(
  sources: readonly (AdultMarked | null | undefined)[],
  all: readonly AdultMarked[] = [],
  now = Date.now()
): GalleryAdultCheck | undefined {
  const parentOf = adultParentLookup(all);
  let mark: GalleryAdultCheck | undefined;
  for (const source of sources) {
    const inherited = inheritedAdultCheck(source, undefined, now, parentOf);
    mark = strictestAdultCheck(mark, inherited);
  }
  return mark;
}

/**
 * After a take's mark changes (`rootIds`), the takes made from it — and from those — follow: one
 * whose mark was inherited takes the new inherited mark; one with a mark of its own keeps it
 * unless the source's is stricter. Returns the same array when nothing changed.
 */
export function propagateAdultCheck<T extends AdultMarked>(
  entries: readonly T[],
  rootIds: readonly string[],
  now = Date.now(),
  options: {
    /**
     * The hold for a take that was held only by what it was made from and is now let go by it: it
     * gets its own full check (comfyui-gallery.ts setGalleryAdultCheck, withOwnPictureRead).
     * Unset: the inherited mark, as before.
     */
    holdForRead?: (entry: T) => GalleryAdultCheck | undefined;
  } = {}
): T[] {
  const children = new Map<string, number[]>();
  entries.forEach((entry, index) => {
    const parentId = entry.parentGalleryEntryId?.trim();
    if (!parentId) return;
    const list = children.get(parentId) ?? [];
    list.push(index);
    children.set(parentId, list);
  });
  const next = [...entries];
  let changed = false;
  const queue = [...rootIds];
  const seen = new Set<string>(rootIds);
  while (queue.length > 0) {
    const parentId = queue.shift()!;
    const parent = next.find(entry => entry.id === parentId);
    for (const index of children.get(parentId) ?? []) {
      const entry = next[index]!;
      if (entry.id && !seen.has(entry.id)) {
        seen.add(entry.id);
        queue.push(entry.id);
      }
      const inherited = inheritedAdultCheck(parent, undefined, now);
      if (!inherited) continue;
      const own = entry.adultCheck;
      let mark = !own || own.inherited ? inherited : strictestAdultCheck(own, inherited)!;
      // Held so far only by its source: it gets its own full check before it shows, now that the
      // source lets it go.
      if (own?.inherited && own.state !== 'passed' && options.holdForRead) {
        mark = withOwnPictureRead(mark, options.holdForRead(entry)) ?? mark;
      }
      if (own && own.state === mark.state && Boolean(own.inherited) === Boolean(mark.inherited))
        continue;
      next[index] = { ...entry, adultCheck: mark };
      changed = true;
    }
  }
  return changed ? next : (entries as T[]);
}

/**
 * The entries after the picture check let `id` go (a clean read): its hold comes off, and what was
 * made from it while it was held follows — a take that only carried the inherited hold gets the
 * strictest mark its other sources still give when that is pending or withheld, or else (a clip
 * or edit of it) a picture-check hold of its own, so it is read too — a source further up that
 * passed never stands in for its read (withOwnPictureRead). A film's mark is recomputed from its
 * shots.
 * Null when `id` isn't held for the picture check (a mark set meanwhile is never undone).
 */
export function withPictureHoldReleased<T extends AdultMarked>(
  entries: readonly T[],
  id: string,
  now = Date.now(),
  /** Its picture was read and came back clean (not let go unread: off, nothing to read, failed). */
  how: { readClean?: boolean } = {}
): T[] | null {
  const index = entries.findIndex(entry => entry.id === id);
  if (index < 0 || !isGalleryEntryAwaitingPictureCheck(entries[index])) return null;
  const next = [...entries];
  const { adultCheck: _released, ...released } = next[index]!;
  // A film read clean keeps that as a pass of its own: the server passes a stitch on its own
  // check, never on clips no check marked (adultLegacyFilmHeld). Let go unread (the check off,
  // nothing to read, a failed job): no pass — the server still can't check it. Anything else: no
  // mark left.
  next[index] = (
    how.readClean === true && (released as { derivedKind?: string }).derivedKind === 'film'
      ? {
          ...released,
          adultCheck: { state: 'passed', reason: 'its own picture read clean', at: now },
        }
      : released
  ) as T;
  const queue = [id];
  const seen = new Set<string>(queue);
  while (queue.length > 0) {
    const sourceId = queue.shift()!;
    next.forEach((entry, position) => {
      const fromParent = entry.parentGalleryEntryId?.trim() === sourceId;
      const fromShots = entry.cutRecipe?.shots?.some(shot => shot?.entryId?.trim() === sourceId);
      if ((!fromParent && !fromShots) || !entry.id || seen.has(entry.id)) return;
      seen.add(entry.id);
      queue.push(entry.id);
      if (!entry.adultCheck?.inherited) return;
      const inherited = adultCheckForNewEntry(
        { parentGalleryEntryId: entry.parentGalleryEntryId, cutRecipe: entry.cutRecipe },
        next,
        now
      );
      const { adultCheck: _old, ...rest } = entry;
      const hold = pictureCheckHold(now);
      const mark =
        fromParent && !entry.cutRecipe?.shots?.length
          ? // A clip or edit of it: read on its own picture, whatever its sources passed.
            withOwnPictureRead(inherited, hold)
          : (inherited ?? (fromShots && !fromParent ? undefined : hold));
      next[position] = (mark ? { ...rest, adultCheck: mark } : rest) as T;
    });
  }
  return next;
}

/* ---- fingerprints of a take's files, and the server's list of what may not leave ---- */

/** FNV-1a, two seeds: a short stable fingerprint (not a secret — it only stands for a name). */
function fingerprint(text: string): string {
  let a = 0x811c9dc5;
  let b = 0x9747b28c;
  for (let index = 0; index < text.length; index += 1) {
    const code = text.charCodeAt(index);
    a = Math.imul(a ^ code, 0x01000193);
    b = Math.imul(b ^ code, 0x5bd1e995);
  }
  return `${(a >>> 0).toString(16).padStart(8, '0')}${(b >>> 0).toString(16).padStart(8, '0')}`;
}

/** The key for one engine output file (ComfyUI's view, a cloud engine's or the Diffusers view). */
export function adultFileKey(file: {
  filename?: string;
  subfolder?: string;
  type?: string;
}): string | null {
  const filename = file.filename?.trim();
  if (!filename) return null;
  return `f:${fingerprint(`${file.type?.trim() || 'output'}|${file.subfolder?.trim() ?? ''}|${filename}`)}`;
}

/** Keys of an entry's files (its outputs and the address of its source picture). */
export function adultMediaKeys(entry: {
  images?: readonly { filename?: string; subfolder?: string; type?: string }[];
  adultMediaKeys?: readonly string[];
}): string[] {
  const keys = new Set<string>(
    (entry.adultMediaKeys ?? []).filter(
      key => typeof key === 'string' && /^f:[0-9a-f]{16}$/.test(key)
    )
  );
  for (const image of entry.images ?? []) {
    const key = adultFileKey(image);
    if (key) keys.add(key);
  }
  return [...keys];
}

/** A reference to media a route is asked to send out: an address, a gallery entry or a job. */
export type AdultMediaRef = {
  url?: string | null;
  entryId?: string | null;
  promptId?: string | null;
  /**
   * sha256 of the bytes about to be sent, when the route has them: a mark recorded under the
   * file's name for other content does not apply, and a held content hash applies under any name.
   */
  sha256?: string | null;
};

/** A sha256 hex digest, or null. */
export function normalizeAdultSha256(raw: unknown): string | null {
  return typeof raw === 'string' && /^[0-9a-f]{64}$/.test(raw.trim().toLowerCase())
    ? raw.trim().toLowerCase()
    : null;
}

/** The keys a reference may match: `e:` an entry id, `p:` a job id, `f:` a file. */
export function adultRefKeys(ref: AdultMediaRef): string[] {
  const keys: string[] = [];
  const entryId = ref.entryId?.trim();
  if (entryId) keys.push(`e:${entryId}`);
  const promptId = ref.promptId?.trim();
  if (promptId) keys.push(`p:${promptId}`);
  const raw = ref.url?.trim();
  if (raw && !raw.startsWith('data:')) {
    try {
      const url = new URL(raw, 'http://castcut.local');
      const media = /^\/api\/gallery\/media\/([^/]+)\/?$/.exec(url.pathname);
      if (media?.[1]) keys.push(`e:${decodeURIComponent(media[1])}`);
      const file = adultFileKey({
        filename: url.searchParams.get('filename') ?? undefined,
        subfolder: url.searchParams.get('subfolder') ?? undefined,
        type: engineFileType(
          engineOfViewPath(url.pathname),
          url.searchParams.get('type') ?? undefined
        ),
      });
      if (file) keys.push(file);
    } catch {
      // Not an address: nothing to match.
    }
  }
  return keys;
}

/** The gallery entry an address shows (its durable copy, or one of its engine files), if any. */
export function adultSourceEntryForUrl<
  T extends AdultMarked & {
    images?: readonly { filename?: string; subfolder?: string; type?: string }[];
  },
>(entries: readonly T[], url: string | null | undefined): T | undefined {
  const keys = adultRefKeys({ url });
  if (keys.length === 0) return undefined;
  return entries.find(
    entry =>
      (entry.id && keys.includes(`e:${entry.id}`)) ||
      adultMediaKeys(entry).some(key => keys.includes(key))
  );
}

/** One take the server must not send out, by entry id. */
export type AdultHeldRecord = {
  /** The job id. */
  p?: string;
  /** Its files' keys. */
  k: string[];
  /** Its mark, or the stricter one of a picture it was made from. */
  s: GalleryAdultCheckState;
  t: number;
  /** sha256 of its picture's bytes (the mark's own): held under any name, and only that content. */
  h?: string;
  /**
   * Made on the server from this entry's picture (a master cut — withAdultHeldDerived): it follows
   * that entry, and goes when that entry may leave.
   */
  from?: string;
  /**
   * Why, said at the exit (ADULT_COMPUTED_HOLD_REASONS) — only on records the server works out from
   * its own Gallery rows when asked (adultLegacyFilmRegister); never stored.
   */
  r?: string;
  /**
   * The strength of verdict that lifts it (P3, 2026-12-20): 'p' — the server's own picture check
   * (a clean classifier read) is enough, set only when the server itself knows the take wasn't
   * adult-rated. Missing: gate strength (the vision age gate). A push can drop it (raise to gate),
   * never set it. An older version drops it on its next write: read as gate, the stricter.
   */
  n?: 'p';
};

/** What may not leave, as the server keeps it (kv `adult-held`): keys only, nothing to show. */
export type AdultHeldRegister = { v: 1; entries: Record<string, AdultHeldRecord> };

/**
 * Was the cap a push trimmed the oldest records to. Since P3 (2026-12-20) a push never drops a
 * hold to make room — that would be a release by the page's word — so this is only a size the
 * server notes in its log when a register grows past it.
 */
export const ADULT_HELD_REGISTER_MAX = 50_000;

export function emptyAdultHeldRegister(): AdultHeldRegister {
  return { v: 1, entries: {} };
}

export function normalizeAdultHeldRegister(raw: unknown): AdultHeldRegister {
  const register = emptyAdultHeldRegister();
  const entries = (raw as { entries?: unknown } | null)?.entries;
  if (!entries || typeof entries !== 'object') return register;
  for (const [id, value] of Object.entries(entries as Record<string, unknown>)) {
    const record = value as Partial<AdultHeldRecord> | null;
    if (!id || !record || typeof record !== 'object') continue;
    const s = record.s;
    if (s !== 'pending' && s !== 'withheld' && s !== 'unchecked') continue;
    const h = normalizeAdultSha256(record.h);
    register.entries[id] = {
      ...(typeof record.p === 'string' && record.p ? { p: record.p } : {}),
      ...(h ? { h } : {}),
      ...(typeof record.from === 'string' && record.from ? { from: record.from } : {}),
      ...(record.n === 'p' ? { n: 'p' as const } : {}),
      // The one stored reason: a job's output waiting once for the server's own picture check
      // (said apart from a file the app couldn't trace). Older versions drop it; nothing else.
      ...(record.r === SERVER_CHECK_HOLD_WHY ? { r: record.r } : {}),
      k: Array.isArray(record.k)
        ? record.k.filter((key): key is string => typeof key === 'string')
        : [],
      s,
      t: typeof record.t === 'number' ? record.t : 0,
    };
  }
  return register;
}

function heldHash(entry: AdultMarked): { h?: string } {
  const h = normalizeAdultSha256(entry.adultCheck?.sha256);
  return h ? { h } : {};
}

/** A held record a push asked the server to lift (a `passed` mark, or none): the server decides. */
export type AdultReleaseAsk = {
  /** The register record's id (an entry id, or a server run's `clip:<file key>`). */
  id: string;
  /** The entry the push named (its files, as the push gave them, are looked up by the server). */
  entryId: string;
  /** The files the push named for it (names only: the server reads and hashes them itself). */
  files: { filename?: string; subfolder?: string; type?: string }[];
  /**
   * More names a hold's file may have: those of the server's own row just before a save. They only
   * say what to read. In memory only.
   */
  before?: { filename?: string; subfolder?: string; type?: string }[];
};

/** A hold on an entry whose id is one of the server's own names: kept apart from those records. */
const ENTRY_HOLD = 'entry-hold:';

/** What the server's own records of holds and links start with: never a Gallery entry's id. */
export const SERVER_RECORD_PREFIXES: readonly string[] = [
  ENTRY_HOLD,
  'link:',
  'shared-link:',
  'derived:',
  'clip:',
  'picture-check:',
  'untraced:',
  'unconfirmed:',
  'film:',
  'file:',
  'keep:',
  'picture:',
  'gone:',
  'waited:',
  'deleted:',
];
/** Does this entry id read as one of the server's own records? The app's own ids never do. */
export function isServerRecordName(entryId: string): boolean {
  const id = entryId.trim();
  return SERVER_RECORD_PREFIXES.some(prefix => id.startsWith(prefix));
}

/** What an import adds when some of its Gallery entries can't be saved on the server ('' none). */
export function serverNamedEntriesNote(entries: readonly { id?: string }[]): string {
  const count = entries.filter(entry => entry?.id && isServerRecordName(entry.id)).length;
  if (count === 0) return '';
  const one = count === 1;
  return (
    ` ${count} Gallery picture${one ? ' has an id' : 's have ids'} the app keeps for its own ` +
    `records: ${one ? 'it stays' : 'they stay'} in this browser and can't be saved on the server.`
  );
}

/** The id an entry's hold is recorded under: its own, or one no server record has. */
export function adultEntryHoldId(entryId: string): string {
  return isServerRecordName(entryId) ? `${ENTRY_HOLD}${entryId}` : entryId;
}

/** The entry a hold is on (the way back from {@link adultEntryHoldId}). */
export function entryIdOfHold(holdId: string): string {
  return holdId.startsWith(ENTRY_HOLD) ? holdId.slice(ENTRY_HOLD.length) : holdId;
}

/** The keys an entry's hold names it by, when its record's id isn't the entry's own. */
function entryHoldKeys(entry: { id?: string } & Parameters<typeof adultMediaKeys>[0]): string[] {
  const named = entry.id && isServerRecordName(entry.id) ? [`e:${entry.id}`] : [];
  return [...named, ...adultMediaKeys(entry)];
}

/**
 * The job a hold is about, and its keys: a save never replaces the job. Another one has a key of
 * its own (`p:`).
 */
export function heldJobs(
  old: { p?: string; k: string[] } | undefined,
  promptId: string | undefined,
  keys: readonly string[]
): { p?: string; k: string[] } {
  const p = old?.p ?? promptId;
  const further = promptId && p !== promptId ? [`p:${promptId}`] : [];
  return { ...(p ? { p } : {}), k: [...new Set([...(old?.k ?? []), ...keys, ...further])] };
}

/** How strong a hold a pushed entry's record needs ('p': picture strength — set by the server). */
export type AdultHoldStrength = (entry: AdultMarked) => 'p' | undefined;

/** A pending hold with only the picture check's reason (no gate asked for): `classify`. */
export function onlyWaitsForPictureRead(check: GalleryAdultCheck | null | undefined): boolean {
  return check?.state === 'pending' && check.classify === true && !check.sweep;
}

/**
 * The register after a gallery push (P3, 2026-12-20: a page's push only tightens). Each pushed
 * entry that may not leave (its own mark or a source's) is recorded with its keys, at the
 * stricter of its old and new state. One that may leave by the page's word is never taken off
 * here: when it is held, it is asked about (`asks`), and only the server's release step lifts it
 * on its own verdict (adult-release-server.ts) — a server run's clip of the same job, and what
 * was made from it (`from`), included. `strength`: the server's own view of how strong a new
 * record must be (picture strength only when it knows the take wasn't adult-rated). Entries not
 * in the push stay as they were. Nothing is ever dropped to make room.
 */
export function nextAdultHeldRegisterWithAsks(
  previous: AdultHeldRegister,
  pushed: readonly (AdultMarked & {
    images?: readonly { filename?: string; subfolder?: string; type?: string }[];
    adultMediaKeys?: readonly string[];
  })[],
  now = Date.now(),
  strength: AdultHoldStrength = () => undefined
): { register: AdultHeldRegister; asks: AdultReleaseAsk[] } {
  const entries: Record<string, AdultHeldRecord> = { ...previous.entries };
  const asks = new Map<string, AdultReleaseAsk>();
  const ask = (id: string, entry: AdultMarked & Parameters<typeof adultMediaKeys>[0]) => {
    if (!entry.id || asks.has(id)) return;
    asks.set(id, {
      id,
      entryId: entry.id,
      files: (entry.images ?? []).map(image => ({
        filename: image.filename,
        subfolder: image.subfolder,
        type: image.type,
      })),
    });
  };
  const pushedById = adultParentLookup(pushed);
  // What the server's own picture check withheld, and what it named as made from it, by entry.
  const pictureChecked = new Map<string, AdultHeldRecord>();
  for (const [id, record] of Object.entries(entries)) {
    if (!id.startsWith(adultPictureCheckRecordId(''))) continue;
    for (const key of record.k) if (key.startsWith('e:')) pictureChecked.set(key.slice(2), record);
  }
  const parentOf: AdultParentLookup = id => {
    const fresh = pushedById(id);
    // Held by the server's check whatever this push says of it.
    const checked = pictureChecked.get(id);
    if (checked) {
      return {
        ...fresh,
        id,
        adultCheck: strictestAdultCheck(fresh?.adultCheck, { state: checked.s, at: checked.t }),
      };
    }
    // Held on the server: a push saying otherwise doesn't let what was made from it go.
    const held = entries[adultEntryHoldId(id)];
    if (held) {
      return {
        ...fresh,
        id,
        adultCheck: strictestAdultCheck(fresh?.adultCheck, { state: held.s, at: held.t }),
      };
    }
    return fresh;
  };
  // A film's shots named only by address (no entry id): matched against what is held — after
  // this push's other entries are applied (2026-12-09).
  let heldBefore = adultHeldIndex({ v: 1, entries });
  const heldShot = (entry: AdultMarked) => {
    for (const shot of (entry.cutRecipe?.shots ?? []) as readonly AdultShotLike[]) {
      const found = shot
        ? (heldBefore.heldBy({ url: shot.url, entryId: shot.entryId }) ??
          (shot.pipUrl ? heldBefore.heldBy({ url: shot.pipUrl }) : null) ??
          (shot.stillEntryId?.trim()
            ? heldBefore.heldBy({ promptId: shot.stillEntryId, entryId: shot.stillEntryId })
            : null))
        : null;
      if (found) return found;
    }
    return null;
  };
  // A server run's clip held at landing (adultServerClipRecordId): a push of its job that says it
  // may leave only asks — the server's release step reads the clip itself.
  const askServerClips = (entry: AdultMarked & Parameters<typeof adultMediaKeys>[0]) => {
    if (!entry.promptId) return;
    for (const key of adultMediaKeys(entry)) {
      const id = adultServerClipRecordId(key);
      if (entries[id]?.p === entry.promptId) ask(id, entry);
    }
  };
  /** The stricter of the old record's state and the new one: a push never lowers a hold. */
  const stricterState = (id: string, state: GalleryAdultCheckState): GalleryAdultCheckState => {
    const old = entries[id]?.s;
    return old && ADULT_STATE_RANK[old] > ADULT_STATE_RANK[state] ? old : state;
  };
  /** Picture strength stays only while both the old record and this push allow it. */
  const strengthFor = (id: string, entry: AdultMarked): { n?: 'p' } => {
    if (!onlyWaitsForPictureRead(entry.adultCheck)) return {};
    const old = entries[id];
    if (old && old.n !== 'p') return {};
    return strength(entry) === 'p' ? { n: 'p' } : {};
  };
  const hasShots = (entry: AdultMarked) => Boolean(entry.cutRecipe?.shots?.length);
  // Films last, against the register with the rest of this push applied.
  const ordered = [...pushed.filter(entry => !hasShots(entry)), ...pushed.filter(hasShots)];
  let filmsStarted = false;
  for (const entry of ordered) {
    if (!entry.id) continue;
    const holdId = adultEntryHoldId(entry.id);
    if (!filmsStarted && hasShots(entry)) {
      filmsStarted = true;
      heldBefore = adultHeldIndex({ v: 1, entries });
    }
    const shotHeld = heldShot(entry);
    if (shotHeld && adultEntryMayLeave(entry, parentOf)) {
      const old = entries[holdId];
      entries[holdId] = {
        ...heldJobs(old, entry.promptId, entryHoldKeys(entry)),
        // The content hash the hold was first recorded with: a push never moves it.
        ...heldHash(entry),
        ...(old?.h ? { h: old.h } : {}),
        s: stricterState(holdId, shotHeld.state),
        t: now,
      };
      continue;
    }
    // The server's picture check withheld it (adultPictureCheckRecordId): no push takes that off,
    // whatever mark it carries — only the server can.
    if (entries[adultPictureCheckRecordId(entry.id)]) continue;
    if (adultEntryMayLeave(entry, parentOf)) {
      // The page's word only asks: the record (and what follows it) stays until the server lifts it.
      if (entries[holdId]) ask(holdId, entry);
      // Its clips the server held: asked about too, whatever pass it has (an inherited one
      // included, so a clip held only while its still was isn't stuck); the server checks the
      // clip's own frames before anything comes off.
      askServerClips(entry);
      continue;
    }
    const state = effectiveAdultCheck(entry, parentOf)?.state ?? 'withheld';
    const old = entries[holdId];
    entries[holdId] = {
      ...heldJobs(old, entry.promptId, entryHoldKeys(entry)),
      ...heldHash(entry),
      ...(old?.h ? { h: old.h } : {}),
      ...(old?.from ? { from: old.from } : {}),
      ...strengthFor(holdId, entry),
      s: stricterState(holdId, state === 'passed' ? 'withheld' : state),
      t: now,
    };
  }
  return { register: { v: 1, entries }, asks: [...asks.values()] };
}

/** nextAdultHeldRegisterWithAsks's register alone (the page's own copy, tests). */
export function nextAdultHeldRegister(
  previous: AdultHeldRegister,
  pushed: Parameters<typeof nextAdultHeldRegisterWithAsks>[1],
  now = Date.now(),
  strength?: AdultHoldStrength
): AdultHeldRegister {
  return nextAdultHeldRegisterWithAsks(previous, pushed, now, strength).register;
}

/** One held take a reference names: whose register it is in, its mark, its content hash. */
export type AdultHeldMark = {
  id: string;
  state: GalleryAdultCheckState;
  /** The register's owner scope (kv scope: 'global' or 'user:<id>'), when the index knows it. */
  owner?: string;
  h?: string;
  /** Why it is held, when the record says (AdultHeldRecord.r). */
  why?: string;
};

/** A built index of a register (or several): does a reference name a take that may not leave? */
export type AdultHeldIndex = {
  held(ref: AdultMediaRef): boolean;
  /** The held entry a reference names (the strictest), or null. */
  heldBy(ref: AdultMediaRef): { id: string; state: GalleryAdultCheckState } | null;
  /** The strictest mark among the held takes a reference names; null when none. */
  state(ref: AdultMediaRef): GalleryAdultCheckState | null;
  /** Every held take a reference names (owners included), for a per-user decision. */
  marks?(ref: AdultMediaRef): AdultHeldMark[];
  /** Something asked about couldn't be read just now: nothing goes, and it can be tried again. */
  unread?: true;
  /** A file of something left out couldn't be read: another try can tell. */
  unreadFile?: true;
  /** Every mark recorded under one key (adultRefKeys, or `h:` a content hash). */
  marksOf?(key: string): readonly AdultHeldMark[];
  /** The content hashes a mark has for this very file key (empty: it knows the file by name only). */
  hashesOf?(mark: AdultHeldMark, fileKey: string): readonly string[];
  /** Any content hash recorded (a route then hashes what it sends). */
  hashes?: number;
  /** Whose lists have a content hash recorded, when the index knows whose they are. */
  hashOwners?: ReadonlySet<string>;
  size: number;
  /**
   * The register could not be read (adultHoldAllIndex): everything is held, and a refusal says
   * so (ADULT_REGISTER_UNREADABLE) instead of naming shots.
   */
  unreadable?: true;
};

/** What a refusal says when the server's register can't be read (2026-12-08: fails closed). */
export const ADULT_REGISTER_UNREADABLE = 'the adult check record could not be read';

/** The mark's id on every reference when the register can't be read. */
export const ADULT_REGISTER_UNREADABLE_ID = 'adult-register-unreadable';

/**
 * The index when a register can't be read (a query that failed, a row that won't decode): every
 * reference is held, 'pending' (its owner may still use it in the app; nothing leaves). `owners`:
 * whose register it is (kv scopes; undefined: the requester's own) — on top of `base`, the
 * registers that did read.
 */
export function adultHoldAllIndex(
  owners: readonly (string | undefined)[] = [undefined],
  base?: AdultHeldIndex
): AdultHeldIndex {
  const extra: AdultHeldMark[] = (owners.length > 0 ? owners : [undefined]).map(owner => ({
    id: ADULT_REGISTER_UNREADABLE_ID,
    state: 'pending',
    ...(owner !== undefined ? { owner } : {}),
  }));
  const marks = (ref: AdultMediaRef): AdultHeldMark[] => [
    ...(base && base.size > 0 && base.marks ? base.marks(ref) : []),
    ...extra,
  ];
  const heldBy = (ref: AdultMediaRef) => {
    let found = extra[0]!;
    for (const mark of marks(ref)) {
      if (ADULT_STATE_RANK[mark.state] > ADULT_STATE_RANK[found.state]) found = mark;
    }
    return { id: found.id, state: found.state };
  };
  return {
    size: (base?.size ?? 0) + extra.length,
    hashes: base?.hashes ?? 0,
    held: () => true,
    heldBy,
    state: ref => heldBy(ref).state,
    marks,
    unreadable: true,
  };
}

/** The refusal of a film, cut, package, share or upload while the register can't be read. */
export function adultRegisterUnreadableMessage(what = 'film'): string {
  return (
    `This ${what} can't leave the app: ${ADULT_REGISTER_UNREADABLE}, so nothing is let out until ` +
    'it can be. Try again later; if it keeps happening, the server log says why.'
  );
}

/**
 * A film, package or ZIP with something in it (`count`) that can't be read just now, so can't be
 * checked. `noun` "file": not only shots (a film's overlays and logo too).
 */
export function adultUnreadShotMessage(what = 'film', noun = 'shot', count = 1): string {
  const files =
    noun === 'file'
      ? `the file${count > 1 ? 's' : ''}`
      : `the ${noun}${count > 1 ? "s' files" : "'s file"}`;
  return (
    `This ${what} can't leave the app just now: ${count > 1 ? `${count} ${noun}s` : `a ${noun}`} in it couldn't be checked. ` +
    `Try again in a minute. If this keeps happening, ${files} may be gone from ComfyUI.`
  );
}

/** Media the server would make from a picture (a master cut) while the register can't be read. */
export function adultRegisterUnreadableNotMadeMessage(what = 'shot'): string {
  return (
    `This ${what} can't be made: ${ADULT_REGISTER_UNREADABLE}, so nothing is made from a picture ` +
    'until it can be. Try again later; if it keeps happening, the server log says why.'
  );
}

/** A save the server refused while the register can't be read (a gallery push, an upload). */
export function adultRegisterUnreadableSaveMessage(what = 'Gallery', retried = true): string {
  return (
    `The ${what} couldn't be saved on the server: ${ADULT_REGISTER_UNREADABLE}. ` +
    (retried
      ? 'It stays in this browser and is tried again about once a minute; if it keeps ' +
        'happening, the server log says why.'
      : 'Try again later; if it keeps happening, the server log says why.')
  );
}

/** A deletion the server refused while the register can't be read: the page sends it again. */
export function adultRegisterUnreadableDeleteMessage(): string {
  return (
    `The deletion wasn't saved on the server: ${ADULT_REGISTER_UNREADABLE}. ` +
    'It stays deleted in this browser and will be tried again about once a minute; if it keeps ' +
    'happening, the server log says why.'
  );
}

/** "3 pictures left out — the adult check record could not be read." */
export function adultRegisterUnreadableLeftOutMessage(count: number, noun = 'picture'): string {
  return `${count} ${noun}${count === 1 ? '' : 's'} left out — ${ADULT_REGISTER_UNREADABLE}.`;
}

/** A register and whose it is (adultHeldIndex). */
export type AdultOwnedRegister = { owner: string; register: AdultHeldRegister };

const isOwned = (value: AdultHeldRegister | AdultOwnedRegister): value is AdultOwnedRegister =>
  'register' in value;

export function adultHeldIndex(
  ...registers: ReadonlyArray<AdultHeldRegister | AdultOwnedRegister>
): AdultHeldIndex {
  return adultHeldIndexOf(registers);
}

/** All the contents (sha256) that are the same picture, itself first (sqlite/picture-versions.ts). */
export type AdultSameContents = (sha256: string) => readonly string[];
const itself: AdultSameContents = sha256 => [sha256];
/** A key, and for a content's those of the picture's other versions. */
const sameKeys = (key: string, same: AdultSameContents): readonly string[] =>
  key.startsWith('h:') ? same(key.slice(2)).map(sha256 => `h:${sha256}`) : [key];

/** adultHeldIndex: a hold on a content holds the picture's other versions too, by `same`. */
export function adultHeldIndexOf(
  registers: ReadonlyArray<AdultHeldRegister | AdultOwnedRegister>,
  same: AdultSameContents = itself
): AdultHeldIndex {
  const keys = new Map<string, AdultHeldMark[]>();
  let hashes = 0;
  const hashOwners = new Set<string>();
  const add = (key: string, mark: AdultHeldMark) => {
    const list = keys.get(key);
    if (list) list.push(mark);
    else keys.set(key, [mark]);
  };
  /** The bytes the server read under each of a mark's file names (adultReadLinkId). */
  const readUnder = new Map<AdultHeldMark, Map<string, Set<string>>>();
  /** Marks that name one file, so that their own hash is that file's. */
  const oneFile = new Set<AdultHeldMark>();
  // A link's mark says why its source is held when it says nothing itself (its source may be in
  // another of these registers: a kept copy's link, and the shared hold on the file it copies).
  const whyOf = new Map<string, string>();
  for (const item of registers) {
    const register = isOwned(item) ? item.register : item;
    for (const [id, record] of Object.entries(register.entries)) {
      if (record.r && !whyOf.has(id)) whyOf.set(id, record.r);
    }
  }
  for (const item of registers) {
    const register = isOwned(item) ? item.register : item;
    const owner = isOwned(item) ? item.owner : undefined;
    const reads = adultReadsOf(register);
    for (const [id, record] of Object.entries(register.entries)) {
      const why = record.r ?? (record.from ? whyOf.get(record.from) : undefined);
      const mark: AdultHeldMark = {
        id: record.from ?? id,
        state: record.s,
        ...(owner !== undefined ? { owner } : {}),
        ...(record.h ? { h: record.h } : {}),
        ...(why ? { why } : {}),
      };
      const read = reads.get(id);
      if (read) readUnder.set(mark, read);
      if (record.k.filter(key => key.startsWith('f:')).length === 1) oneFile.add(mark);
      add(`e:${id}`, mark);
      if (record.p) add(`p:${record.p}`, mark);
      for (const key of record.k) add(key, mark);
      if (record.h) add(`h:${record.h}`, mark);
      // Its own content hash, or a linked one (a take's further pictures).
      if (record.h || record.k.some(key => key.startsWith('h:'))) {
        hashes += 1;
        if (owner !== undefined) hashOwners.add(owner);
      }
    }
  }
  const marksOf = (key: string): readonly AdultHeldMark[] => {
    const all = sameKeys(key, same);
    if (all.length === 1) return keys.get(key) ?? [];
    // (Itself first. Of another version, only what keeps it in: a pass is for its own content.)
    const found = all.flatMap(each =>
      (keys.get(each) ?? []).filter(mark => each === all[0] || mark.state !== 'passed')
    );
    return [...new Set(found)];
  };
  const marks = (ref: AdultMediaRef): AdultHeldMark[] => {
    if (keys.size === 0) return [];
    const sha = normalizeAdultSha256(ref.sha256);
    const found: AdultHeldMark[] = [];
    for (const key of [...adultRefKeys(ref), ...(sha ? [`h:${sha}`] : [])]) {
      for (const mark of marksOf(key)) {
        // Recorded under this name for other bytes: a new picture now carries the name — that
        // mark is not about it (it goes through the gate as new). Only when the server read this
        // very file for the hold.
        const read = key.startsWith('f:') && sha ? readUnder.get(mark)?.get(key) : undefined;
        if (read && !same(sha!).some(each => read.has(each))) continue;
        if (!found.includes(mark)) found.push(mark);
      }
    }
    return found;
  };
  const heldBy = (ref: AdultMediaRef) => {
    let found: AdultHeldMark | null = null;
    for (const mark of marks(ref)) {
      if (!found || ADULT_STATE_RANK[mark.state] > ADULT_STATE_RANK[found.state]) found = mark;
    }
    return found ? { id: found.id, state: found.state } : null;
  };
  return {
    size: keys.size,
    hashes,
    hashOwners,
    held: ref => heldBy(ref) !== null,
    heldBy,
    state: ref => heldBy(ref)?.state ?? null,
    marks,
    marksOf,
    hashesOf: (mark, fileKey) =>
      [
        ...(mark.h && oneFile.has(mark) ? [mark.h] : []),
        ...(readUnder.get(mark)?.get(fileKey) ?? []),
      ].flatMap(same),
  };
}

/**
 * May these bytes be sent to this user (the file readers — /api/comfyui/view and
 * /api/gallery/media/[id])? Withheld (its own mark or inherited, by name or by content): to
 * nobody. Held for the check (pending, a legacy 'unchecked'): to its owner only — the page gate
 * and the re-check read it as its owner. `requester` is the kv scope of the user asking; the
 * shared ('global') register is the local user's with sign-in off, and shows in every signed-in
 * user's gallery, so it counts as theirs.
 */
export function adultServeVerdict(
  marks: readonly AdultHeldMark[],
  requester: string
): 'serve' | 'refuse' {
  let pendingForOthers = false;
  for (const mark of marks) {
    if (mark.state === 'withheld') return 'refuse';
    if (mark.state === 'passed') continue;
    const mine = mark.owner === undefined || mark.owner === requester || mark.owner === 'global';
    if (!mine) pendingForOthers = true;
  }
  return pendingForOthers ? 'refuse' : 'serve';
}

/**
 * The register with media the server made from a held take (a master cut): each output file is
 * held as its source is, until the source may leave.
 */
export function withAdultHeldDerived(
  register: AdultHeldRegister,
  source: { id: string; state: GalleryAdultCheckState },
  outputs: readonly { filename?: string; subfolder?: string; type?: string }[],
  now = Date.now()
): AdultHeldRegister {
  const entries = { ...register.entries };
  for (const output of outputs) {
    const key = adultFileKey(output);
    if (!key) continue;
    entries[`derived:${key}`] = { k: [key], s: source.state, t: now, from: source.id };
  }
  return { v: 1, entries };
}

/**
 * The register record of a server run's clip, held at landing (run-clip-adult-server.ts): keyed
 * by its file, apart from the Gallery's ids, so a Gallery push of its still never takes it off.
 */
export function adultServerClipRecordId(fileKey: string): string {
  return `clip:${fileKey}`;
}

/**
 * The register record of a Gallery picture the server's own picture check withheld (an older
 * picture with no mark of its own, checked the first time an MCP client asked for it). Kept apart
 * from the entry's id: no Gallery push takes it off, whatever mark it carries — only the server
 * decides (nextAdultHeldRegister). Its keys
 * name the entry (`e:`), its job and its files, so every route out refuses it, and what was made
 * from it.
 */
export function adultPictureCheckRecordId(entryId: string): string {
  return `picture-check:${entryId}`;
}

/**
 * Media held while what it was made from is (2026-12-08): a server run's clip and its still, a
 * master cut and its master, a kept film and its shots. `k`: the media's own keys (`e:`, `p:`,
 * `f:`); `src`: its sources' keys — any one held holds it, with the strictest mark among them.
 * Kept apart from the register (kv `adult-derived-links`) because a source passes and is held
 * again: the link stays, and the register follows it (withAdultDerivedLinks) on every write.
 */
export type AdultDerivedLink = {
  k: string[];
  src: string[];
  t: number;
  /** What it was made from by name, so it can be asked about again (its keys can't be read back). */
  from?: AdultLinkSource[];
};
/**
 * One named source: an address or a Gallery entry. `ok`: asked about as the link was made, it could
 * be told from (it might leave, or the held list had it), so it is still told once it is gone.
 */
export type AdultLinkSource = { a?: string; e?: string; ok?: true };
/** The longest address kept with a link. */
export const ADULT_LINK_ADDRESS_MAX = 4_000;

function normalizeAdultLinkSources(raw: unknown): AdultLinkSource[] {
  if (!Array.isArray(raw)) return [];
  return raw.flatMap((item: Partial<AdultLinkSource> | null) => {
    const name = (value: unknown, max: number) =>
      typeof value === 'string' && value.length > 0 && value.length <= max ? value : null;
    const a = name(item?.a, ADULT_LINK_ADDRESS_MAX);
    const e = name(item?.e, 300);
    if (!a && !e) return [];
    return [{ ...(a ? { a } : { e: e! }), ...(item?.ok === true ? { ok: true as const } : {}) }];
  });
}
export type AdultDerivedLinks = { v: 1; links: Record<string, AdultDerivedLink> };

/** Past this many links the log says so. */
export const ADULT_DERIVED_LINKS_MAX = 50_000;

const LINK_KEY = /^[epfh]:\S{1,300}$/;

export function emptyAdultDerivedLinks(): AdultDerivedLinks {
  return { v: 1, links: {} };
}

export function normalizeAdultDerivedLinks(raw: unknown): AdultDerivedLinks {
  const links = emptyAdultDerivedLinks();
  const stored = (raw as { links?: unknown } | null)?.links;
  if (!stored || typeof stored !== 'object') return links;
  for (const [id, value] of Object.entries(stored as Record<string, unknown>)) {
    const link = value as Partial<AdultDerivedLink> | null;
    if (!id || !link || typeof link !== 'object') continue;
    const keys = (list: unknown) =>
      Array.isArray(list)
        ? [
            ...new Set(
              list.filter((key): key is string => typeof key === 'string' && LINK_KEY.test(key))
            ),
          ]
        : [];
    const k = keys(link.k);
    const src = keys(link.src);
    if (k.length === 0 || src.length === 0) continue;
    const from = normalizeAdultLinkSources(link.from);
    links.links[id] = {
      k,
      src,
      t: typeof link.t === 'number' ? link.t : 0,
      ...(from.length ? { from } : {}),
    };
  }
  return links;
}

/** The links with one added or replaced. Past the limit it is said in the log; none is dropped. */
export function withAdultDerivedLink(
  links: AdultDerivedLinks,
  id: string,
  link: AdultDerivedLink
): AdultDerivedLinks {
  const next = { ...links.links, [id]: link };
  const count = Object.keys(next).length;
  if (count > ADULT_DERIVED_LINKS_MAX) {
    console.warn(
      `[adult-held] a list holds ${count} links (past ${ADULT_DERIVED_LINKS_MAX}); none is dropped`
    );
  }
  return { v: 1, links: next };
}

/** A kept film's link to its shots (each shot's address, entry, job and still), or null. */
export function adultFilmLink(
  entry: AdultMarked & Parameters<typeof adultMediaKeys>[0],
  now = Date.now()
): AdultDerivedLink | null {
  const shots = (entry.cutRecipe?.shots ?? []) as readonly AdultShotLike[];
  if (!entry.id || shots.length === 0) return null;
  const src = new Set<string>();
  for (const shot of shots) {
    if (!shot) continue;
    // Its id may be a job's (a Scene's take), as adultShotRefs asks.
    for (const key of adultRefKeys({
      url: shot.url,
      entryId: shot.entryId,
      promptId: shot.entryId,
    })) {
      src.add(key);
    }
    for (const url of [shot.pipUrl, shot.narrationUrl]) {
      if (url) for (const key of adultRefKeys({ url })) src.add(key);
    }
    const still = shot.stillEntryId?.trim();
    if (still) {
      src.add(`p:${still}`);
      src.add(`e:${still}`);
    }
  }
  // The sounds under it (adult/film-sounds.ts filmSoundRefs): one with no record holds nothing.
  const under = entry.cutRecipe as {
    audioBedUrl?: string | null;
    sound?: { ambienceUrl?: string; effects?: readonly { url?: string }[] } | null;
  };
  for (const url of [
    under.audioBedUrl,
    under.sound?.ambienceUrl,
    ...(under.sound?.effects ?? []).map(effect => effect?.url),
  ]) {
    if (url) for (const key of adultRefKeys({ url })) src.add(key);
  }
  const k = [
    `e:${entry.id}`,
    ...(entry.promptId ? [`p:${entry.promptId}`] : []),
    ...adultMediaKeys(entry),
  ];
  // A film is never its own source.
  for (const key of k) src.delete(key);
  return src.size ? { k, src: [...src], t: now } : null;
}

/**
 * A gallery push that files media the server linked to its source (a server run's clip, a master
 * cut — recordAdultHeldDerived, link id `file:<key>`): the link takes the entry's id and job id
 * too, so the routes that name the entry rather than the file (its kept copy at
 * /api/gallery/media/[id], a backup by entry id, a cloud upload of that address) hold it while its
 * source is held (2026-12-08). Keys are only ever added. Returns `links` when nothing changed.
 */
export function withAdultDerivedEntryKeys(
  links: AdultDerivedLinks,
  pushed: readonly (AdultMarked & Parameters<typeof adultMediaKeys>[0])[]
): AdultDerivedLinks {
  let next = links;
  for (const entry of pushed) {
    const id = entry.id?.trim();
    if (!id) continue;
    for (const key of adultMediaKeys(entry)) {
      const linkId = `file:${key}`;
      const link = next.links[linkId];
      if (!link) continue;
      const add = [`e:${id}`, ...(entry.promptId?.trim() ? [`p:${entry.promptId.trim()}`] : [])]
        .filter(entryKey => LINK_KEY.test(entryKey))
        .filter(entryKey => !link.k.includes(entryKey) && !link.src.includes(entryKey));
      if (add.length === 0) continue;
      next = { v: 1, links: { ...next.links, [linkId]: { ...link, k: [...link.k, ...add] } } };
    }
  }
  return next;
}

/** The register id of what a link holds (withAdultDerivedLinks). */
export const LINK_RECORD = 'link:';

/**
 * The link that says which bytes a hold's file has, as the server itself read them from that file
 * for the hold (sqlite/adult-held.ts linkAdultFileReads). Its one key is the content's hash, its
 * one source the hold.
 */
export function adultReadLinkId(holdId: string, fileKey: string, sha256: string): string {
  return `read:${holdId}:${fileKey}:${sha256}`;
}

const READ_LINK_RECORD = /^link:read:([^]*):(f:[0-9a-f]{16}):([0-9a-f]{64})$/;

/** What the server read of each hold's files, in one register: by the hold's id, then file key. */
function adultReadsOf(register: AdultHeldRegister): Map<string, Map<string, Set<string>>> {
  const reads = new Map<string, Map<string, Set<string>>>();
  for (const [id, record] of Object.entries(register.entries)) {
    if (!id.startsWith('link:read:')) continue;
    const [, holdId, fileKey, sha256] = READ_LINK_RECORD.exec(id) ?? [];
    if (!holdId || !fileKey || !sha256) continue;
    // Only as the server writes it.
    if (!record.from || record.k.length !== 1 || record.k[0] !== `h:${sha256}`) continue;
    const files = reads.get(holdId) ?? new Map<string, Set<string>>();
    files.set(fileKey, (files.get(fileKey) ?? new Set()).add(sha256));
    reads.set(holdId, files);
  }
  return reads;
}

/**
 * The stricter of two marks. Level: one that isn't only waiting for the picture check of a file no
 * one could be traced to, so "only waiting" is never said of media held for more than that.
 */
function stricterMark(
  a: { id: string; state: GalleryAdultCheckState },
  b: { id: string; state: GalleryAdultCheckState }
): boolean {
  const by = ADULT_STATE_RANK[a.state] - ADULT_STATE_RANK[b.state];
  return by > 0 || (by === 0 && b.id.startsWith('untraced:') && !a.id.startsWith('untraced:'));
}

/**
 * The register with every link applied: each linked media held exactly while a source is, with
 * the strictest source mark (a chain — a film of a clip of a still — followed to the end). Records
 * of links whose sources all may leave are taken off. Returns `register` when nothing changed.
 * `same`: what follows a content follows the picture's other versions too.
 */
export function withAdultDerivedLinks(
  register: AdultHeldRegister,
  links: AdultDerivedLinks,
  same: AdultSameContents = itself
): AdultHeldRegister {
  const ids = Object.keys(links.links);
  const base: Record<string, AdultHeldRecord> = {};
  for (const [id, record] of Object.entries(register.entries)) {
    // Only what a link itself put here is worked out again: that always says what it follows.
    if (!id.startsWith(LINK_RECORD) || !record.from) base[id] = record;
  }
  if (ids.length === 0 && Object.keys(base).length === Object.keys(register.entries).length) {
    return register;
  }
  // The strictest mark each key names, from the records so far.
  const strictest = new Map<string, { id: string; state: GalleryAdultCheckState }>();
  const note = (key: string, mark: { id: string; state: GalleryAdultCheckState }) => {
    const known = strictest.get(key);
    if (!known || stricterMark(mark, known)) {
      strictest.set(key, mark);
    }
  };
  const noteRecord = (id: string, record: AdultHeldRecord) => {
    const mark = { id: record.from ?? id, state: record.s };
    note(`e:${id}`, mark);
    if (record.p) note(`p:${record.p}`, mark);
    if (record.h) note(`h:${record.h}`, mark);
    for (const key of record.k) note(key, mark);
  };
  for (const [id, record] of Object.entries(base)) noteRecord(id, record);
  const entries = { ...base };
  /** Holds a link as its strictest source is; false when that changes nothing. */
  const follow = (id: string): boolean => {
    const link = links.links[id]!;
    let held: { id: string; state: GalleryAdultCheckState } | null = null;
    for (const key of link.src.flatMap(each => sameKeys(each, same))) {
      const mark = strictest.get(key);
      if (mark && (!held || stricterMark(mark, held))) held = mark;
    }
    if (!held) return false;
    const old = entries[`${LINK_RECORD}${id}`];
    if (old && !stricterMark(held, { id: old.from!, state: old.s })) return false;
    const record: AdultHeldRecord = { k: link.k, s: held.state, t: link.t, from: held.id };
    entries[`${LINK_RECORD}${id}`] = record;
    noteRecord(`${LINK_RECORD}${id}`, record);
    return true;
  };
  // A source is usually stored before what was made from it: one pass follows a whole chain. What
  // a second pass still changes is followed link by link, until nothing changes: a chain has no
  // length limit, and a loop ends, since a mark only ever gets stricter.
  for (const id of ids) follow(id);
  const changed = ids.filter(follow);
  if (changed.length > 0) {
    const madeFrom = new Map<string, string[]>();
    for (const id of ids) {
      for (const key of links.links[id]!.src) {
        const made = madeFrom.get(key);
        if (made) made.push(id);
        else madeFrom.set(key, [id]);
      }
    }
    for (let id = changed.pop(); id !== undefined; id = changed.pop()) {
      const names = links.links[id]!.k.flatMap(each => sameKeys(each, same));
      for (const key of [`e:${LINK_RECORD}${id}`, ...names]) {
        for (const made of madeFrom.get(key) ?? []) if (follow(made)) changed.push(made);
      }
    }
  }
  const next = { v: 1 as const, entries };
  return JSON.stringify(next.entries) === JSON.stringify(register.entries) ? register : next;
}

/** A shot as the film, Cut and package routes receive it. */
export type AdultShotLike = {
  url?: string | null;
  entryId?: string | null;
  promptId?: string | null;
  title?: string | null;
  /** What a framed still was cut from (`url` is then the crop's own bytes). */
  cutFrom?: string | null;
  /** A picture-in-picture or cutaway over it. */
  pipUrl?: string | null;
  /**
   * A clip made from a still (a Scene's kept take, animated — scenes.ts): the still's job id. The
   * clip is held while its still is (2026-12-08: a server run's clip has no Gallery entry of its
   * own to inherit the still's mark from).
   */
  stillEntryId?: string | null;
  /** The line laid over it (a sound): asked about by its record alone, never checked as a picture. */
  narrationUrl?: string | null;
};

/**
 * One item of a film's kept list: a shot, or with `sound` (isAdultFilmSound) a line or another sound
 * under them. Only the server sets it, as it writes the list.
 */
export type AdultFilmItem = AdultShotLike & { sound?: true };

/**
 * What a finished film was made of, kept with it (a film job, a Cut render) so its download can be
 * checked again: a shot withheld after the encode holds the film.
 */
export type AdultFilmRefs = {
  shots: AdultFilmItem[];
  /** The logo over the film, when it had one. */
  logo?: string;
  /**
   * sha256 of each picture, clip and sound the film holds that was sent inside the request. None in
   * a list written by an earlier version.
   */
  contents?: string[];
};

const REF_TEXT_MAX = 4000;
const refText = (value: unknown, max = REF_TEXT_MAX): string | undefined =>
  typeof value === 'string' && value.trim() ? value.trim().slice(0, max) : undefined;

/** A long picture sent inside the request: it is asked about before the film is made. */
export const isAdultRefCutShort = (url: string | null | undefined): boolean =>
  /^data:/i.test(url ?? '') && (url ?? '').length >= REF_TEXT_MAX;

/** Is this a list written by an earlier version, by which the film can't be checked? */
export const adultRefsCutShort = (refs: AdultFilmRefs): boolean =>
  !refs.contents &&
  [...refs.shots.flatMap(shot => [shot.url, shot.pipUrl]), refs.logo].some(isAdultRefCutShort);

/** Why such a film stays, as it is about to be downloaded or kept. */
export const adultCutShortFilmMessage = (how: 'downloaded' | 'kept'): string =>
  `This film can’t be checked before it is ${how}: it was made by an earlier version. ` +
  `Cut it again to ${how === 'kept' ? 'keep' : 'download'} it.`;

/** Why a finished film or package stays: something sent with it needs a check, and none runs. */
export const adultSentItemUncheckedMessage = (kind: 'film' | 'editor package'): string =>
  `This ${kind} can’t be downloaded yet: something sent with it still needs the adult check. ` +
  `${kind === 'film' ? 'Cut the film' : 'Make the package'} again to have it checked.`;

/** A sound's address, as kept beside a film's shots; an inline one names no file. */
const soundItem = (url: unknown, title?: string): AdultFilmItem[] => {
  const address = refText(url);
  return address && !address.startsWith('data:')
    ? [{ url: address, ...(title ? { title } : {}), sound: true }]
    : [];
};

/**
 * Is this item of a kept list a sound? By the server's mark alone, and only on an address with at
 * most a title: anything that names an entry, a job or a picture over it is a shot.
 */
export const isAdultFilmSound = (item: AdultFilmItem): boolean =>
  item.sound === true &&
  Boolean(refText(item.url)) &&
  !item.entryId &&
  !item.promptId &&
  !item.stillEntryId &&
  !item.pipUrl &&
  !item.cutFrom &&
  !item.narrationUrl;

/**
 * A film's shots and logo, as kept for the check at download. A sound is kept as one more item in
 * `shots`, which every version asks about, marked `sound`: a shot's line right after it, the film's
 * own (`sounds`) last, with no title (adult/film-sounds.ts reads them back apart). Of the shots only
 * the fields named here are kept.
 */
export function adultFilmRefsOf(
  shots: readonly AdultShotLike[],
  logo?: string | null,
  sounds: readonly AdultMediaRef[] = [],
  contents: readonly string[] = []
): AdultFilmRefs {
  const kept = shots.flatMap(shot => {
    // What an inline picture was cut from is asked about too.
    const inline = shot.url?.trim().startsWith('data:');
    const url = (inline ? refText(shot.cutFrom) : undefined) ?? refText(shot.url);
    const entryId = refText(shot.entryId, 200);
    const promptId = refText(shot.promptId, 200);
    const stillEntryId = refText(shot.stillEntryId, 200);
    const pipUrl = refText(shot.pipUrl);
    const title = refText(shot.title, 200);
    return [
      {
        ...(url ? { url } : {}),
        ...(entryId ? { entryId } : {}),
        ...(promptId ? { promptId } : {}),
        ...(stillEntryId ? { stillEntryId } : {}),
        ...(pipUrl ? { pipUrl } : {}),
        ...(title ? { title } : {}),
      },
      ...soundItem(shot.narrationUrl, title),
    ];
  });
  return {
    shots: [...kept, ...sounds.flatMap(sound => soundItem(sound.url))],
    ...(refText(logo) ? { logo: refText(logo) } : {}),
    ...(contents.length > 0 ? { contents: [...new Set(contents)] } : {}),
  };
}

/** Kept refs, read back; null when there are none to check (then the film may not leave). */
export function normalizeAdultFilmRefs(value: unknown): AdultFilmRefs | null {
  if (!value || typeof value !== 'object') return null;
  const raw = value as { shots?: unknown; logo?: unknown; contents?: unknown };
  if (!Array.isArray(raw.shots) || raw.shots.length === 0) return null;
  if (!raw.shots.every(shot => shot && typeof shot === 'object')) return null;
  const items = raw.shots as AdultFilmItem[];
  // One that isn't a list of hashes can't be checked.
  const contents = raw.contents ?? [];
  if (!Array.isArray(contents) || !contents.every(each => /^[0-9a-f]{64}$/.test(String(each)))) {
    return null;
  }
  return {
    ...adultFilmRefsOf([], refText(raw.logo), [], contents as string[]),
    // The mark is read back here, from the server's own list only.
    shots: items.flatMap(item =>
      isAdultFilmSound(item)
        ? soundItem(item.url, refText(item.title, 200))
        : adultFilmRefsOf([item]).shots
    ),
  };
}

/**
 * Everything a shot is made of, as the held list is asked about it. Its id is an entry's or a job's
 * (a Scene's take), and may name another entry than its address does: every name is asked.
 */
export function adultShotRefs(shot: AdultShotLike): AdultMediaRef[] {
  const still = shot.stillEntryId?.trim();
  return [
    { url: shot.url, entryId: shot.entryId, promptId: shot.promptId || shot.entryId },
    ...(shot.promptId && shot.entryId ? [{ promptId: shot.entryId }] : []),
    ...(shot.cutFrom ? [{ url: shot.cutFrom }] : []),
    ...(shot.pipUrl ? [{ url: shot.pipUrl }] : []),
    ...(still ? [{ promptId: still, entryId: still }] : []),
    ...(shot.narrationUrl ? [{ url: shot.narrationUrl }] : []),
  ];
}

/** Does any of a shot's media name a take that may not leave? */
export function adultShotHeld(shot: AdultShotLike, index: AdultHeldIndex): boolean {
  return index.size > 0 && adultShotRefs(shot).some(ref => index.held(ref));
}

/** The shots (with their place in the list) that may not leave. */
export function adultHeldShots<T extends AdultShotLike>(
  shots: readonly T[],
  index: AdultHeldIndex
): Array<{ shot: T; position: number }> {
  const held: Array<{ shot: T; position: number }> = [];
  shots.forEach((shot, position) => {
    if (adultShotHeld(shot, index)) held.push({ shot, position });
  });
  return held;
}

/** The register for a page's own gallery (the same test the server runs, run in the page). */
export function adultHeldIndexFromEntries(entries: readonly AdultMarked[]): AdultHeldIndex {
  return adultHeldIndex(nextAdultHeldRegister(emptyAdultHeldRegister(), entries));
}

/* ---- films whose clips the server can't follow ---- */

/**
 * What the exits say of a film the server can't check from its clips, by cause: only what is so,
 * with no word on what would let it go.
 */
export const ADULT_COMPUTED_HOLD_REASONS = {
  /** It names a clip that is no longer in the Gallery. */
  clipsGone:
    'some of its clips are no longer in the Gallery, so the film can’t be checked from them',
  /** It was kept with no clip list (made by an earlier version). */
  noClipList: 'it was kept without a list of its clips, so the film can’t be checked from them',
  /** A stitch with a clip no check ever marked. */
  stitchClipUnchecked:
    'a clip in it has no check of its own, so the film can’t be checked from its clips',
  /** clipsGone, and the server checks its files and the film itself (adult/film-own-check-server.ts). */
  filmChecking:
    'some of its clips are no longer in the Gallery, so the film itself is being checked: try again in a few minutes',
  /** The same, while that check has given no answer it could go by, or can't run. */
  filmNoAnswer:
    'some of its clips are no longer in the Gallery, and the adult check has no answer about the film itself yet: try again later',
  /** The same, for a file larger than the app can read. */
  filmTooLarge:
    'some of its clips are no longer in the Gallery, and the film is too large to be checked itself',
} as const;

const COMPUTED_HOLD_REASONS = new Set<string>(Object.values(ADULT_COMPUTED_HOLD_REASONS));

/** Of those, the ones the film only waits with: the server's own check of it decides. */
export const ADULT_FILM_WAITS_REASONS: ReadonlySet<string | undefined> = new Set([
  ADULT_COMPUTED_HOLD_REASONS.filmChecking,
  ADULT_COMPUTED_HOLD_REASONS.filmNoAnswer,
]);

/** What the legacy-film rule reads of a Gallery row (the server's copy). */
export type AdultLegacyFilmRow = AdultMarked & {
  prompt?: string;
  userTags?: readonly string[];
  derivedKind?: string;
  images?: readonly { filename?: string; subfolder?: string; type?: string }[];
  adultMediaKeys?: readonly string[];
};

/**
 * A film the rule is about: a stitch (its `stitch` tag, or a "Stitched film" prompt) or an
 * "Assembled film" — the films that may have been kept with no clip list. Null: any other entry.
 */
export function adultLegacyFilmKind(entry: AdultLegacyFilmRow): 'stitch' | 'assembled' | null {
  const prompt = entry.prompt?.trim() ?? '';
  if ((entry.userTags ?? []).includes('stitch') || /^Stitched film\b/.test(prompt)) return 'stitch';
  if (/^Assembled film\b/.test(prompt)) return 'assembled';
  return null;
}

/**
 * May the server pass this film on the strength of its clips? Not when it has no passed check of
 * its own (a gate's pass on the film itself — never one it inherited) and:
 * - its recipe isn't usable: none, or a clip it names is no longer in the Gallery (by entry id,
 *   job id or file) — the server can't follow what it can't find; or
 * - (a stitch) a clip in it has no mark at all — a film is never passed on clips nobody checked.
 * Such a film is "could not check" ('unchecked'), held from every exit; its owner still sees it.
 */
export function adultLegacyFilmHeld(
  film: AdultLegacyFilmRow,
  rowByKey: ReadonlyMap<string, AdultLegacyFilmRow>,
  /**
   * A job this server ran itself (its submitted graphs): a clip a run made and never filed in the
   * Gallery is still this app's — its marks are in the held list by file (recordAdultHeldClip),
   * and the film follows them through its links (adultFilmLink).
   */
  knownJob: (promptId: string) => boolean = () => false
): string | null {
  const kind = adultLegacyFilmKind(film);
  if (!kind) return null;
  const own = film.adultCheck;
  if (own?.state === 'passed' && !own.inherited) return null;
  // Held already by its own mark (the register has it): nothing to add.
  if (isGalleryEntryHidden(film)) return null;
  const shots = (film.cutRecipe?.shots ?? []) as readonly AdultShotLike[];
  if (shots.length === 0) return ADULT_COMPUTED_HOLD_REASONS.noClipList;
  for (const shot of shots) {
    const entryId = shot?.entryId?.trim();
    const keys = [
      ...(entryId ? [`e:${entryId}`, `p:${entryId}`] : []),
      ...adultRefKeys({ url: shot?.url }),
    ];
    const clip = keys.map(key => rowByKey.get(key)).find(Boolean);
    if (!clip) {
      if (entryId && knownJob(entryId)) {
        // A run's own clip, not a Gallery entry: no mark to judge a stitch by.
        if (kind === 'stitch') return ADULT_COMPUTED_HOLD_REASONS.stitchClipUnchecked;
        continue;
      }
      return ADULT_COMPUTED_HOLD_REASONS.clipsGone;
    }
    if (kind === 'stitch' && !clip.adultCheck)
      return ADULT_COMPUTED_HOLD_REASONS.stitchClipUnchecked;
  }
  return null;
}

/**
 * The films among `films` the server holds as "could not check" (adultLegacyFilmHeld), as a
 * register: worked out from the server's own Gallery rows when an exit asks — never stored, no
 * data changed. `present` is every row the clips may be found among (this owner's and the shared).
 */
export function adultLegacyFilmRegister(
  films: readonly AdultLegacyFilmRow[],
  present: readonly AdultLegacyFilmRow[] = films,
  now = Date.now(),
  knownJob?: (promptId: string) => boolean
): AdultHeldRegister {
  const rowByKey = new Map<string, AdultLegacyFilmRow>();
  for (const row of present) {
    if (row.id) rowByKey.set(`e:${row.id}`, row);
    if (row.promptId?.trim()) rowByKey.set(`p:${row.promptId.trim()}`, row);
    for (const key of adultMediaKeys(row)) if (!rowByKey.has(key)) rowByKey.set(key, row);
  }
  const register = emptyAdultHeldRegister();
  for (const film of films) {
    const reason = film.id ? adultLegacyFilmHeld(film, rowByKey, knownJob) : null;
    if (!reason) continue;
    register.entries[film.id!] = {
      ...(film.promptId ? { p: film.promptId } : {}),
      k: adultMediaKeys(film),
      s: 'unchecked',
      t: now,
      r: reason,
    };
  }
  return register;
}

/** The most addresses one ask of /api/adult-check/held may carry (the page sends batches). */
export const ADULT_HELD_ASK_MAX = 2000;

/**
 * For each of `refs` held only by a hold the server works out (a film it can't check from its
 * clips): its reason, counted. (An unreadable register is said by the routes themselves —
 * AdultHeldIndex.unreadable, ADULT_REGISTER_UNREADABLE.) A ref held for another reason too (withheld,
 * pending) is left to that reason.
 */
export function adultComputedHoldCounts(
  index: AdultHeldIndex,
  refs: readonly AdultMediaRef[]
): Map<string, number> {
  const counts = new Map<string, number>();
  if (!index.marks) return counts;
  for (const ref of refs) {
    const marks = index.marks(ref);
    if (marks.length === 0 || marks.some(mark => !mark.why || !COMPUTED_HOLD_REASONS.has(mark.why)))
      continue;
    const why = marks[0]!.why!;
    counts.set(why, (counts.get(why) ?? 0) + 1);
  }
  return counts;
}

/** How many of `refs` are held only by a hold the server works out (adultComputedHoldCounts). */
export function adultLegacyFilmCount(
  index: AdultHeldIndex,
  refs: readonly AdultMediaRef[]
): number {
  let total = 0;
  for (const count of adultComputedHoldCounts(index, refs).values()) total += count;
  return total;
}

/** The sentence(s) a refusal or a left-out note adds for those (empty: none), by reason. */
export function adultLegacyFilmNote(index: AdultHeldIndex, refs: readonly AdultMediaRef[]): string {
  return adultComputedHoldNote(adultComputedHoldCounts(index, refs));
}

/** A reason said of several films. */
const computedReasonForMany = (why: string): string =>
  why
    .replace('it was kept', 'they were kept')
    .replace('a clip in it has no check of its own', 'a clip in each has no check of its own')
    .replace(/\bits clips\b/g, 'their clips')
    .replace('the film can’t', 'the films can’t')
    .replace('the film itself is', 'the films themselves are')
    .replace('about the film itself', 'about the films themselves')
    .replace(
      'the film is too large to be checked itself',
      'the films are too large to be checked themselves'
    );

/** adultLegacyFilmNote's sentence(s) from counts by reason (a page has the server's reasons). */
export function adultComputedHoldNote(counts: ReadonlyMap<string, number>): string {
  return [...counts]
    .map(
      ([why, count]) =>
        `${plural(count, 'film')}: ${count === 1 ? why : computedReasonForMany(why)}.`
    )
    .join(' ');
}

/* ---- what a route says when it leaves a take out or refuses ---- */

const plural = (count: number, word: string) => `${count} ${word}${count === 1 ? '' : 's'}`;

/** "2 withheld pictures left out" — the note a route that skips held takes sends back. */
export function adultHeldLeftOutMessage(count: number, noun = 'picture'): string {
  return `${plural(count, `withheld ${noun}`)} left out — the adult check hasn't passed ${count === 1 ? 'it' : 'them'}.`;
}

/**
 * What a backup or an export was made without because it couldn't be told; '' for none. `again`: a
 * file couldn't be read, so another try can help.
 */
export function couldNotCheckLeftOutMessage(count: number, again = false, noun = ''): string {
  if (count <= 0) return '';
  return `${noun ? plural(count, noun) : count} could not be checked, so ${count === 1 ? 'it was' : 'they were'} left out.${again ? ' Try again later.' : ''}`;
}

/**
 * The refusal of a film, cut, package or share that holds a take the adult check hasn't passed:
 * which shots, and what to do.
 */
export function adultHeldBlockedMessage(
  titles: readonly string[],
  what = 'film',
  ending = 'Take them out of the cut and try again.'
): string {
  const named = titles.slice(0, 6).map(title => title.trim() || 'a shot');
  const more = titles.length > named.length ? ` and ${titles.length - named.length} more` : '';
  return (
    `This ${what} can't leave the app: ${plural(titles.length, 'shot')} ` +
    `(${named.join(', ')}${more}) ${titles.length === 1 ? 'is' : 'are'} withheld or not passed by the adult check. ` +
    ending
  );
}

/** A cloud engine upload of a take that may not leave. */
export function adultHeldUploadMessage(): string {
  return "This picture can't go to a cloud engine: the adult check hasn't passed it, or the picture it was made from.";
}

/** The titles of a film's held shots ("Shot 3" when it has none), for adultHeldBlockedMessage. */
export function adultHeldShotTitles(
  held: readonly { shot: AdultShotLike; position: number }[]
): string[] {
  return held.map(({ shot, position }) => shot.title?.trim() || `Shot ${position + 1}`);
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

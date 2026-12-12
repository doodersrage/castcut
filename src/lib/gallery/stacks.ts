/**
 * Stacks (Gallery item 4, 2026-12-10): the takes of one Shot sit in one stack, and derived
 * versions (upscales, edits, refines) sit in their original's stack. A closed stack shows only its
 * top — the Shot's kept take, else the newest finished member — with a count; an open stack shows
 * every member, right after its top. "Flat" shows every file, as the Gallery did before.
 *
 * Nothing is stored: a stack is worked out from the entries' `parentGalleryEntryId` (lineage) and
 * from which Shot each take is on. The Gallery never imports the Scene code, so Play registers a
 * source for the take → Shot lookup at app start (play/features.ts), as it does for take marks.
 * With none registered, takes stack by lineage only.
 *
 * Stacking runs once on the sorted, filtered list, before film runs, experiments and batches are
 * grouped and before paging. Only a stack's top takes part in that grouping; an open stack's other
 * members are drawn right after their top, inside whatever block the top is in. So a closed stack
 * is one entry everywhere (paging, select-all, review, the lightbox), and an open one is its
 * members everywhere.
 */

import type { ExperimentGroup } from '../experiment/groups';
import type { ComfyGalleryEntry } from './comfyui-gallery-entry';
import { galleryTakeKeysOf } from './take-marks';

/** The Shot a take is on. */
export type GalleryTakeShot = {
  shotId: string;
  shotName: string;
  /** The Shot's kept take. */
  kept: boolean;
};

/** Every take's Shot, by each id the take answers to (its id, prompt id, clip's prompt id). */
export type GalleryTakeShotSource = () => ReadonlyMap<string, GalleryTakeShot>;

let takeShotSource: GalleryTakeShotSource | null = null;

export function registerGalleryTakeShotSource(next: GalleryTakeShotSource | null): void {
  takeShotSource = next;
}

/**
 * Every take's Shot now. Empty with no source (no entry is a take); null when the Shots would not
 * read — the caller then stacks by lineage only and says so.
 */
export function readGalleryTakeShots(): ReadonlyMap<string, GalleryTakeShot> | null {
  if (!takeShotSource) return new Map();
  try {
    return takeShotSource();
  } catch {
    return null;
  }
}

/** Said when the Shots would not read. */
export const GALLERY_STACKS_SHOTS_UNREADABLE =
  "Shot stacks unavailable — the Shots couldn't be read, so takes stack by version only.";

export type GalleryStackKind = 'shot' | 'lineage';

export type GalleryStack = {
  key: string;
  kind: GalleryStackKind;
  /** The Shot's name, or "Versions" for a lineage stack. */
  label: string;
  top: ComfyGalleryEntry;
  /** Top first, then the rest in the list's order. */
  members: ComfyGalleryEntry[];
};

/** What a card in a stack shows. */
export type GalleryStackInfo = {
  key: string;
  kind: GalleryStackKind;
  label: string;
  /** Members that pass the filter now. */
  count: number;
  /** 1-based place in the stack (the top is 1). */
  position: number;
  open: boolean;
  isTop: boolean;
};

function takeShotOf(
  entry: ComfyGalleryEntry,
  takeShots: ReadonlyMap<string, GalleryTakeShot>
): GalleryTakeShot | undefined {
  if (takeShots.size === 0) return undefined;
  for (const key of galleryTakeKeysOf(entry)) {
    const found = takeShots.get(key);
    if (found) return found;
  }
  return undefined;
}

/** A finished member with a picture to show: the only kind that can be a top, when there is one. */
function showable(entry: ComfyGalleryEntry): boolean {
  return entry.status === 'completed' && (entry.images?.length ?? 0) > 0;
}

function newest(entries: readonly ComfyGalleryEntry[]): ComfyGalleryEntry | undefined {
  let best: ComfyGalleryEntry | undefined;
  for (const entry of entries) {
    if (!best || entry.queuedAt > best.queuedAt) best = entry;
  }
  return best;
}

/**
 * Each entry's stack key. `byId` holds every entry (not only those passing the filter), so an
 * upscale whose original is filtered out still joins the original's stack:
 * - a take of Shot S → `shot:S`;
 * - else a derived version whose chain reaches a take of Shot S → `shot:S`;
 * - else a derived version → `lineage:<the chain's oldest entry present>`, and that entry is keyed
 *   the same (it stacks only when something derived from it is shown too).
 * Walked once per entry and remembered, so the cost is one pass over the chains, not per card.
 */
function stackKeyResolver(
  byId: ReadonlyMap<string, ComfyGalleryEntry>,
  takeShots: ReadonlyMap<string, GalleryTakeShot>
): (entry: ComfyGalleryEntry) => { key: string; shot?: GalleryTakeShot } | null {
  const memo = new Map<string, { key: string; shot?: GalleryTakeShot } | null>();

  const resolve = (entry: ComfyGalleryEntry): { key: string; shot?: GalleryTakeShot } | null => {
    if (memo.has(entry.id)) return memo.get(entry.id) ?? null;
    let result: { key: string; shot?: GalleryTakeShot } | null = null;
    const shot = takeShotOf(entry, takeShots);
    if (shot) {
      result = { key: `shot:${shot.shotId}`, shot };
    } else {
      // Walk up the parents present in the Gallery; a loop in the chain stops the walk.
      let current = entry;
      const seen = new Set<string>([entry.id]);
      const path = [entry.id];
      let ancestorShot: GalleryTakeShot | undefined;
      let loopKey: string | undefined;
      while (true) {
        const parentId = current.parentGalleryEntryId?.trim();
        const parent = parentId ? byId.get(parentId) : undefined;
        if (!parent) break;
        if (seen.has(parent.id)) {
          // A loop (corrupt data): every entry on it, and every chain leading into it, gets the
          // loop's smallest id, so they stack together whichever entry the walk starts from.
          loopKey = path.slice(path.indexOf(parent.id)).sort()[0];
          break;
        }
        seen.add(parent.id);
        path.push(parent.id);
        const parentShot = takeShotOf(parent, takeShots);
        if (parentShot) {
          ancestorShot = parentShot;
          break;
        }
        current = parent;
      }
      if (ancestorShot) {
        result = { key: `shot:${ancestorShot.shotId}`, shot: ancestorShot };
      } else if (loopKey) {
        result = { key: `lineage:${loopKey}` };
      } else if (current.id !== entry.id) {
        result = { key: `lineage:${current.id}` };
      } else {
        // A root: stacked with what is derived from it (keyed the same when they resolve).
        result = { key: `lineage:${entry.id}` };
      }
    }
    memo.set(entry.id, result);
    return result;
  };
  return resolve;
}

/**
 * The stacks among `sorted` (the filtered list in its sort order). A stack needs 2 or more members
 * that pass the filter. `allEntries`: every entry, for walking lineage chains.
 */
export function buildGalleryStacks(
  sorted: readonly ComfyGalleryEntry[],
  allEntries: readonly ComfyGalleryEntry[],
  takeShots: ReadonlyMap<string, GalleryTakeShot>
): Map<string, GalleryStack> {
  const byId = new Map(allEntries.map(entry => [entry.id, entry]));
  for (const entry of sorted) if (!byId.has(entry.id)) byId.set(entry.id, entry);
  const resolve = stackKeyResolver(byId, takeShots);

  const membersByKey = new Map<string, ComfyGalleryEntry[]>();
  const shotByKey = new Map<string, GalleryTakeShot>();
  const keptIds = new Set<string>();
  const seen = new Set<string>();
  for (const entry of sorted) {
    if (seen.has(entry.id)) continue;
    seen.add(entry.id);
    const resolved = resolve(entry);
    if (!resolved) continue;
    const list = membersByKey.get(resolved.key);
    if (list) list.push(entry);
    else membersByKey.set(resolved.key, [entry]);
    if (resolved.shot) {
      shotByKey.set(resolved.key, resolved.shot);
      // Kept: the take itself (a version made from the kept take is not the kept take).
      if (takeShotOf(entry, takeShots)?.kept) keptIds.add(entry.id);
    }
  }

  const stacks = new Map<string, GalleryStack>();
  for (const [key, members] of membersByKey) {
    if (members.length < 2) continue;
    const shown = members.filter(showable);
    const kept = shown.filter(entry => keptIds.has(entry.id));
    const top = newest(kept) ?? newest(shown) ?? newest(members)!;
    const shot = shotByKey.get(key);
    stacks.set(key, {
      key,
      kind: shot ? 'shot' : 'lineage',
      label: shot ? shot.shotName.trim() || 'Shot' : 'Versions',
      top,
      members: [top, ...members.filter(entry => entry.id !== top.id)],
    });
  }
  return stacks;
}

export type StackedGalleryList = {
  /** What the Gallery shows, in order: tops, with an open stack's members right after its top. */
  list: ComfyGalleryEntry[];
  /** Tops and loose entries only — what film runs, experiments and batches are grouped from. */
  tops: ComfyGalleryEntry[];
  /** An open stack's members after its top, by the top's id. */
  openMembersByTop: Map<string, ComfyGalleryEntry[]>;
  /** Every stacked entry shown now, and what its card says. */
  infoById: Map<string, GalleryStackInfo>;
  /** A member hidden in a closed stack → its stack's key. */
  hiddenStackOf: Map<string, string>;
  /** How many files closed stacks hide now. */
  hiddenCount: number;
  stackCount: number;
  /** Stacks shown closed now. */
  closedCount: number;
};

/** `sorted` with its stacks closed, except those whose key is in `openKeys`. */
export function stackGalleryEntries(
  sorted: readonly ComfyGalleryEntry[],
  stacks: ReadonlyMap<string, GalleryStack>,
  openKeys: ReadonlySet<string>
): StackedGalleryList {
  const stackOf = new Map<string, GalleryStack>();
  for (const stack of stacks.values()) {
    for (const member of stack.members) stackOf.set(member.id, stack);
  }
  const list: ComfyGalleryEntry[] = [];
  const tops: ComfyGalleryEntry[] = [];
  const openMembersByTop = new Map<string, ComfyGalleryEntry[]>();
  const infoById = new Map<string, GalleryStackInfo>();
  const hiddenStackOf = new Map<string, string>();
  const placed = new Set<string>();
  let hiddenCount = 0;
  let closedCount = 0;

  for (const entry of sorted) {
    if (placed.has(entry.id)) continue;
    const stack = stackOf.get(entry.id);
    if (!stack) {
      placed.add(entry.id);
      list.push(entry);
      tops.push(entry);
      continue;
    }
    if (stack.top.id !== entry.id) {
      // A member: shown after its top when open, hidden when closed.
      continue;
    }
    const open = openKeys.has(stack.key);
    const base = {
      key: stack.key,
      kind: stack.kind,
      label: stack.label,
      count: stack.members.length,
      open,
    };
    placed.add(entry.id);
    list.push(entry);
    tops.push(entry);
    infoById.set(entry.id, { ...base, position: 1, isTop: true });
    const rest = stack.members.slice(1);
    if (open) {
      openMembersByTop.set(entry.id, rest);
      rest.forEach((member, index) => {
        placed.add(member.id);
        list.push(member);
        infoById.set(member.id, { ...base, position: index + 2, isTop: false });
      });
    } else {
      for (const member of rest) hiddenStackOf.set(member.id, stack.key);
      hiddenCount += rest.length;
      closedCount += 1;
    }
  }

  return {
    list,
    tops,
    openMembersByTop,
    infoById,
    hiddenStackOf,
    hiddenCount,
    stackCount: stacks.size,
    closedCount,
  };
}

/**
 * Groups made from the tops, with each open stack's members put back right after their top — so
 * an open stack stays together inside the block its top is in.
 */
export function expandGroupsWithOpenStacks(
  groups: readonly ExperimentGroup[],
  openMembersByTop: ReadonlyMap<string, ComfyGalleryEntry[]>
): ExperimentGroup[] {
  if (openMembersByTop.size === 0) return [...groups];
  return groups.map(group => {
    if (!group.entries.some(entry => openMembersByTop.has(entry.id))) return group;
    return {
      ...group,
      entries: group.entries.flatMap(entry => [entry, ...(openMembersByTop.get(entry.id) ?? [])]),
    };
  });
}

/**
 * Paging units for open stacks whose top is in no block: an open stack pages as one unit (split
 * only when it is bigger than a page), like a block. Not drawn as a block — paging only.
 */
export function openStackPagingUnits(
  groups: readonly ExperimentGroup[],
  stacked: Pick<StackedGalleryList, 'openMembersByTop' | 'list'>
): ExperimentGroup[] {
  if (stacked.openMembersByTop.size === 0) return [];
  const inGroup = new Set<string>();
  for (const group of groups) {
    if (group.entries.length < 2) continue;
    for (const entry of group.entries) inGroup.add(entry.id);
  }
  const byId = new Map(stacked.list.map(entry => [entry.id, entry]));
  const units: ExperimentGroup[] = [];
  for (const [topId, members] of stacked.openMembersByTop) {
    const top = byId.get(topId);
    if (!top || inGroup.has(topId) || members.length === 0) continue;
    units.push({
      id: `stack-${topId}`,
      label: '',
      parentPrompt: '',
      entries: [top, ...members],
      variants: { seeds: [], cfgValues: [], stepValues: [] },
    });
  }
  return units;
}

/** Where the Gallery may stack: off when a filter pins one file, one kind, or a clean-up list. */
export function galleryStackingAllowed(filter: {
  derivativeOfEntryId?: string;
  focusEntryId?: string;
  derivedKind?: unknown;
  duplicatesOnly?: boolean;
  atRiskOnly?: boolean;
  needsVisionReview?: boolean;
}): boolean {
  return (
    !filter.derivativeOfEntryId?.trim() &&
    !filter.focusEntryId?.trim() &&
    !filter.derivedKind &&
    !filter.duplicatesOnly &&
    !filter.atRiskOnly &&
    !filter.needsVisionReview
  );
}

/** "Stack · 5" (closed top), "Stack · 2 of 5" (open). */
export function galleryStackBadgeText(info: GalleryStackInfo): string {
  return info.open ? `Stack · ${info.position} of ${info.count}` : `Stack · ${info.count}`;
}

/** The badge's spoken name: what it is and what a press does. */
export function galleryStackBadgeLabel(info: GalleryStackInfo): string {
  const what = info.kind === 'shot' ? `Shot ${info.label}` : 'versions';
  return info.open
    ? `Close stack (${what}, ${info.position} of ${info.count})`
    : `Open stack (${what}, ${info.count} files)`;
}

/**
 * The selection without files hidden in closed stacks: whatever hid them (closing a stack, Flat →
 * Stacks, a new top, a filter forming a stack), bulk actions reach only what is shown. Returns
 * `selected` itself when nothing is hidden, so callers can skip a state update.
 */
export function withoutHiddenStackMembers(
  selected: readonly string[],
  hiddenStackOf: ReadonlyMap<string, string>
): readonly string[] {
  if (hiddenStackOf.size === 0 || !selected.some(id => hiddenStackOf.has(id))) return selected;
  return selected.filter(id => !hiddenStackOf.has(id));
}

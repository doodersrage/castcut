/**
 * A take's made-from record as stored (stale takes, take-made-from.ts): its type and normalisers,
 * and the hash of the words a clip says ({@link clipLineHash}) — importing nothing from the
 * planner or Scenes, so the Day planner (a still's fields, a line the app clears) and Scenes (a
 * take's) can read it.
 */
import { normalizeSpokenLine, normalizeSpokenLineTone } from '../video/ltx25-renderer';
import { normalizeDubLanguage } from './dub';
import { shortHash, stableJson } from './shot-hash';

/**
 * The groups of a shot a still is made from, in the order a mark names them. The line is not one:
 * the still prompt never reads it — the clip says it (clipLineHash, take-made-from.ts).
 */
export const TAKE_GROUPS = [
  'beat',
  'place',
  'pose',
  'people',
  'kit',
  'clothes',
  'mood',
  'weather',
  'light',
  'side',
  'other',
] as const;

export type TakeGroup = (typeof TAKE_GROUPS)[number];

/** The version of the grouping: a record of another version reads as unknown, never marked. */
export const TAKE_MADE_FROM_VERSION = 1;

/**
 * What a take was made from: one short hash per group of its shot as queued (after a run's or the
 * page's fills — the beat drawn, the kit picked, the side set — the shot as it was rendered).
 * A group missing from a record is unknown for that take. `side` is recorded only when a side was
 * set.
 */
export type TakeMadeFrom = { v: typeof TAKE_MADE_FROM_VERSION } & Partial<
  Record<TakeGroup, string>
>;

const HASH_RE = /^[0-9a-z]{1,24}$/;

/** A stored made-from record read back; undefined (unknown) when it isn't one of this version. */
export function normalizeTakeMadeFrom(raw: unknown): TakeMadeFrom | undefined {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return undefined;
  const record = raw as Record<string, unknown>;
  if (record.v !== TAKE_MADE_FROM_VERSION) return undefined;
  const out: TakeMadeFrom = { v: TAKE_MADE_FROM_VERSION };
  for (const group of TAKE_GROUPS) {
    const value = record[group];
    if (typeof value === 'string' && HASH_RE.test(value)) out[group] = value;
  }
  return Object.keys(out).length > 1 ? out : undefined;
}

/**
 * The version a clip's line record carries since the app's own line clears were recorded
 * ({@link DaySlotLineCleared}): `2:<hash>`. A bare `<hash>` is a clip recorded before (3a). Only
 * an empty line reads differently by version: see take-made-from.ts clipLineStale.
 */
export const CLIP_LINE_VERSION = 2;

const CLIP_LINE_RE = /^(?:2:)?[0-9a-z]{1,24}$/;

/** A stored clip-line record read back (either version); undefined (unknown) when it isn't one. */
export function normalizeClipLineHash(raw: unknown): string | undefined {
  return typeof raw === 'string' && CLIP_LINE_RE.test(raw) ? raw : undefined;
}

/** A clip-line record's hash and version (1: recorded before the app's clears were). */
export function readClipLine(raw: unknown): { hash: string; v: 1 | 2 } | undefined {
  const record = normalizeClipLineHash(raw);
  if (!record) return undefined;
  return record.startsWith('2:') ? { hash: record.slice(2), v: 2 } : { hash: record, v: 1 };
}

function cleanValue(value: unknown): unknown {
  if (typeof value === 'string') return value.trim() || undefined;
  if (value === null || value === false) return undefined;
  return value;
}

/** A record's short hash, its empty fields (blank, null, false, undefined) left out. */
export function fieldsHash(value: Record<string, unknown>): string {
  const cleaned: Record<string, unknown> = {};
  for (const [key, entry] of Object.entries(value)) {
    const next = cleanValue(entry);
    if (next !== undefined) cleaned[key] = next;
  }
  return shortHash(stableJson(cleaned));
}

/** The fields of a shot the words of its clip are read from. */
export type ClipLineFields = {
  line?: string;
  partnerLine?: string;
  replyLine?: string;
  lineTone?: unknown;
  lineLanguage?: string;
};

/**
 * The words a clip of this shot speaks, hashed (bare): what runDayAnimate says — her line, else
 * the partner's (a two-shot where only he speaks), the reply, how it is said (natural = none) and
 * the language it is dubbed in. The line as first written (before a dub) is not said, so not read.
 */
export function clipLineWordsHash(slot: ClipLineFields): string {
  const line = normalizeSpokenLine(slot.line);
  return fieldsHash({
    line,
    partner: line ? undefined : normalizeSpokenLine(slot.partnerLine),
    reply: normalizeSpokenLine(slot.replyLine),
    tone: normalizeSpokenLineTone(slot.lineTone),
    language: normalizeDubLanguage(slot.lineLanguage),
  });
}

/** A clip's line record as a new clip stores it: `2:<hash>` ({@link CLIP_LINE_VERSION}). */
export function clipLineHash(slot: ClipLineFields): string {
  return `${CLIP_LINE_VERSION}:${clipLineWordsHash(slot)}`;
}

/**
 * Who cleared a shot's line (Loose Scenes, the user's rule 2026-12-07: "when the app clears the
 * line itself, don't show 'made before the line changed' on older clips; mark only when I changed
 * the line"): set by clearDaySlotLine (planner.ts) — a new take on a Scene not from a script
 * clears the line, its tone and reply — as the bare hash of the words left
 * ({@link clipLineWordsHash}). While the shot still says exactly that, its line is the app's
 * clear, not yours. Any edit to the words since makes it differ: it no longer counts (and the
 * planner's normaliser drops it).
 */
export type DaySlotLineCleared = string;

const LINE_CLEARED_RE = /^[0-9a-z]{1,24}$/;

/** A stored app-clear record read back, while it still matches the slot's words; else undefined. */
export function normalizeLineClearedByApp(
  raw: unknown,
  slot: ClipLineFields
): DaySlotLineCleared | undefined {
  if (typeof raw !== 'string' || !LINE_CLEARED_RE.test(raw)) return undefined;
  return raw === clipLineWordsHash(slot) ? raw : undefined;
}

/**
 * What marks a take beside its shot's groups ({@link TAKE_GROUPS}): `master`, a shot cut from a
 * master take whose master take has changed since (take-made-from.ts masterTakeStale). Named
 * last in a mark: "Made before the beat and the master take changed". `mix` and `partner` name the
 * part of the `mood` and `people` groups that changed, when it can be told (take-made-from.ts
 * staleParts): the mark then says "the mix" or "the partner", never "the mood" for another field.
 */
export const STALE_PARTS = [...TAKE_GROUPS, 'mix', 'partner', 'master'] as const;

export type StalePart = (typeof STALE_PARTS)[number];

/**
 * A shot cut from a master (the user's rule 2026-12-07: "a shot cut from a master records what the
 * shot was and which master take it came from, so it's marked when either changes"): the master
 * Scene, its take the cut came from, and that take's print ({@link masterTakePrint}) as it was
 * when cut. Unset on a take: not a cut, or a cut made before this was recorded — unknown, never
 * marked.
 */
export type TakeCutFrom = { scene: string; take: string; print: string };

/**
 * A master take's print: its id and the picture a cut is taken from (`imageUrl`). It changes when
 * the master is rendered again (a new take kept), another take is kept, or the kept take's picture
 * is replaced (a finish). Not the master's clip: a cut is made from the still, so a clip made on
 * the master later doesn't change what the shot was cut from.
 */
export function masterTakePrint(take: { id: string; imageUrl: string }): string {
  return fieldsHash({ id: take.id, image: take.imageUrl });
}

const ID_MAX = 160;

/** A stored cut-from record read back; undefined (unknown) when any part is missing or malformed. */
export function normalizeTakeCutFrom(raw: unknown): TakeCutFrom | undefined {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return undefined;
  const record = raw as Record<string, unknown>;
  const id = (value: unknown) =>
    typeof value === 'string' && value.trim() && value.trim().length <= ID_MAX ? value.trim() : '';
  const scene = id(record.scene);
  const take = id(record.take);
  const print = typeof record.print === 'string' && HASH_RE.test(record.print) ? record.print : '';
  return scene && take && print ? { scene, take, print } : undefined;
}

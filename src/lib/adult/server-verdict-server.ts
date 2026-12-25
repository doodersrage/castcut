/**
 * Server: the server's own adult verdicts (P3, 2026-12-20). A page's word can only tighten a hold;
 * only the server lifts one, on its own verdict about bytes it read itself. Verdicts are kept in
 * the existing `comfy_file_checks` table (sqlite/comfy-file-owners.ts) — no new table, kv key or
 * migration:
 *
 * - picture strength: the rows the picture check already writes, under a file's bare key
 *   (untraced-file-check-server.ts), and a clean `/api/adult-classify` read by reference.
 * - gate strength: rows under `gate:<file key>` (a ComfyUI file) or
 *   `gate:kept:<owner>:<entry>:<index>` (a kept Gallery copy) — the vision age gate passed on those
 *   exact bytes (`sha256`). The reason says which questions were asked (`asked=age,bare|…`).
 * - `gate:e:<owner>:<entry>`: the per-entry marker written when the server confirmed a Gallery
 *   picture (adult-release-server.ts) — what the computed "unconfirmed pass" holds read.
 *
 * Older versions read this table only by exact bare key, so they never see `gate:` rows.
 *
 * Server code (sqlite), not marked server-only: the register (sqlite/adult-held.ts) loads it.
 */

import { createHash } from 'node:crypto';

import { adultFileKey } from '@/lib/gallery/adult-check';
import {
  comfyFileCheckCleared,
  readComfyFileCheck,
  writeComfyFileCheck,
  type ComfyFileCheckState,
  type ComfyFileRef,
} from '@/lib/sqlite/comfy-file-owners';
import { kvScopeForUser } from '@/lib/sqlite/kv';
import { readSubmittedGraph } from '@/lib/sqlite/submitted-graphs';
import {
  getStudioDb,
  inStudioWrite,
  studioDbInTransaction,
  studioDbStamp,
} from '@/lib/sqlite/studio-db';
import { adultCheckSignals } from './adult-check-needed';
import {
  ADULT_GATE_MIN_APPARENT_AGE,
  decideAdultGate,
  replyCouldNotCheck,
} from './adult-appearance-gate';
import type { AdultGateVisionResult } from './adult-appearance-gate-server';

const GATE = 'gate:';

/** '' / null / '_global' (sign-in off) is the shared owner. */
export function verdictOwnerScope(owner: string | null | undefined): string {
  const trimmed = owner?.trim() ?? '';
  return kvScopeForUser(trimmed === '_global' ? '' : trimmed);
}

/** A ComfyUI file's gate verdict key. */
export function gateFileKey(file: ComfyFileRef): string | null {
  const key = adultFileKey(file);
  return key ? gateKeyOf(key) : null;
}

/** gateFileKey, for a file known by its key only. */
export function gateKeyOf(fileKey: string): string {
  return `${GATE}${fileKey}`;
}

/** A kept Gallery copy's gate verdict key (its original, else its small copy). */
export function gateKeptKey(owner: string | null | undefined, entryId: string, index = 0): string {
  return `${GATE}kept:${verdictOwnerScope(owner)}:${entryId.trim()}:${index}`;
}

/** The marker the server writes when it confirmed a Gallery entry. */
export function gateEntryMarkerKey(owner: string | null | undefined, entryId: string): string {
  return `${GATE}e:${verdictOwnerScope(owner)}:${entryId.trim()}`;
}

/** What the gate was asked: the age question, the bare-skin one, or a clip's frames. */
export type GateAsked = 'age' | 'bare' | 'frames';

export type GateVerdict = { state: ComfyFileCheckState; asked: Set<GateAsked>; why: string };

const encodeReason = (asked: readonly GateAsked[], why: string) =>
  `asked=${[...new Set(asked)].sort().join(',')}|${why}`.slice(0, 500);

/** The gate verdict on these bytes under this key; null: none. Never throws. */
export function readGateVerdict(key: string | null, sha256: string | null): GateVerdict | null {
  if (!key || !sha256) return null;
  try {
    const row = readComfyFileCheck(key, sha256);
    if (!row) return null;
    const [head, ...rest] = (row.reason ?? '').split('|');
    const asked = new Set<GateAsked>(
      (head?.startsWith('asked=') ? head.slice(6).split(',') : []).filter(
        (each): each is GateAsked => each === 'age' || each === 'bare' || each === 'frames'
      )
    );
    return { state: row.state, asked, why: rest.join('|') };
  } catch {
    return null;
  }
}

/**
 * Write a check's result for these bytes. A stored 'withheld' is kept: false. Throws when it
 * can't be written.
 */
export function writeFileCheckUnlessWithheld(
  key: string,
  sha256: string,
  state: ComfyFileCheckState,
  why: string | null
): boolean {
  return inStudioWrite(() => {
    if (state !== 'withheld' && readComfyFileCheck(key, sha256)?.state === 'withheld') return false;
    writeComfyFileCheck(key, sha256, state, why);
    return true;
  });
}

/** Write a gate verdict (the server's own read only). Throws when it can't be written. */
export function writeGateVerdict(
  key: string,
  sha256: string,
  state: ComfyFileCheckState,
  asked: readonly GateAsked[],
  why: string
): void {
  // A withheld verdict on these bytes sticks: asking again (a vision answer can differ) never
  // turns it into a pass.
  if (!writeFileCheckUnlessWithheld(key, sha256, state, encodeReason(asked, why))) return;
  bumpServerVerdictGeneration();
}

/**
 * The picture check's clean read of bytes the server read itself, kept under the bare file key.
 * Never over a withheld verdict on the same bytes. Throws when the store can't be written.
 */
export function writePictureClear(fileKey: string, sha256: string, why: string): void {
  writeFileCheckUnlessWithheld(fileKey, sha256, 'clear', why);
}

/** The picture check's verdict (bare key) on these bytes; null: none. Never throws. */
export function readPictureVerdict(file: ComfyFileRef, sha256: string): ComfyFileCheckState | null {
  const key = adultFileKey(file);
  if (!key) return null;
  try {
    return readComfyFileCheck(key, sha256)?.state ?? null;
  } catch {
    return null;
  }
}

/** Is a Gallery entry confirmed by the server (its marker written)? Never throws (no: false). */
export function entryConfirmed(owner: string | null | undefined, entryId: string): boolean {
  try {
    return comfyFileCheckCleared(gateEntryMarkerKey(owner, entryId));
  } catch {
    return false;
  }
}

/** Mark an entry confirmed (with the hash of the bytes the server checked). Throws on failure. */
export function markEntryConfirmed(
  owner: string | null | undefined,
  entryId: string,
  sha256: string
): void {
  writeComfyFileCheck(
    gateEntryMarkerKey(owner, entryId),
    sha256,
    'clear',
    'confirmed by the server'
  );
  bumpServerVerdictGeneration();
}

let verdictGeneration = 0;
let markersSeen: { stamp: string; markers: string } | null = null;
/**
 * Changes whenever the server writes a gate verdict or a marker (the computed holds redo): the
 * stored markers are counted (markers are only ever added). Throws when the rows can't be read.
 */
export function serverVerdictGeneration(): number {
  const stamp = studioDbStamp();
  if (markersSeen?.stamp === stamp) return verdictGeneration;
  const row = getStudioDb()
    .prepare(
      `SELECT COUNT(*) AS count, MAX(rowid) AS last FROM comfy_file_checks
       WHERE file_key >= ? AND file_key < ?`
    )
    .get(`${GATE}e:`, `${GATE}e;`) as { count: number; last: number | null };
  const markers = `${row.count} ${row.last ?? ''}`;
  const changed = markersSeen?.markers !== markers;
  if (changed) verdictGeneration += 1;
  // Rows a transaction still open has written may be undone: looked at again after it.
  if (!studioDbInTransaction()) markersSeen = { stamp, markers };
  else if (changed) markersSeen = null;
  return verdictGeneration;
}
export function bumpServerVerdictGeneration(): void {
  verdictGeneration += 1;
}

/** The prompt ids of the jobs that wrote this file (comfy_owned_files). Never throws. */
export function fileJobIds(file: ComfyFileRef): string[] {
  const key = adultFileKey(file);
  return key ? fileJobIdsByKey(key) : [];
}

/** fileJobIds, for a file known by its key only. Never throws. */
export function fileJobIdsByKey(key: string): string[] {
  try {
    const rows = getStudioDb()
      .prepare(
        'SELECT DISTINCT prompt_id FROM comfy_owned_files WHERE file_key = ? AND prompt_id IS NOT NULL'
      )
      .all(key) as Array<{ prompt_id?: string | null }>;
    return rows.map(row => row.prompt_id ?? '').filter(Boolean);
  } catch {
    return [];
  }
}

/**
 * What the server itself knows of a job from the graph it sent (submitted_graphs): 'adult' — its
 * words are adult (the gate is needed; nudity was asked for); 'plain' — a graph with no adult
 * signal; null — no graph kept. Never throws.
 */
export function jobGraphRating(promptId: string | null | undefined): 'adult' | 'plain' | null {
  const id = promptId?.trim();
  if (!id) return null;
  try {
    const graph = readSubmittedGraph(id);
    if (!graph) return null;
    return adultCheckSignals({ graph: graph.graph }).length > 0 ? 'adult' : 'plain';
  } catch {
    return null;
  }
}

/**
 * The questions the server asks itself before it lifts a hold on a still: the age question, and
 * the bare-skin question unless the server's own record of the job says nudity was asked for (its
 * graph's words). Unknown mood or rating: the stricter set.
 */
export function stillQuestionsFor(promptIds: readonly (string | null | undefined)[]): {
  bare: boolean;
} {
  const nude = promptIds.some(id => jobGraphRating(id) === 'adult');
  return { bare: !nude };
}

/** Does a stored gate verdict answer what the server needs now? */
export function gateVerdictCovers(
  verdict: GateVerdict | null,
  need: { clip: boolean; bare: boolean }
): boolean {
  if (!verdict || verdict.state !== 'clear') return false;
  if (need.clip) return verdict.asked.has('frames');
  return verdict.asked.has('age') && (!need.bare || verdict.asked.has('bare'));
}

/** A moving picture, by its file name (the server's own frames question applies). */
/** Why a take stays held on a bare-skin "yes" (it goes on the administrator's review list). */
export const GATE_BARE_PENDING_WHY =
  'bare skin, and the server can’t tell that this take’s mood allows it';

/**
 * The server's own reading of a gate answer on a still: 'clear' (a pass on every question asked),
 * 'withheld' (read as not clearly adult: a plain "no", or the youngest read under age), else
 * 'pending' with why (it couldn't check; bare skin on a take whose mood the server can't tell).
 */
export function judgeGateResult(
  result: AdultGateVisionResult | null,
  asked: { bare: boolean }
): { state: ComfyFileCheckState; why: string } {
  if (!result || !result.available) {
    return {
      state: 'pending',
      why: `the adult check could not run (${result?.why ?? 'no answer'})`,
    };
  }
  const reply = result.reply;
  if (!reply || replyCouldNotCheck(reply)) {
    return { state: 'pending', why: 'the adult check gave no usable answer' };
  }
  const decision = decideAdultGate({
    visionAvailable: true,
    reply,
    strongTake: true,
    clothed: asked.bare,
  });
  if (decision.verdict === 'pass') return { state: 'clear', why: decision.reason };
  if (decision.cause === 'bare') return { state: 'pending', why: GATE_BARE_PENDING_WHY };
  const underAge =
    reply.answer === 'no' ||
    (reply.youngestAge != null && reply.youngestAge < ADULT_GATE_MIN_APPARENT_AGE);
  return underAge
    ? { state: 'withheld', why: decision.reason }
    : { state: 'pending', why: decision.reason };
}

/* ---- the vision question the server puts itself (tests put a stand-in) ---- */

type GateAsk = (input: {
  imageDataUrl: string;
  clothed: boolean;
}) => Promise<AdultGateVisionResult>;
let askForTests: GateAsk | null = null;

/** Tests: a stand-in for the vision model (null: the real one). */
export function setServerGateAskForTests(ask: GateAsk | null): void {
  askForTests = ask;
}

/** The gate's question on one picture, on the server's own LLM. Never throws. */
export async function serverGateAsk(input: {
  imageDataUrl: string;
  clothed: boolean;
}): Promise<AdultGateVisionResult> {
  try {
    if (askForTests) return await askForTests(input);
    const { askAdultAppearanceVision } = await import('./adult-appearance-gate-server');
    return await askAdultAppearanceVision({
      imageDataUrl: input.imageDataUrl,
      clothed: input.clothed,
    });
  } catch {
    return { available: true, reply: null };
  }
}

/** The tests' stand-in, when one is set (routes that ask the gate themselves use it too). */
export function serverGateAskForTests(): GateAsk | null {
  return askForTests;
}

/**
 * A server run's own check of a take it rendered (run-service-server.ts, run-clip-adult-server.ts):
 * kept as the server's verdict on those bytes — the gate's pass or plain fail (`gate`), or the
 * picture check's clean read (`picture`). Never throws (a verdict not kept is asked again).
 */
export function keepServerRunVerdict(input: {
  file: ComfyFileRef | null;
  bytes: Uint8Array;
  kind: 'gate' | 'picture';
  state: ComfyFileCheckState;
  asked?: readonly GateAsked[];
  why: string;
}): void {
  if (!input.file || input.state === 'pending') return;
  try {
    const sha256 = createHash('sha256').update(input.bytes).digest('hex');
    if (input.kind === 'gate') {
      const key = gateFileKey(input.file);
      if (key) writeGateVerdict(key, sha256, input.state, input.asked ?? ['age'], input.why);
    } else if (input.state === 'clear') {
      const key = adultFileKey(input.file);
      if (key) writePictureClear(key, sha256, input.why);
    }
  } catch (error) {
    console.warn('[adult-verdict] a run’s verdict was not kept:', error);
  }
}

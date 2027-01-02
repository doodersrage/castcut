/**
 * Server: the picture check run in the background on what waits for its first server verdict
 * since the update: the outputs that get a check of their own before they leave
 * (tool-output-check.ts queuedOutputNeedsLeaveCheck, the same rule as on the way out), and old page
 * passes the server never confirmed. Newest first, at low priority:
 *
 * - When: only while no server run renders, the LLM is free (the same rule as a run's re-check,
 *   run-recheck-server.ts) and no picture someone asked for is being checked; otherwise it waits and
 *   looks again a minute later, and it looks again between pictures.
 * - What: the picture check (the classifier, on the CPU) on bytes the server reads itself from
 *   ComfyUI, or on the app's kept original once ComfyUI has no such file (the answer is for those
 *   bytes only; a small copy never stands for its picture). It never asks the vision model: a
 *   gate-strength hold is still asked about only on its way out (adult-release-server.ts), so
 *   nothing here lifts one, and an older file that needs the full check isn't listed.
 * - Can't be read (or the check can't run): counted apart, never as checked, and tried again in the
 *   same pass, after a wait that grows while nothing can be read. A few in a row end the round.
 * - Writes: a clean read's verdict row only (comfy_file_checks, the file's own key, by content), as
 *   the way-out check would have written it; no Gallery row, mark or hold is changed. A read that
 *   flags the picture, or can't run, writes nothing: it stays held, and its way out checks it.
 * - Heal & ready says "Pictures checked since the update: N of M", and how many couldn't be read
 *   (backgroundPictureCheckStatus).
 *
 * Memory only: a restart starts a new pass over what still has no verdict.
 */

import 'server-only';

import { adultFileKey, galleryRowAsRead, type WithAdultCheck } from '@/lib/gallery/adult-check';
import type { ComfyFileRef } from '@/lib/sqlite/comfy-file-owners';
import { PICTURE_CHECK_OFF_WHY, nudityReadReason, type NudityRead } from './nudity-classifier';
import { checkedSinceUpdateText } from './nudity-model-status';

/** `index`: which of its entry's pictures it is (the app's kept copies go by it). */
export type PictureCheckFile = ComfyFileRef & { index?: number };

/** One Gallery entry waiting for its first server verdict, with the files to read. */
export type PictureCheckItem = {
  owner: string;
  entryId: string;
  /** Newest first. */
  at: number;
  files: PictureCheckFile[];
};

export type PictureCheckPassDeps = {
  /** What waits, newest first (read once at the start of a pass). */
  listWaiting: () => PictureCheckItem[];
  /** A file's bytes, read by the server itself. 'gone': ComfyUI has no such file. */
  readBytes: (file: ComfyFileRef) => Promise<Uint8Array | 'gone' | 'unread'>;
  /** The app's kept original of this very picture (never a small copy); null: none. */
  readKept?: (item: PictureCheckItem, file: PictureCheckFile) => Uint8Array | null;
  /** The picture check (the classifier only). */
  classify: (bytes: Uint8Array) => Promise<NudityRead>;
  /** A clean read kept for these bytes (never over a withheld one). */
  writeClear: (fileKey: string, sha256: string, why: string) => void;
  sha256: (bytes: Uint8Array) => string;
  /** A server run renders now: it goes first. */
  isRendering: () => boolean;
  /** The LLM's slots are all taken. */
  llmBusy: () => boolean;
  /** A picture someone asked for is being checked. */
  askedNow?: () => boolean;
};

export type PictureCheckPassStatus = {
  state: 'idle' | 'checking' | 'waiting' | 'done';
  /** Entries checked by this pass (each file of it read, clean or flagged). */
  checked: number;
  /** Entries tried and not checked: a file couldn't be read, or the check couldn't run. */
  unread?: number;
  /** Entries waiting when the pass started. */
  total: number;
};

/**
 * The pass going now and how far it has got. On globalThis: instrumentation starts the pass and
 * Heal & ready's route reads it, each with its own copy of this module.
 */
type PassHolder = { status: PictureCheckPassStatus; going: Promise<void> | null };
const passScope = globalThis as { __castcutPictureCheckPass?: PassHolder };
const pass: PassHolder = (passScope.__castcutPictureCheckPass ??= {
  status: { state: 'idle', checked: 0, total: 0 },
  going: null,
});

/** For Heal & ready: how far the background pass has got. */
export function backgroundPictureCheckStatus(): PictureCheckPassStatus {
  return { ...pass.status };
}

/** "Pictures checked since the update: N of M." ('' before a pass has found anything). */
export function backgroundPictureCheckSummary(
  state: PictureCheckPassStatus = backgroundPictureCheckStatus()
): string {
  return checkedSinceUpdateText({ state: 'bundled', checkedSinceUpdate: state });
}

/** This many in a row that couldn't be read end a round: ComfyUI is off, or the check can't run. */
const UNREAD_ENDS_ROUND = 3;
/** What the classifier says of bytes it can't open: another try rarely tells more. */
const NOT_DECODED = 'the file could not be decoded';
const NOT_DECODED_TRIES = 5;

/** What a pass remembers between its rounds. */
export type PictureCheckPassMemory = {
  /** By file key: how often it couldn't be read (Infinity: not tried again). */
  failed: Map<string, number>;
  /** By file key: read, clean or flagged. */
  read: Set<string>;
};
export const newPictureCheckPassMemory = (): PictureCheckPassMemory => ({
  failed: new Map(),
  read: new Set(),
});

/**
 * One file read and checked. 'gone': ComfyUI answered, and has no such file. 'closed': its bytes
 * can't be opened. 'unread': ComfyUI didn't answer, or the check couldn't run.
 */
async function checkOneFile(
  deps: PictureCheckPassDeps,
  item: PictureCheckItem,
  file: PictureCheckFile,
  fileKey: string
): Promise<'read' | 'unread' | 'gone' | 'closed' | 'off'> {
  const found = await deps.readBytes(file);
  const bytes = found === 'gone' ? (deps.readKept?.(item, file) ?? null) : found;
  if (!bytes) return 'gone';
  if (typeof bytes === 'string') return 'unread';
  const read = await deps.classify(bytes);
  if (read.flag === 'unknown') {
    if (read.why === PICTURE_CHECK_OFF_WHY) return 'off';
    return read.why === NOT_DECODED ? 'closed' : 'unread';
  }
  if (read.flag === 'clean') deps.writeClear(fileKey, deps.sha256(bytes), nudityReadReason(read));
  return 'read';
}

/**
 * One round of a pass: each waiting entry's files read and checked, newest first (those that
 * couldn't be read before come last), stopping as soon as a run renders, the LLM is busy or someone
 * asks for a check ('waiting': try again soon). 'unread': some couldn't be read; try those again
 * later. Resumes where it stopped (`done`, `memory`).
 */
export async function runPictureCheckPass(
  deps: PictureCheckPassDeps,
  done: Set<string> = new Set(),
  memory: PictureCheckPassMemory = newPictureCheckPassMemory()
): Promise<'done' | 'waiting' | 'unread'> {
  const items = deps.listWaiting();
  if (pass.status.state === 'idle' || pass.status.total === 0) {
    pass.status = { state: 'checking', checked: 0, total: items.length };
  }
  const { failed, read } = memory;
  const keysOf = (item: PictureCheckItem) =>
    item.files.flatMap(file => adultFileKey(file) ?? []).filter(key => !read.has(key));
  const triesOf = (item: PictureCheckItem) =>
    Math.max(0, ...keysOf(item).map(key => failed.get(key) ?? 0));
  const left = items.filter(item => !done.has(`${item.owner}\u0000${item.entryId}`));
  const tries = new Map(left.map(item => [item, triesOf(item)] as const));
  const say = (state: PictureCheckPassStatus['state'], all = false) => {
    const { unread: _before, ...status } = pass.status;
    const unread = all
      ? status.total - status.checked
      : left.filter(item => triesOf(item) > 0).length;
    pass.status = { ...status, state, ...(unread > 0 ? { unread } : {}) };
  };
  let inARow = 0;
  const byTries = (a: PictureCheckItem, b: PictureCheckItem) => {
    const [x, y] = [tries.get(a)!, tries.get(b)!];
    return x === y ? 0 : x - y;
  };
  for (const item of left.sort(byTries)) {
    if (deps.isRendering() || deps.llmBusy() || deps.askedNow?.()) {
      say('waiting');
      return 'waiting';
    }
    let missed = false;
    for (const file of item.files) {
      const fileKey = adultFileKey(file);
      if (!fileKey || read.has(fileKey)) continue;
      if (failed.get(fileKey) === Infinity) {
        missed = true;
        continue;
      }
      pass.status = { ...pass.status, state: 'checking' };
      const outcome = await checkOneFile(deps, item, file, fileKey);
      if (outcome === 'read') {
        read.add(fileKey);
        failed.delete(fileKey);
        inARow = 0;
        continue;
      }
      if (outcome === 'off') {
        // The check is switched off: nothing here can be checked until the app starts with it on.
        say('done', true);
        return 'done';
      }
      missed = true;
      const tried = (failed.get(fileKey) ?? 0) + 1;
      failed.set(fileKey, outcome === 'closed' && tried >= NOT_DECODED_TRIES ? Infinity : tried);
      // ComfyUI answered for one that is gone or can't be opened: the rest are tried.
      inARow = outcome === 'unread' ? inARow + 1 : 0;
      if (inARow < UNREAD_ENDS_ROUND) continue;
      // Not tried now, so not read either.
      say('waiting', true);
      return 'unread';
    }
    if (missed) continue;
    done.add(`${item.owner}\u0000${item.entryId}`);
    pass.status = {
      ...pass.status,
      checked: Math.min(pass.status.total, pass.status.checked + 1),
    };
  }
  const again = left.some(item =>
    keysOf(item).some(key => {
      const tried = failed.get(key) ?? 0;
      return tried > 0 && tried !== Infinity;
    })
  );
  say(again ? 'waiting' : 'done');
  return again ? 'unread' : 'done';
}

/** How long a pass waits before it looks again while a run renders or the LLM is busy. */
export const PICTURE_CHECK_PASS_RETRY_MS = 60_000;
/** The longest wait before what couldn't be read is tried again (it doubles from the one above). */
export const PICTURE_CHECK_UNREAD_RETRY_MAX_MS = 30 * 60_000;

/**
 * Run the pass in the background until it is done, waiting while a run renders or the LLM is
 * busy, and longer each time while nothing can be read. One at a time. False when one is going
 * already.
 */
export function schedulePictureCheckPass(
  makeDeps: () => PictureCheckPassDeps,
  options: {
    retryMs?: number;
    sleep?: (ms: number) => Promise<void>;
    /** The pass stopped on an error, before its end. */
    onFailed?: (error: unknown) => void;
  } = {}
): boolean {
  if (pass.going) return false;
  const sleep =
    options.sleep ??
    ((ms: number) =>
      new Promise<void>(resolve => {
        const timer = setTimeout(resolve, ms);
        timer.unref?.();
      }));
  pass.going = (async () => {
    const deps = makeDeps();
    const done = new Set<string>();
    const memory = newPictureCheckPassMemory();
    const first = options.retryMs ?? PICTURE_CHECK_PASS_RETRY_MS;
    let unreadWait = first;
    for (;;) {
      const read = memory.read.size;
      const outcome = await runPictureCheckPass(deps, done, memory).catch((error: unknown) => {
        console.error('[picture-check-pass] stopped:', error);
        options.onFailed?.(error);
        return 'done' as const;
      });
      if (outcome === 'done') return;
      if (memory.read.size > read) unreadWait = first;
      if (outcome === 'waiting') {
        await sleep(first);
        continue;
      }
      await sleep(unreadWait);
      unreadWait = Math.min(unreadWait * 2, Math.max(first, PICTURE_CHECK_UNREAD_RETRY_MAX_MS));
    }
  })().finally(() => {
    pass.going = null;
  });
  return true;
}

/** The pass going now, if any (tests wait on it). */
export function pictureCheckPassGoing(): Promise<void> | null {
  return pass.going;
}

/** Tests: forget the pass's status. */
export function resetPictureCheckPassForTests(): void {
  pass.status = { state: 'idle', checked: 0, total: 0 };
}

/* ---- the server's own deps ---- */

/**
 * Set by the run service when it loads (a Play module): does a server run render now? On
 * globalThis, like the run service's runs: Next.js can load this module more than once (route
 * bundles, instrumentation), and every copy must see the hook the run service set.
 */
const renderingHook = globalThis as { __castcutPictureCheckRendering?: () => boolean };
export const serverRunRendering = (): boolean =>
  renderingHook.__castcutPictureCheckRendering?.() ?? false;
export function onPictureCheckPassRendering(check: () => boolean): void {
  renderingHook.__castcutPictureCheckRendering = check;
}

/** Gallery rows looked at in one go. */
const LIST_BATCH = 100;

/**
 * What waits for its first server verdict, newest first: a Gallery entry with a file that has no
 * verdict row yet and gets a check of its own before it leaves (queuedOutputNeedsLeaveCheck, asked
 * here as on the way out), or an old page pass the server never confirmed whose files have none. An
 * older file that needs the full check is left to its way out. Read-only, a batch of rows at a
 * time. Never throws (empty; `onFailed` told).
 */
export async function listPictureCheckWaiting(
  onFailed?: (error: unknown) => void
): Promise<PictureCheckItem[]> {
  const [{ getStudioDb }, owners, verdicts, rule, { gateNeededFor }] = await Promise.all([
    import('@/lib/sqlite/studio-db'),
    import('@/lib/sqlite/comfy-file-owners'),
    import('./server-verdict-server'),
    import('./tool-output-check'),
    import('./untraced-file-check-server'),
  ]);
  try {
    const rows = getStudioDb()
      .prepare(
        'SELECT owner, id, COALESCE(completed_at, queued_at, 0) AS at FROM gallery_entries ' +
          'ORDER BY at DESC'
      )
      .all() as Array<{ owner: string; id: string; at: number }>;
    const jsonOf = getStudioDb().prepare(
      'SELECT json FROM gallery_entries WHERE owner = ? AND id = ?'
    );
    const hasVerdict = getStudioDb().prepare(
      "SELECT 1 AS found FROM comfy_file_checks WHERE file_key = ? AND state IN ('clear', 'withheld') LIMIT 1"
    );
    const items: PictureCheckItem[] = [];
    for (const [position, row] of rows.entries()) {
      // In batches: other requests are answered in between.
      if (position % LIST_BATCH === 0) await new Promise(resolve => setImmediate(resolve));
      // (Deleted since: nothing waits.)
      const stored = jsonOf.get(row.owner, row.id) as { json: string } | undefined;
      if (!stored) continue;
      let entry: {
        status?: string;
        images?: Array<{ filename?: string; subfolder?: string; type?: string } | null>;
        adultCheck?: { state?: string; inherited?: boolean } | null;
      };
      try {
        entry = galleryRowAsRead(JSON.parse(stored.json) as WithAdultCheck & typeof entry);
      } catch {
        continue;
      }
      if (entry.status && entry.status !== 'completed') continue;
      const files = (entry.images ?? []).flatMap((image, index) =>
        image?.filename?.trim()
          ? [
              {
                filename: image.filename.trim(),
                subfolder: image.subfolder?.trim() ?? '',
                type: image.type?.trim() || 'output',
                index,
              },
            ]
          : []
      );
      if (files.length === 0) continue;
      const oldPass =
        entry.adultCheck?.state === 'passed' &&
        !entry.adultCheck.inherited &&
        !verdicts.entryConfirmed(
          row.owner,
          row.id,
          files.flatMap(file => adultFileKey(file) ?? [])
        );
      const unchecked = files.filter(file => {
        const key = adultFileKey(file);
        if (!key || hasVerdict.get(key)) return false;
        if (oldPass) return true;
        const known = owners.comfyFileOwners(file);
        // (One its confirmed row names is compared when it is asked for, not read here each time.)
        if (!rule.queuedOutputNeedsLeaveCheck(file, known) || rule.goesByItsRow(file, known))
          return false;
        return known.some(owner => owner.origin === 'output') || !gateNeededFor(key);
      });
      if (unchecked.length === 0) continue;
      items.push({
        owner: row.owner,
        entryId: row.id,
        at: row.at,
        files: unchecked,
      });
    }
    return items;
  } catch (error) {
    console.error('[picture-check-pass] what waits could not be listed:', error);
    onFailed?.(error);
    return [];
  }
}

/** The server's own deps for a pass over `waiting` (its reads, its classifier, its verdict rows). */
export async function serverPictureCheckPassDeps(
  waiting: PictureCheckItem[]
): Promise<PictureCheckPassDeps> {
  const [{ readServerComfyFileBytes }, untraced, verdicts, seal, llm, { readGalleryOriginalFile }] =
    await Promise.all([
      import('./adult-release-server'),
      import('./untraced-file-check-server'),
      import('./server-verdict-server'),
      import('@/lib/gallery/adult-seal-server'),
      import('@/lib/llm/backpressure'),
      import('@/lib/gallery/media-store'),
    ]);
  return {
    // Listed once, at the start: one waiting meanwhile is checked on its way out.
    listWaiting: () => waiting,
    readBytes: readServerComfyFileBytes,
    readKept: (item, file) => {
      if (file.index === undefined) return null;
      try {
        const where = { userId: item.owner || null, entryId: item.entryId, index: file.index };
        const kept = readGalleryOriginalFile(where);
        return kept ? new Uint8Array(kept.buffer) : null;
      } catch {
        return null;
      }
    },
    classify: untraced.readPictureBytesNow,
    writeClear: (fileKey, sha256, why) => {
      try {
        verdicts.writePictureClear(fileKey, sha256, why);
      } catch {
        // read again on its way out
      }
    },
    sha256: seal.sha256Hex,
    isRendering: () => serverRunRendering(),
    llmBusy: llm.isLlmBusyInProcess,
    askedNow: untraced.askedPictureCheckGoing,
  };
}

/** Start the pass on this server. Idempotent. `onFailed`: what waits can't be listed, or it stopped. */
export async function startBackgroundPictureCheckPass(
  onFailed?: (error: unknown) => void
): Promise<boolean> {
  if (pass.going) return false;
  const deps = await serverPictureCheckPassDeps(await listPictureCheckWaiting(onFailed));
  // Another start may have come first while this one listed: its count is left alone.
  if (pass.going) return false;
  pass.status = { state: 'idle', checked: 0, total: 0 };
  return schedulePictureCheckPass(() => deps, onFailed ? { onFailed } : {});
}

/**
 * The pass at server start (instrumentation-node.ts), in this process: no call over HTTP, so
 * sign-in has nothing to refuse (#171). One that can't start, or stops, is logged and said
 * (`notice`: noticeOwnCallFailed, to the administrator). Never throws.
 */
export async function startPictureCheckPassAtStartup(
  notice: (input: { key: string; title: string; reason: string }) => unknown
): Promise<void> {
  const failed = (error: unknown) => {
    const detail = (error instanceof Error ? error.message : String(error)).replace(/[.\s]+$/, '');
    void notice({
      key: 'picture-check-pass',
      title: "The background picture check didn't finish",
      reason: `${detail}. Pictures it didn't reach stay held until they are checked. Restarting the app starts it again.`,
    });
  };
  try {
    await startBackgroundPictureCheckPass(failed);
  } catch (error) {
    console.warn('[picture-check-pass] start failed', error);
    failed(error);
  }
}

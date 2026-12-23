/**
 * Server: the picture check run in the background on what waits for its first server verdict
 * since P3 (2026-12-20, reviewer): the outputs of jobs the app queued, and old page passes the
 * server never confirmed. Newest first, at low priority:
 *
 * - When: only while no server run renders and the LLM is free (the same rule as a run's re-check,
 *   run-recheck-server.ts); otherwise it waits and looks again a minute later, and it looks again
 *   between pictures.
 * - What: the picture check (the classifier, on the CPU) on bytes the server reads itself from
 *   ComfyUI. It never asks the vision model: a gate-strength hold is still asked about only on
 *   its way out (adult-release-server.ts), so nothing here lifts one.
 * - Writes: a clean read's verdict row only (comfy_file_checks, the file's own key, by content), as
 *   the way-out check would have written it; no Gallery row, mark or hold is changed. A read that
 *   flags the picture, or can't run, writes nothing: it stays held, and its way out checks it.
 * - Heal & ready says "Pictures checked since the update: N of M" (backgroundPictureCheckStatus).
 *
 * Memory only: a restart starts a new pass over what still has no verdict.
 */

import 'server-only';

import { adultFileKey } from '@/lib/gallery/adult-check';
import type { ComfyFileRef } from '@/lib/sqlite/comfy-file-owners';
import { nudityReadReason, type NudityRead } from './nudity-classifier';

/** One Gallery entry waiting for its first server verdict, with the files to read. */
export type PictureCheckItem = {
  owner: string;
  entryId: string;
  /** Newest first. */
  at: number;
  files: ComfyFileRef[];
};

export type PictureCheckPassDeps = {
  /** What waits, newest first (read once at the start of a pass). */
  listWaiting: () => PictureCheckItem[];
  /** A file's bytes, read by the server itself; null when it can't be read now. */
  readBytes: (file: ComfyFileRef) => Promise<Uint8Array | null>;
  /** The picture check (the classifier only). */
  classify: (bytes: Uint8Array) => Promise<NudityRead>;
  /** A clean read kept for these bytes (never over a withheld one). */
  writeClear: (fileKey: string, sha256: string, why: string) => void;
  sha256: (bytes: Uint8Array) => string;
  /** A server run renders now: it goes first. */
  isRendering: () => boolean;
  /** The LLM's slots are all taken. */
  llmBusy: () => boolean;
};

export type PictureCheckPassStatus = {
  state: 'idle' | 'checking' | 'waiting' | 'done';
  /** Entries checked by this pass (each file read clean, flagged or unreadable). */
  checked: number;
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
  if (state.total === 0) return '';
  return `Pictures checked since the update: ${state.checked} of ${state.total}.`;
}

/**
 * One pass: each waiting entry's files read and checked, newest first, stopping as soon as a run
 * renders or the LLM is busy ('waiting': try again later). Resumes where it stopped (items still
 * without a verdict come back in the next list).
 */
export async function runPictureCheckPass(
  deps: PictureCheckPassDeps,
  done: Set<string> = new Set()
): Promise<'done' | 'waiting'> {
  const items = deps.listWaiting();
  if (pass.status.state === 'idle' || pass.status.total === 0) {
    pass.status = { state: 'checking', checked: 0, total: items.length };
  }
  for (const item of items) {
    const key = `${item.owner}\u0000${item.entryId}`;
    if (done.has(key)) continue;
    if (deps.isRendering() || deps.llmBusy()) {
      pass.status = { ...pass.status, state: 'waiting' };
      return 'waiting';
    }
    pass.status = { ...pass.status, state: 'checking' };
    for (const file of item.files) {
      const fileKey = adultFileKey(file);
      if (!fileKey) continue;
      const bytes = await deps.readBytes(file);
      if (!bytes) continue;
      const read = await deps.classify(bytes);
      if (read.flag === 'clean')
        deps.writeClear(fileKey, deps.sha256(bytes), nudityReadReason(read));
    }
    done.add(key);
    pass.status = {
      ...pass.status,
      checked: Math.min(pass.status.total, pass.status.checked + 1),
    };
  }
  pass.status = { ...pass.status, state: 'done' };
  return 'done';
}

/** How long a pass waits before it looks again while a run renders or the LLM is busy. */
export const PICTURE_CHECK_PASS_RETRY_MS = 60_000;

/**
 * Run the pass in the background until it is done, waiting while a run renders or the LLM is
 * busy. One at a time. False when one is going already.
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
    for (;;) {
      const outcome = await runPictureCheckPass(deps, done).catch((error: unknown) => {
        console.error('[picture-check-pass] stopped:', error);
        options.onFailed?.(error);
        return 'done' as const;
      });
      if (outcome === 'done') return;
      await sleep(options.retryMs ?? PICTURE_CHECK_PASS_RETRY_MS);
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
const renderingNow = (): boolean => renderingHook.__castcutPictureCheckRendering?.() ?? false;
export function onPictureCheckPassRendering(check: () => boolean): void {
  renderingHook.__castcutPictureCheckRendering = check;
}

/**
 * What waits for its first server verdict, newest first: a Gallery entry with a file the app's
 * own job made (owner origin 'output') that has no verdict row yet, or an old page pass the
 * server never confirmed whose files have none. Read-only. Never throws (empty; `onFailed` told).
 */
export async function listPictureCheckWaiting(
  onFailed?: (error: unknown) => void
): Promise<PictureCheckItem[]> {
  const [{ getStudioDb }, owners, verdicts] = await Promise.all([
    import('@/lib/sqlite/studio-db'),
    import('@/lib/sqlite/comfy-file-owners'),
    import('./server-verdict-server'),
  ]);
  try {
    const rows = getStudioDb()
      .prepare(
        'SELECT owner, id, queued_at, completed_at, json FROM gallery_entries ' +
          'ORDER BY COALESCE(completed_at, queued_at, 0) DESC'
      )
      .all() as Array<{
      owner: string;
      id: string;
      queued_at: number | null;
      completed_at: number | null;
      json: string;
    }>;
    const hasVerdict = getStudioDb().prepare(
      "SELECT 1 AS found FROM comfy_file_checks WHERE file_key = ? AND state IN ('clear', 'withheld') LIMIT 1"
    );
    const items: PictureCheckItem[] = [];
    for (const row of rows) {
      let entry: {
        status?: string;
        images?: Array<{ filename?: string; subfolder?: string; type?: string } | null>;
        adultCheck?: { state?: string; inherited?: boolean } | null;
      };
      try {
        entry = JSON.parse(row.json) as typeof entry;
      } catch {
        continue;
      }
      if (entry.status && entry.status !== 'completed') continue;
      const files = (entry.images ?? []).flatMap(image =>
        image?.filename?.trim()
          ? [
              {
                filename: image.filename.trim(),
                subfolder: image.subfolder?.trim() ?? '',
                type: image.type?.trim() || 'output',
              },
            ]
          : []
      );
      if (files.length === 0) continue;
      const oldPass =
        entry.adultCheck?.state === 'passed' &&
        !entry.adultCheck.inherited &&
        !verdicts.entryConfirmed(row.owner, row.id);
      const unchecked = files.filter(file => {
        const key = adultFileKey(file);
        if (!key || hasVerdict.get(key)) return false;
        return oldPass || owners.comfyFileOwners(file).some(owner => owner.origin === 'output');
      });
      if (unchecked.length === 0) continue;
      items.push({
        owner: row.owner,
        entryId: row.id,
        at: row.completed_at ?? row.queued_at ?? 0,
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
  const [{ readServerComfyFileBytes }, { readPictureBytesNow }, verdicts, seal, llm] =
    await Promise.all([
      import('./adult-release-server'),
      import('./untraced-file-check-server'),
      import('./server-verdict-server'),
      import('@/lib/gallery/adult-seal-server'),
      import('@/lib/llm/backpressure'),
    ]);
  return {
    // Listed once, at the start: one waiting meanwhile is checked on its way out.
    listWaiting: () => waiting,
    readBytes: readServerComfyFileBytes,
    classify: readPictureBytesNow,
    writeClear: (fileKey, sha256, why) => {
      try {
        verdicts.writePictureClear(fileKey, sha256, why);
      } catch {
        // read again on its way out
      }
    },
    sha256: seal.sha256Hex,
    isRendering: () => renderingNow(),
    llmBusy: llm.isLlmBusyInProcess,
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

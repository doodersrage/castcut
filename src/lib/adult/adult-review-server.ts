import 'server-only';

/**
 * The administrator's "Held for you to review" list, and what each user is told about their own
 * pictures waiting for the server's check (2026-12-08, the owner: nothing waits forever).
 *
 * One list, several sources: each source lists items keyed by content hash and records a release
 * as who and when, tied to that content. This release adds 'server-check' (a picture the server's
 * check couldn't look at for long — no vision model, the LLM off). The explicit holds of
 * feat/adult-off-explicit join with registerHeldReviewSource('explicit', …).
 *
 * Who: the administrator — a signed-in admin, or with sign-in off the one local user. A non-admin
 * on a multi-user install never sees the list: they see how many of their own pictures wait, why,
 * and how many are held for the administrator to review (never anyone else's).
 */

import { resolveRequestUser } from '@/lib/auth/access';
import { findUserById, isAuthEnabled } from '@/lib/auth/store';
import { kvScopeForUser } from '@/lib/sqlite/kv';
import {
  readAdultCheckQueue,
  readAdultCheckSettings,
  readAdultReviewRows,
  releaseAdultReview,
} from '@/lib/sqlite/adult-check-records';
import { adultCheckProgress, settleAdultCheckRef } from './adult-check-worker-server';
import type { AdultCheckRelease, AdultCheckSummary, HeldReviewItem } from './adult-check-record';

export type AdultReviewRequester =
  | { ok: true; admin: boolean; userId: string | null; by: string; scope: string }
  | { ok: false; status: number; error: string };

/** The requester as the server's own session says (never the page). */
export function adultReviewRequester(request: Request): AdultReviewRequester {
  if (!isAuthEnabled())
    return { ok: true, admin: true, userId: null, by: 'local', scope: 'global' };
  const user = resolveRequestUser(request);
  if (!user?.enabled) return { ok: false, status: 401, error: 'Sign in required.' };
  return {
    ok: true,
    admin: user.role === 'admin',
    userId: user.id,
    by: user.id,
    scope: kvScopeForUser(user.id),
  };
}

/** One source of the list. */
export type HeldReviewSource = {
  list(): HeldReviewItem[];
  /** Release one item (content hash): who and when recorded. Null when it isn't listed. */
  release(id: string, by: string): AdultCheckRelease | null;
};

const sources = new Map<HeldReviewItem['source'], HeldReviewSource>();

export function registerHeldReviewSource(
  name: HeldReviewItem['source'],
  source: HeldReviewSource
): void {
  sources.set(name, source);
}

const MOTION = /\.(?:mp4|webm|mov|mkv|m4v|avi|gif)(?:$|[&#])/i;

/** The server check's own items: rows on the list, with the owner and address their queue item has. */
function serverCheckItems(): HeldReviewItem[] {
  const queue = readAdultCheckQueue();
  return readAdultReviewRows().flatMap(row => {
    if (!row.review || row.review.released) return [];
    const item = queue.find(queued => queued.sha256 === row.sha256);
    const ownerScope = item?.owner ?? null;
    const ownerId = ownerScope?.startsWith('user:') ? ownerScope.slice(5) : null;
    return [
      {
        source: 'server-check' as const,
        id: row.sha256,
        owner: ownerId ? (findUserById(ownerId)?.username ?? ownerId) : null,
        kind: item && MOTION.test(item.ref) ? ('clip' as const) : ('still' as const),
        reason: item?.lastWhy ?? row.review.why,
        at: row.review.at,
        preview: item ? `/api/adult-check/review/picture?id=${row.sha256}` : null,
      },
    ];
  });
}

registerHeldReviewSource('server-check', {
  list: serverCheckItems,
  release(id, by) {
    const review = releaseAdultReview(id, by);
    if (!review?.released) return null;
    // Every queued picture with this content, any owner: settled now (the record passes it).
    for (const item of readAdultCheckQueue().filter(queued => queued.sha256 === id)) {
      settleAdultCheckRef({ owner: item.owner, ref: item.ref, sha256: id, need: item.need });
    }
    return review.released;
  },
});

/** Every source's waiting items, newest first. */
export function heldReviewItems(): HeldReviewItem[] {
  return [...sources.values()].flatMap(source => source.list()).sort((a, b) => b.at - a.at);
}

export function releaseHeldReviewItem(
  source: HeldReviewItem['source'],
  id: string,
  by: string
): AdultCheckRelease | null {
  return sources.get(source)?.release(id, by) ?? null;
}

/** The queued item an administrator may preview (by content hash), or null. */
export function heldReviewPreviewRef(id: string): { owner: string; ref: string } | null {
  const item = readAdultCheckQueue().find(queued => queued.sha256 === id && queued.review);
  return item ? { owner: item.owner, ref: item.ref } : null;
}

/**
 * Settings' summary: how many wait and why — the administrator's whole install, anyone else's
 * own pictures only — the list's size, "checking 3 of 12" and a typical check time.
 */
export function adultCheckSummary(who: { admin: boolean; scope: string }): AdultCheckSummary {
  const queue = readAdultCheckQueue(who.admin ? undefined : who.scope);
  const why = new Map<string, number>();
  for (const item of queue) {
    const reason = item.lastWhy ?? 'waiting for its first check';
    why.set(reason, (why.get(reason) ?? 0) + 1);
  }
  const progress = adultCheckProgress();
  return {
    waiting: queue.length,
    reasons: [...why.entries()]
      .map(([reason, count]) => ({ why: reason, count }))
      .sort((a, b) => b.count - a.count),
    review: queue.filter(item => item.review).length,
    progress: progress.line,
    typicalSeconds: progress.typicalSeconds,
    admin: who.admin,
    recheckPagePasses: readAdultCheckSettings().recheckPagePasses,
  };
}

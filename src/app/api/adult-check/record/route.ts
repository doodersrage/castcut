import { apiError, apiJson } from '@/lib/api/response';
import { adultCheckSummary, adultReviewRequester } from '@/lib/adult/adult-review-server';
import type { AdultRecordAnswer } from '@/lib/adult/adult-check-record';
import {
  markAdultCheckUsed,
  normalizeQueueRef,
  readAdultCheckQueueItem,
  writeAdultCheckSettings,
} from '@/lib/sqlite/adult-check-records';
import { adultHeldIndexForUser, readAdultHeldRegisterFresh } from '@/lib/sqlite/adult-held';
import { isServerStorageEnabled } from '@/lib/storage/server-storage';

export const runtime = 'nodejs';

/** At most this many pictures per request (a Gallery page's held cards). */
const MAX_ITEMS = 60;

/**
 * The server's record of adult checks, as the page shows it (adult-check-record.ts).
 * GET ?summary=1 → Settings' summary (AdultCheckSummary): the requester's own waiting pictures
 *   and why — the administrator's whole install — "checking 3 of 12" and a typical check time.
 * GET ?ref=<app address>[&entry=<id>] / POST { items: [{ ref?, entryId? }] } → `{ answers }`:
 *   for each, what holds it in the requester's own register — passed only when the server's
 *   check passed it and nothing holds it; unknown when it never reached the check. Only the
 *   requester's own holds are read, so an address or a hash tells nothing about anyone else's
 *   pictures. Asking marks a queued picture as in use (it is checked first).
 * PATCH { recheckPagePasses } → the administrator: the rollout setting (off by default).
 * 409 `{ storage: false }` with server storage off: the page's own marks are all there is.
 */
export async function GET(request: Request) {
  const who = adultReviewRequester(request);
  if (!who.ok) return apiError(who.error, who.status);
  if (!isServerStorageEnabled()) return apiJson({ storage: false }, { status: 409 });
  const url = new URL(request.url);
  if (url.searchParams.get('summary') === '1') return apiJson(adultCheckSummary(who));
  const ref = url.searchParams.get('ref') ?? undefined;
  const entryId = url.searchParams.get('entry') ?? undefined;
  return apiJson({ answers: answersFor(who, [{ ref, entryId }]) });
}

export async function POST(request: Request) {
  const who = adultReviewRequester(request);
  if (!who.ok) return apiError(who.error, who.status);
  if (!isServerStorageEnabled()) return apiJson({ storage: false }, { status: 409 });
  const body = (await request.json().catch(() => ({}))) as { items?: unknown };
  const items = Array.isArray(body.items) ? body.items.slice(0, MAX_ITEMS) : [];
  return apiJson({
    answers: answersFor(
      who,
      items.map(raw => {
        const item = (raw ?? {}) as { ref?: unknown; entryId?: unknown };
        return {
          ref: typeof item.ref === 'string' ? item.ref : undefined,
          entryId: typeof item.entryId === 'string' ? item.entryId : undefined,
        };
      })
    ),
  });
}

export async function PATCH(request: Request) {
  const who = adultReviewRequester(request);
  if (!who.ok) return apiError(who.error, who.status);
  if (!who.admin) return apiError('Only the administrator can change this.', 403);
  if (!isServerStorageEnabled()) return apiJson({ storage: false }, { status: 409 });
  const body = (await request.json().catch(() => ({}))) as { recheckPagePasses?: unknown };
  if (typeof body.recheckPagePasses !== 'boolean') {
    return apiError('recheckPagePasses (true or false) is required.', 400);
  }
  return apiJson(writeAdultCheckSettings({ recheckPagePasses: body.recheckPagePasses }));
}

function answersFor(
  who: { userId: string | null; scope: string },
  items: ReadonlyArray<{ ref?: string; entryId?: string }>
): AdultRecordAnswer[] {
  // This route's copy of the register may be behind another route's write: read it afresh.
  readAdultHeldRegisterFresh(who.userId);
  if (who.scope !== 'global') readAdultHeldRegisterFresh('');
  const index = adultHeldIndexForUser(who.userId);
  return items.map(({ ref, entryId }) => {
    const address = ref?.slice(0, 2000);
    const id = entryId?.trim().slice(0, 300);
    if (!address && !id) return { state: 'unknown' };
    const state = index.size ? index.state({ url: address, entryId: id }) : null;
    const normalized = address ? normalizeQueueRef(address) : null;
    const queued = normalized ? readAdultCheckQueueItem(who.scope, normalized) : null;
    if (normalized && queued && !queued.done) markAdultCheckUsed(who.scope, normalized);
    // Nothing holds it: "passed" only when the server checked it and passed it — otherwise it
    // never reached the server's check (the page keeps its own hold, and its push queues it).
    if (!state) {
      return queued?.done?.state === 'passed'
        ? { state: 'passed', reason: 'checked on the server' }
        : { state: 'unknown' };
    }
    if (state === 'withheld') return { state: 'withheld', reason: 'withheld by the adult check' };
    if (queued?.review) {
      return {
        state: 'review',
        reason: `held for the administrator to review: ${queued.lastWhy ?? 'it could not be checked'}`,
        queued: true,
      };
    }
    return {
      state: 'pending',
      reason: queued?.lastWhy ?? queued?.reason ?? 'held while the server checks',
      queued: Boolean(queued),
    };
  });
}

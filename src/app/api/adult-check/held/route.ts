import {
  keptPictureAt,
  untracedWaitingAddresses,
  waitsOnAnotherOfItsTake,
  waitsWithItsSource,
} from '@/lib/adult/untraced-egress-server';
import { startWaitingChecksAgain } from '@/lib/adult/waiting-check-again-server';
import {
  heldForPictureCheckOnly,
  NOT_CHECKED_WHY,
  UNTRACED_UNREAD_WHY,
  SERVER_CHECK_WAITING_WHY,
  UNTRACED_WAITING_WHY,
  waitsForServerCheck,
} from '@/lib/adult/untraced-waiting';
import {
  pictureCheckNotReady,
  refreshPictureCheckReady,
} from '@/lib/adult/picture-check-ready-server';
import { apiError, apiJson, apiMethodNotAllowed } from '@/lib/api/response';
import { resolveRequestUser } from '@/lib/auth/access';
import { isAuthEnabled } from '@/lib/auth/store';
import { inlineMediaLeaving } from '@/lib/adult/inline-sounds-server';
import { heldElsewhere } from '@/lib/adult/shared-lists-server';
import { adultHeldIndexFor, adultHeldIndexForSource } from '@/lib/gallery/adult-held-server';
import {
  ADULT_HELD_ASK_MAX,
  adultComputedHoldCounts,
  adultRegisterUnreadableMessage,
} from '@/lib/gallery/adult-check';

export const runtime = 'nodejs';

const unreadable = () =>
  apiError(adultRegisterUnreadableMessage('package'), 503, { adultRegisterUnreadable: true });

/** At most this many addresses per ask (a cut's media); more is refused (413), never cut short. */
const MAX_URLS = ADULT_HELD_ASK_MAX;

/**
 * POST `{ urls, inline? }` → `{ held: [{ url, why? }], pictureCheckNotReady? }` (`inline`: `data:`
 * addresses, judged by their bytes; `inlineAsked` says how many were): which of these addresses
 * the server's list says may not leave the app, for this user — its own marks and the holds it
 * works out (a film it can't check from its clips, an unreadable record), and what any other list
 * holds of a picture this user may have. A page building a file in the browser (a Cut package, a
 * Gallery or Story ZIP, a LoRA dataset) asks before it packs anything; the answer names addresses
 * the page sent, nothing else. `why` is UNTRACED_WAITING_WHY
 * (SERVER_CHECK_WAITING_WHY for a job's output or an old page pass waiting once for the server)
 * for one that only waits for its picture check, so the page says it as a ZIP does;
 * `pictureCheckNotReady` when one waits and that check can't run here yet; `takeWaitsTogether` when
 * one waits only because another picture of its take does; `sourceWaits` when what one was made from
 * waits for its check too. One whose check had no usable answer is
 * asked again once its time has come (waiting-check-again-server.ts); that changes no answer here.
 */
export async function POST(request: Request) {
  let userId: string | null = null;
  if (isAuthEnabled()) {
    const user = resolveRequestUser(request);
    if (!user?.enabled) return apiError('Sign in required.', 401);
    userId = user.id;
  }
  const body = (await request.json().catch(() => ({}))) as { urls?: unknown; inline?: unknown };
  const urls = Array.isArray(body.urls)
    ? body.urls.filter((url): url is string => typeof url === 'string')
    : [];
  // More than one ask may check: refused whole, never answered for the first part only (fail
  // closed — the page sends them in batches, ADULT_HELD_ASK_MAX).
  if (urls.length > MAX_URLS) {
    return apiError(`At most ${MAX_URLS} addresses per ask.`, 413, { max: MAX_URLS });
  }
  // What the page's file carries inside itself, judged by its bytes. Each is named by its place.
  const inline = Array.isArray(body.inline)
    ? body.inline.filter((item): item is string => typeof item === 'string')
    : [];
  if (urls.length + inline.length > MAX_URLS) {
    return apiError(`At most ${MAX_URLS} addresses per ask.`, 413, { max: MAX_URLS });
  }
  const index = adultHeldIndexFor(userId);
  // The record can't be read: no answer — the page refuses its file, saying so (fail closed).
  if (index.unreadable) return unreadable();
  const held: { url: string; why?: string }[] = urls.flatMap(url => {
    if (!index.held({ url })) return [];
    if (heldForPictureCheckOnly(index, { url })) {
      // A job's output or an old page pass waiting once for the server's own check: said as that.
      return [
        {
          url,
          why: waitsForServerCheck(index, { url })
            ? SERVER_CHECK_WAITING_WHY
            : UNTRACED_WAITING_WHY,
        },
      ];
    }
    const [why] = [...adultComputedHoldCounts(index, [{ url }]).keys()];
    return [{ url, ...(why ? { why } : {}) }];
  });
  // One no one could be traced to waits for its picture check before it may leave
  // (untraced-egress-server.ts): read here once, which starts its check if it hasn't run.
  const asked = new Set(held.map(item => item.url));
  const withSource = new Set<string>();
  const waiting = await untracedWaitingAddresses(
    urls.filter(url => !asked.has(url)),
    { userId },
    withSource
  );
  // Every list is asked. One this user can't have is answered as any other it can't.
  const theirs = urls.filter(
    url =>
      !asked.has(url) && waiting.get(url) !== 'unread' && keptPictureAt(url, userId) !== 'nowhere'
  );
  const everywhere = await adultHeldIndexForSource(
    userId,
    theirs.map(url => ({ url }))
  );
  if (everywhere.unreadable) return unreadable();
  for (const url of new Set(theirs)) {
    const elsewhere = heldElsewhere(everywhere, { url });
    if (!elsewhere) continue;
    waiting.delete(url);
    held.push({ url, ...(elsewhere === 'not checked' ? { why: NOT_CHECKED_WHY } : {}) });
  }
  // Read again after the reads above: a job's output is held from its first read.
  const after = waiting.size > 0 ? adultHeldIndexFor(userId) : index;
  for (const [url, verdict] of waiting) {
    const why =
      verdict === 'waiting'
        ? waitsForServerCheck(after, { url })
          ? SERVER_CHECK_WAITING_WHY
          : UNTRACED_WAITING_WHY
        : verdict === 'unread'
          ? UNTRACED_UNREAD_WHY
          : undefined;
    held.push({ url, ...(why ? { why } : {}) });
  }
  const waitingUrls = held
    .filter(item => item.why === UNTRACED_WAITING_WHY || item.why === SERVER_CHECK_WAITING_WHY)
    .map(item => item.url);
  let waits = waitingUrls.length > 0;
  for (const [at, item] of inline.entries()) {
    const verdict = await inlineMediaLeaving(item, userId);
    if (verdict === 'go') continue;
    if (verdict === 'waiting') waits = true;
    const why =
      verdict === 'waiting'
        ? UNTRACED_WAITING_WHY
        : verdict === 'unread'
          ? UNTRACED_UNREAD_WHY
          : undefined;
    held.push({ url: `inline:${at + 1}`, ...(why ? { why } : {}) });
  }
  const sourceWaits = waitingUrls.some(
    url => withSource.has(url) || waitsWithItsSource(url, userId)
  );
  let another = false;
  for (const url of waitingUrls) another ||= await waitsOnAnotherOfItsTake({ url }, userId);
  if (waits) await refreshPictureCheckReady();
  // Their check is started again when its time has come; this answer doesn't wait for it.
  if (asked.size > 0) void startWaitingChecksAgain([...asked], userId);
  return apiJson({
    held,
    // How many were judged: a page that sent some builds nothing on an answer without it.
    ...(inline.length > 0 ? { inlineAsked: inline.length } : {}),
    ...(waits && pictureCheckNotReady() ? { pictureCheckNotReady: true } : {}),
    ...(another ? { takeWaitsTogether: true } : {}),
    ...(sourceWaits ? { sourceWaits: true } : {}),
  });
}

export function GET() {
  return apiMethodNotAllowed(['POST'], '/api/adult-check/held');
}

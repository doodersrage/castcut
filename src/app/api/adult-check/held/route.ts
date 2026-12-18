import { untracedWaitingAddresses } from '@/lib/adult/untraced-egress-server';
import { apiError, apiJson, apiMethodNotAllowed } from '@/lib/api/response';
import { resolveRequestUser } from '@/lib/auth/access';
import { isAuthEnabled } from '@/lib/auth/store';
import { adultHeldIndexFor } from '@/lib/gallery/adult-held-server';
import {
  ADULT_HELD_ASK_MAX,
  adultComputedHoldCounts,
  adultRegisterUnreadableMessage,
} from '@/lib/gallery/adult-check';

export const runtime = 'nodejs';

/** At most this many addresses per ask (a cut's media); more is refused (413), never cut short. */
const MAX_URLS = ADULT_HELD_ASK_MAX;

/**
 * POST `{ urls }` → `{ held: [{ url, why? }] }`: which of these addresses the server's list says
 * may not leave the app, for this user — its own marks and the holds it works out (a film it can't
 * check from its clips, an unreadable record). A page building a file in the browser (a Cut
 * package) asks before it packs anything; the answer names addresses the page sent, nothing else.
 */
export async function POST(request: Request) {
  let userId: string | null = null;
  if (isAuthEnabled()) {
    const user = resolveRequestUser(request);
    if (!user?.enabled) return apiError('Sign in required.', 401);
    userId = user.id;
  }
  const body = (await request.json().catch(() => ({}))) as { urls?: unknown };
  const urls = Array.isArray(body.urls)
    ? body.urls.filter((url): url is string => typeof url === 'string')
    : [];
  // More than one ask may check: refused whole, never answered for the first part only (fail
  // closed — the page sends them in batches, ADULT_HELD_ASK_MAX).
  if (urls.length > MAX_URLS) {
    return apiError(`At most ${MAX_URLS} addresses per ask.`, 413, { max: MAX_URLS });
  }
  const index = adultHeldIndexFor(userId);
  // The record can't be read: no answer — the page refuses its file, saying so (fail closed).
  if (index.unreadable) {
    return apiError(adultRegisterUnreadableMessage('package'), 503, {
      adultRegisterUnreadable: true,
    });
  }
  const held: { url: string; why?: string }[] = urls.flatMap(url => {
    if (!index.held({ url })) return [];
    const [why] = [...adultComputedHoldCounts(index, [{ url }]).keys()];
    return [{ url, ...(why ? { why } : {}) }];
  });
  // One no one could be traced to waits for its picture check before it may leave
  // (untraced-egress-server.ts): read here once, which starts its check if it hasn't run.
  const asked = new Set(held.map(item => item.url));
  const waiting = await untracedWaitingAddresses(
    urls.filter(url => !asked.has(url)),
    { userId }
  );
  for (const [url, verdict] of waiting) {
    held.push({
      url,
      ...(verdict === 'waiting'
        ? { why: 'waiting for the picture check (the app couldn’t tell where it came from)' }
        : {}),
    });
  }
  return apiJson({ held });
}

export function GET() {
  return apiMethodNotAllowed(['POST'], '/api/adult-check/held');
}

import { apiError, apiJson, apiMethodNotAllowed } from '@/lib/api/response';
import { resolveRequestUser } from '@/lib/auth/access';
import { isAuthEnabled } from '@/lib/auth/store';
import { cutShotFromMaster } from '@/lib/day/scene-master-server';
import { recordAdultHeldDerived } from '@/lib/sqlite/adult-held';
import { abandonedReply } from '@/lib/server/request-abandoned';

function recordAdultHeldDerivedSafe(
  ...args: Parameters<typeof recordAdultHeldDerived>
): string | null {
  try {
    return recordAdultHeldDerived(...args);
  } catch {
    return null;
  }
}

export const runtime = 'nodejs';
export const maxDuration = 900;

export function GET() {
  return apiMethodNotAllowed(['POST'], '/api/scene-master');
}

/**
 * POST { masterUrl, masterEntryId?, who: both|lead|partner, shot: waist|head, comfyUrl?, plain? }
 * → { available, image?, reason?, noDetail? }: a shot cut from its scene's master, its detail
 * back. A master with no detail-pass settings isn't cut (noDetail) unless `plain` asks for it.
 */
export async function POST(request: Request) {
  const user = isAuthEnabled() ? resolveRequestUser(request) : null;
  if (isAuthEnabled() && !user?.enabled) return apiError('Authentication required.', 401);
  let body: Record<string, unknown>;
  try {
    body = (await request.json()) as Record<string, unknown>;
  } catch {
    return apiError('Invalid JSON body.', 400);
  }
  const masterUrl = typeof body.masterUrl === 'string' ? body.masterUrl.trim().slice(0, 2000) : '';
  const who =
    body.who === 'lead' || body.who === 'partner' || body.who === 'both' ? body.who : null;
  const shot = body.shot === 'head' || body.shot === 'waist' ? body.shot : null;
  if (!masterUrl || !who || !shot) return apiError('masterUrl, who and shot are required.', 400);
  const master = {
    url: masterUrl,
    entryId: typeof body.masterEntryId === 'string' ? body.masterEntryId : undefined,
  };
  // A cut of a master the adult check holds or withheld is held as its master is (adult-check.ts):
  // the server won't send it out either. Each picture ComfyUI writes is linked as it lands — the
  // plain crop on the way to the detailed cut too — so a page gone mid-cut leaves none unlinked.
  const held: { state: string | null } = { state: null };
  const link = (image: { filename?: string; subfolder?: string; type?: string }) => {
    held.state = recordAdultHeldDerivedSafe(user?.id ?? null, master, [image]);
  };
  let result: Awaited<ReturnType<typeof cutShotFromMaster>>;
  try {
    result = await cutShotFromMaster({
      masterUrl,
      masterEntryId:
        typeof body.masterEntryId === 'string'
          ? body.masterEntryId.trim().slice(0, 200)
          : undefined,
      cut: { who, shot },
      comfyUrl: typeof body.comfyUrl === 'string' ? body.comfyUrl.trim().slice(0, 300) : undefined,
      userId: user?.id ?? null,
      requestOrigin: new URL(request.url).origin,
      // Cut plain (no detail pass) when the master can't have one — asked for, never assumed.
      plain: body.plain === true,
      signal: request.signal,
      onOutput: link,
    });
  } catch (error) {
    // The page went away before a cut was written: none is made (what was, is linked above).
    const gone = abandonedReply(request);
    if (gone) return gone;
    throw error;
  }
  // The cut was written and linked; a page that went away meanwhile gets nobody's reply.
  const gone = abandonedReply(request);
  if (gone) return gone;
  if (!result.available) console.warn(`[scene-master] ${who}/${shot} not cut: ${result.reason}`);
  if (result.available && result.image) link(result.image);
  const adultHeld = result.available ? held.state : null;
  return apiJson(adultHeld ? { ...result, adultHeld } : result);
}

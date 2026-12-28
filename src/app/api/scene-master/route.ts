import { apiError, apiJson, apiMethodNotAllowed } from '@/lib/api/response';
import { resolveRequestUser } from '@/lib/auth/access';
import { isAuthEnabled } from '@/lib/auth/store';
import { cutShotFromMaster } from '@/lib/day/scene-master-server';
import type { ReadFrom } from '@/lib/adult/read-from-server';
import { sourceRefs } from '@/lib/adult/tool-output-server';
import {
  assertAdultRecordReadable,
  isAdultRegisterUnreadable,
  recordAdultHeldDerived,
} from '@/lib/sqlite/adult-held';
import { adultRegisterUnreadableNotMadeMessage } from '@/lib/gallery/adult-check';
import { throwIfAbandoned } from '@/lib/server/request-abort';
import { stopsWithPage } from '@/lib/server/request-abort-server';

/**
 * The cut's hold, as its master's. Not recorded (the adult check record can't be read, or the
 * write failed): held ('pending') — never taken as free to leave — and logged.
 */
function recordAdultHeldDerivedSafe(...args: Parameters<typeof recordAdultHeldDerived>): {
  state: string | null;
  unreadable?: true;
} {
  try {
    return { state: recordAdultHeldDerived(...args) };
  } catch (error) {
    // The register's own failure is logged where it is read (sqlite/adult-held.ts).
    if (!isAdultRegisterUnreadable(error)) console.error('[scene-master] cut not linked:', error);
    return { state: 'pending', unreadable: true };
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
async function handlePost(request: Request) {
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
  // The cut is linked to its master in the adult check record (held while the master is): a
  // record that can't be read makes no cut — refused, nothing cut (logged and noticed there).
  try {
    assertAdultRecordReadable(user?.id ?? null);
  } catch (error) {
    if (!isAdultRegisterUnreadable(error)) throw error;
    return apiError(adultRegisterUnreadableNotMadeMessage('shot'), 503, {
      adultRegisterUnreadable: true,
    });
  }
  const master = {
    url: masterUrl,
    entryId: typeof body.masterEntryId === 'string' ? body.masterEntryId : undefined,
  };
  // A cut of a master the adult check holds or withheld is held as its master is (adult-check.ts):
  // the server won't send it out either. Each file is linked as it lands — the staged copies and
  // the plain crop on the way to the detailed cut too — so a page gone mid-cut leaves none unlinked.
  const held: { recorded: ReturnType<typeof recordAdultHeldDerivedSafe> | null } = {
    recorded: null,
  };
  let known: { sha256: string; readFrom: ReadFrom | null } | undefined;
  const link = (
    image: { filename?: string; subfolder?: string; type?: string },
    read?: { sha256: string; readFrom: ReadFrom | null }
  ) => {
    known = read ?? known;
    // By its content as stored too, when it was turned as it was read.
    const from = known ? sourceRefs([{ ...master, ...known }]) : [master];
    held.recorded = recordAdultHeldDerivedSafe(
      user?.id ?? null,
      from,
      [image],
      from.flatMap(each => (each.url ? [each.url] : []))
    );
  };
  // A page gone before a cut was written: none is made (what was, is linked as it landed), and
  // stopsWithPage answers nobody's 499.
  const result = await cutShotFromMaster({
    masterUrl,
    masterEntryId:
      typeof body.masterEntryId === 'string' ? body.masterEntryId.trim().slice(0, 200) : undefined,
    cut: { who, shot },
    comfyUrl: typeof body.comfyUrl === 'string' ? body.comfyUrl.trim().slice(0, 300) : undefined,
    userId: user?.id ?? null,
    requestOrigin: new URL(request.url).origin,
    // Cut plain (no detail pass) when the master can't have one — asked for, never assumed.
    plain: body.plain === true,
    signal: request.signal,
    onOutput: link,
  });
  // The cut was written and linked; a page that went away meanwhile gets nobody's reply.
  throwIfAbandoned(request.signal, 'Cutting the shot');
  if (!result.available) console.warn(`[scene-master] ${who}/${shot} not cut: ${result.reason}`);
  if (result.available && result.image) link(result.image);
  const final = result.available ? held.recorded : null;
  const adultHeld = final?.state ?? null;
  return apiJson(
    adultHeld
      ? {
          ...result,
          adultHeld,
          ...(final?.unreadable ? { adultRegisterUnreadable: true } : {}),
        }
      : result
  );
}

export const POST = stopsWithPage(handlePost);

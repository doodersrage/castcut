import { apiError, apiJson } from '@/lib/api/response';
import { resolveRequestUser } from '@/lib/auth/access';
import { isAuthEnabled } from '@/lib/auth/store';
import { fetchNudityModel, nudityModelStatus } from '@/lib/adult/nudity-classifier-server';
import { adultPendingCountForUser } from '@/lib/sqlite/adult-held';
import { backgroundPictureCheckStatus } from '@/lib/adult/background-picture-check-server';

/** The background picture check since the update (P3), for Heal & ready. */
function checkedSinceUpdate(): { checked: number; total: number; unread?: number } | null {
  const { checked, total, unread } = backgroundPictureCheckStatus();
  return total > 0 ? { checked, total, ...(unread ? { unread } : {}) } : null;
}

export const runtime = 'nodejs';
/** The weights are ~87 MB. */
export const maxDuration = 900;

function pendingCount(userId: string | null): number | null {
  try {
    return adultPendingCountForUser(userId);
  } catch {
    // No server storage: the count can't be known (said as such, not as 0).
    return null;
  }
}

/**
 * The picture check's model files (nudity-classifier-server.ts), for Heal & ready:
 * `{ state, files?, lastError?, replaced?, loaded, backend, loadedFrom, downloadMb, pending }` —
 * state is off / bundled / downloaded / fetching / missing / mismatch; `pending` the takes held
 * waiting for the adult check (null when it can't be counted); `checkedSinceUpdate` the background
 * picture check's `{ checked, total, unread? }` since the update (null before it found anything).
 */
export async function GET(request: Request) {
  let userId: string | null = null;
  if (isAuthEnabled()) {
    const user = resolveRequestUser(request);
    if (!user?.enabled) return apiError('Sign in required.', 401);
    userId = user.id;
  }
  return apiJson({
    ...(await nudityModelStatus()),
    pending: pendingCount(userId),
    checkedSinceUpdate: checkedSinceUpdate(),
  });
}

/**
 * Fetch the pinned model files that are missing (`{ replaceMismatched: true }`: also replace the
 * ones that fail the model integrity check, keeping the old file beside it). Writes to the
 * server's data folder: an admin when sign-in is on. Answers
 * `{ ok, whatItDid, error?, status }`; 409 (`refused: 'bundled'`, nothing written) on an install
 * whose model ships with the app.
 */
export async function POST(request: Request) {
  let userId: string | null = null;
  if (isAuthEnabled()) {
    const user = resolveRequestUser(request);
    if (!user?.enabled || user.role !== 'admin') {
      return apiError('Admin sign-in required to fetch the picture check model.', 401);
    }
    userId = user.id;
  }
  const body = (await request.json().catch(() => ({}))) as { replaceMismatched?: unknown };
  const result = await fetchNudityModel({ replaceMismatched: body.replaceMismatched === true });
  return apiJson(
    { ...result, status: { ...(await nudityModelStatus()), pending: pendingCount(userId) } },
    // 409: the install's model ships with the app — never downloaded; nothing was written.
    { status: result.ok ? 200 : result.refused === 'bundled' ? 409 : 502 }
  );
}

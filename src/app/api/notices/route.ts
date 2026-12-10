import { apiError, apiJson } from '@/lib/api/response';
import { resolveRequestUser } from '@/lib/auth/access';
import { isAuthEnabled } from '@/lib/auth/store';
import { readServerNotices } from '@/lib/sqlite/server-notices';

export const runtime = 'nodejs';

const whole = (raw: string | null): number | undefined => {
  const value = Number(raw);
  return raw != null && raw.trim() !== '' && Number.isInteger(value) && value >= 0
    ? value
    : undefined;
};

/**
 * GET ?after=<seq> | ?since=<ms> → { notices, seq }: what the server said when long jobs ended
 * (sqlite/server-notices.ts), after the last one this page saw, for the signed-in user.
 */
export async function GET(request: Request) {
  const user = isAuthEnabled() ? resolveRequestUser(request) : null;
  if (isAuthEnabled() && !user?.enabled) return apiError('Authentication required.', 401);
  const params = new URL(request.url).searchParams;
  try {
    return apiJson(
      readServerNotices({
        owner: user?.id ?? null,
        admin: user?.role === 'admin',
        afterSeq: whole(params.get('after')),
        sinceAt: whole(params.get('since')),
      })
    );
  } catch (error) {
    return apiError(error instanceof Error ? error.message : 'Could not read the notices.', 500);
  }
}

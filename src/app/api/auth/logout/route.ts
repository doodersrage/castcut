import { apiJson } from '@/lib/api/response';
import { accountChangeHeaders, clearSessionCookieValue } from '@/lib/auth/session';

export const runtime = 'nodejs';

export async function POST(request: Request) {
  return apiJson(
    { ok: true },
    {
      headers: accountChangeHeaders(clearSessionCookieValue(request)),
    }
  );
}

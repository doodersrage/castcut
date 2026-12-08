import 'server-only';

/**
 * Who may see and decide pictures held as explicit (explicit-check.ts): the administrator — a
 * signed-in user with the admin role, or, with sign-in off, the one local user (the install's
 * owner). The routes ask the server's own session, never the page.
 */

import { resolveRequestUser } from '@/lib/auth/access';
import { isAuthEnabled } from '@/lib/auth/store';
import { kvScopeForUser } from '@/lib/sqlite/kv';

export type ExplicitRequester =
  | { ok: true; admin: boolean; userId: string | null; by: string; scope: string }
  | { ok: false; status: number; error: string };

export function explicitRequester(request: Request): ExplicitRequester {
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

/**
 * Whose rows a request reads (read-lines routes): with sign-in on, the signed-in person (401
 * without one); with it off, no one's (`null`, the shared rows). One rule for every route that
 * reads the remembered lines.
 */
import { apiError } from '../api/response';
import { resolveRequestUser } from './access';
import { isAuthEnabled } from './store';

export function readLinesOwnerOf(request: Request): { owner: string | null } | Response {
  if (!isAuthEnabled()) return { owner: null };
  const user = resolveRequestUser(request);
  if (!user?.enabled) return apiError('Authentication required.', 401);
  return { owner: user.id };
}

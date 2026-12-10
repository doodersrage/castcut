/**
 * Who may see a server job held by id (clip finishing, Make longer, film encodes): with sign-in on,
 * the person who started it and any administrator; a job with no owner recorded (one from before
 * owners were kept, or started with sign-in off) is the administrators' alone. With sign-in off,
 * the one local user sees every job, as before.
 */
import { apiError } from '@/lib/api/response';
import { resolveRequestUser } from './access';
import { isAuthEnabled } from './store';

export type JobViewer = {
  /** The signed-in user; null with sign-in off. */
  userId: string | null;
  /** Sees every job (an administrator, or the one local user with sign-in off). */
  all: boolean;
};

/** The asker, or a 401 to send back (sign-in on, no enabled user). */
export function jobViewerOf(request: Request): JobViewer | Response {
  if (!isAuthEnabled()) return { userId: null, all: true };
  const user = resolveRequestUser(request);
  if (!user?.enabled) return apiError('Authentication required.', 401);
  return { userId: user.id, all: user.role === 'admin' };
}

/** May `viewer` see a job owned by `owner` (null / undefined / '': no owner recorded)? */
export function jobVisibleTo(owner: string | null | undefined, viewer: JobViewer): boolean {
  if (viewer.all) return true;
  return Boolean(owner) && owner === viewer.userId;
}

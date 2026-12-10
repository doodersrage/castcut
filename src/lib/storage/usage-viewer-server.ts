/**
 * Who is asking for the Storage page's figures, decided on the server from the request (session
 * or the operator's token) — never from anything the page sends (storage/usage.ts).
 */
import { resolveRequestUser } from '@/lib/auth/access';
import { comfyRequester } from '@/lib/comfyui/file-access-server';
import type { StorageViewer } from './usage';

/** Null: no one the page may answer (sign-in on, no account, no token). */
export function storageViewerOf(request: Request): StorageViewer | null {
  const requester = comfyRequester(request);
  if (!requester) return null;
  if (requester.kind !== 'user') return requester;
  const user = resolveRequestUser(request);
  if (!user?.enabled || user.id !== requester.id) return null;
  return { kind: 'user', id: user.id, admin: user.role === 'admin' };
}

/** Sees the whole install (free space, caches, untraced files). */
export function storageViewerSeesInstall(viewer: StorageViewer): boolean {
  return viewer.kind !== 'user' || viewer.admin;
}

import { perUserComfyUiUrlRefusal } from '@/lib/server/engine-addresses';
import { apiError, apiJson } from '@/lib/api/response';
import { readSessionFromRequest } from '@/lib/auth/session';
import { appendAuditLog } from '@/lib/auth/audit-log';
import {
  findUserById,
  freshAuthStore,
  isAuthEnabled,
  listAllowedFeatures,
  toPublicUser,
  updateUserProfile,
} from '@/lib/auth/store';
import type { UserScheduledCampaign } from '@/lib/auth/types';
import { notifyPasswordChanged } from '@/lib/email/notifications';

export const runtime = 'nodejs';

function resolveUser(request: Request) {
  if (!isAuthEnabled()) {
    return { error: apiError('Authentication is disabled.', 400) };
  }
  const session = readSessionFromRequest(request);
  const user = session ? findUserById(session.userId) : null;
  if (!user || !user.enabled) {
    return { error: apiError('Sign in required.', 401) };
  }
  return { user, session };
}

export async function GET(request: Request) {
  const resolved = resolveUser(request);
  if ('error' in resolved) {
    return resolved.error;
  }

  const { user, session } = resolved;
  const impersonator = session?.impersonatorId ? findUserById(session.impersonatorId) : null;

  return apiJson({
    user: toPublicUser(user),
    allowedFeatures: listAllowedFeatures(user),
    impersonating: Boolean(session?.impersonatorId),
    impersonatorUsername: impersonator?.username,
  });
}

export async function PATCH(request: Request) {
  const resolved = resolveUser(request);
  if ('error' in resolved) {
    return resolved.error;
  }

  let body: {
    currentPassword?: string;
    password?: string;
    comfyUiUrl?: string;
    scheduledCampaign?: UserScheduledCampaign;
    exportEnabled?: boolean;
    email?: string;
    emailNotifyBatch?: boolean;
    emailNotifySecurity?: boolean;
  };

  try {
    body = (await request.json()) as typeof body;
  } catch {
    return apiError('Invalid JSON body.', 400);
  }

  const comfyRefusal = perUserComfyUiUrlRefusal(body.comfyUiUrl);
  if (comfyRefusal) {
    return apiError(comfyRefusal, 400, { code: 'address_not_configured' });
  }

  try {
    // Field by field: what the Profile form sends. lastRunAt belongs to the server.
    const storedCampaign = body.scheduledCampaign
      ? freshAuthStore().users.users.find(u => u.id === resolved.user.id)?.scheduledCampaign
      : undefined;
    const scheduledCampaign = body.scheduledCampaign
      ? (() => {
          const { lastRunAt: _ignored, ...rest } = body.scheduledCampaign;
          return storedCampaign?.lastRunAt !== undefined
            ? { ...rest, lastRunAt: storedCampaign.lastRunAt }
            : rest;
        })()
      : undefined;
    const user = updateUserProfile(resolved.user.id, {
      currentPassword: body.currentPassword,
      password: body.password,
      comfyUiUrl: body.comfyUiUrl,
      scheduledCampaign,
      exportEnabled: body.exportEnabled,
      email: body.email,
      emailNotifyBatch: body.emailNotifyBatch,
      emailNotifySecurity: body.emailNotifySecurity,
    });
    if (body.password?.trim()) {
      appendAuditLog({
        actorUserId: resolved.user.id,
        actorUsername: resolved.user.username,
        action: 'password.changed',
        target: resolved.user.id,
      });
      void notifyPasswordChanged({
        userId: resolved.user.id,
        username: resolved.user.username,
        changedBy: 'self',
      }).catch(error => {
        console.error('notifyPasswordChanged failed after profile update:', error);
      });
    }
    return apiJson({ user });
  } catch (error) {
    return apiError(error instanceof Error ? error.message : 'Profile update failed.', 400);
  }
}

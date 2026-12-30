import { perUserComfyUiUrlRefusal } from '@/lib/server/engine-addresses';
import { publicAppOrigin } from '@/lib/server/public-app-origin';
import { apiError, apiJson, apiMethodNotAllowed } from '@/lib/api/response';
import { appendAuditLog } from '@/lib/auth/audit-log';
import type { AppFeatureId } from '@/lib/auth/features';
import { createPasswordResetToken } from '@/lib/auth/password-reset-store';
import { readSessionFromRequest } from '@/lib/auth/session';
import {
  findUserById,
  freshAuthStore,
  isAuthEnabled,
  NameTakenError,
  sentRole,
  upsertUser,
} from '@/lib/auth/store';
import type { UserScheduledCampaign } from '@/lib/auth/types';
import { notifyUserInvite } from '@/lib/email/notifications';
import { isEmailConfigured } from '@/lib/email/mailer';

export const runtime = 'nodejs';

function requireAdmin(request: Request) {
  if (!isAuthEnabled()) {
    return apiError('Authentication is disabled.', 400);
  }

  const session = readSessionFromRequest(request);
  const user = session ? findUserById(session.userId) : null;
  if (!user || user.role !== 'admin' || !user.enabled) {
    return apiError('Admin access required.', 403);
  }

  return { user };
}

export async function POST(request: Request) {
  const admin = requireAdmin(request);
  if (admin instanceof Response) {
    return admin;
  }
  if (!isEmailConfigured()) {
    return apiError('SMTP is not configured. Save SMTP settings first, then send a test.', 503);
  }

  let body: {
    id?: string;
    username?: string;
    role?: 'admin' | 'user' | 'viewer';
    groupIds?: string[];
    blockedFeatures?: AppFeatureId[];
    enabled?: boolean;
    comfyUiUrl?: string;
    quotaMaxPerMinute?: number | null;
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

  const id = body.id?.trim();
  const existing = id ? freshAuthStore().users.users.find(user => user.id === id) : null;
  if (id && !existing) {
    return apiError('This user no longer exists. Reload the page.', 404);
  }
  const email = body.email?.trim() || existing?.email?.trim();
  if (!email) {
    return apiError('An email address is required to send an invite.', 400);
  }
  const username = (body.username ?? existing?.username ?? '').trim();
  if (!username) {
    return apiError('Username is required.', 400);
  }

  const comfyRefusal = perUserComfyUiUrlRefusal(body.comfyUiUrl);
  if (comfyRefusal) {
    return apiError(comfyRefusal, 400, { code: 'address_not_configured' });
  }

  try {
    const scheduledCampaign = body.scheduledCampaign
      ? (() => {
          const { lastRunAt: _ignored, ...rest } = body.scheduledCampaign;
          return existing?.scheduledCampaign?.lastRunAt !== undefined
            ? { ...rest, lastRunAt: existing.scheduledCampaign.lastRunAt }
            : rest;
        })()
      : undefined;
    const user = upsertUser({
      id: existing?.id,
      username,
      role: sentRole(body.role),
      groupIds: body.groupIds,
      blockedFeatures: body.blockedFeatures,
      enabled: body.enabled,
      comfyUiUrl: body.comfyUiUrl,
      quotaMaxPerMinute: body.quotaMaxPerMinute,
      scheduledCampaign,
      exportEnabled: body.exportEnabled,
      email,
      emailNotifyBatch: body.emailNotifyBatch,
      emailNotifySecurity: body.emailNotifySecurity,
      inviteWithoutPassword: !existing,
    });

    const token = createPasswordResetToken(user.id);
    const origin = publicAppOrigin();
    const resetUrl = `${origin}/login?reset=${encodeURIComponent(token)}`;
    const sent = await notifyUserInvite({
      to: email,
      username: user.username,
      resetUrl,
      adminUsername: admin.user.username,
    });
    if (!sent.ok) {
      return apiError(sent.error ?? 'Invite email failed to send.', 502, { user });
    }

    appendAuditLog({
      actorUserId: admin.user.id,
      actorUsername: admin.user.username,
      action: existing ? 'user.invite_resent' : 'user.invited',
      target: user.id,
      details: user.username,
    });

    return apiJson({
      ok: true,
      user,
      message: existing
        ? `Invite email sent to ${email}.`
        : `Account created and invite sent to ${email}.`,
    });
  } catch (error) {
    if (error instanceof NameTakenError) {
      return apiError(error.message, 409, { code: 'name_taken' });
    }
    return apiError(error instanceof Error ? error.message : 'Failed to send invite.', 400);
  }
}

export async function GET() {
  return apiMethodNotAllowed(['POST'], '/api/auth/invite');
}

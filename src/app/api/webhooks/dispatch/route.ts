import { NextResponse } from 'next/server';
import { apiError, apiJson, apiMethodNotAllowed } from '@/lib/api/response';
import { assertSafeHttpUrl, isWebhookPrivateAllowed } from '@/lib/server/url-safety';
import {
  fetchResolvedTarget,
  resolveFetchTarget,
  type FetchTarget,
} from '@/lib/server/url-safety-server';
import { formatWebhookPayload } from '@/lib/server/webhook-payload';
import type { WebhookJobPayload } from '@/lib/settings/webhook-settings';

export const runtime = 'nodejs';

type DispatchBody = {
  url?: string;
  secret?: string;
  payload?: Record<string, unknown>;
  template?: import('@/lib/server/webhook-payload').WebhookTemplate;
};

export async function GET() {
  return apiMethodNotAllowed(['POST'], '/api/webhooks/dispatch');
}

export async function POST(request: Request) {
  try {
    const body = (await request.json()) as DispatchBody;
    const url = body.url?.trim();
    if (!url) {
      return apiError('Webhook URL is required.', 400);
    }

    // The name is looked up once: every address it answers is checked (public, unless
    // WEBHOOK_ALLOW_PRIVATE) and the post goes to the address that was checked, so a name cannot
    // answer a public address to the check and a private one to the post. Redirects not followed.
    let target: FetchTarget;
    try {
      assertSafeHttpUrl(url, { allowPrivate: isWebhookPrivateAllowed() });
      target = await resolveFetchTarget(url, { allowPrivate: isWebhookPrivateAllowed() });
    } catch (error) {
      return apiError(error instanceof Error ? error.message : 'Invalid webhook URL.', 400);
    }

    const headers: Record<string, string> = {
      'Content-Type': 'application/json',
    };
    if (body.secret?.trim()) {
      headers['X-Prompt-Tools-Secret'] = body.secret.trim();
    }

    const template = body.template ?? 'generic';
    const payload = formatWebhookPayload((body.payload ?? {}) as WebhookJobPayload, template);

    const response = await fetchResolvedTarget(target, {
      method: 'POST',
      headers,
      body: JSON.stringify(payload),
      signal: AbortSignal.timeout(15_000),
    });
    await response.body?.cancel().catch(() => undefined);

    return apiJson({
      ok: response.ok,
      status: response.status,
    });
  } catch (error) {
    return apiError(error instanceof Error ? error.message : 'Webhook dispatch failed.', 502);
  }
}

export function OPTIONS() {
  return new NextResponse(null, {
    status: 204,
    headers: {
      'Access-Control-Allow-Origin': '*',
      'Access-Control-Allow-Methods': 'POST, OPTIONS',
      'Access-Control-Allow-Headers': 'Content-Type, Authorization',
    },
  });
}

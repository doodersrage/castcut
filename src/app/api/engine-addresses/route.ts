import { apiError, apiJson } from '@/lib/api/response';
import { readSessionFromRequest } from '@/lib/auth/session';
import { findUserById, isAuthEnabled } from '@/lib/auth/store';
import {
  configuredEngineAddresses,
  ENGINE_ADDRESS_KINDS,
  forgetEngineAddress,
  savedEngineAddresses,
  SavedAddressesUnreadableError,
  saveEngineAddress,
  type EngineAddressKind,
} from '@/lib/server/engine-addresses';
import { isSameOriginRequest } from '@/lib/server/same-origin-host';

export const runtime = 'nodejs';

/**
 * The engine addresses this server talks to (server/engine-addresses.ts). Saving one here is how
 * Settings configures a ComfyUI, Diffusers or LoRA trainer address that is not in the server's env: only this
 * app's own pages (same-origin), and only the admin with sign-in on.
 */
function refuse(request: Request): Response | null {
  if (isAuthEnabled()) {
    const session = readSessionFromRequest(request);
    const user = session ? findUserById(session.userId) : null;
    if (!user?.enabled || user.role !== 'admin') {
      return apiError('Only an admin can change the engine addresses this server uses.', 403);
    }
  }
  return null;
}

function readKind(raw: unknown): EngineAddressKind | null {
  return ENGINE_ADDRESS_KINDS.includes(raw as EngineAddressKind)
    ? (raw as EngineAddressKind)
    : null;
}

function listing() {
  return Object.fromEntries(
    ENGINE_ADDRESS_KINDS.map(kind => [
      kind,
      { configured: configuredEngineAddresses(kind), saved: savedEngineAddresses(kind) },
    ])
  );
}

export async function GET(request: Request) {
  const denied = refuse(request);
  if (denied) return denied;
  return apiJson(listing());
}

async function change(request: Request, action: 'save' | 'forget') {
  const denied = refuse(request);
  if (denied) return denied;
  if (!isSameOriginRequest(request)) {
    return apiError('Engine addresses can be changed from Castcut’s own Settings page only.', 403);
  }
  const body = (await request.json().catch(() => null)) as { kind?: unknown; url?: unknown } | null;
  const kind = readKind(body?.kind);
  const url = typeof body?.url === 'string' ? body.url : '';
  if (!kind || !url.trim()) {
    return apiError('Send { kind: "comfyui" | "diffusers" | "trainer", url }.', 400);
  }
  try {
    if (action === 'forget') {
      const removed = forgetEngineAddress(kind, url);
      return apiJson({ ok: true, removed, ...listing() });
    }
    const saved = saveEngineAddress(kind, url);
    return apiJson({ ok: true, ...saved, ...listing() });
  } catch (error) {
    if (error instanceof SavedAddressesUnreadableError) return apiError(error.message, 409);
    return apiError(error instanceof Error ? error.message : 'Invalid address.', 400);
  }
}

export async function POST(request: Request) {
  return change(request, 'save');
}

export async function DELETE(request: Request) {
  return change(request, 'forget');
}

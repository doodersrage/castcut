/**
 * A run's inputs, frozen at Start (day/run-bundle.ts): POST { bundle } → { ok }. Per signed-in
 * user with sign-in on; 503 without server storage (the run renders on the page as always).
 */
import { apiError, apiJson } from '@/lib/api/response';
import { isAuthEnabled } from '@/lib/auth/store';
import { normalizeRunBundle } from '@/lib/day/run-bundle';
import { withConfiguredRunComfy } from '@/lib/day/run-comfy-address-server';
import { kvScopeForUser } from '@/lib/sqlite/kv';
import { describeOversizedRunBundle } from '@/lib/day/run-bundle-size';
import { RUN_BUNDLE_JSON_MAX, writeRunBundle } from '@/lib/sqlite/scene-run-bundles';
import { isServerStorageEnabled } from '@/lib/storage/server-storage';
import { resolveStorageUser } from '@/lib/storage/storage-user';

export const runtime = 'nodejs';

export async function POST(request: Request) {
  if (!isServerStorageEnabled())
    return apiError('Server storage disabled. Set PROMPT_DATA_DIR.', 503);
  const userId = resolveStorageUser(request);
  if (isAuthEnabled() && !userId) return apiError('Sign in required for user storage sync.', 401);
  let body: { bundle?: unknown };
  try {
    body = (await request.json()) as { bundle?: unknown };
  } catch {
    return apiError('A JSON body is required.', 400);
  }
  const sent = normalizeRunBundle(body.bundle);
  if (!sent) return apiError('That is not a run bundle.', 400);
  // Kept with a ComfyUI this server is configured with, or none: then its own.
  const bundle = withConfiguredRunComfy(sent);
  const scope = kvScopeForUser(userId);
  if (writeRunBundle(scope, bundle.runId, bundle)) return apiJson({ ok: true });
  // A large workflow library can push the queue settings over the cap: the rest is kept (the run
  // renders on the page, its takes still checked against the bundle), and the reply says so.
  if (bundle.queue) {
    const { queue: _queue, ...withoutQueue } = bundle;
    if (writeRunBundle(scope, bundle.runId, withoutQueue)) {
      return apiJson({ ok: true, queueSettings: 'too large' });
    }
  }
  return apiError(describeOversizedRunBundle(bundle, RUN_BUNDLE_JSON_MAX), 413);
}

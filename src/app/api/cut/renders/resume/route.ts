/**
 * Cut's render queue picked up again after a restart: called once by instrumentation-node after
 * start, so what was waiting (or rendering when the server stopped) renders without waiting for a
 * Cut page to open. It only starts what is already lined up. Idempotent.
 */
import { apiJson } from '@/lib/api/response';
import { cutRenderQueue } from '@/lib/film/cut-render-queue-server';

export const runtime = 'nodejs';

export async function POST() {
  const list = await cutRenderQueue().list();
  return apiJson({
    waiting: list.filter(entry => entry.status === 'waiting' || entry.status === 'running').length,
  });
}

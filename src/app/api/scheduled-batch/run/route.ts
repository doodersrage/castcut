import {
  runServerScheduledBatch,
  notifyServerScheduledBatchComplete,
  tickServerScheduledBatch,
} from '@/lib/batch/server-scheduled-batch';
import { apiError, apiJson, apiMethodNotAllowed } from '@/lib/api/response';
import type { ScheduledBatchConfig } from '@/lib/batch/scheduled-batch';

export const runtime = 'nodejs';

type RunBody = Partial<ScheduledBatchConfig> & {
  /** When true, skip the run if the scheduler is off or its interval has not elapsed (the tick). */
  gated?: boolean;
};

export async function POST(request: Request) {
  try {
    const body = (await request.json().catch(() => ({}))) as RunBody;
    const { gated, ...configInput } = body;

    if (gated) {
      const tick = await tickServerScheduledBatch(configInput);
      return tick.skipped
        ? apiJson({ ok: true, skipped: true, prompts: [], queued: 0 })
        : apiJson({ ok: true, ...tick });
    }

    const result = await runServerScheduledBatch(configInput);
    void notifyServerScheduledBatchComplete(result).catch(error => {
      console.error('notifyServerScheduledBatchComplete failed:', error);
    });
    return apiJson({ ok: true, skipped: false, ...result });
  } catch (error) {
    return apiError(error instanceof Error ? error.message : 'Server scheduled batch failed.', 500);
  }
}

export async function GET() {
  return apiMethodNotAllowed(['POST'], '/api/scheduled-batch/run');
}

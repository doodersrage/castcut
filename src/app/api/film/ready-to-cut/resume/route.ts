/**
 * Runs whose lines the server was reading ahead when it stopped, carried on (cut-ready-server.ts):
 * called once by instrumentation-node after start. Idempotent.
 */
import { apiJson } from '@/lib/api/response';
import { resumeCutReadyJobs } from '@/lib/film/cut-ready-server';

export const runtime = 'nodejs';

export async function POST() {
  return apiJson({ resumed: resumeCutReadyJobs() });
}

/**
 * Cut's line reads the server was doing when it stopped, carried on from their next line
 * (line-read-job-server.ts): called once by instrumentation-node after start. Idempotent.
 */
import { apiJson } from '@/lib/api/response';
import { resumeLineReadJobs } from '@/lib/film/line-read-job-server';

export const runtime = 'nodejs';

export async function POST() {
  return apiJson({ resumed: resumeLineReadJobs() });
}

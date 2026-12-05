/**
 * Writers the server was running when it stopped, carried on from their last scene written
 * (writer-job-server.ts): called once by instrumentation-node after start. Idempotent.
 */
import { apiJson } from '@/lib/api/response';
import { resumeWriterJobs } from '@/lib/day/writer-job-server';

export const runtime = 'nodejs';

export async function POST() {
  return apiJson({ resumed: resumeWriterJobs() });
}

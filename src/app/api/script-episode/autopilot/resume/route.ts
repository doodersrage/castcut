/**
 * Autopilots the server was running when it stopped, carried on from their next step
 * (autopilot-job-server.ts): called once by instrumentation-node after start. Idempotent.
 */
import { apiJson } from '@/lib/api/response';
import { resumeAutopilotJobs } from '@/lib/day/autopilot-job-server';

export const runtime = 'nodejs';

export async function POST() {
  return apiJson({ resumed: resumeAutopilotJobs() });
}

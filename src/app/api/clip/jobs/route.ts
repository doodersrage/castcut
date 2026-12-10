import { apiError, apiJson } from '@/lib/api/response';
import { jobViewerOf, jobVisibleTo, type JobViewer } from '@/lib/auth/job-owner-server';
import { cancelClipJob, clipJobOwner, getClipJob, listClipJobs } from '@/lib/clip/clip-jobs-server';

export const runtime = 'nodejs';

/** The asked-for job's id when the asker may see it (their own; an admin: any), else null. */
function visibleJobId(request: Request, viewer: JobViewer): string | null {
  const jobId = new URL(request.url).searchParams.get('jobId')?.trim();
  if (!jobId) return null;
  const owner = clipJobOwner(jobId);
  return owner !== undefined && jobVisibleTo(owner, viewer) ? jobId : null;
}

/** GET ?jobId= → { job }: how far a clip job (Sharpen & smooth, Make more realistic) is; no id → { jobs }. */
export async function GET(request: Request) {
  const viewer = jobViewerOf(request);
  if (viewer instanceof Response) return viewer;
  if (!new URL(request.url).searchParams.get('jobId')?.trim()) {
    return apiJson({ jobs: listClipJobs(owner => jobVisibleTo(owner, viewer)) });
  }
  const jobId = visibleJobId(request, viewer);
  const job = jobId ? getClipJob(jobId) : null;
  return job ? apiJson({ job }) : apiError('Clip job not found.', 404);
}

/** DELETE ?jobId= → { job }: cancel a running clip job (its ComfyUI prompt is stopped too). */
export async function DELETE(request: Request) {
  const viewer = jobViewerOf(request);
  if (viewer instanceof Response) return viewer;
  const jobId = visibleJobId(request, viewer);
  const job = jobId ? cancelClipJob(jobId) : null;
  return job ? apiJson({ job }) : apiError('Clip job not found.', 404);
}

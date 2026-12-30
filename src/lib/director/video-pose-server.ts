/**
 * Server: the body in every frame of the player's own video, for the Director's "From a video…"
 * (video-motion.ts lifts it). The video becomes a DIRECTOR_FPS MP4 (at most
 * VIDEO_MOTION_MAX_FRAMES, long side 768) in ComfyUI's input, and one DWPose job reads every
 * frame (a 2.5 s clip in under a minute, the model loaded with it). A background job: the read
 * can wait behind the render in progress, longer than a request may stay open.
 */

import { promises as fs } from 'node:fs';
import { randomUUID } from 'node:crypto';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { writeClipSource } from '@/lib/clip/clip-source-server';
import { uploadComfyInputContent } from '@/lib/comfyui/comfy-input-upload-server';
import {
  checkComfyNode,
  comfyBaseUrl,
  comfyNodeAbsentReason,
  foundComfyNode,
  runComfyUtilityGraph,
} from '@/lib/comfyui/comfy-utility-graph-server';
import { buildDetectorInputs } from '@/lib/pose/detect-server';
import { filmTempOsDir, resolveFfmpegBinary } from '@/lib/video/server-encode';
import { DIRECTOR_FPS, VIDEO_MOTION_MAX_FRAMES } from './types';
import { parseVideoPoseFrames, type VideoPoseRead } from './video-motion';

export type VideoPoseJob = {
  id: string;
  /** `cancelled`: nobody asked after it for VIDEO_POSE_UNWATCHED_MS (the page went away). */
  status: 'running' | 'completed' | 'error' | 'cancelled';
  note?: string;
  read?: VideoPoseRead;
  error?: string;
};

const jobs = new Map<string, VideoPoseJob>();
/** Who started each job (the signed-in user's id; null with sign-in off). Not in its answer. */
const owners = new Map<string, string | null>();
const TORCH_DETECTOR = 'yolox_l.torchscript.pt';
const MAX_JOBS = 8;
/** When each running job was last asked after (GET ?jobId=). */
const lastSeen = new Map<string, number>();

/**
 * A read nobody has asked after for this long is stopped (issue #142): its page went away, and its
 * DWPose prompt — queued ahead of renders — is taken off ComfyUI's queue by its id. The page asks
 * every 1.5 s; three minutes leaves room for a background tab's throttled timers (about one a
 * minute).
 */
export const VIDEO_POSE_UNWATCHED_MS = 3 * 60_000;
/** What the page shows for a read stopped that way (it offers to read the video again). */
export const VIDEO_POSE_STOPPED_NOTE =
  'Stopped: the page didn’t ask after this read for 3 minutes, so ComfyUI was freed.';

export function getVideoPoseJob(id: string): VideoPoseJob | null {
  const job = jobs.get(id.trim());
  if (job?.status === 'running') lastSeen.set(job.id, Date.now());
  return job ? { ...job } : null;
}

/** Whose a job is: its owner's id, null when none was recorded; undefined: no such job. */
export function videoPoseJobOwner(id: string): string | null | undefined {
  const key = id.trim();
  return jobs.has(key) ? (owners.get(key) ?? null) : undefined;
}

function run(bin: string, args: string[]): Promise<string> {
  return new Promise((resolve, reject) => {
    const child = spawn(bin, args, { stdio: ['ignore', 'ignore', 'pipe'] });
    let stderr = '';
    child.stderr.on('data', chunk => {
      stderr += String(chunk);
    });
    child.on('error', reject);
    child.on('close', code =>
      code === 0 ? resolve(stderr) : reject(new Error(stderr.trim() || `ffmpeg exited ${code}`))
    );
  });
}

export async function readVideoPoses(input: {
  video: Uint8Array;
  comfyUrl?: string;
  onNote?: (note: string) => void;
  /** Aborted, the DWPose prompt is taken off ComfyUI's queue (runComfyUtilityGraph). */
  signal?: AbortSignal;
}): Promise<VideoPoseRead> {
  const ffmpeg = await resolveFfmpegBinary();
  if (!ffmpeg) throw new Error('ffmpeg is not available on this server.');
  const baseUrl = comfyBaseUrl(input.comfyUrl);
  const detectorCheck = await checkComfyNode(baseUrl, ['DWPreprocessor', 'OpenposePreprocessor']);
  const detector = foundComfyNode(detectorCheck);
  if (!detector) {
    throw new Error(
      comfyNodeAbsentReason(
        detectorCheck,
        'DWPose',
        'DWPose is not installed in ComfyUI (comfyui_controlnet_aux).'
      )
    );
  }
  const dir = path.join(/* turbopackIgnore: true */ filmTempOsDir(), `video-pose-${randomUUID()}`);
  await fs.mkdir(/* turbopackIgnore: true */ dir, { recursive: true });
  try {
    const source = path.join(/* turbopackIgnore: true */ dir, 'video.bin');
    const steady = path.join(/* turbopackIgnore: true */ dir, 'video.mp4');
    await writeClipSource(ffmpeg, Buffer.from(input.video), source);
    await run(ffmpeg, [
      '-y',
      '-i',
      source,
      '-vf',
      `fps=${DIRECTOR_FPS},scale='if(gt(iw,ih),min(768,iw),-2)':'if(gt(iw,ih),-2,min(768,ih))'`,
      '-frames:v',
      String(VIDEO_MOTION_MAX_FRAMES),
      '-an',
      '-c:v',
      'libx264',
      '-crf',
      '18',
      '-pix_fmt',
      'yuv420p',
      steady,
    ]).catch(() => {
      throw new Error('Could not read that video.');
    });
    input.onNote?.('Reading the moves on ComfyUI');
    const bytes = new Uint8Array(await fs.readFile(/* turbopackIgnore: true */ steady));
    const detectorInputs = (image: [string, number]) => {
      const inputs = buildDetectorInputs(detector.info, image);
      // The GPU person detector where offered: the ONNX one runs on the CPU (40 frames: 46 s
      // against 7 s).
      const options = detector.info.input?.optional?.bbox_detector?.[0];
      if (Array.isArray(options) && options.includes(TORCH_DETECTOR)) {
        inputs.bbox_detector = TORCH_DETECTOR;
      }
      return inputs;
    };
    const uploaded = await uploadComfyInputContent({
      baseUrl,
      bytes,
      filename: 'castcut-director-video.mp4',
      mimeType: 'video/mp4',
      madeFrom: { sources: { bytes: input.video, readFrom: null } },
    });
    // The same video again is the same graph: runComfyUtilityGraph runs it past ComfyUI's cache.
    const { result } = await runComfyUtilityGraph({
      baseUrl,
      label: 'director-video-pose',
      priority: 'check',
      signal: input.signal,
      timeoutMs: 15 * 60_000,
      prompt: {
        '1': { class_type: 'LoadVideo', inputs: { file: uploaded.name } },
        '2': { class_type: 'GetVideoComponents', inputs: { video: ['1', 0] } },
        '3': { class_type: detector.node, inputs: detectorInputs(['2', 0]) },
        '4': { class_type: 'PreviewImage', inputs: { images: ['3', 0] } },
      },
      read: entry => entry.outputs?.['3']?.openpose_json?.[0],
    });
    const read = result === undefined ? null : parseVideoPoseFrames(result);
    if (!read) throw new Error('DWPose found no one in that video.');
    return read;
  } finally {
    await fs
      .rm(/* turbopackIgnore: true */ dir, { recursive: true, force: true })
      .catch(() => undefined);
  }
}

let readPoses = readVideoPoses;

/** Test hook: the read done by a stand-in (null: as shipped). */
export function setVideoPoseReaderForTest(next: typeof readVideoPoses | null): void {
  readPoses = next ?? readVideoPoses;
}

export function startVideoPoseJob(
  input: {
    video: Uint8Array;
    comfyUrl?: string;
    /** Who starts it (the signed-in user's id): only they (and an admin) read it. */
    owner?: string | null;
  },
  deps: { read?: typeof readVideoPoses; unwatchedMs?: number } = {}
): VideoPoseJob {
  const { owner, ...read } = input;
  const job: VideoPoseJob = {
    id: randomUUID(),
    status: 'running',
    note: 'Getting the video ready',
  };
  jobs.set(job.id, job);
  lastSeen.set(job.id, Date.now());
  owners.set(job.id, owner?.trim() || null);
  while (jobs.size > MAX_JOBS) {
    const oldest = jobs.keys().next().value as string;
    jobs.delete(oldest);
    lastSeen.delete(oldest);
    owners.delete(oldest);
  }
  const controller = new AbortController();
  const unwatchedMs = deps.unwatchedMs ?? VIDEO_POSE_UNWATCHED_MS;
  const watch = setInterval(
    () => {
      if (Date.now() - (lastSeen.get(job.id) ?? 0) > unwatchedMs) controller.abort();
    },
    Math.max(50, Math.min(15_000, unwatchedMs / 4))
  );
  watch.unref?.();
  void (deps.read ?? readPoses)({
    ...read,
    onNote: note => Object.assign(job, { note }),
    signal: controller.signal,
  })
    .then(read => Object.assign(job, { status: 'completed', read, note: undefined }))
    .catch(error =>
      // Stopped for nobody: said so (quietly), not reported as a failure.
      controller.signal.aborted
        ? Object.assign(job, { status: 'cancelled', note: VIDEO_POSE_STOPPED_NOTE })
        : Object.assign(job, {
            status: 'error',
            error: error instanceof Error ? error.message : 'Could not read the moves.',
          })
    )
    .finally(() => {
      clearInterval(watch);
      lastSeen.delete(job.id);
    });
  return { ...job };
}

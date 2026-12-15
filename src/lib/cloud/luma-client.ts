import 'server-only';

import { randomUUID } from 'node:crypto';

import {
  engineFileAllowed,
  engineFileUntraced,
  recordEngineJobOwner,
} from '@/lib/engine/engine-file-owner-server';
import { comfyReaderForOwner } from '@/lib/comfyui/file-access-server';
import { currentComfyOwner } from '@/lib/comfyui/file-owner-server';
import { assertParentClipNotHeld, parentClipWaitingError } from './parent-clip-server';
import { downloadPublicUrl } from '../server/url-safety-server';

import { LUMA_API_HOST } from '../engine/capabilities';
import {
  LUMA_INLINE_MAX_BYTES,
  LUMA_PICTURE_MAX_BYTES,
  encodeLumaPromptId,
  isAllowedLumaMediaUrl,
  isLumaGenerationId,
  lumaAspectRatioFromSize,
  lumaErrorMessage,
  lumaFailureMessage,
  lumaGenerationOfClipUrl,
  lumaModelToSubfolder,
  lumaOutputVideoUrl,
  lumaResolutionFromSize,
  lumaSubfolderToModel,
  lumaVideoDuration,
  lumaVideoModel,
  mapLumaGenerationState,
  parseLumaPromptId,
  type LumaClipStart,
  type LumaJobStatusName,
} from './luma-protocol';
import { inferVideoClipMode } from '../video/clip-mode';

export type { LumaJobStatusName } from './luma-protocol';

/**
 * Luma's Agents API (agents.lumalabs.ai/v1, ray-3.2). A start frame is sent as the picture itself
 * — inline when small, else uploaded to Luma's Files and referenced by id — never as a link back
 * into the app (luma-protocol.ts). Extend carries a Luma clip on by its generation id.
 */
const GENERATIONS_PATH = '/v1/generations';
/** Luma's Agents API, or LUMA_API_URL (e2e: a stand-in Luma on this machine). */
function lumaHost(): string {
  return (process.env.LUMA_API_URL?.trim() || LUMA_API_HOST).replace(/\/+$/, '');
}
const FILES_PATH = '/v1/files';
const MAX_UPLOAD_BYTES = 12 * 1024 * 1024;
const MAX_CACHED_UPLOADS = 24;
const MAX_CACHED_OUTPUTS = 48;
const UPLOAD_TTL_MS = 30 * 60 * 1000;
const OUTPUT_TTL_MS = 6 * 60 * 60 * 1000;
/** How long an uploaded start frame is kept on Luma (it is used once, right away). */
const FILE_TTL_MS = 60 * 60 * 1000;

export type LumaOutputImage = {
  filename: string;
  subfolder: string;
  type: string;
};

export type LumaQueueResult = {
  ok: boolean;
  status: number;
  promptId?: string;
  engineUrl?: string;
  error?: string;
  raw: Record<string, unknown>;
};

export type LumaJobStatus = {
  promptId: string;
  status: LumaJobStatusName;
  statusMessage?: string;
  engineUrl: string;
  images?: LumaOutputImage[];
  queuePosition?: number | null;
  progressValue?: number;
  progressMax?: number;
};

type BinaryRecord = {
  bytes: Buffer;
  mimeType: string;
  createdAt: number;
};

const uploads = new Map<string, BinaryRecord>();
const outputs = new Map<string, BinaryRecord>();
const jobKeys = new Map<string, { key: string; createdAt: number }>();

export function resolveLumaApiKey(requestKey?: string): string {
  const fromRequest = requestKey?.trim() ?? '';
  const fromEnv = process.env.LUMA_API_KEY?.trim() || '';
  const key = fromRequest || fromEnv;
  if (!key) {
    throw new Error(
      'Luma API key is required. Create one at platform.lumalabs.ai, then set LUMA_API_KEY on the server or add it in Settings → Inference engine.'
    );
  }
  return key;
}

function pruneMap<T extends { createdAt: number }>(
  map: Map<string, T>,
  ttlMs: number,
  maxSize: number
): void {
  const now = Date.now();
  for (const [key, value] of map) {
    if (now - value.createdAt > ttlMs) {
      map.delete(key);
    }
  }
  while (map.size > maxSize) {
    const oldest = map.keys().next().value;
    if (typeof oldest !== 'string') {
      break;
    }
    map.delete(oldest);
  }
}

function outputCacheKey(subfolder: string, filename: string): string {
  return `${subfolder}/${filename}`;
}

/** The page's start frame, held here until the job is queued (POST /api/luma/upload). */
export function storeLumaUpload(input: { bytes: Buffer; mimeType?: string }): {
  name: string;
  subfolder: string;
  type: string;
} {
  if (input.bytes.length === 0) {
    throw new Error('Image file is empty.');
  }
  if (input.bytes.length > MAX_UPLOAD_BYTES) {
    throw new Error('Image must be 12MB or smaller.');
  }
  pruneMap(uploads, UPLOAD_TTL_MS, MAX_CACHED_UPLOADS);
  const ext =
    input.mimeType === 'image/jpeg' || input.mimeType === 'image/jpg'
      ? 'jpg'
      : input.mimeType === 'image/webp'
        ? 'webp'
        : 'png';
  const name = `luma-${Date.now().toString(36)}-${randomUUID().replace(/-/g, '')}.${ext}`;
  uploads.set(name, {
    bytes: input.bytes,
    mimeType: input.mimeType?.startsWith('image/') ? input.mimeType : `image/${ext}`,
    createdAt: Date.now(),
  });
  return { name, subfolder: '', type: 'input' };
}

export function getLumaUpload(filename: string): BinaryRecord | null {
  pruneMap(uploads, UPLOAD_TTL_MS, MAX_CACHED_UPLOADS);
  const name = filename.trim();
  if (!name) {
    return null;
  }
  return uploads.get(name) ?? null;
}

export function getLumaOutput(subfolder: string, filename: string): BinaryRecord | null {
  pruneMap(outputs, OUTPUT_TTL_MS, MAX_CACHED_OUTPUTS);
  return outputs.get(outputCacheKey(subfolder, filename)) ?? null;
}

function putLumaOutput(subfolder: string, filename: string, bytes: Buffer, mimeType: string): void {
  pruneMap(outputs, OUTPUT_TTL_MS, MAX_CACHED_OUTPUTS);
  outputs.set(outputCacheKey(subfolder, filename), { bytes, mimeType, createdAt: Date.now() });
}

/** Tests: a Luma clip as if it had been downloaded. */
export function putLumaOutputForTests(
  subfolder: string,
  filename: string,
  bytes: Buffer,
  mimeType = 'video/mp4'
): void {
  putLumaOutput(subfolder, filename, bytes, mimeType);
}

async function lumaFetchJson(
  url: string,
  apiKey: string,
  init?: RequestInit
): Promise<{ ok: boolean; status: number; raw: Record<string, unknown> }> {
  const response = await fetch(url, {
    ...init,
    headers: {
      Authorization: `Bearer ${apiKey}`,
      Accept: 'application/json',
      ...(init?.body ? { 'Content-Type': 'application/json' } : {}),
      ...init?.headers,
    },
    signal: init?.signal ?? AbortSignal.timeout(60_000),
  });
  const raw = (await response.json().catch(() => ({}))) as Record<string, unknown>;
  return { ok: response.ok, status: response.status, raw };
}

class LumaRequestError extends Error {
  constructor(
    message: string,
    readonly status: number,
    readonly raw: Record<string, unknown> = {}
  ) {
    super(message);
  }
}

/**
 * A large start frame uploaded to Luma's Files (presigned: create, PUT the bytes, complete, wait
 * until ready); its file id. Kept on Luma for an hour.
 */
async function uploadLumaFile(apiKey: string, picture: BinaryRecord): Promise<string> {
  const created = await lumaFetchJson(`${lumaHost()}${FILES_PATH}`, apiKey, {
    method: 'POST',
    body: JSON.stringify({
      filename: `castcut-start-frame.${picture.mimeType.split('/')[1] || 'png'}`,
      mime_type: picture.mimeType,
      size_bytes: picture.bytes.length,
      purpose: 'input',
      expires_at: new Date(Date.now() + FILE_TTL_MS).toISOString(),
    }),
  });
  const id = typeof created.raw.id === 'string' ? created.raw.id.trim() : '';
  const upload = created.raw.upload as
    { url?: unknown; method?: unknown; headers?: unknown } | null | undefined;
  const uploadUrl = typeof upload?.url === 'string' ? upload.url : '';
  if (!created.ok || !id || !uploadUrl) {
    throw new LumaRequestError(
      lumaErrorMessage(
        created.raw,
        created.status,
        `Luma file upload returned HTTP ${created.status}.`
      ),
      created.status || 502,
      created.raw
    );
  }
  const headers =
    upload?.headers && typeof upload.headers === 'object'
      ? Object.fromEntries(
          Object.entries(upload.headers as Record<string, unknown>).map(([key, value]) => [
            key,
            String(value),
          ])
        )
      : { 'Content-Type': picture.mimeType };
  const put = await fetch(uploadUrl, {
    method: typeof upload?.method === 'string' ? upload.method : 'PUT',
    headers,
    body: new Uint8Array(picture.bytes),
    signal: AbortSignal.timeout(120_000),
  });
  if (!put.ok) {
    throw new LumaRequestError(
      `Uploading the start frame to Luma failed (HTTP ${put.status}).`,
      502
    );
  }
  const completed = await lumaFetchJson(
    `${lumaHost()}${FILES_PATH}/${encodeURIComponent(id)}/complete`,
    apiKey,
    { method: 'POST', body: '{}' }
  );
  if (!completed.ok) {
    throw new LumaRequestError(
      lumaErrorMessage(
        completed.raw,
        completed.status,
        'Luma did not accept the uploaded start frame.'
      ),
      completed.status || 502,
      completed.raw
    );
  }
  // Ready before it can be referenced.
  for (let attempt = 0; attempt < 30; attempt += 1) {
    const state = String(completed.raw.state ?? '');
    const now =
      attempt === 0 && state
        ? completed
        : await lumaFetchJson(`${lumaHost()}${FILES_PATH}/${encodeURIComponent(id)}`, apiKey);
    const current = String(now.raw.state ?? '');
    if (current === 'ready') return id;
    if (current === 'failed' || current === 'deleted') {
      throw new LumaRequestError('Luma could not process the uploaded start frame.', 502, now.raw);
    }
    await new Promise(resolve => setTimeout(resolve, 1000));
  }
  throw new LumaRequestError('Luma took too long to accept the uploaded start frame.', 504);
}

/** The start frame as Luma's ImageRef: the picture inline, or by file id when large. */
async function lumaStartFrame(
  apiKey: string,
  picture: BinaryRecord
): Promise<Record<string, string>> {
  if (picture.bytes.length > LUMA_PICTURE_MAX_BYTES) {
    throw new LumaRequestError('The start picture is too large for Luma (50 MB).', 400);
  }
  if (picture.bytes.length <= LUMA_INLINE_MAX_BYTES) {
    return { data: picture.bytes.toString('base64'), media_type: picture.mimeType };
  }
  return { file_id: await uploadLumaFile(apiKey, picture) };
}

/**
 * Luma's extend names a clip Luma made by its generation, so the clip never passes through
 * readParentClip: the same rules are checked here. Another account's clip is not found (the owner
 * rule, engine-file-owner-server.ts); a clip the adult check holds never goes to Luma.
 */
async function lumaParentRefusal(
  videoUrl: string,
  generationId: string
): Promise<LumaQueueResult | null> {
  const owner = await currentComfyOwner();
  const reader = owner === null ? null : comfyReaderForOwner(owner);
  const filename =
    new URL(videoUrl, 'http://castcut.invalid').searchParams.get('filename') ??
    `${generationId}.mp4`;
  if (!engineFileAllowed(reader, 'luma', { filename })) {
    return { ok: false, status: 404, error: 'Not found.', raw: {} };
  }
  try {
    await assertParentClipNotHeld(videoUrl, reader?.kind === 'user' ? reader.id : null);
  } catch (error) {
    return {
      ok: false,
      status: 400,
      error: error instanceof Error ? error.message : 'This clip can’t go to Luma.',
      raw: {},
    };
  }
  // A Luma clip no one could be traced to (made before Castcut kept who made engine files): its
  // picture check runs on it first, and Luma carries it on only once that check let it go — Luma
  // is sent only the clip's id, so this is the one read that can check it.
  if (engineFileUntraced('luma', { filename })) {
    try {
      const { fetchFilmShotBytes } = await import('@/lib/video/shot-fetch');
      const subfolder =
        new URL(videoUrl, 'http://castcut.invalid').searchParams.get('subfolder') ?? '';
      const view = new URLSearchParams({ filename, subfolder, type: 'output' });
      await fetchFilmShotBytes({ url: `/api/luma/view?${view}`, reader, leaving: true });
    } catch (error) {
      const waiting = parentClipWaitingError(error);
      return {
        ok: false,
        status: waiting ? 409 : 400,
        error: waiting
          ? waiting.message
          : "This clip can't go to Luma: its picture check couldn't be run. Try again later.",
        raw: {},
      };
    }
  }
  return null;
}

export async function queueLumaImage(input: {
  prompt: string;
  model?: string;
  img2imgModel?: string;
  i2vModel?: string;
  t2vModel?: string;
  clipMode?: 't2v' | 'i2v' | 'extend';
  tool?: string;
  durationSec?: number;
  apiKey?: string;
  width?: number;
  height?: number;
  imageFilename?: string;
  /** Extend: the clip to carry on (a Luma clip's view URL in the app). */
  videoUrl?: string;
}): Promise<LumaQueueResult> {
  let apiKey: string;
  try {
    apiKey = resolveLumaApiKey(input.apiKey);
  } catch (error) {
    return {
      ok: false,
      status: 400,
      error: error instanceof Error ? error.message : 'Luma API key is required.',
      raw: {},
    };
  }

  if (input.tool !== 'video') {
    return {
      ok: false,
      status: 400,
      error:
        'Luma only supports video generation (text-to-video / image-to-video). Use another engine for stills.',
      raw: {},
    };
  }

  const hasImage = Boolean(input.imageFilename?.trim());
  const clipMode = inferVideoClipMode({ clipMode: input.clipMode, hasInitImage: hasImage });
  const parentGeneration = clipMode === 'extend' ? lumaGenerationOfClipUrl(input.videoUrl) : null;
  if (clipMode === 'extend' && !parentGeneration) {
    return {
      ok: false,
      status: 400,
      error: 'Luma can extend only a clip Luma made. Use Continue from last frame for this clip.',
      raw: {},
    };
  }
  if (parentGeneration) {
    const refused = await lumaParentRefusal(input.videoUrl ?? '', parentGeneration);
    if (refused) return refused;
  }
  if (clipMode === 'i2v' && !hasImage) {
    return { ok: false, status: 400, error: 'Cloud image-to-video needs a first frame.', raw: {} };
  }

  const start: LumaClipStart =
    clipMode === 'extend' ? 'extend' : clipMode === 'i2v' ? 'picture' : 'text';
  const modelId = lumaVideoModel(input.i2vModel || input.t2vModel || input.model);
  const width = Math.max(256, Math.min(2048, Math.round(input.width ?? 1024)));
  const height = Math.max(256, Math.min(2048, Math.round(input.height ?? 1024)));
  const video: Record<string, unknown> = {
    resolution: lumaResolutionFromSize(width, height),
    // As asked: a length Luma's docs don't list for this start is sent anyway, and Luma's own
    // error is shown if it refuses (it has not been checked against the live API).
    duration: lumaVideoDuration(input.durationSec),
  };

  try {
    if (start === 'extend') {
      video.start_frame = { generation_id: parentGeneration };
    } else if (start === 'picture') {
      const picture = getLumaUpload(input.imageFilename!.trim());
      if (!picture) {
        return {
          ok: false,
          status: 400,
          error: 'The start frame is no longer here (uploads are kept 30 minutes). Queue it again.',
          raw: {},
        };
      }
      video.start_frame = await lumaStartFrame(apiKey, picture);
    }

    const body: Record<string, unknown> = {
      model: modelId,
      type: 'video',
      prompt: input.prompt.trim().slice(0, 6000),
      // An extend keeps its parent's shape.
      ...(start === 'extend' ? {} : { aspect_ratio: lumaAspectRatioFromSize(width, height) }),
      video,
    };
    const submitted = await lumaFetchJson(`${lumaHost()}${GENERATIONS_PATH}`, apiKey, {
      method: 'POST',
      body: JSON.stringify(body),
    });
    const generationId = (typeof submitted.raw.id === 'string' && submitted.raw.id.trim()) || '';
    if (!submitted.ok || !isLumaGenerationId(generationId)) {
      return {
        ok: false,
        status: submitted.status || 502,
        error: lumaErrorMessage(
          submitted.raw,
          submitted.status,
          `Luma queue returned HTTP ${submitted.status}.`
        ),
        raw: submitted.raw,
        engineUrl: LUMA_API_HOST,
      };
    }
    const promptId = encodeLumaPromptId(modelId, generationId);
    // Whose job it is (engine-file-owner-server.ts): its outputs are served to them alone.
    await recordEngineJobOwner('luma', promptId);
    pruneMap(jobKeys, OUTPUT_TTL_MS, MAX_CACHED_OUTPUTS);
    jobKeys.set(promptId, { key: apiKey, createdAt: Date.now() });
    return {
      ok: true,
      status: submitted.status,
      promptId,
      engineUrl: LUMA_API_HOST,
      raw: submitted.raw,
    };
  } catch (error) {
    return {
      ok: false,
      status: error instanceof LumaRequestError ? error.status : 502,
      error: error instanceof Error ? error.message : 'Luma queue request failed.',
      raw: error instanceof LumaRequestError ? error.raw : {},
      engineUrl: LUMA_API_HOST,
    };
  }
}

/** A provider's result is a clip or a still; nothing it sends back is larger than this. */
const MAX_CLOUD_RESULT_BYTES = 1024 * 1024 * 1024;

/**
 * A result's bytes, from Luma's own hosts only (isAllowedLumaMediaUrl: https on Luma's
 * domains and the AWS storage it serves results from), each redirect hop checked the same way and
 * every hop's address public. Capped at MAX_CLOUD_RESULT_BYTES.
 */
async function downloadLumaMedia(url: string): Promise<{ bytes: Buffer; mimeType: string }> {
  const standIn = process.env.LUMA_API_URL?.trim().replace(/\/+$/, '');
  // e2e: the stand-in Luma (LUMA_API_URL) serves its results from its own address.
  const standInOrigin = (() => {
    try {
      return standIn ? new URL(standIn).origin : null;
    } catch {
      return null;
    }
  })();
  const isStandIn = (url: URL) => Boolean(standInOrigin) && url.origin === standInOrigin;
  const { bytes, contentType } = await downloadPublicUrl(url, {
    maxBytes: MAX_CLOUD_RESULT_BYTES,
    timeoutMs: 90_000,
    label: 'Luma media download',
    allowUrl: url => isAllowedLumaMediaUrl(url.toString()) || isStandIn(url),
    refusedUrlText: 'Luma returned a media URL that is not on a Luma host.',
    allowOrigins: standInOrigin ? [standInOrigin] : [],
  });
  if (bytes.length === 0) {
    throw new Error('Luma media download was empty.');
  }
  const mimeType = contentType.split(';')[0]?.trim() || 'video/mp4';
  return { bytes, mimeType };
}

export async function fetchLumaJobStatus(
  promptId: string,
  keyHint?: string
): Promise<LumaJobStatus | null> {
  const parsed = parseLumaPromptId(promptId);
  if (!parsed) {
    return {
      promptId,
      status: 'error',
      statusMessage: 'Invalid Luma job id.',
      engineUrl: LUMA_API_HOST,
    };
  }

  let apiKey: string;
  try {
    apiKey = resolveLumaApiKey(keyHint || jobKeys.get(promptId)?.key);
  } catch (error) {
    return {
      promptId,
      status: 'error',
      statusMessage: error instanceof Error ? error.message : 'Luma API key is required.',
      engineUrl: LUMA_API_HOST,
    };
  }

  try {
    const statusRes = await lumaFetchJson(
      `${lumaHost()}${GENERATIONS_PATH}/${encodeURIComponent(parsed.generationId)}`,
      apiKey
    );
    if (!statusRes.ok) {
      return {
        promptId,
        status: 'error',
        statusMessage: lumaErrorMessage(
          statusRes.raw,
          statusRes.status,
          statusRes.status === 404
            ? 'Luma job not found.'
            : `Luma status returned HTTP ${statusRes.status}.`
        ),
        engineUrl: LUMA_API_HOST,
      };
    }

    const mapped = mapLumaGenerationState(
      typeof statusRes.raw.state === 'string' ? statusRes.raw.state : undefined
    );
    if (mapped !== 'completed') {
      return {
        promptId,
        status: mapped,
        statusMessage:
          mapped === 'running'
            ? 'Rendering on Luma'
            : mapped === 'error'
              ? lumaFailureMessage(statusRes.raw)
              : 'Queued on Luma',
        engineUrl: LUMA_API_HOST,
        queuePosition: mapped === 'pending' ? 1 : mapped === 'running' ? 0 : null,
        progressValue: mapped === 'running' ? 1 : 0,
        progressMax: 2,
      };
    }

    const videoUrl = lumaOutputVideoUrl(statusRes.raw);
    if (!videoUrl) {
      return {
        promptId,
        status: 'error',
        statusMessage: 'Luma completed without a video URL.',
        engineUrl: LUMA_API_HOST,
      };
    }

    const downloaded = await downloadLumaMedia(videoUrl);
    const ext = downloaded.mimeType.includes('webm') ? 'webm' : 'mp4';
    const mimeType = downloaded.mimeType.startsWith('video/') ? downloaded.mimeType : 'video/mp4';
    const subfolder = lumaModelToSubfolder(parsed.modelId);
    const filename = `${parsed.generationId}.${ext}`;
    putLumaOutput(subfolder, filename, downloaded.bytes, mimeType);

    return {
      promptId,
      status: 'completed',
      statusMessage: 'Completed on Luma',
      engineUrl: LUMA_API_HOST,
      images: [{ filename, subfolder, type: 'output' }],
      queuePosition: null,
      progressValue: 2,
      progressMax: 2,
    };
  } catch (error) {
    return {
      promptId,
      status: 'error',
      statusMessage: error instanceof Error ? error.message : 'Luma status check failed.',
      engineUrl: LUMA_API_HOST,
    };
  }
}

export async function ensureLumaOutput(input: {
  promptId?: string;
  filename: string;
  subfolder: string;
  apiKey?: string;
}): Promise<BinaryRecord | null> {
  const cached = getLumaOutput(input.subfolder, input.filename);
  if (cached) {
    return cached;
  }
  const promptId =
    input.promptId?.trim() ||
    (() => {
      const modelId = lumaSubfolderToModel(input.subfolder);
      const generationId = input.filename.replace(/\.[a-z0-9]+$/i, '');
      return modelId && isLumaGenerationId(generationId)
        ? encodeLumaPromptId(modelId, generationId)
        : '';
    })();
  if (!promptId) {
    return null;
  }
  // A finished generation mints a fresh output URL on each read (its link lasts an hour).
  await fetchLumaJobStatus(promptId, input.apiKey);
  return getLumaOutput(input.subfolder, input.filename);
}

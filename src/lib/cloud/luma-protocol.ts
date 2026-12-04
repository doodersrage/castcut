/**
 * Luma's Agents API (agents.lumalabs.ai/v1, model ray-3.2), pure helpers. The legacy Dream
 * Machine API (api.lumalabs.ai/dream-machine/v1, ray-2) took a start frame only as a URL it
 * fetched — a link back into the app, unreachable from outside on a local install and refused
 * with sign-in on. The Agents API takes the picture itself: inline, or uploaded to Luma's Files.
 */
export type LumaJobStatusName = 'pending' | 'running' | 'completed' | 'error';

/** The one video model the Agents API takes (legacy ids — ray-2, ray-flash-2 — are rejected). */
export const LUMA_VIDEO_MODEL = 'ray-3.2';

/** Model ids are hyphen/dot tokens (ray-3.2, …). */
const LUMA_MODEL_ID_RE = /^[a-zA-Z0-9][a-zA-Z0-9._-]{0,63}$/;
/** A generation id: Luma's own opaque id, kept to characters safe in a filename and a URL path. */
const LUMA_GENERATION_ID_RE = /^[A-Za-z0-9][A-Za-z0-9_-]{7,127}$/;

/** ray-3.2's aspect ratios (Agents API video guide). */
const ASPECT_RATIOS: Array<[number, string]> = [
  [16 / 9, '16:9'],
  [9 / 16, '9:16'],
  [4 / 3, '4:3'],
  [3 / 4, '3:4'],
  [1, '1:1'],
  [21 / 9, '21:9'],
];

/**
 * The lengths Luma's published docs give, by how a clip starts: `text` (no start frame),
 * `picture` (a start frame: image-to-video, Continue from last frame) and `extend` (a Luma clip
 * carried on). Not checked against the live API: shown as Luma's word, never enforced — a clip
 * asked for at another length is sent as asked, and Luma's own error is shown if it refuses.
 */
export const LUMA_CLIP_SECONDS = {
  text: [5, 10],
  picture: [5],
  extend: [5],
} as const satisfies Record<'text' | 'picture' | 'extend', readonly number[]>;

export type LumaClipStart = keyof typeof LUMA_CLIP_SECONDS;

/** "5 s or 10 s", "5 s": the lengths a clip that starts so can be. */
export function lumaSecondsText(start: LumaClipStart): string {
  return LUMA_CLIP_SECONDS[start].map(seconds => `${seconds} s`).join(' or ');
}

/** What Settings says about keys (the adapter has not been run against the live API). */
export const LUMA_OLD_KEY_NOTE =
  'Luma’s new API needs a key from platform.lumalabs.ai; an older key may not work.';

/** Said in Settings and the guide until someone has run it against the live API. */
export const LUMA_UNTESTED_NOTE =
  'This Luma adapter was built from Luma’s published API docs and has not been run against the live API. If you use it, please report any problem (with Luma’s error message).';

/** Pictures under this many bytes go inline; larger ones through Luma's Files upload. */
export const LUMA_INLINE_MAX_BYTES = 4 * 1024 * 1024;
/** Luma's own limit for a start-frame picture (Agents API: 50 MB, 8000 px a side). */
export const LUMA_PICTURE_MAX_BYTES = 50 * 1024 * 1024;

/** Whatever model an older setting holds (ray-2, ray-flash-2), Luma renders on ray-3.2. */
export function lumaVideoModel(_saved?: string | null): string {
  return LUMA_VIDEO_MODEL;
}

export function sanitizeLumaModelId(raw: string | undefined, fallback: string): string {
  const trimmed = raw?.trim() || fallback;
  if (!LUMA_MODEL_ID_RE.test(trimmed)) {
    throw new Error('Luma model id must look like ray-3.2.');
  }
  return trimmed;
}

export function encodeLumaPromptId(modelId: string, generationId: string): string {
  return `${modelId}::${generationId}`;
}

export function isLumaGenerationId(value: string): boolean {
  return LUMA_GENERATION_ID_RE.test(value);
}

export function parseLumaPromptId(
  promptId: string
): { modelId: string; generationId: string } | null {
  const trimmed = promptId.trim();
  const sep = trimmed.lastIndexOf('::');
  if (sep < 1 || sep === trimmed.length - 2) {
    return null;
  }
  const modelId = trimmed.slice(0, sep);
  const generationId = trimmed.slice(sep + 2);
  if (!LUMA_MODEL_ID_RE.test(modelId) || !LUMA_GENERATION_ID_RE.test(generationId)) {
    return null;
  }
  return { modelId, generationId };
}

export function lumaModelToSubfolder(modelId: string): string {
  return modelId.replace(/\./g, '_dot_');
}

export function lumaSubfolderToModel(subfolder: string): string | null {
  const modelId = subfolder.trim().replace(/_dot_/g, '.');
  if (!LUMA_MODEL_ID_RE.test(modelId)) {
    return null;
  }
  return modelId;
}

/**
 * The Luma generation a clip in the app came from (its view URL, /api/luma/view?filename=<id>.mp4
 * &subfolder=ray-3_dot_2), so it can be extended on Luma; null for any other clip.
 */
export function lumaGenerationOfClipUrl(url: string | null | undefined): string | null {
  const trimmed = String(url ?? '').trim();
  if (!trimmed) return null;
  let parsed: URL;
  try {
    parsed = new URL(trimmed, 'http://castcut.invalid');
  } catch {
    return null;
  }
  if (parsed.pathname.replace(/\/$/, '') !== '/api/luma/view') return null;
  const id = (parsed.searchParams.get('filename') ?? '').replace(/\.(mp4|webm|mov)$/i, '');
  return isLumaGenerationId(id) ? id : null;
}

export function mapLumaGenerationState(state: string | undefined): LumaJobStatusName {
  const normalized = state?.trim().toLowerCase() ?? '';
  if (normalized === 'queued' || normalized === 'pending') {
    return 'pending';
  }
  if (normalized === 'processing' || normalized === 'running' || normalized === 'dreaming') {
    return 'running';
  }
  if (normalized === 'completed' || normalized === 'succeeded' || normalized === 'success') {
    return 'completed';
  }
  if (normalized === 'failed' || normalized === 'error' || normalized === 'cancelled') {
    return 'error';
  }
  return 'pending';
}

/** A finished generation's video (Agents API: output[] of { type, url }), or null. */
export function lumaOutputVideoUrl(raw: Record<string, unknown>): string | null {
  const output = Array.isArray(raw.output) ? raw.output : [];
  const items = output.filter(
    (item): item is { type?: unknown; url?: unknown } => !!item && typeof item === 'object'
  );
  const video = items.find(item => item.type === 'video') ?? items[0];
  const url = typeof video?.url === 'string' ? video.url.trim() : '';
  return url || null;
}

/** Why a generation failed, in words: Luma's reason, else its code made readable. */
export function lumaFailureMessage(raw: Record<string, unknown>): string {
  const reason = typeof raw.failure_reason === 'string' ? raw.failure_reason.trim() : '';
  if (reason) return reason;
  const code = typeof raw.failure_code === 'string' ? raw.failure_code.trim() : '';
  const words: Record<string, string> = {
    content_moderated: 'Luma declined the prompt or picture (moderation).',
    budget_exhausted: 'The Luma account is out of credits.',
    image_too_large: 'The start picture is too large for Luma (50 MB, 8000 px a side).',
    unsupported_format: 'Luma could not read the start picture (JPEG, PNG or WebP).',
    corrupt_input: 'Luma could not read the start picture.',
    rate_limited: 'Luma is rate limiting this key; try again shortly.',
    invalid_request: 'Luma rejected the request.',
  };
  return words[code] ?? (code ? `Luma generation failed (${code}).` : 'Luma generation failed.');
}

/**
 * An error body from Luma in words. A key the Agents API refuses says where a new key comes from
 * (keys for the old Dream Machine API are not Agents API keys).
 */
export function lumaErrorMessage(
  raw: Record<string, unknown>,
  status: number,
  fallback: string
): string {
  const detail = typeof raw.detail === 'string' ? raw.detail.trim() : '';
  const error = raw.error;
  const userMessage =
    error && typeof error === 'object' && !Array.isArray(error)
      ? String((error as { user_message?: unknown }).user_message ?? '').trim()
      : typeof error === 'string'
        ? error.trim()
        : '';
  if (status === 401) {
    return `Luma refused the API key (${detail || 'unauthorized'}). Luma now needs a key from platform.lumalabs.ai (it starts "luma-api-"); see Settings → Inference engine.`;
  }
  if (status === 402) return detail || 'The Luma account is out of credits.';
  if (status === 429) {
    return detail ? `Luma: ${detail}. Try again shortly.` : 'Luma is busy; try again shortly.';
  }
  return userMessage || detail || fallback;
}

export function isAllowedLumaMediaUrl(url: string): boolean {
  try {
    const parsed = new URL(url);
    if (parsed.protocol !== 'https:') {
      return false;
    }
    const host = parsed.hostname.toLowerCase();
    return (
      host === 'lumalabs.ai' ||
      host.endsWith('.lumalabs.ai') ||
      host === 'cdn-luma.com' ||
      host.endsWith('.cdn-luma.com') ||
      host.endsWith('.amazonaws.com') ||
      host.endsWith('.cloudfront.net')
    );
  } catch {
    return false;
  }
}

function closestAspectRatio(width: number, height: number): string {
  const ratio = width / Math.max(1, height);
  let best = ASPECT_RATIOS[0]!;
  let bestDelta = Math.abs(ratio - best[0]);
  for (const option of ASPECT_RATIOS) {
    const delta = Math.abs(ratio - option[0]);
    if (delta < bestDelta) {
      best = option;
      bestDelta = delta;
    }
  }
  return best[1];
}

export function lumaAspectRatioFromSize(width: number, height: number): string {
  return closestAspectRatio(width, height);
}

/** ray-3.2: 360p / 540p / 720p / 1080p, picked from the short edge. */
export function lumaResolutionFromSize(width: number, height: number): string {
  const shortEdge = Math.min(width, height);
  if (shortEdge <= 360) return '360p';
  if (shortEdge <= 540) return '540p';
  if (shortEdge <= 720) return '720p';
  return '1080p';
}

/** The length asked for, as Luma writes it: 10 s from 8 s up, else 5 s. Never cut to fit. */
export function lumaVideoDuration(seconds: number | null | undefined): '5s' | '10s' {
  const value = Number(seconds);
  return Number.isFinite(value) && value >= 8 ? '10s' : '5s';
}

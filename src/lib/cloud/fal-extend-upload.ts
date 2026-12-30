import { canFalExtendFromParentUrl } from '../video/clip-mode';

export type FalExtendParentResolve = {
  /** Public Fal URL when extend can run; otherwise null. */
  url: string | null;
  /** True when a local/same-origin upload was attempted. */
  uploadAttempted: boolean;
  /** Present when upload was attempted and failed (or returned a non-Fal URL). */
  uploadError?: string;
  /** The app won't send this clip (its check): the step stops, with no other way tried. */
  refused?: boolean;
};

class ClipRefused extends Error {}

/**
 * Put a local / same-origin clip on Fal's storage so extend-video can fetch it. The clip is named,
 * and the server reads it itself; only one no address leads to (blob:, data:) is sent as a file.
 */
export async function uploadClipToFalCdn(input: {
  url?: string;
  file?: File;
  falApiKey?: string;
}): Promise<string> {
  let file = input.file;
  const url = input.url?.trim() || '';
  if (!file) {
    if (!url) {
      throw new Error('Need a local clip to upload to Fal.');
    }
    if (canFalExtendFromParentUrl(url)) {
      return url;
    }
    if (/^(?:blob|data):/i.test(url)) {
      const response = await fetch(url);
      if (!response.ok) {
        throw new Error('Could not read the local clip to upload to Fal.');
      }
      const blob = await response.blob();
      file = new File([blob], 'parent-clip.mp4', { type: blob.type || 'video/mp4' });
    }
  }
  const form = new FormData();
  if (file) form.append('file', file);
  else form.append('url', url);
  if (input.falApiKey?.trim()) {
    form.append('falApiKey', input.falApiKey.trim());
  }
  const response = await fetch('/api/fal/media', { method: 'POST', body: form });
  const raw = (await response.json().catch(() => ({}))) as { fileUrl?: string; error?: string };
  const fileUrl = raw.fileUrl?.trim() || '';
  if (!response.ok || !canFalExtendFromParentUrl(fileUrl)) {
    const why = raw.error?.trim() || 'Fal clip upload failed.';
    throw response.status === 409 ? new ClipRefused(why) : new Error(why);
  }
  return fileUrl;
}

/**
 * Resolve a parent clip for Fal extend-video.
 * Already-public Fal URLs pass through. Local clips attempt CDN upload.
 * Callers must read `uploadError` — do not treat a null url as a silent soft miss.
 */
export async function resolveFalExtendParentUrl(input: {
  parentUrl?: string | null;
  file?: File;
  falApiKey?: string;
}): Promise<FalExtendParentResolve> {
  const parent = input.parentUrl?.trim() || '';
  if (canFalExtendFromParentUrl(parent)) {
    return { url: parent, uploadAttempted: false };
  }
  if (!parent && !input.file) {
    return { url: null, uploadAttempted: false };
  }
  try {
    const url = await uploadClipToFalCdn({
      url: parent || undefined,
      file: input.file,
      falApiKey: input.falApiKey,
    });
    return { url, uploadAttempted: true };
  } catch (error) {
    return {
      url: null,
      uploadAttempted: true,
      ...(error instanceof ClipRefused ? { refused: true } : {}),
      uploadError:
        error instanceof Error && error.message.trim()
          ? error.message.trim()
          : 'Could not upload that local clip to Fal.',
    };
  }
}

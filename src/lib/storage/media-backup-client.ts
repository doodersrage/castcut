'use client';

/** Pictures backup from the browser: ask for a download link; restore a .tar in chunks. */
import { loadComfyUiSettings } from '../comfyui/settings';
import { collectComfyFileRefs } from './media-backup-refs';
import { exportStudioBackup } from './studio-backup';

/** Under the server's 80 MB request cap, with room for a reverse proxy's own limit. */
export const MEDIA_RESTORE_CHUNK_BYTES = 32 * 1024 * 1024;

export type MediaRestoreStatus = {
  state: 'running' | 'done' | 'failed';
  bytesTotal: number;
  bytesDone: number;
  galleryFiles: number;
  identityFiles: number;
  comfyUploaded: number;
  skipped: number;
  errors: string[];
  message?: string;
  /** A Cast bundle's data file. */
  castData?: string;
  /** Files the exporting install already lacked. */
  missingAtExport?: string[];
  /** ComfyUI files left alone: a file of that name is not this account's alone. */
  notOwned?: number;
  /** ComfyUI files not written: it couldn't be told whether ComfyUI has one of that name. */
  notChecked?: number;
  /** What the backup was made without, and why. */
  leftOutAtExport?: string;
  missingCountAtExport?: number;
  /** The server's words on what else it didn't write. */
  leftNote?: string;
};

export type MediaRestoreProgress =
  | { phase: 'upload'; sent: number; total: number }
  | { phase: 'unpack'; status: MediaRestoreStatus };

/** What a restore did not write, how many and why; '' when it wrote them all. */
export function restoreNotWrittenMessage(
  status: Pick<MediaRestoreStatus, 'notOwned' | 'notChecked' | 'leftNote'>
): string {
  const { notOwned = 0, notChecked = 0 } = status;
  const pictures = (count: number) => `${count} ComfyUI picture${count === 1 ? '' : 's'}`;
  const one = notChecked === 1;
  return [
    notOwned
      ? `${pictures(notOwned)} ${notOwned === 1 ? 'was' : 'were'} left alone: a picture of that name isn’t only yours.`
      : '',
    notChecked
      ? `${pictures(notChecked)} could not be checked, so ${one ? 'it was' : 'they were'} not restored: ComfyUI didn’t say whether it already has ${one ? 'it' : 'them'}. Restore this file again once ComfyUI answers.`
      : '',
    status.leftNote,
  ]
    .filter(Boolean)
    .join(' ');
}

async function errorText(response: Response): Promise<string> {
  try {
    const body = (await response.json()) as { error?: string };
    if (body.error) return body.error;
  } catch {
    // not JSON
  }
  return `HTTP ${response.status}`;
}

function wait(ms: number): Promise<void> {
  return new Promise(resolve => setTimeout(resolve, ms));
}

const RESULT_ASK_MS = 3000;
/** This many asks in a row without an answer: it can't be told any more. */
const RESULT_ASKS_LOST = 20;
/** What the page says while the file is being written. */
export const BACKUP_KEEP_OPEN =
  'Keep this page open: it says here what is in the file once it is written.';

/**
 * What is really in a backup whose download just started (`url`: its link): asked for until the
 * server has written the file. Null when `signal` ended the wait.
 */
export async function waitForBackupResult(
  url: string,
  options: { signal?: AbortSignal; askMs?: number } = {}
): Promise<string | null> {
  let lost = 0;
  while (lost < RESULT_ASKS_LOST) {
    await wait(options.askMs ?? RESULT_ASK_MS);
    if (options.signal?.aborted) return null;
    const response = await fetch(`${url}&result=1`).catch(() => null);
    const result = response?.ok
      ? ((await response.json().catch(() => null)) as { state?: string; message?: string } | null)
      : null;
    if (options.signal?.aborted) return null;
    if (response?.status === 404) break;
    if (result?.state === 'done' && result.message) return result.message;
    if (result?.state === 'stopped') {
      return 'The download stopped before the end, so that file is not complete. Start the backup again.';
    }
    lost = result ? 0 : lost + 1;
  }
  return 'It can’t be told how that download ended, or what is in the file. Start the backup again.';
}

/**
 * Start the download; resolves with how many ComfyUI pictures it will carry at most, what the
 * server left out and why, and its link, to ask how it came out (waitForBackupResult).
 * `browserIds`: the kept copies this browser uses; without them every one counts as used. Asked for
 * by the page (media-cleanup-client.ts), as others load this file for its restore only.
 */
export async function downloadPicturesBackup(browserIds?: string[]): Promise<{
  comfyFiles: number;
  message?: string;
  url: string;
}> {
  const comfyFiles = collectComfyFileRefs(exportStudioBackup());
  const response = await fetch('/api/storage/media-backup', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      comfyFiles,
      comfyUrl: loadComfyUiSettings().apiUrl?.trim() || undefined,
      browserIds,
    }),
  });
  if (!response.ok) throw new Error(await errorText(response));
  const {
    url,
    comfyFiles: carried,
    message,
  } = (await response.json()) as { url: string; comfyFiles?: number; message?: string };
  const link = document.createElement('a');
  link.href = url;
  link.rel = 'noopener';
  document.body.appendChild(link);
  link.click();
  link.remove();
  return { comfyFiles: carried ?? comfyFiles.length, message, url };
}

async function putChunk(id: string, offset: number, chunk: Blob): Promise<number> {
  for (let attempt = 0; ; attempt += 1) {
    let response: Response | null = null;
    try {
      response = await fetch(
        `/api/storage/media-restore?id=${encodeURIComponent(id)}&offset=${offset}`,
        { method: 'PUT', headers: { 'Content-Type': 'application/octet-stream' }, body: chunk }
      );
    } catch (error) {
      if (attempt >= 5) throw error;
    }
    if (response?.ok) return ((await response.json()) as { received: number }).received;
    if (response?.status === 409) {
      // The server holds a different amount (a retried chunk landed): carry on from there.
      const body = (await response.json().catch(() => ({}))) as {
        received?: number;
        error?: string;
      };
      if (typeof body.received === 'number') return body.received;
      throw new Error(body.error ?? 'Upload out of step.');
    }
    if (response && response.status !== 429 && response.status < 500) {
      throw new Error(await errorText(response));
    }
    if (attempt >= 5) throw new Error(response ? await errorText(response) : 'Network error.');
    const retryAfter = Number(response?.headers.get('Retry-After'));
    await wait(
      Number.isFinite(retryAfter) && retryAfter > 0 ? retryAfter * 1000 : 2000 * (attempt + 1)
    );
  }
}

/** Upload a Pictures backup and unpack it on this server. */
export async function restorePicturesBackup(
  file: File,
  onProgress: (progress: MediaRestoreProgress) => void
): Promise<MediaRestoreStatus> {
  const start = await fetch('/api/storage/media-restore', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ action: 'start' }),
  });
  if (!start.ok) throw new Error(await errorText(start));
  const { id } = (await start.json()) as { id: string };

  let sent = 0;
  onProgress({ phase: 'upload', sent, total: file.size });
  while (sent < file.size) {
    sent = await putChunk(id, sent, file.slice(sent, sent + MEDIA_RESTORE_CHUNK_BYTES));
    onProgress({ phase: 'upload', sent, total: file.size });
  }

  const finish = await fetch('/api/storage/media-restore', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      action: 'finish',
      id,
      comfyUrl: loadComfyUiSettings().apiUrl?.trim() || undefined,
    }),
  });
  if (!finish.ok) throw new Error(await errorText(finish));
  let status = (await finish.json()) as MediaRestoreStatus;
  onProgress({ phase: 'unpack', status });
  while (status.state === 'running') {
    await wait(1500);
    const poll = await fetch(`/api/storage/media-restore?id=${encodeURIComponent(id)}`);
    if (poll.status === 429) continue;
    if (!poll.ok) throw new Error(await errorText(poll));
    status = (await poll.json()) as MediaRestoreStatus;
    onProgress({ phase: 'unpack', status });
  }
  return status;
}

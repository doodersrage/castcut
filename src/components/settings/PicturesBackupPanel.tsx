'use client';

import { collectBrowserGalleryMediaIds } from '@/lib/gallery/media-cleanup-client';
import { useEffect, useRef, useState } from 'react';
import { Button } from '@/components/ui/Button';
import {
  downloadPicturesBackup,
  restoreNotWrittenMessage,
  restorePicturesBackup,
  waitForBackupResult,
  BACKUP_KEEP_OPEN,
  type MediaRestoreProgress,
} from '@/lib/storage/media-backup-client';

function gb(bytes: number): string {
  return bytes >= 1024 ** 3
    ? `${(bytes / 1024 ** 3).toFixed(1)} GB`
    : `${Math.round(bytes / 1024 ** 2)} MB`;
}

function progressLine(progress: MediaRestoreProgress): string {
  if (progress.phase === 'upload') {
    return `Uploading ${gb(progress.sent)} of ${gb(progress.total)}…`;
  }
  const { status } = progress;
  const pct = status.bytesTotal > 0 ? Math.floor((status.bytesDone / status.bytesTotal) * 100) : 0;
  return `Unpacking ${pct}% — ${status.galleryFiles} Gallery files, ${status.comfyUploaded} ComfyUI pictures, ${status.skipped} already here`;
}

/**
 * The files the JSON backup only names: Gallery copies, the identity lock, and the ComfyUI
 * pictures the Cast and plates use (media-backup-server.ts).
 */
export default function PicturesBackupPanel() {
  const fileInput = useRef<HTMLInputElement>(null);
  const [busy, setBusy] = useState(false);
  const [line, setLine] = useState<string | null>(null);
  /** What the last download said, then what is in its file. A restore meanwhile leaves it. */
  const [made, setMade] = useState<string | null>(null);
  const waiting = useRef<AbortController | null>(null);
  useEffect(() => () => waiting.current?.abort(), []);
  const [errors, setErrors] = useState<string[]>([]);

  const download = async () => {
    setBusy(true);
    setErrors([]);
    setLine(null);
    waiting.current?.abort();
    const { signal } = (waiting.current = new AbortController());
    try {
      const { comfyFiles, message, url } = await downloadPicturesBackup(
        await collectBrowserGalleryMediaIds().catch(() => undefined)
      );
      setMade(
        `Download started: Gallery copies plus up to ${comfyFiles} ComfyUI pictures from the Cast and plates. A large Gallery takes a while — let it finish. ${BACKUP_KEEP_OPEN}${message ? ` ${message}` : ''}`
      );
      void waitForBackupResult(url, { signal }).then(result => {
        if (result) setMade(`Pictures backup: ${result}`);
      });
    } catch (error) {
      setMade(`Backup failed: ${error instanceof Error ? error.message : String(error)}`);
    } finally {
      setBusy(false);
    }
  };

  const restore = async (file: File) => {
    setBusy(true);
    setErrors([]);
    try {
      const status = await restorePicturesBackup(file, progress => setLine(progressLine(progress)));
      if (status.state === 'failed') {
        setLine(`Restore failed: ${status.message ?? 'unknown error'}`);
      } else {
        const notWritten = restoreNotWrittenMessage(status);
        setLine(
          `Restored ${status.galleryFiles} Gallery files, ${status.identityFiles} identity files and ${status.comfyUploaded} ComfyUI pictures (${status.skipped} were already here).${notWritten ? ` ${notWritten}` : ''}${status.leftOutAtExport ? ` ${status.leftOutAtExport}` : ''} Reload the page.`
        );
      }
      setErrors(status.errors);
    } catch (error) {
      setLine(`Restore failed: ${error instanceof Error ? error.message : String(error)}`);
    } finally {
      setBusy(false);
      if (fileInput.current) fileInput.current.value = '';
    }
  };

  return (
    <div className="space-y-2" data-testid="settings-pictures-backup">
      <p className="text-sm text-[var(--text-secondary)]">
        The backup above holds names, not pictures. This one holds the files: the Gallery&apos;s
        kept copies of your renders and the ComfyUI pictures your Cast and plates use. Moving to a
        new server: import the backup above first, then restore this one there.
      </p>
      <div className="flex flex-wrap gap-2 text-sm">
        <Button type="button" onClick={() => void download()} disabled={busy}>
          Download pictures backup
        </Button>
        <Button type="button" onClick={() => fileInput.current?.click()} disabled={busy}>
          Restore pictures backup
        </Button>
        <input
          ref={fileInput}
          type="file"
          accept=".tar,application/x-tar"
          className="sr-only"
          aria-label="Pictures backup file"
          onChange={event => {
            const file = event.target.files?.[0];
            if (file) void restore(file);
          }}
        />
      </div>
      {made ? (
        <p className="text-sm text-[var(--text-primary)]" role="status">
          {made}
        </p>
      ) : null}
      {line ? (
        <p className="text-sm text-[var(--text-primary)]" role="status">
          {line}
        </p>
      ) : null}
      {errors.length > 0 ? (
        <details className="text-xs text-[var(--text-muted)]">
          <summary className="cursor-pointer">{errors.length} files could not be restored</summary>
          <ul className="mt-1 break-words font-mono">
            {errors.map(error => (
              <li key={error}>{error}</li>
            ))}
          </ul>
        </details>
      ) : null}
    </div>
  );
}

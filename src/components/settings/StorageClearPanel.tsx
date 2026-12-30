'use client';

import Link from 'next/link';
import { useCallback, useEffect, useRef, useState } from 'react';
import { DangerAction } from '@/components/ui/clickables';
import { Button } from '@/components/ui/Button';
import {
  CACHE_SKIP_LABELS,
  type CacheAmount,
  type CachePreview,
  type CacheSkipReason,
  type StorageClearJob,
} from '@/lib/storage/cache-clear';
import { formatStorageBytes } from '@/lib/storage/usage';
import {
  fetchStorageClear,
  previewStorageClear,
  requestStorageClear,
} from '@/lib/storage/usage-client';
import { settingsTabHref } from '@/lib/settings/nav';

/**
 * Settings → Storage → Clear caches (App-wide item 3, option B; the rule: storage/cache-clear.ts).
 * Only caches the app makes again. The sizes come first; nothing goes until the person confirms,
 * and then the clear runs as a job on the server. Shown only to whoever may clear (the server
 * says so, and refuses anyone else). The Gallery-copy and ComfyUI input-folder clean-ups stay on
 * their own pages; this links to them.
 */

const POLL_MS = 2000;

function itemsLine(amount: CacheAmount): string {
  return `${formatStorageBytes(amount.bytes)} (${amount.items.toLocaleString()} ${amount.items === 1 ? 'item' : 'items'})`;
}

function keptLine(kept: Array<CacheAmount & { reason: CacheSkipReason }>): string {
  return kept.map(entry => `${itemsLine(entry)} ${CACHE_SKIP_LABELS[entry.reason]}`).join('; ');
}

function PreviewList({ caches }: { caches: CachePreview[] }) {
  return (
    <ul className="space-y-2 text-sm" data-testid="storage-clear-preview-list">
      {caches.map(cache => (
        <li
          key={cache.id}
          className="rounded-[var(--radius-md)] border border-[var(--border-subtle)] p-2"
          data-testid={`storage-clear-preview-${cache.id}`}
        >
          <div className="flex flex-wrap items-baseline justify-between gap-2">
            <span className="font-medium">{cache.label}</span>
            <span className="tabular-nums" data-testid={`storage-clear-size-${cache.id}`}>
              {cache.unreadable
                ? `couldn’t read — ${cache.unreadable}`
                : cache.clearable.items === 0
                  ? 'nothing to clear'
                  : itemsLine(cache.clearable)}
            </span>
          </div>
          <p className="text-xs text-[var(--text-muted)]">{cache.note}</p>
          {cache.busy ? (
            <p className="text-xs text-[var(--tint-warning-text)]">
              Kept for now: {cache.busy}. Try again when it has finished.
            </p>
          ) : null}
          {cache.kept.length > 0 ? (
            <p className="text-xs text-[var(--text-secondary)]">Stays: {keptLine(cache.kept)}.</p>
          ) : null}
        </li>
      ))}
    </ul>
  );
}

function ResultList({ job }: { job: StorageClearJob }) {
  const results = job.results ?? [];
  const freed = results.reduce((sum, result) => sum + result.freedBytes, 0);
  return (
    <div className="space-y-2 text-sm" data-testid="storage-clear-result">
      <p className="font-medium" role="status">
        Cleared: {formatStorageBytes(freed)} freed.
      </p>
      <ul className="space-y-1">
        {results.map(result => (
          <li key={result.id} data-testid={`storage-clear-result-${result.id}`}>
            {result.label}: {result.removed.toLocaleString()} removed,{' '}
            {formatStorageBytes(result.freedBytes)}
            {result.failed > 0 ? `; ${result.failed} couldn’t be removed (left as they were)` : ''}
            {result.unreadable ? `; couldn’t read — ${result.unreadable}` : ''}
            {result.kept.length > 0 ? `; stayed: ${keptLine(result.kept)}` : ''}
          </li>
        ))}
      </ul>
      <p className="text-xs text-[var(--text-muted)]">
        The sizes above are from the last scan: scan again to see them now.
      </p>
    </div>
  );
}

export default function StorageClearPanel() {
  const [canClear, setCanClear] = useState(false);
  const [job, setJob] = useState<StorageClearJob | null>(null);
  const [preview, setPreview] = useState<CachePreview[] | null>(null);
  const [busy, setBusy] = useState<'preview' | 'start' | null>(null);
  const [error, setError] = useState<string | null>(null);
  const confirmRef = useRef<HTMLButtonElement>(null);
  const openRef = useRef<HTMLButtonElement>(null);
  const alive = useRef(true);

  const load = useCallback(
    () =>
      fetchStorageClear().then(
        answer => {
          if (!alive.current) return;
          setCanClear(answer.canClear);
          setJob(answer.job);
        },
        () => {
          // Not shown when the server can't say: the button only appears for whoever may clear.
        }
      ),
    []
  );

  useEffect(() => {
    alive.current = true;
    const first = window.setTimeout(() => void load(), 0);
    return () => {
      alive.current = false;
      window.clearTimeout(first);
    };
  }, [load]);

  const running = job?.status === 'running';
  useEffect(() => {
    if (!running) return;
    const timer = window.setInterval(() => void load(), POLL_MS);
    return () => window.clearInterval(timer);
  }, [running, load]);

  useEffect(() => {
    if (preview) confirmRef.current?.focus();
  }, [preview]);

  if (!canClear) return null;

  const clearable = (preview ?? []).filter(cache => cache.clearable.items > 0);
  const total = clearable.reduce((sum, cache) => sum + cache.clearable.bytes, 0);

  const showSizes = async () => {
    setBusy('preview');
    setError(null);
    try {
      setPreview(await previewStorageClear());
    } catch (problem) {
      setError(problem instanceof Error ? problem.message : String(problem));
    } finally {
      setBusy(null);
    }
  };

  const confirm = async () => {
    setBusy('start');
    setError(null);
    try {
      setJob(await requestStorageClear(clearable.map(cache => cache.id)));
      setPreview(null);
    } catch (problem) {
      setError(problem instanceof Error ? problem.message : String(problem));
    } finally {
      setBusy(null);
    }
  };

  const cancel = () => {
    setPreview(null);
    window.setTimeout(() => openRef.current?.focus(), 0);
  };

  return (
    <section
      aria-labelledby="storage-clear-heading"
      className="space-y-3 rounded-[var(--radius-md)] border border-[var(--border-subtle)] p-3"
      data-testid="storage-clear"
    >
      <h3 id="storage-clear-heading" className="type-heading">
        Clear caches
      </h3>
      <p className="text-sm text-[var(--text-secondary)]">
        Only what the app makes again when it needs it: the long-film piece cache, the thumbnail
        cache, Cut room renders past their week, and film work folders and temp files left behind.
        Never a take, a film, a Gallery copy or anything in ComfyUI’s folders. You see the sizes
        first; nothing goes until you confirm.
      </p>
      {!preview ? (
        <Button
          ref={openRef}
          type="button"
          variant="secondary"
          onClick={() => void showSizes()}
          disabled={busy !== null || running}
          loading={busy === 'preview'}
          loadingLabel="Measuring…"
          data-testid="storage-clear-open"
        >
          {running ? 'Clearing…' : 'Clear caches…'}
        </Button>
      ) : (
        <div className="space-y-3" data-testid="storage-clear-preview">
          <PreviewList caches={preview} />
          <p className="text-sm" data-testid="storage-clear-total">
            {clearable.length > 0
              ? `Clearing frees about ${formatStorageBytes(total)}.`
              : 'Nothing to clear now.'}
          </p>
          <div className="flex flex-wrap gap-2">
            <DangerAction
              ref={confirmRef}
              confirm={null}
              onClick={() => void confirm()}
              disabledReason={clearable.length === 0 ? 'Nothing to clear right now.' : undefined}
              loading={busy !== null}
              loadingLabel="Starting…"
              data-testid="storage-clear-confirm"
            >
              {clearable.length > 0 ? `Clear ${formatStorageBytes(total)}` : 'Clear'}
            </DangerAction>
            <Button
              type="button"
              variant="secondary"
              onClick={cancel}
              disabled={busy === 'start'}
              data-testid="storage-clear-cancel"
            >
              Cancel
            </Button>
          </div>
        </div>
      )}
      {running ? (
        <p className="text-sm" role="status" data-testid="storage-clear-running">
          Clearing on the server… it carries on if you close this page.
        </p>
      ) : null}
      {job?.status === 'done' && !preview ? <ResultList job={job} /> : null}
      {job?.status === 'error' && !preview ? (
        <p className="text-sm text-[var(--tint-danger-text)]" role="alert">
          The last clear stopped: {job.error ?? 'unknown error'}
        </p>
      ) : null}
      {error ? (
        <p
          className="text-sm text-[var(--tint-danger-text)]"
          role="alert"
          data-testid="storage-clear-error"
        >
          {error}
        </p>
      ) : null}
      <p className="text-xs text-[var(--text-muted)]" data-testid="storage-clear-elsewhere">
        Other clean-ups stay where they are: Gallery copies no entry uses under{' '}
        <Link
          href={settingsTabHref('data')}
          className="text-[var(--accent-text)] underline-offset-2 hover:underline"
        >
          Data → Gallery disk space
        </Link>
        , and pictures the app uploaded to ComfyUI under{' '}
        <Link
          href={`${settingsTabHref('comfyui')}#settings-comfyui-input-folder`}
          className="text-[var(--accent-text)] underline-offset-2 hover:underline"
        >
          ComfyUI → Input folder
        </Link>{' '}
        (with all settings shown).
      </p>
    </section>
  );
}

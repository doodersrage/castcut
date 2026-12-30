'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { MainButton } from '@/components/ui/clickables';
import { DataListSkeleton, EmptyState, ErrorState } from '@/components/ui/ViewState';
import {
  addSizes,
  formatStorageBytes,
  formatStorageSize,
  isReadableSize,
  type StorageKind,
  type StorageKindGroup,
  type StorageSize,
  type StorageUsageGroup,
  type StorageUsageView,
} from '@/lib/storage/usage';
import StorageClearPanel from '@/components/settings/StorageClearPanel';
import {
  fetchStorageUsage,
  requestStorageScan,
  type StorageUsageAnswer,
} from '@/lib/storage/usage-client';

/**
 * Settings → Storage (App-wide item 3): where the disk went (option A). The page never scans on
 * load: Scan starts a job on the server (it carries on if the page closes) and the sizes shown are
 * the last scan's, with its time. Sizes only — no pictures, no file links. What the account may
 * see is decided by the server (storage/usage.ts). Clearing rebuildable caches (option B) is its
 * own section, for whoever may clear (StorageClearPanel).
 */

const POLL_MS = 2000;

const GROUP_LABELS: Record<StorageKindGroup, string> = {
  comfy: 'ComfyUI’s folders',
  data: 'The data folder',
  temp: 'Caches and temp files',
  installs: 'Installed engines and models',
};

function filesLine(size: StorageSize): string {
  if (!isReadableSize(size)) return '';
  if (size.absent) return 'none yet';
  const files = `${size.files.toLocaleString()} ${size.files === 1 ? 'file' : 'files'}`;
  return size.skipped
    ? `${files}; ${size.skipped.toLocaleString()} ${size.skipped === 1 ? 'folder' : 'folders'} couldn’t be read`
    : files;
}

function SizeCell({ size, testId }: { size: StorageSize; testId?: string }) {
  const unreadable = !isReadableSize(size);
  return (
    <td
      className={`whitespace-nowrap px-2 py-1 text-right tabular-nums ${unreadable ? 'text-[var(--tint-warning-text)]' : ''}`}
      data-testid={testId}
      data-unreadable={unreadable ? 'true' : undefined}
      title={unreadable ? size.unreadable : filesLine(size) || undefined}
    >
      {formatStorageSize(size)}
    </td>
  );
}

function GroupTable({
  caption,
  groups,
  testId,
}: {
  caption: string;
  groups: StorageUsageGroup[];
  testId: string;
}) {
  if (groups.length === 0) {
    return (
      <p className="text-sm text-[var(--text-secondary)]" data-testid={`${testId}-empty`}>
        {caption}: none found.
      </p>
    );
  }
  const sorted = [...groups].sort(
    (a, b) =>
      (isReadableSize(b.copies) ? b.copies.bytes : 0) +
      (isReadableSize(b.comfy) ? b.comfy.bytes : 0) -
      ((isReadableSize(a.copies) ? a.copies.bytes : 0) +
        (isReadableSize(a.comfy) ? a.comfy.bytes : 0))
  );
  return (
    <div className="overflow-x-auto">
      <table className="w-full text-sm" data-testid={testId}>
        <caption className="type-heading mb-1 text-left">{caption}</caption>
        <thead>
          <tr className="text-left text-[var(--text-muted)]">
            <th scope="col" className="px-2 py-1 font-medium">
              Name
            </th>
            <th scope="col" className="px-2 py-1 text-right font-medium">
              In ComfyUI
            </th>
            <th scope="col" className="px-2 py-1 text-right font-medium">
              Gallery copies
            </th>
            <th scope="col" className="px-2 py-1 text-right font-medium">
              Total
            </th>
          </tr>
        </thead>
        <tbody>
          {sorted.map(group => (
            <tr key={group.id} className="border-t border-[var(--border-subtle)]">
              <th scope="row" className="px-2 py-1 text-left font-normal">
                {group.name}
              </th>
              <SizeCell size={group.comfy} />
              <SizeCell size={group.copies} />
              <SizeCell size={addSizes(group.copies, group.comfy)} />
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function KindsTable({ kinds }: { kinds: StorageKind[] }) {
  const groups = (['comfy', 'data', 'temp', 'installs'] as const).filter(group =>
    kinds.some(kind => kind.group === group)
  );
  return (
    <div className="overflow-x-auto">
      <table className="w-full text-sm" data-testid="storage-kinds">
        <caption className="type-heading mb-1 text-left">By kind of file</caption>
        <thead>
          <tr className="text-left text-[var(--text-muted)]">
            <th scope="col" className="px-2 py-1 font-medium">
              Kind
            </th>
            <th scope="col" className="px-2 py-1 text-right font-medium">
              Size
            </th>
            <th scope="col" className="px-2 py-1 text-right font-medium">
              Files
            </th>
          </tr>
        </thead>
        {groups.map(group => (
          <tbody key={group}>
            <tr>
              <th
                scope="colgroup"
                colSpan={3}
                className="px-2 pt-3 pb-1 text-left text-xs font-semibold uppercase tracking-wide text-[var(--text-muted)]"
              >
                {GROUP_LABELS[group]}
              </th>
            </tr>
            {kinds
              .filter(kind => kind.group === group)
              .map(kind => (
                <tr
                  key={kind.id}
                  className="border-t border-[var(--border-subtle)]"
                  data-testid={`storage-kind-${kind.id}`}
                >
                  <th scope="row" className="px-2 py-1 text-left font-normal">
                    {kind.label}
                  </th>
                  <SizeCell size={kind.size} />
                  <td className="px-2 py-1 text-right text-[var(--text-muted)]">
                    {isReadableSize(kind.size) ? filesLine(kind.size) : kind.size.unreadable}
                  </td>
                </tr>
              ))}
          </tbody>
        ))}
      </table>
    </div>
  );
}

function SizeLine({
  label,
  size,
  testId,
  note,
}: {
  label: string;
  size: StorageSize;
  testId: string;
  note?: string;
}) {
  return (
    <p className="text-sm text-[var(--text-primary)]" data-testid={testId}>
      <span className="font-medium">{label}:</span>{' '}
      <span data-unreadable={!isReadableSize(size) ? 'true' : undefined}>
        {formatStorageSize(size)}
      </span>
      {isReadableSize(size) && !size.absent ? (
        <span className="text-[var(--text-muted)]"> ({filesLine(size)})</span>
      ) : null}
      {!isReadableSize(size) ? (
        <span className="text-[var(--text-muted)]"> — {size.unreadable}</span>
      ) : null}
      {note ? <span className="block text-xs text-[var(--text-muted)]">{note}</span> : null}
    </p>
  );
}

function UsageBody({ usage }: { usage: StorageUsageView }) {
  const { mine, install } = usage;
  return (
    <div className="space-y-5">
      <section
        aria-labelledby="storage-mine-heading"
        className="space-y-3"
        data-testid="storage-mine"
      >
        <h3 id="storage-mine-heading" className="type-heading">
          {install ? 'Your films and Cast' : 'Your files'}
        </h3>
        <SizeLine
          label="Your renders in ComfyUI"
          size={mine.total.comfy}
          testId="storage-mine-comfy"
        />
        <SizeLine
          label="Your Gallery copies"
          size={mine.total.copies}
          testId="storage-mine-copies"
        />
        <GroupTable caption="By film" groups={mine.films} testId="storage-films" />
        <GroupTable caption="By Cast member" groups={mine.casts} testId="storage-casts" />
        <div className="rounded-[var(--radius-md)] border border-[var(--border-subtle)] p-3">
          <SizeLine
            label="Not yet matched to a film or Cast member (ComfyUI)"
            size={mine.notMatched.comfy}
            testId="storage-not-matched-comfy"
          />
          <SizeLine
            label="Not yet matched to a film or Cast member (Gallery copies)"
            size={mine.notMatched.copies}
            testId="storage-not-matched-copies"
            note="Your files the per-film and per-Cast totals don’t match yet (Story, Day stills, plates no record names…). They are yours and counted in your totals; matching them is coming."
          />
        </div>
        <p className="text-xs text-[var(--text-muted)]" data-testid="storage-comfy-how">
          ComfyUI’s folders: {usage.comfy.how}
          {usage.comfy.root ? ` (${usage.comfy.root})` : ''} A file used by two films or two Cast
          members counts in each.
        </p>
      </section>

      {install ? (
        <section
          aria-labelledby="storage-install-heading"
          className="space-y-3"
          data-testid="storage-install"
        >
          <h3 id="storage-install-heading" className="type-heading">
            The whole install
          </h3>
          <ul className="space-y-1 text-sm" data-testid="storage-disks">
            {install.disks.map(disk => (
              <li key={disk.id} data-testid={`storage-disk-${disk.id}`}>
                <span className="font-medium">Free on {disk.label}:</span>{' '}
                {disk.freeBytes === null ? (
                  <span data-unreadable="true">
                    couldn’t read{disk.unreadable ? ` — ${disk.unreadable}` : ''}
                  </span>
                ) : (
                  <>
                    {formatStorageBytes(disk.freeBytes)}
                    {disk.totalBytes ? ` of ${formatStorageBytes(disk.totalBytes)}` : ''}
                  </>
                )}
              </li>
            ))}
          </ul>
          <KindsTable kinds={install.kinds} />
          <SizeLine
            label="ComfyUI files no account is on record for"
            size={install.untraced}
            testId="storage-untraced"
            note="Made in ComfyUI itself, or before Castcut recorded who made what. Under the owner rule they are the admin’s."
          />
          {usage.authEnabled ? (
            <SizeLine
              label="ComfyUI files every account shares"
              size={install.shared}
              testId="storage-shared"
              note="Work made with sign-in off, or by a scheduled batch."
            />
          ) : null}
          <SizeLine
            label="Gallery copies of no current account"
            size={install.copiesNoAccount}
            testId="storage-copies-no-account"
          />
          {install.sharedOwner ? (
            <SizeLine
              label="Gallery copies made with sign-in off"
              size={install.sharedOwner.total.copies}
              testId="storage-shared-copies"
            />
          ) : null}
        </section>
      ) : null}
    </div>
  );
}

export default function StoragePanel() {
  const [answer, setAnswer] = useState<StorageUsageAnswer | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [starting, setStarting] = useState(false);
  const alive = useRef(true);

  // The last scan as the server keeps it: asked when the page opens (never a scan), on Try again,
  // and every few seconds while a scan runs.
  const load = useCallback(
    () =>
      fetchStorageUsage().then(
        next => {
          if (!alive.current) return;
          setAnswer(next);
          setError(null);
        },
        (problem: unknown) => {
          if (!alive.current) return;
          setError(problem instanceof Error ? problem.message : String(problem));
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

  const running = answer?.job?.status === 'running';
  useEffect(() => {
    if (!running) return;
    const timer = window.setInterval(() => void load(), POLL_MS);
    return () => window.clearInterval(timer);
  }, [running, load]);

  const scan = async () => {
    setStarting(true);
    try {
      const job = await requestStorageScan();
      setAnswer(current => ({ usage: current?.usage ?? null, job }));
      setError(null);
    } catch (problem) {
      setError(problem instanceof Error ? problem.message : String(problem));
    } finally {
      setStarting(false);
    }
  };

  const job = answer?.job ?? null;
  const usage = answer?.usage ?? null;
  return (
    <div className="space-y-4" data-testid="settings-storage">
      <p className="text-sm text-[var(--text-secondary)]">
        Where the disk went, by film, by Cast member and by kind of file. A scan only measures; it
        runs on the server and carries on if you close this page.
      </p>
      <div className="flex flex-wrap items-center gap-3">
        <MainButton
          onClick={() => void scan()}
          loading={starting || running}
          disabledReason={!answer && !error ? 'Wait for storage info to load.' : undefined}
          data-testid="storage-scan"
        >
          {running ? 'Scanning…' : 'Scan'}
        </MainButton>
        <p
          className="text-sm text-[var(--text-secondary)]"
          role="status"
          data-testid="storage-scan-status"
        >
          {running
            ? `Scanning… ${(job?.files ?? 0).toLocaleString()} files so far.`
            : usage
              ? `Last scan: ${new Date(usage.scannedAt).toLocaleString()}.`
              : answer
                ? 'Not scanned yet.'
                : ''}
        </p>
      </div>
      {job?.status === 'error' ? (
        <p
          className="text-sm text-[var(--tint-danger-text)]"
          role="alert"
          data-testid="storage-scan-error"
        >
          The last scan stopped: {job.error ?? 'unknown error'}
        </p>
      ) : null}
      {error ? (
        <ErrorState
          compact
          title="Couldn’t load the sizes"
          description={error}
          action={{ label: 'Try again', onClick: () => void load() }}
        />
      ) : !answer ? (
        <DataListSkeleton rows={4} label="Loading storage" />
      ) : usage ? (
        <UsageBody usage={usage} />
      ) : running ? null : (
        <EmptyState
          compact
          icon="inbox"
          title="No scan yet"
          description="Press Scan to measure the folders. It doesn’t run on its own: a large ComfyUI output folder can take a few minutes."
        />
      )}
      <StorageClearPanel />
    </div>
  );
}

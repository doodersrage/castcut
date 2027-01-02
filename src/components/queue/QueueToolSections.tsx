'use client';

import { isCancelledJob } from '@/lib/comfyui/queue-cancel';
import { GALLERY_JOB_OUTCOME_LABELS, galleryJobOutcome } from '@/lib/gallery/stalled-recovery';
import dynamic from 'next/dynamic';
import { useState } from 'react';
import { requeueComfyJobFromEntry } from '@/lib/comfyui/requeue';
import FailedJobFixButtons from '@/components/FailedJobFixButtons';
import { EmptyState, ErrorState } from '@/components/ui/ViewState';
import { Button } from '@/components/ui/Button';
import { DangerAction } from '@/components/ui/clickables';
import {
  CollapsibleSection,
  ToolActionRow,
  ToolLayout,
  ToolSection,
} from '@/components/ui/ToolPageShell';
import { poolHasStoppableJob } from '@/lib/comfyui/host-ready';
import PoolQueueCount from '@/components/queue/PoolQueueCount';
import ToolSetupBanner from '@/components/ToolSetupBanner';
import AppSlot from '@/components/AppSlot';
import { TOOL_SETUP_LABELS } from '@/lib/app/tool-page-chrome';
import QueueActiveJobRow from '@/components/queue/QueueActiveJobRow';
import QueueJobTitle from '@/components/queue/QueueJobTitle';
import { formatEta } from '@/lib/queue/eta';
import QueueCompletedRow from '@/components/queue/QueueCompletedRow';
import type { useQueueToolOrchestration } from '@/hooks/useQueueToolOrchestration';
import { APP_HAS_PLAY, appHasRoute } from '@/lib/app/profile';
import { galleryFailureSummary } from '@/lib/gallery/failure-summary';
import { engineFamilyLabel } from '@/lib/model/files';
import { confirmAction } from '@/components/ui/ConfirmDialog';
import { pushAppToast } from '@/lib/app/toast';
import { ServerJobsPageSection } from '@/components/system-tray/ServerJobsSection';

// Prompt Studio has these on its Dashboard. Held Best jobs start only where this panel is.
const QueueOrchestrationPanel = appHasRoute('/dashboard')
  ? null
  : dynamic(() => import('@/components/QueueOrchestrationPanel'));

const ACCENT = 'brand' as const;

type QueueToolViewModel = ReturnType<typeof useQueueToolOrchestration>;

type QueueToolSectionsProps = QueueToolViewModel & {
  description: string;
};

export default function QueueToolSections({
  description,
  isSimple,
  entries,
  queueHealth,
  status,
  setStatus,
  pending,
  failed,
  recent,
  orphanHostJobs,
  orphanHostCount,
  generateCta,
  poolQueue,
  refreshEntries,
  refreshHealth,
  interruptComfyQueue,
  interruptAsking,
  freeComfyVram,
  restartComfy,
  cancelJob,
  cancelBatch,
  runJobNext,
  jobLabels,
  pendingGroups,
  eta,
  cancelHostJob,
  claimHostJob,
  claimAllHostJobs,
  retryFailed,
  retryEntry,
  sourceEntry,
}: QueueToolSectionsProps) {
  // Fresh failures open the list; old ones stay one click away. (Time read once per visit.)
  const [openedAt] = useState(() => Date.now());
  // Cancelled jobs are stored as errors and listed here, but they are not failures.
  const cancelledCount = failed.filter(isCancelledJob).length;
  const failedCount = failed.length - cancelledCount;
  const failedTitle =
    cancelledCount > 0
      ? `Failed (${failedCount}) · cancelled (${cancelledCount})`
      : `Failed (${failedCount})`;
  const recentFailure = failed.some(
    entry => openedAt - (entry.completedAt ?? entry.queuedAt ?? 0) < 24 * 60 * 60 * 1000
  );
  return (
    <ToolLayout width="full" accent={ACCENT} title="Queue" description={description}>
      <ToolSetupBanner toolLabel={TOOL_SETUP_LABELS.queue} />
      <ToolActionRow>
        <AppSlot name="queue.top" />
      </ToolActionRow>
      {queueHealth?.ok || poolQueue.anyOk ? (
        <div className="ui-queue-strip">
          <PoolQueueCount summary={poolQueue} />
          <Button size="sm" variant="secondary" onClick={() => void freeComfyVram()}>
            Free VRAM
          </Button>
          <Button size="sm" variant="secondary" onClick={() => void restartComfy()}>
            Restart ComfyUI
          </Button>
          {/* Stops the job on whichever ComfyUI is rendering it (#369): apart from the upkeep
              buttons, at the strip's end behind a divider, red, and asked first. Shown only when
              a job can be stopped from here. */}
          {poolHasStoppableJob(poolQueue) ? (
            <div
              className="ml-auto flex items-center border-l border-[var(--border-subtle)] pl-3"
              data-testid="queue-interrupt-area"
            >
              <DangerAction
                confirm={null}
                testId="queue-interrupt"
                busy={interruptAsking}
                aria-busy={interruptAsking || undefined}
                onClick={() => void interruptComfyQueue()}
              >
                Interrupt queue
              </DangerAction>
            </div>
          ) : null}
        </div>
      ) : (
        <ErrorState
          compact
          title="ComfyUI health unavailable"
          description="The queue stats endpoint did not respond. Use Settings → Heal & ready, or check your ComfyUI URL under Connection."
          action={{ label: 'Heal & ready', href: '/settings?tab=comfyui&section=connection' }}
        />
      )}

      <ToolSection title={`Active (${pending.length})`}>
        {pending.length === 0 ? (
          orphanHostJobs.length > 0 ? (
            <p className="text-xs text-[var(--text-muted)]">
              No gallery jobs are active. Host jobs that are not in this gallery are listed below.
            </p>
          ) : entries.length === 0 ? (
            // One line, as "Nothing running." below — not a card with the header's next step.
            <p className="text-sm text-[var(--text-muted)]" data-testid="queue-empty">
              {APP_HAS_PLAY
                ? 'Nothing rendering. Renders from Short, Story, Shot and Outfit show here while ComfyUI works on them.'
                : 'Nothing rendering. Send a still from Generate or any tool — it shows here while ComfyUI works on it.'}
            </p>
          ) : (
            // One line, not a card-sized empty box above the history.
            <p className="text-sm text-[var(--text-muted)]" data-testid="queue-idle">
              Nothing running.
            </p>
          )
        ) : (
          <>
            {eta.totalSec > 0 ? (
              <p className="mb-2 type-caption text-[var(--text-muted)]" data-testid="queue-eta">
                All done in {formatEta(eta.totalSec)}
                {eta.guess ? ' (a guess until a job finishes here)' : ''}
              </p>
            ) : null}
            <ul className="ui-list">
              {pendingGroups.map(group => {
                const rows = group.entries.map(entry => (
                  <QueueActiveJobRow
                    key={entry.id}
                    entry={entry}
                    label={jobLabels.get(entry.id)}
                    etaSec={eta.byId.get(entry.id)}
                    onRetry={() => retryEntry(entry)}
                    onCancel={() => void cancelJob(entry)}
                    onRunNext={
                      entry.status === 'pending' && (entry.queuePosition ?? 0) > 1
                        ? () => void runJobNext(entry)
                        : undefined
                    }
                  />
                ));
                if (!group.batchLabel) return rows;
                const running = group.entries.filter(entry => entry.status === 'running').length;
                const lastEta = Math.max(
                  0,
                  ...group.entries.map(entry => eta.byId.get(entry.id) ?? 0)
                );
                return (
                  <li key={group.key} className="list-none" data-testid="queue-batch">
                    <details
                      open
                      className="rounded-[var(--radius-md)] border border-[var(--border-subtle)]"
                    >
                      <summary className="flex cursor-pointer flex-wrap items-center gap-2 px-3 py-2 text-sm">
                        <span className="font-medium text-[var(--text-primary)]">
                          {group.batchLabel}
                        </span>
                        <span className="type-caption text-[var(--text-muted)]">
                          {running ? `${running} rendering · ` : ''}
                          {lastEta ? `done in ${formatEta(lastEta)}` : ''}
                        </span>
                      </summary>
                      {/* Under the summary, not in it: a button inside <summary> is a control
                          within a control (keyboard and screen readers can't reach it cleanly). */}
                      <div className="flex justify-end px-3 pb-2">
                        <Button
                          size="sm"
                          variant="danger"
                          className="shrink-0"
                          data-testid="queue-cancel-batch"
                          onClick={async () => {
                            try {
                              if (
                                await confirmAction({
                                  title: `Cancel all ${group.entries.length} jobs in this batch?`,
                                  confirmLabel: 'Cancel batch',
                                  cancelLabel: 'Keep them',
                                  tone: 'danger',
                                })
                              ) {
                                await cancelBatch(group.entries);
                              }
                            } catch (err) {
                              pushAppToast({
                                tone: 'danger',
                                text:
                                  err instanceof Error
                                    ? err.message
                                    : 'Could not cancel the batch.',
                              });
                            }
                          }}
                        >
                          Cancel batch
                        </Button>
                      </div>
                      <ul className="ui-list">{rows}</ul>
                    </details>
                  </li>
                );
              })}
            </ul>
          </>
        )}
      </ToolSection>

      {/* The server's own long jobs (a writer, a Scene run, a render…), where a feature lists them. */}
      <ServerJobsPageSection />

      {orphanHostJobs.length > 0 ? (
        <ToolSection title={`On ComfyUI (${orphanHostJobs.length})`}>
          <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
            <p className="text-xs text-[var(--text-muted)]">
              Running or queued on the ComfyUI pool, but not in this gallery. Import to track
              outputs here, or cancel one without interrupting the rest of the queue.
            </p>
            {orphanHostJobs.length > 1 ? (
              <Button size="sm" variant="secondary" onClick={() => void claimAllHostJobs()}>
                Import all
              </Button>
            ) : null}
          </div>
          <ul className="ui-list">
            {orphanHostJobs.map(job => (
              <li
                key={job.id}
                className="ui-list-row flex-col items-stretch gap-2 sm:flex-row sm:items-start"
              >
                <div className="ui-list-primary min-w-0 space-y-1">
                  {/* A raw prompt UUID meant nothing to read (UI review 2026-10-15): say what it
                      is, with a short id to tell rows apart; the full id is on hover. */}
                  <p className="truncate text-sm text-[var(--text-primary)]" title={job.id}>
                    Job from another app or session{' '}
                    <span className="font-mono text-xs text-[var(--text-muted)]">
                      {job.id.slice(0, 8)}
                    </span>
                  </p>
                  <p className="type-caption">
                    {job.status === 'running'
                      ? 'Running'
                      : job.status === 'pending'
                        ? 'Waiting'
                        : job.status}
                    {job.statusMessage ? ` · ${job.statusMessage}` : ''}
                    {orphanHostCount > 1 && job.comfyUrl ? ` · ${job.comfyUrl}` : ''}
                  </p>
                </div>
                <div className="flex shrink-0 flex-wrap items-center gap-2 self-start">
                  <Button size="sm" variant="secondary" onClick={() => void claimHostJob(job)}>
                    Import
                  </Button>
                  <Button size="sm" variant="danger" onClick={() => void cancelHostJob(job)}>
                    Cancel
                  </Button>
                </div>
              </li>
            ))}
          </ul>
        </ToolSection>
      ) : null}

      {QueueOrchestrationPanel ? (
        <CollapsibleSection
          title="Queue controls"
          summary="Hold Best jobs until ComfyUI is idle, then run or clear them."
          defaultOpen={false}
          // The Dashboard's own section: it stays as the person left it there.
          persistKey="dashboard-queue-controls"
          testId="queue-controls"
        >
          <QueueOrchestrationPanel compact />
        </CollapsibleSection>
      ) : null}

      {isSimple ? (
        <CollapsibleSection
          title={failedTitle}
          summary={
            failed.length > 0 ? 'Retry jobs that errored in ComfyUI.' : 'No failures right now.'
          }
          defaultOpen={recentFailure}
          persistKey="queue-failed"
        >
          {failed.length === 0 ? (
            <EmptyState
              compact
              icon="inbox"
              title="No failed jobs"
              description="Failed gallery jobs will appear here so you can retry them in one place."
              action={
                pending.length === 0 && recent.length === 0
                  ? generateCta
                  : { label: 'Open Gallery', href: '/gallery' }
              }
            />
          ) : (
            <>
              <Button variant="secondary" className="mb-3" onClick={() => void retryFailed()}>
                {cancelledCount > 0 ? `Retry ${failedCount} failed` : 'Retry all failed'}
              </Button>
              <ul className="ui-list ui-scroll-region max-h-[min(24rem,50vh)] overflow-y-auto">
                {failed.map(entry => (
                  <li
                    key={entry.id}
                    className="ui-list-row flex-col items-stretch gap-2 sm:flex-row sm:items-start"
                  >
                    <div className="ui-list-primary min-w-0 space-y-1">
                      <QueueJobTitle label={jobLabels.get(entry.id)} prompt={entry.prompt} />
                      <p
                        className="type-caption ui-status-danger"
                        title={[entry.statusMessage, entry.model].filter(Boolean).join(' · ')}
                      >
                        <span
                          className="mr-1 rounded-full border border-current px-1.5 text-3xs"
                          data-testid="queue-failed-outcome"
                          data-outcome={galleryJobOutcome(entry)}
                        >
                          {GALLERY_JOB_OUTCOME_LABELS[galleryJobOutcome(entry)]}
                        </span>
                        {galleryFailureSummary(entry.statusMessage ?? entry.status)}
                        {entry.model ? ` · ${engineFamilyLabel(entry.model)}` : ''}
                      </p>
                    </div>
                    <div className="flex shrink-0 flex-col items-stretch gap-2 sm:items-end">
                      <Button
                        size="sm"
                        variant="secondary"
                        className="shrink-0 self-start"
                        onClick={() => void requeueComfyJobFromEntry(sourceEntry(entry))}
                      >
                        Retry
                      </Button>
                      <FailedJobFixButtons
                        entry={sourceEntry(entry)}
                        onStatus={setStatus}
                        onDone={() => {
                          refreshEntries();
                          void refreshHealth();
                        }}
                      />
                    </div>
                  </li>
                ))}
              </ul>
            </>
          )}
        </CollapsibleSection>
      ) : (
        // Old failures stay one click away instead of filling the page on every visit.
        <CollapsibleSection
          title={failedTitle}
          summary={failed.length > 0 ? 'Retry jobs that errored in ComfyUI.' : 'No failures.'}
          defaultOpen={recentFailure}
          persistKey="queue-failed-full"
        >
          {failed.length === 0 ? (
            <EmptyState
              compact
              icon="inbox"
              title="No failed jobs"
              description="Failed gallery jobs will appear here so you can retry them in one place."
              action={
                pending.length === 0 && recent.length === 0
                  ? generateCta
                  : { label: 'Open Gallery', href: '/gallery' }
              }
            />
          ) : (
            <>
              <Button variant="secondary" className="mb-3" onClick={() => void retryFailed()}>
                {cancelledCount > 0 ? `Retry ${failedCount} failed` : 'Retry all failed'}
              </Button>
              <ul className="ui-list">
                {failed.map(entry => (
                  <li
                    key={entry.id}
                    // Stacked on phones: beside a long error the buttons squeezed the text
                    // into a one-word column 1,600 px tall.
                    className="ui-list-row flex-col items-stretch gap-2 sm:flex-row sm:items-start"
                  >
                    <div className="ui-list-primary min-w-0 space-y-1">
                      <QueueJobTitle label={jobLabels.get(entry.id)} prompt={entry.prompt} />
                      <p
                        className="type-caption ui-status-danger"
                        title={[entry.statusMessage, entry.model].filter(Boolean).join(' · ')}
                      >
                        <span
                          className="mr-1 rounded-full border border-current px-1.5 text-3xs"
                          data-testid="queue-failed-outcome"
                          data-outcome={galleryJobOutcome(entry)}
                        >
                          {GALLERY_JOB_OUTCOME_LABELS[galleryJobOutcome(entry)]}
                        </span>
                        {galleryFailureSummary(entry.statusMessage ?? entry.status)}
                        {entry.model ? ` · ${engineFamilyLabel(entry.model)}` : ''}
                      </p>
                    </div>
                    <div className="flex shrink-0 flex-col items-stretch gap-2 sm:items-end">
                      <Button
                        size="sm"
                        variant="secondary"
                        onClick={() => void requeueComfyJobFromEntry(sourceEntry(entry))}
                      >
                        Retry
                      </Button>
                      <FailedJobFixButtons
                        entry={sourceEntry(entry)}
                        onStatus={setStatus}
                        onDone={() => {
                          refreshEntries();
                          void refreshHealth();
                        }}
                      />
                    </div>
                  </li>
                ))}
              </ul>
            </>
          )}
        </CollapsibleSection>
      )}

      {isSimple ? (
        <CollapsibleSection
          title="Recent completed"
          summary={`${recent.length} finished job${recent.length === 1 ? '' : 's'} in gallery.`}
          defaultOpen={recent.length > 0}
          persistKey="queue-recent"
        >
          {recent.length === 0 ? (
            <EmptyState
              compact
              icon="inbox"
              title="No completed jobs yet"
              description="Finished outputs land in Gallery — start from a prompt tool to queue your first run."
              action={generateCta}
            />
          ) : (
            <ul className="ui-list ui-scroll-region max-h-[min(24rem,50vh)] overflow-y-auto">
              {recent.map(entry => (
                <QueueCompletedRow key={entry.id} entry={entry} />
              ))}
            </ul>
          )}
        </CollapsibleSection>
      ) : (
        <ToolSection title="Recent completed">
          {recent.length === 0 ? (
            <EmptyState
              compact
              icon="inbox"
              title="No completed jobs yet"
              description="Finished outputs land in Gallery — start from a prompt tool to queue your first run."
              action={generateCta}
            />
          ) : (
            <ul className="ui-list">
              {recent.map(entry => (
                <QueueCompletedRow key={entry.id} entry={entry} />
              ))}
            </ul>
          )}
        </ToolSection>
      )}

      {status ? <p className="text-sm ui-status-success">{status}</p> : null}
    </ToolLayout>
  );
}

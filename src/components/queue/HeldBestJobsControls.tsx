'use client';

import { DangerAction, StepButton } from '@/components/ui/clickables';
import { loseWithUndo } from '@/components/ui/confirm-loss';
import { ChipButton } from '@/components/ui/Field';
import { countOf } from '@/lib/app/loss-question';
import { pushAppToast } from '@/lib/app/toast';
import {
  clearHeldMaxJobs,
  HELD_MAX_JOBS_LIMIT,
  restoreClearedHeldMaxJobs,
  type HeldMaxJob,
} from '@/lib/queue/held-max-queue';

/**
 * Shared controls for held Best jobs (jobs waiting for ComfyUI to be idle).
 * Used on both desk QueueOrchestrationPanel and phone MobileQueueTool (#1121).
 */
export default function HeldBestJobsControls({
  heldJobs,
  holdMaxUntilIdle,
  flushing,
  onToggleHold,
  onFlush,
  onStatus,
  lastError = null,
  showCount = false,
  onlyToggleWhenIdle = false,
}: {
  heldJobs: HeldMaxJob[];
  holdMaxUntilIdle: boolean;
  flushing: boolean;
  onToggleHold: (next: boolean) => void;
  onFlush: (jobs: HeldMaxJob[]) => void;
  onStatus: (message: string | null, isError?: boolean) => void;
  /** Last automatic flush error, if any (#1130). */
  lastError?: string | null;
  /** Show a compact "Held Best jobs: N" count line (phone). */
  showCount?: boolean;
  /** On phone, show only the toggle when nothing is held and hold is off. */
  onlyToggleWhenIdle?: boolean;
}) {
  const showFull = !onlyToggleWhenIdle || heldJobs.length > 0 || holdMaxUntilIdle;
  return (
    <div
      className="mt-4 space-y-2 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-elevated)]/60 px-3 py-2.5"
      data-testid="held-best-jobs-controls"
    >
      {showCount && showFull ? (
        <p className="type-caption text-[var(--text-secondary)]" data-testid="held-best-jobs-count">
          Held Best jobs: {heldJobs.length}
        </p>
      ) : null}
      <div className="flex flex-wrap items-center gap-2">
        <ChipButton active={holdMaxUntilIdle} onClick={() => onToggleHold(!holdMaxUntilIdle)}>
          Hold Best until idle
        </ChipButton>
        {showFull ? (
          <>
            <StepButton
              size="sm"
              loading={flushing}
              disabledReason={heldJobs.length === 0 ? 'No held Best jobs.' : null}
              onClick={() => onFlush(heldJobs)}
            >
              Flush held Best
            </StepButton>
            <DangerAction
              // Acts with Undo via loseWithUndo.
              confirm={null}
              disabledReason={heldJobs.length === 0 ? 'No held Best jobs' : null}
              onClick={() => {
                const snapshot = structuredClone(heldJobs);
                if (snapshot.length === 0) return;
                const label = countOf(snapshot.length, 'held Best job');
                void loseWithUndo({
                  act: () => {
                    clearHeldMaxJobs();
                    onStatus('Cleared held Best jobs.');
                  },
                  undo: () => {
                    if (restoreClearedHeldMaxJobs(snapshot) === 'full') {
                      const text = `Couldn’t put the ${label} back: the held list would go over ${HELD_MAX_JOBS_LIMIT} jobs.`;
                      onStatus(text);
                      pushAppToast({ text, tone: 'danger' });
                      return;
                    }
                    onStatus(`Restored ${label}.`);
                  },
                  text: `Cleared ${label}`,
                  ask: {
                    what: 'Clear',
                    lost: [label],
                    confirmLabel: 'Clear held',
                    testId: 'queue-clear-held-question',
                  },
                });
              }}
            >
              Clear held
            </DangerAction>
          </>
        ) : null}
      </div>
      {showFull ? (
        heldJobs.length > 0 ? (
          <p className="type-caption text-[var(--text-muted)]">
            Waiting:{' '}
            {heldJobs
              .slice(0, 4)
              .map(job => `${job.kind} · ${job.label}`)
              .join(' · ')}
            {heldJobs.length > 4 ? ` · +${heldJobs.length - 4} more` : ''}
          </p>
        ) : (
          <p className="type-caption text-[var(--text-muted)]">
            When on, Best-quality Generate / re-queue / gallery Upscale / Moiré / Refine wait until
            the ComfyUI queue is empty, then flush automatically (VRAM is re-checked on flush).
          </p>
        )
      ) : null}
      {showFull && lastError && heldJobs.length > 0 ? (
        <p
          className="type-caption ui-status-danger"
          role="alert"
          data-testid="held-best-last-error"
        >
          Last error: {lastError}
        </p>
      ) : null}
    </div>
  );
}

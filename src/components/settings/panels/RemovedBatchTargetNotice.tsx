'use client';

import { useState } from 'react';
import {
  isRemovedBatchTarget,
  loadScheduledBatchConfig,
  saveScheduledBatchConfig,
  type ScheduledBatchConfig,
} from '@/lib/batch/scheduled-batch';
import type { ScheduledBatchServerStatus } from '@/lib/batch/scheduled-batch-profile-sync';
import { StepButton } from '@/components/ui/clickables';
import { ToolSection } from '@/components/ui/ToolPageShell';

const STAYS_ON =
  'It is still on: SERVER_SCHEDULED_BATCH=true is set for the server. Remove that and restart Castcut.';

/**
 * A scheduled batch set to the Adult generator, in an app that no longer has it: it doesn't run,
 * and this says so, with the way to turn it off. Nothing when there is no such batch.
 */
export default function RemovedBatchTargetNotice({
  scheduledBatch,
  setScheduledBatch,
  serverStatus,
}: {
  scheduledBatch: ScheduledBatchConfig;
  setScheduledBatch: (value: ScheduledBatchConfig) => void;
  serverStatus: ScheduledBatchServerStatus | null;
}) {
  const [serverOff, setServerOff] = useState(false);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);

  const browser = scheduledBatch.enabled && isRemovedBatchTarget(scheduledBatch.target);
  const server =
    !serverOff &&
    Boolean(serverStatus?.enabled && isRemovedBatchTarget(serverStatus.profile.target));
  if (!browser && !server) return null;

  const turnOff = async () => {
    setBusy(true);
    setProblem(null);
    try {
      if (browser) {
        const next = { ...loadScheduledBatchConfig(), enabled: false };
        saveScheduledBatchConfig(next);
        setScheduledBatch(next);
      }
      if (server) {
        const response = await fetch('/api/scheduled-batch/profile', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ enabled: false }),
        });
        const data = (await response.json().catch(() => ({}))) as {
          enabled?: boolean;
          error?: string;
        };
        if (!response.ok) setProblem(data.error ?? 'The server couldn’t turn it off. Try again.');
        else if (data.enabled) setProblem(STAYS_ON);
        else setServerOff(true);
      }
    } catch {
      setProblem('The server couldn’t be reached, so it is still on. Try again.');
    } finally {
      setBusy(false);
    }
  };

  return (
    <ToolSection title="Scheduled batch" id="settings-removed-batch">
      <p className="text-sm text-[var(--text-secondary)]">
        Your scheduled batch is set to the Adult generator, which was removed from Castcut, so it no
        longer runs. Its settings are kept. Turn it off to stop the reminders.
      </p>
      <StepButton
        disabledReason={busy ? 'Turning it off…' : undefined}
        onClick={() => void turnOff()}
      >
        Turn off the scheduled batch
      </StepButton>
      {problem ? (
        <p role="alert" className="text-sm text-[var(--tint-warning-text)]">
          {problem}
        </p>
      ) : null}
    </ToolSection>
  );
}

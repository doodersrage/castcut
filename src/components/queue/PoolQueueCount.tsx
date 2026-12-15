'use client';

import { useId, useState } from 'react';
import { Button } from '@/components/ui/Button';
import {
  formatPoolQueueTotal,
  poolQueueBreakdown,
  type PoolQueueSummary,
} from '@/lib/comfyui/host-ready';

/**
 * The Queue strip's count (#369, the owner's answer 2026-12-15): a total. With more than one
 * ComfyUI, each machine's share shows on hover (its title) or tap (a list under the count).
 */
export default function PoolQueueCount({ summary }: { summary: PoolQueueSummary }) {
  const [open, setOpen] = useState(false);
  const listId = useId();
  const total = formatPoolQueueTotal(summary);
  const breakdown = poolQueueBreakdown(summary);
  if (breakdown.length === 0) {
    return <p className="text-sm text-[var(--text-muted)]">{total}</p>;
  }
  return (
    <div className="relative" data-testid="queue-pool-count">
      <Button
        variant="quiet"
        className="text-sm underline decoration-dotted underline-offset-2"
        title={breakdown.join('\n')}
        aria-expanded={open}
        aria-controls={listId}
        onClick={() => setOpen(value => !value)}
        onKeyDown={event => {
          if (event.key === 'Escape') setOpen(false);
        }}
      >
        {total}
      </Button>
      {open ? (
        <ul
          id={listId}
          className="absolute left-0 top-full z-10 mt-1 min-w-max space-y-1 rounded-md border border-[var(--border-subtle)] bg-[var(--bg-elevated)] px-3 py-2 text-sm text-[var(--text-primary)] shadow"
          data-testid="queue-pool-breakdown"
        >
          {breakdown.map(line => (
            <li key={line}>{line}</li>
          ))}
        </ul>
      ) : null}
    </div>
  );
}

'use client';

import { useId, useState } from 'react';
import { CardAction } from '@/components/ui/clickables';
import {
  formatPoolQueueTotal,
  poolQueueBreakdown,
  type PoolQueueSummary,
} from '@/lib/comfyui/host-ready';

/**
 * The Queue strip's count (#369, the owner's answer 2026-12-15): a total. With more than one
 * ComfyUI, each machine's share shows on hover (its title) or tap (a list under the count, in the
 * strip's own flow so nothing covers it).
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
    <div data-testid="queue-pool-count">
      <CardAction
        label={total}
        title={breakdown.join('\n')}
        aria-expanded={open}
        aria-controls={listId}
        onClick={() => setOpen(value => !value)}
        onKeyDown={event => {
          if (event.key === 'Escape') setOpen(false);
        }}
      >
        {total}
      </CardAction>
      {open ? (
        <ul
          id={listId}
          className="mt-1 space-y-1 rounded-md border border-[var(--border-subtle)] bg-[var(--bg-elevated)] px-3 py-2 text-sm text-[var(--text-primary)]"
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

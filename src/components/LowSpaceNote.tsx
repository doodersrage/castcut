'use client';

import { useEffect, useState } from 'react';
import { lowSpaceLine } from '@/lib/storage/usage';
import { checkLowSpace, type SpaceCheckAnswer } from '@/lib/storage/usage-client';

/**
 * The low-space warning before a run or an export (App-wide item 3): warns, never blocks — under
 * twice the estimate or under 10 GB free, with the numbers it is based on. Free space a person
 * may not see (another account's admin figures) is left out by the server; the warning still
 * says it is low and the line it warns below. A free space that couldn't be read is said so.
 */
export default function LowSpaceNote({
  estimateBytes,
  purpose,
  what,
  className = '',
}: {
  estimateBytes: number;
  purpose: 'run' | 'export';
  /** "This run", "The export". */
  what: string;
  className?: string;
}) {
  const [checks, setChecks] = useState<SpaceCheckAnswer[] | null | 'asking'>('asking');
  useEffect(() => {
    let stopped = false;
    const timer = window.setTimeout(() => {
      void checkLowSpace(estimateBytes, purpose).then(found => {
        if (!stopped) setChecks(found);
      });
    }, 300);
    return () => {
      stopped = true;
      window.clearTimeout(timer);
    };
  }, [estimateBytes, purpose]);

  if (checks === 'asking') return null;
  if (checks === null) {
    return (
      <p
        className={`type-caption text-[var(--text-muted)] ${className}`.trim()}
        data-testid="low-space-unchecked"
      >
        Couldn’t check the free space on the server.
      </p>
    );
  }
  const lines = checks
    .map(check => ({ check, line: lowSpaceLine(check, what, { diskLabel: check.label }) }))
    .filter((entry): entry is { check: SpaceCheckAnswer; line: string } => Boolean(entry.line));
  const unread = checks.filter(check => check.level === 'unknown');
  if (lines.length === 0 && unread.length === 0) return null;
  return (
    <div className={`space-y-1 ${className}`.trim()} data-testid="low-space-note">
      {lines.map(({ check, line }) => (
        <p
          key={check.disk}
          role="status"
          className="type-caption text-[var(--tint-warning-text)]"
          data-testid={`low-space-warning-${check.disk}`}
        >
          Low on space: {line}
        </p>
      ))}
      {unread.map(check => (
        <p
          key={check.disk}
          className="type-caption text-[var(--text-muted)]"
          data-testid={`low-space-unread-${check.disk}`}
        >
          Couldn’t read the free space on {check.label}.
        </p>
      ))}
    </div>
  );
}

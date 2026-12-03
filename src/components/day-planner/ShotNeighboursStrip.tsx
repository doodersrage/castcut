'use client';

import { Button } from '@/components/ui/Button';
import type { ShotNeighbour, ShotNeighbours } from '@/lib/day/shot-neighbours';

/**
 * The kept stills of the shot before and the shot after (Scene brief item 1): a take is judged
 * beside what it cuts from and to. Each opens that shot ([ and ] too). Nothing for a loose shot.
 */
export default function ShotNeighboursStrip({
  neighbours,
  onOpen,
  compact = false,
}: {
  neighbours: ShotNeighbours | null;
  onOpen: (sceneId: string) => void;
  /** The phone: one short row above the card. */
  compact?: boolean;
}) {
  if (!neighbours || (!neighbours.before && !neighbours.after)) return null;
  const tile = (side: 'before' | 'after', entry: ShotNeighbour | undefined) => {
    const label = side === 'before' ? 'Before' : 'After';
    if (!entry)
      return (
        <span
          className="type-caption text-[var(--text-muted)]"
          data-testid={`scene-neighbour-${side}-none`}
        >
          {side === 'before' ? 'First shot' : 'Last shot'}
        </span>
      );
    return (
      <Button
        variant="plain"
        className={`flex min-w-0 items-center gap-2 rounded-[var(--radius-sm)] text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent-ring)] ${side === 'after' ? 'flex-row-reverse text-right' : ''}`}
        data-testid={`scene-neighbour-${side}`}
        title={`${label}: ${entry.name}${entry.kept ? '' : entry.thumb ? ' (no take kept yet — its newest)' : ' (no take yet)'} — open it (${side === 'before' ? '[' : ']'})`}
        onClick={() => onOpen(entry.id)}
      >
        <span
          className={`flex shrink-0 items-center justify-center overflow-hidden rounded-[var(--radius-sm)] bg-[var(--bg-muted)] ${compact ? 'h-10 w-14' : 'h-16 w-24'} ${entry.kept ? '' : 'opacity-70'}`}
        >
          {entry.thumb ? (
            // eslint-disable-next-line @next/next/no-img-element -- a ComfyUI take, not a static asset
            <img src={entry.thumb} alt="" className="h-full w-full object-cover" />
          ) : (
            <span className="type-caption text-[var(--text-muted)]">—</span>
          )}
        </span>
        <span className="min-w-0">
          <span className="type-caption block text-[var(--text-muted)]">{label}</span>
          <span className="type-caption block truncate">{entry.name}</span>
        </span>
      </Button>
    );
  };
  return (
    <nav
      aria-label="The shots either side"
      className={`flex items-center justify-between gap-3 ${compact ? 'mb-2' : 'mb-3'}`}
      data-testid="scene-neighbours"
    >
      {tile('before', neighbours.before)}
      {tile('after', neighbours.after)}
    </nav>
  );
}

'use client';

import { Button } from '@/components/ui/Button';
import Dialog from '@/components/ui/Dialog';
import type { CutShotProblem } from '@/lib/film/cut-plan';
import { isMissingFileReason } from '@/lib/film/cut-missing-export';

export type CutProblemsAction = 'retry' | 'leave-out' | 'cut-anyway' | 'use-still' | 'cancel';

/**
 * Before a cut: shots Auto-review flagged or that missed their pose / face. Retry them first,
 * leave them out of this cut, or cut anyway. With a shot whose file is missing (and
 * `offerUseStill`): "Use the still" (only when a missing shot is a clip, `missingClip`) renders
 * its planned length from its still (cut-missing-export.ts) — with only stills missing, "Cut
 * anyway" renders them black for their length — "Leave out" drops it, or Cancel. Escape, the
 * backdrop and ✕ cancel.
 */
export default function CutProblemsDialog({
  problems,
  onResolve,
  offerUseStill = false,
  missingClip = false,
}: {
  problems: CutShotProblem[] | null;
  onResolve: (action: CutProblemsAction) => void;
  /** Cut can render a missing shot from its still; other callers keep the usual choices. */
  offerUseStill?: boolean;
  /** A missing shot is a clip (it has a still to show); else only stills are missing. */
  missingClip?: boolean;
}) {
  const open = Boolean(problems && problems.length > 0);
  const count = problems?.length ?? 0;
  const missingFile =
    offerUseStill && (problems ?? []).some(problem => problem.reasons.some(isMissingFileReason));
  return (
    <Dialog
      open={open}
      onClose={() => onResolve('cancel')}
      title={count === 1 ? '1 shot needs a look' : `${count} shots need a look`}
      testId="cut-problems"
      footer={
        missingFile ? (
          <>
            {missingClip ? (
              <Button
                size="sm"
                variant="primary"
                data-testid="cut-problems-use-still"
                onClick={() => onResolve('use-still')}
              >
                Use the still
              </Button>
            ) : (
              <Button
                size="sm"
                variant="primary"
                data-testid="cut-problems-cut-anyway"
                onClick={() => onResolve('cut-anyway')}
              >
                Cut anyway
              </Button>
            )}
            <Button
              size="sm"
              variant="secondary"
              data-testid="cut-problems-leave-out"
              onClick={() => onResolve('leave-out')}
            >
              Leave {count === 1 ? 'it' : 'them'} out
            </Button>
            <Button
              size="sm"
              variant="ghost"
              data-testid="cut-problems-cancel"
              onClick={() => onResolve('cancel')}
            >
              Cancel
            </Button>
          </>
        ) : (
          <>
            <Button
              size="sm"
              variant="ghost"
              data-testid="cut-problems-cut-anyway"
              onClick={() => onResolve('cut-anyway')}
            >
              Cut anyway
            </Button>
            <Button
              size="sm"
              variant="secondary"
              data-testid="cut-problems-leave-out"
              onClick={() => onResolve('leave-out')}
            >
              Leave {count === 1 ? 'it' : 'them'} out
            </Button>
            <Button
              size="sm"
              variant="primary"
              data-testid="cut-problems-retry"
              onClick={() => onResolve('retry')}
            >
              Retry {count === 1 ? 'it' : 'them'} first
            </Button>
          </>
        )
      }
    >
      <ul className="space-y-1 text-sm text-[var(--text-secondary)]">
        {(problems ?? []).map(problem => (
          <li key={problem.key} data-testid={`cut-problem-${problem.key}`}>
            <span className="font-medium text-[var(--text-primary)]">{problem.title}</span> —{' '}
            {problem.reasons.join(', ')}
          </li>
        ))}
      </ul>
    </Dialog>
  );
}

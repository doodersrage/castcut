'use client';

import { CardAction } from '@/components/ui/clickables';
/** "↶ Undo Afternoon's beat · ↷ Redo" beside the Day plan (day-plan-history.ts). */
export default function DayPlanUndo({
  canUndo,
  canRedo,
  undoLabel,
  redoLabel,
  onUndo,
  onRedo,
}: {
  canUndo: boolean;
  canRedo: boolean;
  undoLabel: string;
  redoLabel: string;
  onUndo: () => void;
  onRedo: () => void;
}) {
  if (!canUndo && !canRedo) return null;
  return (
    <div className="flex flex-wrap items-center gap-1" data-testid="day-plan-undo">
      <CardAction
        label={`Undo ${undoLabel}`}
        disabledReason={canUndo ? null : 'Nothing to undo.'}

        title={`Undo ${undoLabel}`}
        testId="day-plan-undo-button"
        onClick={onUndo}
      >
        <span aria-hidden>↶ </span>Undo {undoLabel}
      </CardAction>
      {canRedo ? (
        <CardAction
          label={`Redo ${redoLabel}`}

          title={`Redo ${redoLabel}`}
          testId="day-plan-redo-button"
          onClick={onRedo}
        >
          <span aria-hidden>↷ </span>Redo
        </CardAction>
      ) : null}
    </div>
  );
}

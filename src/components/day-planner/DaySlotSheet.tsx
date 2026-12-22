'use client';

import { RENDER_OFFLINE_QUEUE } from '@/lib/day/short-action-reasons';
import { useEffect, type ReactNode } from 'react';
import DaySlotEditor, { type DaySlotEditorProps } from '@/components/day-planner/DaySlotEditor';
import { CardAction, MainButton, NavLink, StepButton } from '@/components/ui/clickables';
import { scenePagePath } from '@/lib/day/scene-links';
import SideSheet from '@/components/ui/SideSheet';
import UiIcon from '@/components/ui/UiIcon';
import { daySlotProgressState, type DaySlotId } from '@/lib/day/planner';

export type DaySlotSheetProps = Omit<DaySlotEditorProps, 'clothingTitle'> & {
  open: boolean;
  onClose: () => void;
  onSelectSlot: (slotId: DaySlotId) => void;
  onQueueSlot: () => void;
  onAnimateSlot: () => void;
  /** Make a face close-up and a detail shot of this still for the cut (film-angles-client.ts). */
  onAddCloseUps?: () => void;
  /** "Open as Scene": this moment's own Scene on the Scene page (a board with no short: a copy). */
  onOpenAsScene?: () => void;
  /** Extra footer actions after the slot's own. */
  footerExtra?: ReactNode;
};

/**
 * Everything about one slot, in a side sheet: Setting, Beat, pose, look, clothing, presets,
 * takes, end pose, and Queue / Animate for this slot only. Opens from a card's Edit, its ⋯
 * menu, or a tap on a slot with no still yet. The controls are DaySlotEditor (Scene shows the
 * same editor on its page).
 */
export default function DaySlotSheet({
  open,
  onClose,
  onSelectSlot,
  onQueueSlot,
  onAnimateSlot,
  onAddCloseUps,
  onOpenAsScene,
  footerExtra,
  ...editor
}: DaySlotSheetProps) {
  const { slot, slots, stills, busy, queueBlocked, queueBlockReason } = editor;
  const still = stills.find(entry => entry.slotId === slot.id);
  const done = daySlotProgressState(still) === 'done';
  const index = slots.findIndex(entry => entry.id === slot.id);
  const previous = index > 0 ? slots[index - 1] : null;
  const next = index >= 0 && index < slots.length - 1 ? slots[index + 1] : null;
  const label = slot.label.toLowerCase();
  // ← → step to the slot before / after (not while typing in a field).
  useEffect(() => {
    if (!open) return;
    const onKey = (event: KeyboardEvent) => {
      const target = event.target as HTMLElement | null;
      if (
        event.ctrlKey ||
        event.metaKey ||
        event.altKey ||
        (target && (target.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(target.tagName)))
      ) {
        return;
      }
      const to = event.key === 'ArrowLeft' ? previous : event.key === 'ArrowRight' ? next : null;
      if (!to) return;
      event.preventDefault();
      onSelectSlot(to.id);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [next, onSelectSlot, open, previous]);

  return (
    <SideSheet
      open={open}
      onClose={onClose}
      title={slot.label}
      description="Setting, beat, pose and clothing for this time of day."
      testId="day-slot-sheet"
      dataAttributes={{ 'data-slot': slot.id }}
      headerActions={
        slots.length > 1 ? (
          <>
            <CardAction
              label={previous ? `Previous moment: ${previous.label}` : 'Previous moment'}
              icon={<UiIcon name="chevronLeft" size={16} />}
              disabledReason={previous ? null : 'This is the first moment.'}
              testId="day-slot-sheet-prev"
              onClick={() => previous && onSelectSlot(previous.id)}
            />
            <CardAction
              label={next ? `Next moment: ${next.label}` : 'Next moment'}
              icon={<UiIcon name="chevronRight" size={16} />}
              disabledReason={next ? null : 'This is the last moment.'}
              testId="day-slot-sheet-next"
              onClick={() => next && onSelectSlot(next.id)}
            />
          </>
        ) : null
      }
      footer={
        <div className="flex flex-wrap gap-2">
          <MainButton
            size="sm"
            busy={busy}
            disabledReason={queueBlocked ? (queueBlockReason ?? RENDER_OFFLINE_QUEUE) : null}
            testId="day-slot-queue"
            title="Queue this moment only"
            onClick={onQueueSlot}
          >
            {done ? `Requeue ${label}` : `Queue ${label}`}
          </MainButton>
          {done ? (
            <StepButton size="sm" busy={busy} testId="day-animate-active" onClick={onAnimateSlot}>
              Animate {label}
            </StepButton>
          ) : null}
          {done && onAddCloseUps ? (
            <StepButton
              size="sm"
              busy={busy}
              testId="day-slot-close-ups"
              title="Two more shots of this moment for the film — a face close-up and a detail (hands, what is held) — cut in for a beat right after it. Two Edit 2511 passes, about a minute."
              onClick={onAddCloseUps}
            >
              {still?.angles?.some(angle => angle.for === still.imageUrl)
                ? 'Redo close-ups'
                : 'Add close-ups'}
            </StepButton>
          ) : null}
          {onOpenAsScene ? (
            <NavLink
              href={scenePagePath()}
              className="self-center"
              testId="day-slot-open-as-scene"
              title="This moment's shot on the Shot page — the same shot as here: its takes and kept take, an edit in either place shows in both"
              go={onOpenAsScene}
            >
              Open as Shot
            </NavLink>
          ) : null}
          {footerExtra}
        </div>
      }
    >
      <DaySlotEditor {...editor} withTime />
    </SideSheet>
  );
}

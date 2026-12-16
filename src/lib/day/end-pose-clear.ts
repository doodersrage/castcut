import type { DayEndPose } from './end-pose';

/**
 * End pose Clear, put back by Undo (the delete rule): the clear unlinks the slot's end picture
 * (a re-pose render can be the only link to it); Undo links the same one again — unless another
 * end pose was set since, which it leaves alone.
 */
export function endPoseClearSteps<Slot extends string>(input: {
  slotId: Slot;
  read: (slotId: Slot) => DayEndPose | undefined;
  save: (slotId: Slot, endPose: DayEndPose | undefined) => void;
  /** Undo found a newer end pose and left it: say so. */
  onSkipped?: () => void;
}): { act: () => void; undo: () => void } {
  const before = input.read(input.slotId);
  return {
    act: () => input.save(input.slotId, undefined),
    undo: () => {
      if (!before) return;
      if (input.read(input.slotId)) {
        input.onSkipped?.();
        return;
      }
      input.save(input.slotId, before);
    },
  };
}

'use client';

import { confirmAction } from '@/components/ui/ConfirmDialog';
import { lossQuestion, type LossQuestionInput } from '@/lib/app/loss-question';

/**
 * Asks before a step that can't be put back, naming what goes and how many, in the danger tone
 * with Cancel focused (`lossQuestion`). Resolves true only for the deleting answer; Cancel,
 * Escape and the backdrop resolve false.
 */
export function confirmLoss(input: LossQuestionInput): Promise<boolean> {
  return confirmAction(lossQuestion(input));
}

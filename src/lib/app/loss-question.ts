/**
 * The owner's delete rule (2026-12-11): a step that can't be put back asks first, and the
 * question names what will be lost and how many ("Delete 12 takes and their clips?"), never
 * "Are you sure?". The answer that deletes is danger-styled and Cancel is focused.
 *
 * This file builds that question (pure, tested); `confirmLoss` in
 * `components/ui/confirm-loss.ts` asks it with `confirmAction`. Steps that can be put back act at
 * once with an Undo notice instead (`undo-notice.ts`).
 */

export type LossQuestionInput = {
  /** The verb phrase the losses follow: "Delete", "Remove this render and delete". */
  what: string;
  /** What goes, each with its count or name: ["3 finished renders", "their files (1.2 GB)"]. */
  lost: readonly string[];
  /** What stays, as a sentence: "Your cut stays; you can render it again as it is now." */
  kept?: string;
  /** The deleting answer's label. Default "Delete". */
  confirmLabel?: string;
  /** Test id of the dialog (its buttons are always `confirm-dialog-confirm` / `-cancel`). */
  testId?: string;
};

export type LossQuestion = {
  title: string;
  body?: string;
  confirmLabel: string;
  cancelLabel: string;
  tone: 'danger';
  testId?: string;
};

/** "a", "a and b", "a, b and c". */
export function joinLosses(items: readonly string[]): string {
  const list = items.map(item => item.trim()).filter(Boolean);
  if (list.length <= 1) return list[0] ?? '';
  return `${list.slice(0, -1).join(', ')} and ${list[list.length - 1]}`;
}

const VAGUE = /\bare you sure\b/i;

/** The counted danger question. Throws on wording the rule forbids (a bug, caught by tests). */
export function lossQuestion(input: LossQuestionInput): LossQuestion {
  const what = input.what.trim();
  const lost = joinLosses(input.lost);
  if (!what || !lost) {
    throw new Error('A loss question names what is lost.');
  }
  const title = `${what} ${lost}?`.replace(/\s+/g, ' ');
  const kept = input.kept?.trim();
  const confirmLabel = input.confirmLabel?.trim() || 'Delete';
  for (const text of [title, kept ?? '', confirmLabel]) {
    if (VAGUE.test(text)) {
      throw new Error('A loss question says what goes, not "Are you sure".');
    }
  }
  return {
    title,
    ...(kept ? { body: kept } : {}),
    confirmLabel,
    cancelLabel: 'Cancel',
    tone: 'danger',
    ...(input.testId ? { testId: input.testId } : {}),
  };
}

/** "1 render" / "3 renders". */
export function countOf(count: number, one: string, many = `${one}s`): string {
  return `${count} ${count === 1 ? one : many}`;
}

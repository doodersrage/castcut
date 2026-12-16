/**
 * A take whose user workflow (Settings' model → workflow map, or the picked one) wasn't found:
 * it still renders on the system workflow, and says so — on the page and on a run alike
 * (settings-parity audit B5, #437 review). Set on the runtime (`workflowNotFound`) by
 * resolveRuntimeForModel; the queue adds the note (client.ts).
 */
export function workflowNotFoundNote(name: string): string {
  return `Your workflow ${name} wasn't found, so the system workflow was used.`;
}

const NOTE = /^Your workflow (.+) wasn't found, so the system workflow was used\.$/;

/** The workflow a take's missing-workflow note names, or null for any other note. */
export function workflowNotFoundName(note: string): string | null {
  return NOTE.exec(note)?.[1] ?? null;
}

const COUNT_LINE =
  /^Your workflow .+ wasn't found, so the system workflow was used for \d+ takes?\.$/;

/** What it did's line: "Your workflow <name> wasn't found, so the system workflow was used for 3 takes." */
export function workflowNotFoundCountLine(name: string, takes: number): string {
  return `Your workflow ${name} wasn't found, so the system workflow was used for ${takes} take${takes === 1 ? '' : 's'}.`;
}

export function isWorkflowNotFoundCountLine(line: string): boolean {
  return COUNT_LINE.test(line);
}

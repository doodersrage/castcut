/**
 * A take whose user workflow (Settings' model → workflow map, or the picked one) wasn't found:
 * it still renders on the system workflow, and says so — on the page and on a run alike
 * (settings-parity audit B5, #437 review). Named from Recently deleted when known; a workflow's
 * id (a UUID) is never shown. Set on the runtime by resolveRuntimeForModel; the queue adds the
 * note (client.ts); a run counts them in What it did.
 */

/** The take's note: by name when Recently deleted knows it, else the general sentence. */
export function workflowNotFoundNote(name?: string | null): string {
  const named = name?.trim();
  return named
    ? `Your workflow “${named}” was deleted, so the system workflow was used. You can restore it from Recently deleted.`
    : 'A workflow you picked or mapped is no longer in your library, so the system workflow was used.';
}

const NAMED =
  /^Your workflow “(.+)” was deleted, so the system workflow was used\. You can restore it from Recently deleted\.$/;
const UNNAMED = workflowNotFoundNote();

/** A take note's workflow: its name, '' for the general sentence, null for any other note. */
export function workflowNotFoundName(note: string): string | null {
  if (note === UNNAMED) return '';
  return NAMED.exec(note)?.[1] ?? null;
}

/** What it did's line: the same words, "…was used for <n> takes." */
export function workflowNotFoundCountLine(name: string, takes: number): string {
  const count = `${takes} take${takes === 1 ? '' : 's'}`;
  return name
    ? `Your workflow “${name}” was deleted, so the system workflow was used for ${count}.`
    : `A workflow you picked or mapped is no longer in your library, so the system workflow was used for ${count}.`;
}

const COUNT_LINE =
  /^(Your workflow “.+” was deleted|A workflow you picked or mapped is no longer in your library), so the system workflow was used for \d+ takes?\.$/;

export function isWorkflowNotFoundCountLine(line: string): boolean {
  return COUNT_LINE.test(line);
}

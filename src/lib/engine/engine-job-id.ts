/** Which job of another engine (Diffusers, the cloud engines) an id or a file name is about. */

export const JOB_ID = /^[A-Za-z0-9_.-]{1,160}$/;

/**
 * The job a prompt id names: what follows the last `::` (`<model>::<job>`, every cloud engine),
 * or the whole id (Diffusers' own).
 */
export function engineJobIdOfPromptId(promptId: string | null | undefined): string | null {
  const trimmed = promptId?.trim() ?? '';
  if (!trimmed) return null;
  const sep = trimmed.lastIndexOf('::');
  const id = sep >= 0 ? trimmed.slice(sep + 2) : trimmed;
  return JOB_ID.test(id) ? id : null;
}

/** The job a file names: `<job>.<ext>`, or `<job>-<n>.<ext>` for a job's later outputs. */
export function engineJobIdOfFilename(filename: string | null | undefined): string | null {
  const base = (filename?.trim() ?? '').split('/').pop() ?? '';
  const stem = base.replace(/\.[A-Za-z0-9]{1,8}$/, '');
  if (!stem || stem === base) return null;
  const id = stem.replace(/-\d{1,2}$/, '');
  return JOB_ID.test(id) ? id : null;
}

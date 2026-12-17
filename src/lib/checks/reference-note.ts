/**
 * The note a still's plain references get at queue time (Day, Story, Outfit): Image 1 when it is
 * meant to be a face crop, and the clothing image, each checked against its role. Shared by the
 * page (reference-check-client.ts checkStillReferences, its /api/reference-check) and server runs
 * (run-take-server.ts, reference-check-server.ts checkReferenceOnServer): the same checks asked,
 * the same note (settings-parity C3).
 */
import type { ReferenceRole, ReferenceVerdict } from './reference-check';

/** One picture's check, as the page or the server asks it. */
export type StillReferenceCheck = (input: {
  role: ReferenceRole;
  filename?: string | null;
  imageUrl?: string | null;
  subject?: string | null;
  comfyUrl?: string | null;
}) => Promise<ReferenceVerdict>;

export type StillReferencesInput = {
  face?: { filename?: string | null; imageUrl?: string | null } | null;
  clothing?: { filename?: string | null; imageUrl?: string | null } | null;
  subject?: string | null;
  comfyUrl?: string | null;
};

/**
 * Mismatch messages, joined for the card; undefined when everything passed or nothing could be
 * checked.
 */
export async function stillReferenceNote(
  input: StillReferencesInput,
  check: StillReferenceCheck
): Promise<string | undefined> {
  const checks: Promise<ReferenceVerdict>[] = [];
  if (input.face && (input.face.filename?.trim() || input.face.imageUrl?.trim())) {
    checks.push(
      check({
        role: 'face',
        filename: input.face.filename,
        imageUrl: input.face.imageUrl,
        subject: input.subject,
        comfyUrl: input.comfyUrl,
      })
    );
  }
  if (input.clothing && (input.clothing.filename?.trim() || input.clothing.imageUrl?.trim())) {
    checks.push(
      check({
        role: 'clothing',
        filename: input.clothing.filename,
        imageUrl: input.clothing.imageUrl,
        comfyUrl: input.comfyUrl,
      })
    );
  }
  if (checks.length === 0) return undefined;
  const verdicts = await Promise.all(checks);
  const notes = verdicts
    .filter(verdict => verdict.status === 'mismatch' && verdict.message)
    .map(verdict => verdict.message as string);
  return notes.length > 0 ? notes.join(' ') : undefined;
}

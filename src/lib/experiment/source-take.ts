import type { ComfyGalleryEntry } from '../gallery/comfyui-gallery-entry';

/** The Gallery take an experiment is run on: its adult mark and its job's rating are taken over. */
export type ExperimentSource = Pick<ComfyGalleryEntry, 'id' | 'promptId'>;

export function experimentSource(take: ExperimentSource | undefined) {
  return {
    /** On the result's Gallery entry, and on the job while it waits. */
    registered: take ? { parentGalleryEntryId: take.id, derivedKind: 'variation' as const } : {},
    /** On the job as it is sent, and while it waits. */
    sent: take ? { repeatOf: take.promptId } : {},
  };
}

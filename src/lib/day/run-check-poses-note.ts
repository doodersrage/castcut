/**
 * Check poses with Auto-review off doesn't run on server runs yet (settings-parity audit B3; the
 * server step is being built). Until it is, a run with that combination says so once in What it
 * did, so its takes' missing pose marks aren't taken for passes. B3 removes this.
 */
import { checksRowPath, UI_LABELS } from '../app/ui-labels';
import type { DayToolCache } from '../play/settings';

/** What it did's one line for a run whose Check poses can't run; '' otherwise. */
export function runCheckPosesNote(
  tool: Pick<DayToolCache, 'redoPoseMisses' | 'autoReviewStills'> | null | undefined
): string {
  return tool?.redoPoseMisses === true && tool.autoReviewStills !== true
    ? `${UI_LABELS.checkPoses} doesn’t run on runs yet. To check poses on a run, turn on ${UI_LABELS.autoReviewStills} (${checksRowPath()}).`
    : '';
}

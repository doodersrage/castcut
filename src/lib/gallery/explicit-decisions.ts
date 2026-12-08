/**
 * The administrator's decisions on pictures held as explicit (adult/explicit-check.ts), as an
 * owner's Gallery applies them: a release shows the picture again (or, when its age check never
 * passed, holds it for the Gallery's re-check, which runs the age check), a delete removes it.
 * Pure — the fetch and the gallery writes are explicit-held-client.ts.
 */

import {
  isGalleryEntryExplicitHeld,
  normalizeAdultSha256,
  releasedExplicitMark,
  type GalleryAdultCheck,
} from './adult-check';

export type ExplicitDecision = {
  /** The held content's sha256. */
  h: string;
  /** The job id it was held under, when known. */
  p?: string;
  decision: 'released' | 'deleted';
  by: string;
  at: number;
  age?: 'passed' | 'failed' | 'unknown';
};

export function normalizeExplicitDecisions(raw: unknown): ExplicitDecision[] {
  if (!Array.isArray(raw)) return [];
  return raw.flatMap(value => {
    const item = value as Partial<ExplicitDecision> | null;
    const h = normalizeAdultSha256(item?.h);
    if (!item || !h) return [];
    if (item.decision !== 'released' && item.decision !== 'deleted') return [];
    if (typeof item.by !== 'string' || typeof item.at !== 'number') return [];
    return [
      {
        h,
        ...(typeof item.p === 'string' && item.p ? { p: item.p } : {}),
        decision: item.decision,
        by: item.by,
        at: item.at,
        ...(item.age === 'passed' || item.age === 'failed' || item.age === 'unknown'
          ? { age: item.age }
          : {}),
      },
    ];
  });
}

type HeldEntry = { id: string; promptId: string; adultCheck?: GalleryAdultCheck | null };

/**
 * What to change in an owner's Gallery: marks for released pictures, ids of deleted ones. Only
 * entries held as explicit are touched, matched by content hash (or, for a mark without one, by
 * job id). A release of other content (the file changed since) does not apply.
 */
export function explicitDecisionChanges(
  entries: readonly HeldEntry[],
  decisions: readonly ExplicitDecision[]
): { release: Array<{ promptId: string; mark: Omit<GalleryAdultCheck, 'at'> }>; remove: string[] } {
  const release: Array<{ promptId: string; mark: Omit<GalleryAdultCheck, 'at'> }> = [];
  const remove: string[] = [];
  for (const entry of entries) {
    if (!isGalleryEntryExplicitHeld(entry)) continue;
    const sha = normalizeAdultSha256(entry.adultCheck?.sha256);
    const found = decisions.find(decision =>
      sha ? decision.h === sha : Boolean(decision.p) && decision.p === entry.promptId
    );
    if (!found) continue;
    if (found.decision === 'deleted') {
      remove.push(entry.id);
      continue;
    }
    // The age check withheld it too: a release never shows it.
    if (found.age === 'failed') continue;
    release.push({
      promptId: entry.promptId,
      mark: releasedExplicitMark(entry.adultCheck, {
        by: found.by,
        at: found.at,
        sha256: found.h,
        agePassed: found.age === 'passed' || entry.adultCheck?.explicit?.age === 'passed',
      }),
    });
  }
  return { release, remove };
}

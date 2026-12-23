'use client';

import { confirmAction } from '@/components/ui/ConfirmDialog';
import { saveCastPersonality, storyPersonalityConflict } from '@/lib/play/cast';
import type { RoleplayBio } from '@/lib/story/roleplay';

/**
 * Before Story starts from a bible (written or typed) whose personality would replace the one on
 * its Cast: ask, naming what would be lost (owner, Cast Q1). Yes: the Cast takes the new one.
 * Keep mine: the bible plays with the Cast's personality. With nothing to lose, the bible as is.
 */
export async function settleStoryBibleWithCast(
  sessionId: string | undefined,
  bio: RoleplayBio
): Promise<RoleplayBio> {
  const conflict = storyPersonalityConflict(sessionId, bio.personality);
  if (!conflict) return bio;
  const replace = await confirmAction({
    title: `Replace ${conflict.castName}’s personality?`,
    body: (
      <div className="space-y-2">
        <p>This bible has a new personality. {conflict.castName}’s on Cast:</p>
        <p className="italic" data-testid="story-cast-personality-lost">
          “{conflict.lost}”
        </p>
        <p>Keep theirs to play this bible with it.</p>
      </div>
    ),
    confirmLabel: 'Replace',
    cancelLabel: 'Keep mine',
    tone: 'danger',
    testId: 'story-cast-personality-confirm',
  });
  if (replace) {
    saveCastPersonality(conflict.castId, bio.personality);
    return bio;
  }
  return { ...bio, personality: conflict.lost };
}

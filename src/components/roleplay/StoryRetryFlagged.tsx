'use client';

import { useState } from 'react';
import { Button } from '@/components/ui/Button';
import { sendStoryScenes } from '@/lib/story/late-send';
import type { RoleplayStoryBeat } from '@/lib/story/roleplay';
import { sceneFull } from '@/lib/story/scene-takes';
import { STORY_CHECK_THRESHOLDS, storyFlaggedBeats } from '@/lib/story/roleplay-pose-check';

/**
 * "Retry N flagged": redo every beat whose still failed or missed its pose / face check, in reel
 * order — the beat cards already suggest Retry for each; this does them all in one tap.
 */
export default function StoryRetryFlagged({
  sessionId,
  story,
  busy = false,
  fullWidth = false,
  onRetry,
}: {
  sessionId: string | undefined;
  story: RoleplayStoryBeat[];
  busy?: boolean;
  fullWidth?: boolean;
  onRetry: (beat: RoleplayStoryBeat) => Promise<unknown>;
}) {
  const [running, setRunning] = useState(false);
  const flagged = storyFlaggedBeats(story, STORY_CHECK_THRESHOLDS);
  if (flagged.length === 0) {
    return null;
  }
  return (
    <div className="flex flex-wrap items-center gap-2" data-testid="story-retry-flagged">
      <Button
        size="sm"
        variant="secondary"
        disabled={busy || running}
        loading={running}
        loadingLabel="Retrying"
        className={fullWidth ? 'w-full justify-center' : undefined}
        data-testid="story-retry-flagged-button"
        onClick={() => {
          setRunning(true);
          void (async () => {
            try {
              // Sequential — the queue is single-flight.
              // Full scenes last: what they say about it would go when the next one starts.
              const full = (beat: RoleplayStoryBeat) => Number(sceneFull(beat, 'still'));
              const inOrder = [...flagged].sort((a, b) => full(a) - full(b));
              await sendStoryScenes(sessionId, inOrder, onRetry, 'still');
            } finally {
              setRunning(false);
            }
          })();
        }}
      >
        Retry {flagged.length} flagged
      </Button>
      <p className="type-caption text-[var(--text-muted)]">
        Takes again the stills that failed or don’t match the pose or face.
      </p>
    </div>
  );
}

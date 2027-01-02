'use client';

import type { StoryFirstScene } from '@/hooks/roleplay/useStoryFirstScene';
import { Button } from '@/components/ui/Button';

/** Why a first scene can't be written yet (useStoryFirstScene), beside the ways to one. */
export default function StoryFirstSceneNote({ firstScene }: { firstScene: StoryFirstScene }) {
  if (!firstScene.line) return null;
  return (
    <div
      className="flex flex-wrap items-center gap-2"
      role="status"
      data-testid="story-first-scene"
    >
      <p className="type-caption min-w-0 flex-1 text-[var(--text-muted)]">{firstScene.line}</p>
      {firstScene.tryAgain ? (
        <Button
          size="sm"
          variant="secondary"
          data-testid="story-first-scene-again"
          onClick={firstScene.tryAgain}
        >
          Try again
        </Button>
      ) : null}
    </div>
  );
}

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { renderToStaticMarkup } from 'react-dom/server';
import { StoryBeatEditProvider } from '@/components/roleplay/StoryBeatEditContext';
import { RoleplayStoryBeatCard } from '@/components/roleplay/sections/RoleplayStoryBeatCard';
import type { StoryBeatEditActions } from '@/hooks/roleplay/useStoryBeatEdit';
import { useStoryBeatMediaTools } from '@/hooks/roleplay/useStoryBeatMediaTools';
import { storyBeatKey } from '@/lib/play/pose-targets';
import type { RoleplayStoryBeat } from '@/lib/story/roleplay';

const beat = (at: number): RoleplayStoryBeat =>
  ({
    id: 'letter',
    at,
    title: 'The letter',
    blurb: 'A letter under the door.',
    prompt: 'A letter under the door.',
    promptId: `still-${at}`,
    imageUrl: '/api/comfyui/view?filename=still.png&type=output',
    stillStatus: 'completed',
  }) as RoleplayStoryBeat;

/** A scene's card as the page draws it, while a tool works on `at`. */
function card(shown: RoleplayStoryBeat, at: number) {
  function Page() {
    const media = useStoryBeatMediaTools({
      storyRef: { current: [beat(1), beat(2)] },
      updateToolSettings: () => undefined,
    });
    const busy = { key: storyBeatKey(beat(at)), tool: 'upscale' as const };
    return (
      <StoryBeatEditProvider value={{ media: { ...media, busy } } as StoryBeatEditActions}>
        <RoleplayStoryBeatCard beat={shown} index={0} liveUrl={null} busy={false} />
      </StoryBeatEditProvider>
    );
  }
  return renderToStaticMarkup(<Page />);
}

describe('a Story scene while Upscale or a clip tool works on it', () => {
  it('its card says so, and no other card does', () => {
    assert.match(card(beat(1), 1), /data-testid="story-beat-media-note"[^>]*>Working on it…/);
    assert.doesNotMatch(card(beat(2), 1), /Working on it/);
  });
});

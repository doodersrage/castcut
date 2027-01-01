import assert from 'node:assert/strict';
import { before, describe, it, mock } from 'node:test';
import { memo, type ReactNode } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { StoryBeatEditProvider } from '@/components/roleplay/StoryBeatEditContext';
import type { StoryBeatEditActions } from '@/hooks/roleplay/useStoryBeatEdit';
import { useStoryBeatMediaTools } from '@/hooks/roleplay/useStoryBeatMediaTools';
import { storyBeatKey } from '@/lib/play/pose-targets';
import type { RoleplayStoryBeat } from '@/lib/story/roleplay';
import { TAKE_NOT_READ_MESSAGE, takeHolds } from '@/lib/story/shown-takes';

let RoleplayStoryBeatCard: typeof import('./RoleplayStoryBeatCard').RoleplayStoryBeatCard;
const OpenMenu = ({ children }: { children: ReactNode }) => <div>{children}</div>;
/** The Gallery, with nothing in it that is held: read, or still loading. */
let gallery: 'all' | 'part' = 'all';
before(async () => {
  mock.module('@/hooks/roleplay/useTakeHolds', {
    namedExports: { useTakeHolds: () => takeHolds([], gallery) },
  });
  const menu = await import('@/components/ui/ShotCardMenu');
  mock.module('@/components/ui/ShotCardMenu', {
    // Drawn open: its entries are only there once it is. (`memo`: the stand-in must be an object.)
    defaultExport: memo(OpenMenu),
    namedExports: {
      SHOT_CARD_DANGER_MENU_ITEM_CLASS: menu.SHOT_CARD_DANGER_MENU_ITEM_CLASS,
      SHOT_CARD_MENU_ITEM_CLASS: menu.SHOT_CARD_MENU_ITEM_CLASS,
      ShotCardMenuGroup: menu.ShotCardMenuGroup,
    },
  });
  ({ RoleplayStoryBeatCard } = await import('./RoleplayStoryBeatCard'));
});

const still = (id: string) => ({
  promptId: id,
  imageUrl: `/api/comfyui/view?filename=${id}.png&type=output`,
  stillStatus: 'completed' as const,
});
const clip = (id: string) => ({
  clipPromptId: id,
  clipUrl: `/api/comfyui/view?filename=${id}.webp&type=output`,
  clipStatus: 'completed' as const,
});
const beat = (at: number, stills = 1, clips = 0): RoleplayStoryBeat =>
  ({
    id: 'letter',
    at,
    title: 'The letter',
    blurb: 'A letter under the door.',
    prompt: 'A letter under the door.',
    ...still(`still-${stills - 1}`),
    stillTakes: Array.from({ length: stills }, (_, index) => still(`still-${index}`)),
    ...(clips
      ? {
          ...clip(`clip-${clips - 1}`),
          clipTakes: Array.from({ length: clips }, (_, index) => clip(`clip-${index}`)),
        }
      : {}),
  }) as RoleplayStoryBeat;

/** A scene's card as the page draws it, its menu open, while a tool works on `at`. */
function card(shown: RoleplayStoryBeat, at = 0, atWork = false) {
  const nothing = () => undefined;
  function Page() {
    const media = useStoryBeatMediaTools({
      storyRef: { current: [beat(1), beat(2)] },
      updateToolSettings: nothing,
    });
    const busy = at ? { key: storyBeatKey(beat(at)), tool: 'upscale' as const } : null;
    const edit = { media: { ...media, busy }, atWork: () => atWork } as Partial<StoryBeatEditActions>;
    return (
      <StoryBeatEditProvider value={edit as StoryBeatEditActions}>
        <RoleplayStoryBeatCard
          beat={shown}
          index={0}
          liveUrl={null}
          busy={false}
          onRetry={nothing}
          onRetryClip={nothing}
          onFixArea={nothing}
        />
      </StoryBeatEditProvider>
    );
  }
  return renderToStaticMarkup(<Page />);
}
/** A menu entry: whether it is off, its tooltip and its look. */
function entry(html: string, id: string) {
  const tag = html.match(new RegExp(`<button[^>]*data-testid="story-beat-${id}"[^>]*>`))?.[0];
  assert.ok(tag, `${id} is in the menu`);
  return {
    off: /\sdisabled=/.test(tag),
    title: tag.match(/title="([^"]*)"/)?.[1]?.replace(/&#x27;/g, "'") ?? '',
    tag,
  };
}

const STILL = ['retry', 'fix-area', 'sketch', 'relight', 'upscale'];
const CLIP = ['retry-clip', 'moves', 'director', 'dance', 'lip-sync', 'finish', 'realism', 'restyle', 'extend', 'add-voice'];

describe("a Story scene's card", () => {
  it('says that a tool works on its scene, and greyed-out buttons on other cards say why', async () => {
    const editMod = await import('@/hooks/roleplay/story-beat-edit');
    assert.equal(editMod.storyBeatKey(beat(1)), storyBeatKey(beat(1)), 'one storyBeatKey format');
    assert.match(card(beat(1), 1), /data-testid="story-beat-media-note"[^>]*>Working on it…/);
    const other = card(beat(2, 1, 1), 1);
    assert.doesNotMatch(other, /Working on it/);
    for (const id of ['relight', 'upscale', 'moves', 'director', 'dance', 'lip-sync', 'finish', 'realism', 'restyle']) {
      assert.equal(entry(other, id).off, true, id);
      assert.equal(entry(other, id).title, 'Wait until the other tool finishes.', id);
    }
    assert.ok(other.includes('Wait until the other tool finishes.'), 'reason shown as text for phone');
  });

  it('turns off what would add a ninth still or clip, and says why', () => {
    const FULL = { still: 'This scene has 8 stills. Remove one first.', clip: 'This scene has 8 clips. Remove one first.' };
    for (const [stills, clips] of [[8, 1], [1, 8], [7, 7]] as const) {
      // A clip on show hides the still's own Retry.
      const html = card(beat(1, stills, clips)) + card(beat(1, stills));
      for (const [ids, full, why] of [
        [STILL, stills === 8, FULL.still],
        [CLIP, clips === 8, FULL.clip],
      ] as const) {
        for (const id of ids) {
          assert.equal(entry(html, id).off, full, id);
          assert.equal(entry(html, id).title === why, full, id);
        }
        assert.equal(html.includes(`>${why}<`), full, 'in words too: a phone shows no tooltip');
      }
      assert.equal(entry(html, 'remove-still').off, false);
      assert.equal(entry(html, 'remove-clip').off, false);
    }
  });

  it('a clip that may not be shown yet, in a full scene: that is the reason given', () => {
    gallery = 'part';
    try {
      const html = card(beat(1, 1, 8));
      for (const id of ['finish', 'realism', 'restyle', 'extend', 'add-voice']) {
        assert.equal(entry(html, id).off, true, id);
        assert.equal(entry(html, id).title, TAKE_NOT_READ_MESSAGE, id);
      }
    } finally {
      gallery = 'all';
    }
  });

  it('offers Remove in red, and turns it off while something is being made', () => {
    const wait = "Wait until this scene's still or clip is done.";
    for (const id of ['remove-still', 'remove-clip']) {
      const ready = entry(card(beat(1, 2, 2)), id);
      assert.match(ready.tag, /tint-danger-text/);
      assert.equal(ready.off, false);
      const waiting = entry(card(beat(1, 2, 2), 0, true), id);
      assert.equal(waiting.off, true);
      assert.equal(waiting.title, wait);
    }
    assert.match(card(beat(1, 2, 2), 0, true), /Wait until this scene(&#x27;|')s still or clip is done\.</);
  });
});

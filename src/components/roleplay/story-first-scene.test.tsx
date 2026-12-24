import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { createElement, type ReactElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import type { RoleplayScene } from '@/lib/story/roleplay';
import RoleplayBeatOutputSection, {
  type RoleplayBeatOutputSectionProps,
} from './RoleplayBeatOutputSection';
import StoryFirstSceneNote from './StoryFirstSceneNote';
import StoryOwnScene from './StoryOwnScene';

type Props = Record<string, unknown> & { children?: unknown };

/** The props of the element with this test id, in what a component returned. */
function propsOf(node: unknown, testId: string): Props | undefined {
  if (Array.isArray(node)) {
    for (const child of node) {
      const found = propsOf(child, testId);
      if (found) return found;
    }
    return undefined;
  }
  const props = (node as ReactElement<Props> | null)?.props;
  if (!props) return undefined;
  return props['data-testid'] === testId ? props : propsOf(props.children, testId);
}

/** The write-in box as it is now, drawn once. */
function box(props: Parameters<typeof StoryOwnScene>[0]) {
  let drawn: unknown;
  const Host = () => {
    drawn = StoryOwnScene(props);
    return null;
  };
  renderToStaticMarkup(createElement(Host));
  return {
    text: propsOf(drawn, 'story-own-scene-text')!,
    play: propsOf(drawn, 'story-own-scene-play')!,
  };
}
const type = (field: Props, value: string) =>
  (field.onChange as (event: unknown) => void)({ target: { value } });
const press = (button: Props) => (button.onClick as () => void)();

const tag = (html: string, testId: string) =>
  html.match(new RegExp(`<[^>]*data-testid="${testId}"[^>]*>`))?.[0] ?? '';
const isOff = (html: string, testId: string) => {
  const found = tag(html, testId);
  assert.ok(found, testId);
  return / disabled=""/.test(found);
};

describe("Story's ways to a first scene while the server is asked", () => {
  it('the write-in box can be typed in, not sent, and keeps its text', () => {
    const sent: RoleplayScene[] = [];
    const words = 'She misses the last ferry';
    type(box({ waiting: true, onPlay: scene => void sent.push(scene) }).text, words);

    const asking = box({ waiting: true, onPlay: scene => void sent.push(scene) });
    assert.equal(asking.text.value, words, 'also after the box was away');
    assert.ok(!asking.text.disabled);
    assert.equal(asking.play.disabled, true);

    // The click that was already on its way.
    press(box({ onPlay: () => false }).play);
    const answered = box({ onPlay: scene => void sent.push(scene) });
    assert.equal(answered.text.value, words);
    assert.ok(!answered.play.disabled);

    press(answered.play);
    assert.deepEqual(
      sent.map(({ blurb }) => blurb),
      [words]
    );
    assert.equal(box({ onPlay: () => {} }).text.value, '', 'empty once it is taken');
  });

  it("another Cast's story doesn't show or send the words typed for this one", () => {
    const [mine, other] = ['cast-nora', 'cast-ada'];
    const sent: RoleplayScene[] = [];
    const onPlay = (scene: RoleplayScene) => void sent.push(scene);
    type(box({ storyId: mine, onPlay }).text, 'She misses the last ferry');

    const there = box({ storyId: other, onPlay });
    assert.equal(there.text.value, '');
    assert.equal(there.play.disabled, true);
    press(there.play);
    assert.deepEqual(sent, []);
    type(there.text, 'He opens the shop');

    assert.equal(box({ storyId: mine, onPlay }).text.value, 'She misses the last ferry', 'back');
    press(box({ storyId: mine, onPlay }).play);
    assert.equal(sent.length, 1);
    assert.equal(box({ storyId: mine, onPlay }).text.value, '');
    assert.equal(box({ storyId: other, onPlay }).text.value, 'He opens the shop', 'still there');
  });

  it('Roll, the cards and the write-in are off; the settings stay on', () => {
    const draw = (waiting: boolean) =>
      renderToStaticMarkup(
        createElement(RoleplayBeatOutputSection, {
          storyProgress: { phase: 'open', rollLabel: 'Roll scenes', rerollLabel: 'Roll again' },
          beatOutput: 'still',
          autoQueue: true,
          busy: false,
          bioPresent: true,
          scenes: [{ id: 'door', title: 'A door', blurb: 'She opens it.' }],
          firstScene: {
            storyId: 'cast-ada',
            waiting,
            line: waiting ? "Looking for Nora's saved story…" : null,
            tryAgain: null,
            waits: () => waiting,
          },
        } as unknown as RoleplayBeatOutputSectionProps)
      );
    const asking = draw(true);
    const answered = draw(false);
    for (const way of ['story-roll-scenes', 'story-scene-card']) {
      assert.ok(isOff(asking, way), way);
      assert.ok(!isOff(answered, way), way);
    }
    assert.ok(!isOff(asking, 'story-options-toggle'), 'the settings');
    assert.match(asking, /Looking for Nora/);
    assert.ok(!answered.includes('story-first-scene"'));
  });

  it('Try again is there when the server did not answer', () => {
    let asked = 0;
    const note = StoryFirstSceneNote({
      firstScene: { storyId: 'cast-ada', waiting: true, line: 'No answer', tryAgain: () => (asked += 1), waits: () => true },
    });
    press(propsOf(note, 'story-first-scene-again')!);
    assert.equal(asked, 1);
  });
});

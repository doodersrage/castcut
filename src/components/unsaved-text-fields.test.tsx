/**
 * Fields that keep a draft in React state and are rebuilt when what they belong to changes say
 * so while the draft isn't saved (`data-unsaved-text`), so that another tab's change waits
 * (useCachedSettings). The real components run on stand-ins for React's hooks: a server render
 * can't type.
 */
import assert from 'node:assert/strict';
import { before, describe, it, mock } from 'node:test';
import * as React from 'react';

type Props = Record<string, unknown>;
let slots: unknown[] = [];
let at = 0;
mock.module('react', {
  namedExports: {
    ...React,
    useState(initial: unknown) {
      const own = slots;
      const index = at++;
      if (!(index in own)) own[index] = typeof initial === 'function' ? initial() : initial;
      return [
        own[index],
        (next: unknown) => {
          own[index] = typeof next === 'function' ? next(own[index]) : next;
        },
      ];
    },
    useRef: (initial: unknown) => (slots[at++] ??= { current: initial }),
    useEffect: () => undefined,
    useId: () => 'id',
  },
});

/** The props of the element with this test id. */
function find(node: unknown, testId: string): Props | undefined {
  if (Array.isArray(node)) {
    for (const child of node) {
      const found = find(child, testId);
      if (found) return found;
    }
    return undefined;
  }
  const props = (node as { props?: Props } | null)?.props;
  if (!props) return undefined;
  return props['data-testid'] === testId ? props : find(props.children, testId);
}

let show: Record<string, (props: Props) => unknown>;
before(async () => {
  show = {
    SpokenLineField: (await import('./SpokenLineField')).default as never,
    NarrationField: (await import('./NarrationField')).default as never,
    StoryBeatTextEditor: (await import('./roleplay/StoryBeatTextEditor')).default as never,
    ScriptSceneEditor: (await import('./day-planner/ScriptSceneEditor')).default as never,
  };
});

/** A component on the page: `field` renders it again and gives one element's props. */
function open(name: string, props: Props) {
  slots = [];
  const field = (testId: string): Props => {
    at = 0;
    const found = find(show[name]!(props), testId);
    assert.ok(found, testId);
    return found;
  };
  return {
    field,
    type: (testId: string, value: string) =>
      (field(testId).onChange as (event: unknown) => void)({ target: { value } }),
    leave: (testId: string) => (field(testId).onBlur as () => void)(),
    /** Absent, not "false": the hook reads any value as unsaved. */
    unsaved: (testId: string) => field(testId)['data-unsaved-text'],
  };
}

describe('a draft that isn’t saved is marked', () => {
  const spoken: Array<[string, string, string, string]> = [
    ['the spoken line', 'line', 'onSave', 'x-input'],
    ['the reply', 'reply', 'onReplySave', 'x-reply-input'],
  ];
  for (const [what, key, onSave, id] of spoken)
    it(`${what}: from the first letter until it is saved`, () => {
      const props: Props = { line: 'Hello', reply: 'Hi', testId: 'x', onSave() {}, onReplySave() {} };
      props[onSave] = (next: string) => void (props[key] = next);
      const page = open('SpokenLineField', props);
      assert.equal(page.unsaved(id), undefined);
      page.type(id, `${props[key]} `);
      assert.equal(page.unsaved(id), true, 'a space at the end counts');
      page.type(id, 'Good morning ');
      assert.equal(page.unsaved(id), true);
      page.leave(id);
      assert.equal(props[key], 'Good morning');
      assert.equal(page.unsaved(id), undefined);
    });

  it('narration: from the first letter until it is saved', () => {
    const props: Props = { value: 'Dawn.', testId: 'n' };
    props.onSave = (next: string) => void (props.value = next);
    const page = open('NarrationField', props);
    assert.equal(page.unsaved('n'), undefined);
    page.type('n', 'Dawn again.');
    assert.equal(page.unsaved('n'), true);
    page.leave('n');
    assert.equal(props.value, 'Dawn again.');
    assert.equal(page.unsaved('n'), undefined);
  });

  it('a Story scene’s title and text: both, as they are saved together', () => {
    const [title, text] = ['story-beat-edit-title', 'story-beat-edit-text'];
    const props: Props = { beat: { title: 'Rain', blurb: 'She waits.' }, onSave() {}, onCancel() {} };
    const page = open('StoryBeatTextEditor', props);
    const marks = () => [page.unsaved(title), page.unsaved(text)];
    assert.deepEqual(marks(), [undefined, undefined]);
    page.type(title, 'Rain, later');
    assert.deepEqual(marks(), [true, true]);
    page.type(title, 'Rain');
    page.type(text, 'She leaves.');
    assert.deepEqual(marks(), [true, true]);
    props.beat = { title: 'Rain', blurb: 'She leaves.' };
    assert.deepEqual(marks(), [undefined, undefined]);
  });

  it('a script scene’s text: until it is as saved again', () => {
    const page = open('ScriptSceneEditor', { sceneId: 's', text: 'INT. HALL', onSave() {} });
    (page.field('script-scene-edit-s').onClick as () => void)();
    const id = 'script-scene-text';
    assert.equal(page.unsaved(id), undefined);
    page.type(id, 'INT. HALL - DAY');
    assert.equal(page.unsaved(id), true);
    page.type(id, 'INT. HALL');
    assert.equal(page.unsaved(id), undefined);
  });
});

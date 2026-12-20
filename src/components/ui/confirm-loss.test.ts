import assert from 'node:assert/strict';
import { beforeEach, describe, it, mock } from 'node:test';

let noticesOn = true;
let noticeShows = true;
let answer = false;
let noticeCalls = 0;
const asked: string[] = [];
mock.module('./ConfirmDialog', {
  namedExports: {
    confirmAction: async (options: { title: string }) => {
      asked.push(options.title);
      return answer;
    },
  },
});
mock.module('../../lib/app/toast', {
  namedExports: { loadToastPreferenceEnabled: () => noticesOn },
});
mock.module('../../lib/app/undo-notice', {
  namedExports: {
    undoNotice: () => {
      noticeCalls += 1;
      return noticeShows;
    },
  },
});

const loseWithUndo = async (input: Parameters<typeof import('./confirm-loss').loseWithUndo>[0]) =>
  (await import('./confirm-loss')).loseWithUndo(input);

const ask = { what: 'Clear', lost: ['the end pose'], confirmLabel: 'Clear' };

function work() {
  const state = { value: 'pose' };
  return {
    state,
    input: {
      act: () => {
        state.value = '';
      },
      undo: () => {
        state.value = 'pose';
      },
      text: 'Cleared the end pose',
      ask,
    },
  };
}

describe('loseWithUndo', () => {
  beforeEach(() => {
    noticesOn = true;
    noticeShows = true;
    answer = false;
    noticeCalls = 0;
    asked.length = 0;
  });

  it('notices on: acts at once, asks nothing', async () => {
    const { state, input } = work();
    assert.equal(await loseWithUndo(input), true);
    assert.equal(state.value, '');
    assert.deepEqual(asked, []);
  });

  it('notices off: asks first, and Cancel keeps the work', async () => {
    noticesOn = false;
    const { state, input } = work();
    assert.equal(await loseWithUndo(input), false);
    assert.equal(state.value, 'pose');
    assert.deepEqual(asked, ['Clear the end pose?']);
  });

  it('notices off: the deleting answer acts', async () => {
    noticesOn = false;
    answer = true;
    const { state, input } = work();
    assert.equal(await loseWithUndo(input), true);
    assert.equal(state.value, '');
  });

  it('the notice fails to show after acting: puts the work back and asks; Cancel keeps it', async () => {
    noticeShows = false;
    const { state, input } = work();
    assert.equal(await loseWithUndo(input), false);
    assert.equal(state.value, 'pose');
    assert.deepEqual(asked, ['Clear the end pose?']);
  });

  it('a step that fails offers no Undo notice', async () => {
    let offered = false;
    const result = await loseWithUndo({
      act: () => undefined,
      succeeded: () => false,
      undo: () => {
        offered = true;
      },
      text: 'Cleared',
      ask,
    });
    assert.equal(result, false);
    assert.equal(offered, false);
    assert.equal(noticeCalls, 0);
    assert.deepEqual(asked, []);
  });
});

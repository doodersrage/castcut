import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  shortMainAction,
  shortRenderBusy,
  shortRunPart,
  type ShortMainActionInput,
} from './short-main-action';

const base: ShortMainActionInput = {
  busy: false,
  stills: 0,
  slotTotal: 4,
  clips: 0,
  canAnimate: false,
};
const pick = (patch: Partial<ShortMainActionInput>) => shortMainAction({ ...base, ...patch });

describe('Short picks one main action by state', () => {
  it('no still yet: Quick stills', () => {
    assert.equal(pick({}), 'quick-stills');
    assert.equal(pick({ slotTotal: 12 }), 'quick-stills');
  });
  it('some stills, not every shot (stills first): Quick stills for the rest', () => {
    assert.equal(pick({ stills: 2, canAnimate: true }), 'quick-stills');
    assert.equal(pick({ stills: 3, clips: 1, canAnimate: true }), 'quick-stills');
    assert.equal(pick({ stills: 2, clips: 2, canAnimate: true }), 'quick-stills');
    assert.equal(pick({ stills: 2, clips: 2 }), 'quick-stills');
    assert.equal(pick({ stills: 11, slotTotal: 12, canAnimate: true }), 'quick-stills');
  });
  it('every shot has its still, not every clip: Animate all', () => {
    assert.equal(pick({ stills: 4, canAnimate: true }), 'animate-all');
    assert.equal(pick({ stills: 4, clips: 2, canAnimate: true }), 'animate-all');
  });
  it('ready (every still and every clip): Open Cut', () => {
    assert.equal(pick({ stills: 4, clips: 4 }), 'open-cut');
    assert.equal(pick({ stills: 12, slotTotal: 12, clips: 12 }), 'open-cut');
  });
  it('every still, but Animate cannot run here (clip files missing): Open Cut', () => {
    assert.equal(pick({ stills: 4, clips: 0, canAnimate: false }), 'open-cut');
  });
  it('the first-cut card: its own button', () => {
    assert.equal(pick({ firstCut: true, stills: 4, clips: 4 }), 'first-cut');
  });
  it('a run here, waiting to start or resume: its Start / Resume', () => {
    assert.equal(pick({ runWaiting: true, stills: 1, canAnimate: true }), 'run-start');
  });
  it('anything going: none', () => {
    for (const state of [
      {},
      { stills: 4, canAnimate: true },
      { stills: 4, clips: 4 },
      { firstCut: true },
      { runWaiting: true },
    ]) {
      assert.equal(pick({ ...state, busy: true }), null);
    }
  });
});

describe('shortRenderBusy', () => {
  it('a still or a clip queued or rendering', () => {
    assert.equal(shortRenderBusy([{ status: 'running' }]), true);
    assert.equal(shortRenderBusy([{ status: 'queued' }]), true);
    assert.equal(shortRenderBusy([{ status: 'completed', clipStatus: 'running' }]), true);
    assert.equal(shortRenderBusy([{ status: 'completed', clipStatus: 'queued' }]), true);
  });
  it('done, failed or nothing: not busy', () => {
    assert.equal(shortRenderBusy(undefined), false);
    assert.equal(shortRenderBusy([]), false);
    assert.equal(
      shortRenderBusy([
        { status: 'completed', clipStatus: 'completed' },
        { status: 'failed', clipStatus: 'failed' },
      ]),
      false
    );
  });
});

describe('shortRunPart', () => {
  it('no run here: neither', () => {
    assert.deepEqual(shortRunPart({ runHere: false, state: 'running' }), { busy: false, waiting: false });
  });
  it('prepared or paused: waiting for Start / Resume', () => {
    assert.deepEqual(shortRunPart({ runHere: true, state: 'prepared' }), { busy: false, waiting: true });
    assert.deepEqual(shortRunPart({ runHere: true, state: 'paused' }), { busy: false, waiting: true });
  });
  it('rendering, handed, its cut pending or just started: going', () => {
    for (const state of ['running', 'handed', 'done', null]) {
      assert.deepEqual(shortRunPart({ runHere: true, state }), { busy: true, waiting: false });
    }
  });
});

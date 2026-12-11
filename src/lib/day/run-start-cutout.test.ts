import assert from 'node:assert/strict';
import { afterEach, describe, it } from 'node:test';
import {
  notStartedTrayText,
  plateCutoutGate,
  plateCutoutWait,
  waitForPlateCutout,
  type PlateCutoutState,
} from './run-start-cutout';

const timings = { ...plateCutoutWait };
afterEach(() => Object.assign(plateCutoutWait, timings));

/** A clock that only moves when the wait sleeps. */
function clock() {
  let at = 0;
  return { now: () => at, sleep: async (ms: number) => void (at += ms) };
}

describe('run-start-cutout', () => {
  it('waits 2 minutes at most by default', () => {
    assert.equal(plateCutoutWait.limitMs, 120_000);
  });

  it('is ready with Isolate off or the cut-out done; making while one is made; else stuck', () => {
    assert.equal(plateCutoutGate({}), 'ready');
    assert.equal(plateCutoutGate({ isolateSubject: false, isolatePending: true }), 'ready');
    assert.equal(plateCutoutGate({ isolateSubject: true, isolatePending: false }), 'ready');
    assert.equal(
      plateCutoutGate({ isolateSubject: true, isolatePending: true, isolateBusy: true }),
      'making'
    );
    assert.equal(plateCutoutGate({ isolateSubject: true, isolatePending: true }), 'stuck');
  });

  it('goes on once the cut-out lands', async () => {
    const time = clock();
    let state: PlateCutoutState = { isolateSubject: true, isolatePending: true, isolateBusy: true };
    const result = await waitForPlateCutout({
      read: () => {
        if (time.now() >= 3_000) state = { isolateSubject: true, isolatePending: false };
        return state;
      },
      left: () => false,
      ...time,
    });
    assert.equal(result, 'ready');
    assert.ok(time.now() >= 3_000 && time.now() < 4_000);
  });

  it('gives up at the limit while a cut-out is still being made', async () => {
    const time = clock();
    const result = await waitForPlateCutout({
      read: () => ({ isolateSubject: true, isolatePending: true, isolateBusy: true }),
      left: () => false,
      ...time,
    });
    assert.equal(result, 'timeout');
    assert.equal(time.now(), plateCutoutWait.limitMs);
  });

  it('gives up sooner when no cut-out is being made, but not on a short gap between tries', async () => {
    const time = clock();
    assert.equal(
      await waitForPlateCutout({
        read: () => ({ isolateSubject: true, isolatePending: true, isolateBusy: false }),
        left: () => false,
        ...time,
      }),
      'failed'
    );
    assert.equal(time.now(), plateCutoutWait.stuckMs);
    // Busy again within stuckMs (the page starts its cut-out a moment after the plate lands).
    const later = clock();
    assert.equal(
      await waitForPlateCutout({
        read: () => {
          const at = later.now();
          if (at >= 20_000) return { isolateSubject: true, isolatePending: false };
          return { isolateSubject: true, isolatePending: true, isolateBusy: at >= 5_000 };
        },
        left: () => false,
        ...later,
      }),
      'ready'
    );
  });

  it('sends nothing once the page is left', async () => {
    const time = clock();
    assert.equal(
      await waitForPlateCutout({
        read: () => ({ isolateSubject: true, isolatePending: true, isolateBusy: true }),
        left: () => time.now() >= 1_000,
        ...time,
      }),
      'left'
    );
    // Left even with the cut-out ready at that moment: the page is gone, nothing goes out.
    assert.equal(
      await waitForPlateCutout({
        read: () => ({ isolateSubject: true, isolatePending: false }),
        left: () => true,
        ...clock(),
      }),
      'left'
    );
  });

  it('says what works when Start did not send the run', () => {
    // Out of time: the cut-out may still land, so Start does try again.
    assert.equal(
      notStartedTrayText('A run', 'the plate’s cut-out isn’t ready yet'),
      '“A run” didn\'t start — the plate’s cut-out isn’t ready yet. Start tries again.'
    );
    // A cut-out that stopped: Start can't make it go again; the page's own control does.
    assert.equal(
      notStartedTrayText(
        'A run',
        'the plate’s cut-out didn’t finish. In Setup on Scene or Script, turn Cut out background off and on to try again, or leave it off to use the photo as it is',
        { startRetries: false }
      ),
      '“A run” didn\'t start — the plate’s cut-out didn’t finish. In Setup on Scene or Script, turn Cut out background off and on to try again, or leave it off to use the photo as it is.'
    );
  });
});

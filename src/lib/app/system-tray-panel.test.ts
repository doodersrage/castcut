import assert from 'node:assert/strict';
import { afterEach, beforeEach, describe, it } from 'node:test';
import {
  listenSystemTrayPanel,
  openSystemTrayPanel,
  SYSTEM_TRAY_PENDING_OPEN_MS,
  systemTrayHasContent,
  systemTrayPanelCanOpen,
  type SystemTrayPanelAnchor,
} from './system-tray-panel';

const g = globalThis as { window?: unknown };

describe('a jobs chip opens the tray’s panel', () => {
  let stops: Array<() => void> = [];
  beforeEach(() => {
    g.window = new EventTarget();
    stops = [];
  });
  afterEach(() => {
    for (const stop of stops) stop();
    delete g.window;
  });
  const listen = (seen: SystemTrayPanelAnchor[], now?: number) => {
    const stop = listenSystemTrayPanel(anchor => seen.push(anchor), now);
    stops.push(stop);
    return stop;
  };

  it('while the tray listens: each press opens (or closes) it, from where it was pressed', () => {
    const seen: SystemTrayPanelAnchor[] = [];
    listen(seen);
    openSystemTrayPanel('top');
    openSystemTrayPanel('bottom');
    assert.deepEqual(seen, ['top', 'bottom']);
  });

  it('a press before the tray listens is not lost: it opens the panel when the tray loads', () => {
    openSystemTrayPanel('bottom', 1_000);
    const seen: SystemTrayPanelAnchor[] = [];
    listen(seen, 1_500);
    assert.deepEqual(seen, ['bottom']);
  });

  it('two presses before the tray listens open it once, from where the last was pressed', () => {
    openSystemTrayPanel('top', 1_000);
    openSystemTrayPanel('bottom', 1_200);
    const seen: SystemTrayPanelAnchor[] = [];
    listen(seen, 1_500);
    assert.deepEqual(seen, ['bottom']);
  });

  it('that press is handed over once, not again when the tray listens a second time', () => {
    openSystemTrayPanel('top', 1_000);
    const seen: SystemTrayPanelAnchor[] = [];
    listen(seen, 1_200)();
    listen(seen, 1_300);
    assert.deepEqual(seen, ['top']);
  });

  it('an old press (the tray never came) does not open the panel much later', () => {
    openSystemTrayPanel('top', 1_000);
    const seen: SystemTrayPanelAnchor[] = [];
    listen(seen, 1_000 + SYSTEM_TRAY_PENDING_OPEN_MS + 1);
    assert.deepEqual(seen, []);
  });

  it('after the tray stops listening, a press waits for the next one', () => {
    const first: SystemTrayPanelAnchor[] = [];
    listen(first)();
    openSystemTrayPanel('bottom', 5_000);
    assert.deepEqual(first, []);
    const second: SystemTrayPanelAnchor[] = [];
    listen(second, 5_100);
    assert.deepEqual(second, ['bottom']);
  });
});

describe('the jobs panel opens only where it can show', () => {
  const job = { kind: 'queue' };
  it('jobs going, off the Queue page: it can open', () => {
    assert.equal(systemTrayPanelCanOpen({ hasActivity: true, primary: job, pathname: '/gallery' }), true);
    assert.equal(systemTrayPanelCanOpen({ hasActivity: true, primary: job, pathname: '/m' }), true);
  });
  it('a notice only, no jobs: it cannot (the tray shows, but not the panel)', () => {
    assert.equal(systemTrayPanelCanOpen({ hasActivity: false, primary: null, pathname: '/gallery' }), false);
    assert.equal(systemTrayHasContent({ hasActivity: false, trayMessages: [{}] }), true);
  });
  it('activity with no job to name: it cannot', () => {
    assert.equal(systemTrayPanelCanOpen({ hasActivity: true, primary: null, pathname: '/gallery' }), false);
  });
  it('on the Queue page (desk or phone): it cannot', () => {
    for (const pathname of ['/queue', '/m/queue']) {
      assert.equal(systemTrayPanelCanOpen({ hasActivity: true, primary: job, pathname }), false);
    }
  });
});

describe('a press handed over says how long it may wait for the jobs', () => {
  beforeEach(() => {
    g.window = new EventTarget();
  });
  afterEach(() => {
    delete g.window;
  });
  it('a live press waits 0; a handed-over one the rest of its few seconds', () => {
    openSystemTrayPanel('top', 1_000);
    const seen: Array<[SystemTrayPanelAnchor, number]> = [];
    const stop = listenSystemTrayPanel((anchor, waitMs) => seen.push([anchor, waitMs]), 3_000);
    openSystemTrayPanel('bottom');
    stop();
    assert.deepEqual(seen, [
      ['top', SYSTEM_TRAY_PENDING_OPEN_MS - 2_000],
      ['bottom', 0],
    ]);
  });
});

import assert from 'node:assert/strict';
import { afterEach, beforeEach, describe, it } from 'node:test';
import {
  listenSystemTrayPanel,
  openSystemTrayPanel,
  SYSTEM_TRAY_PENDING_OPEN_MS,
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

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  CUT_MONITOR_HEIGHT_MAX,
  CUT_MONITOR_HEIGHT_MIN,
  clampCutMonitorHeight,
  normalizeCutMonitorHeight,
  normalizeCutSoundLanes,
} from './cut-layout-prefs';

describe('Cut view preferences', () => {
  it('Sound lanes: combined unless "separate" was kept (nothing saved, or anything else)', () => {
    assert.equal(normalizeCutSoundLanes(undefined), 'combined');
    assert.equal(normalizeCutSoundLanes(null), 'combined');
    assert.equal(normalizeCutSoundLanes('combined'), 'combined');
    assert.equal(normalizeCutSoundLanes('separate'), 'separate');
    assert.equal(normalizeCutSoundLanes('SEPARATE'), 'combined');
    assert.equal(normalizeCutSoundLanes({ lanes: 'separate' }), 'combined');
  });

  it('monitor height: none saved or unreadable is the default (null)', () => {
    assert.equal(normalizeCutMonitorHeight(undefined), null);
    assert.equal(normalizeCutMonitorHeight('300'), null);
    assert.equal(normalizeCutMonitorHeight(Number.NaN), null);
    assert.equal(normalizeCutMonitorHeight(Infinity), null);
  });

  it('monitor height: kept within the divider’s range, whole pixels', () => {
    assert.equal(normalizeCutMonitorHeight(300.4), 300);
    assert.equal(normalizeCutMonitorHeight(10), CUT_MONITOR_HEIGHT_MIN);
    assert.equal(normalizeCutMonitorHeight(99_999), CUT_MONITOR_HEIGHT_MAX);
  });

  it('monitor height: a height kept on a tall screen fits a shorter one', () => {
    assert.equal(clampCutMonitorHeight(700, 900), 660);
    assert.equal(clampCutMonitorHeight(700, 1440), 700);
    // Never below the minimum, however short the screen.
    assert.equal(clampCutMonitorHeight(300, 200), CUT_MONITOR_HEIGHT_MIN);
  });
});

/**
 * Saves from before the legacy pose-guide art was retired (v2.3.3 dropped the choice; #121
 * removed the drawing): they still load. The Settings choice reads as OpenPose; scores and
 * takes made with the legacy guide keep their 'legacy' label, so their numbers stay apart.
 */
import assert from 'node:assert/strict';
import { afterEach, beforeEach, describe, it } from 'node:test';
import { resetBrowserStorageCache } from '../storage/browser-storage';
import { normalizeSharedSettingsInPlace, type SharedToolSettings } from '../settings/cache';
import { normalizeRoleplayLibrarySnapshot } from '../story/roleplay-library';
import { recheckReportOf, reportFromRecheck } from '../day/run-recheck';
import type { ServerTakeReport } from '../day/run-take-server';
import {
  loadPlayMetrics,
  PLAY_METRICS_KEY,
  poseMatchSummary,
  recordPoseMatchScore,
  savePlayMetrics,
  type PoseMatchStyle,
} from './metrics';

const storage = new Map<string, string>();

beforeEach(() => {
  storage.clear();
  resetBrowserStorageCache();
  Object.defineProperty(globalThis, 'window', {
    configurable: true,
    value: {
      localStorage: {
        getItem: (key: string) => storage.get(key) ?? null,
        setItem: (key: string, value: string) => storage.set(key, value),
        removeItem: (key: string) => storage.delete(key),
      },
      dispatchEvent: () => true,
    },
  });
});

afterEach(() => {
  resetBrowserStorageCache();
  delete (globalThis as { window?: unknown }).window;
});

function storedMetrics(value: unknown): void {
  storage.set(PLAY_METRICS_KEY, JSON.stringify(value));
  resetBrowserStorageCache();
}

function savedMetrics(): Record<string, unknown> {
  return JSON.parse(storage.get(PLAY_METRICS_KEY) ?? 'null') as Record<string, unknown>;
}

describe('a saved legacy pose-guide style', () => {
  it('the Settings choice loads as OpenPose; OpenPose + hands stays; malformed reads as the default', () => {
    const read = (value: unknown) => {
      const shared = { poseGuideStyle: value } as unknown as SharedToolSettings;
      normalizeSharedSettingsInPlace(shared);
      return shared.poseGuideStyle;
    };
    assert.equal(read('legacy'), 'openpose');
    assert.equal(read('openpose-hands'), 'openpose-hands');
    assert.equal(read('openpose'), 'openpose');
    for (const bad of [undefined, null, '', 'capsules', 3, {}]) assert.equal(read(bad), 'openpose');
  });

  it('the Film loop legacy bucket survives load and save unchanged', () => {
    const legacy = { sum: 1.25, count: 3, misses: 1 };
    storedMetrics({ version: 1, poseMatch: { legacy, openpose: { sum: 4, count: 5, misses: 0 } } });
    const loaded = loadPlayMetrics();
    assert.deepEqual(loaded.poseMatch?.legacy, legacy);
    savePlayMetrics(loaded);
    assert.deepEqual((savedMetrics().poseMatch as Record<string, unknown>).legacy, legacy);
    // A new OpenPose score leaves it alone.
    recordPoseMatchScore('openpose', 0.8, false);
    assert.deepEqual(loadPlayMetrics().poseMatch?.legacy, legacy);
    assert.deepEqual(
      poseMatchSummary().map(row => row.style),
      ['openpose', 'legacy']
    );
  });

  it('malformed buckets and unknown styles are dropped, never stored', () => {
    storedMetrics({
      version: 1,
      poseMatch: {
        legacy: { sum: 'x', count: 2 },
        capsules: { sum: 1, count: 1, misses: 0 },
        openpose: { sum: 1, count: 0 },
      },
    });
    assert.equal(loadPlayMetrics().poseMatch, undefined);
    recordPoseMatchScore('capsules' as PoseMatchStyle, 0.5, false);
    assert.deepEqual(Object.keys((savedMetrics().poseMatch as object | undefined) ?? {}), []);
  });

  it('a Story beat queued with a legacy guide loads with it and rescores under legacy', () => {
    const snapshot = normalizeRoleplayLibrarySnapshot({
      bio: { name: 'Mara', look: 'yellow raincoat', personality: 'curious' },
      story: [
        {
          id: 'b1',
          at: 1,
          title: 'The pier',
          blurb: 'She crouches on the pier.',
          promptId: 'p1',
          poseGuideExpect: {
            promptId: 'p1',
            keypoints: [],
            aspect: 0.66,
            style: 'legacy',
            poseKey: 'crouch:1',
          },
        },
      ],
    });
    const expect = snapshot?.story?.[0]?.poseGuideExpect;
    assert.equal(expect?.style, 'legacy');
    storedMetrics({ version: 1, poseMatch: { legacy: { sum: 1, count: 2, misses: 1 } } });
    recordPoseMatchScore(expect!.style, 0.5, false, 'crouch');
    assert.deepEqual(loadPlayMetrics().poseMatch, {
      legacy: { sum: 1.5, count: 3, misses: 1 },
    });
  });

  it('a Day take queued with a legacy guide keeps it through the re-check store', () => {
    const report = {
      slot: { id: 'morning' },
      leadNoun: 'woman',
      plate: null,
      wardrobeLabel: () => 'linen set',
      poseExpectation: { keypoints: [], aspect: 0.66, style: 'legacy', poseKey: 'sit:1' },
    } as unknown as ServerTakeReport;
    // As the run state stores it (JSON), and read back.
    const stored = JSON.parse(JSON.stringify(recheckReportOf(report, ['pose'])));
    const expectation = reportFromRecheck(stored).poseExpectation;
    assert.equal(expectation?.style, 'legacy');
    recordPoseMatchScore(expectation!.style, 0.9, false, 'sit');
    assert.deepEqual(loadPlayMetrics().poseMatch, { legacy: { sum: 0.9, count: 1, misses: 0 } });
  });
});

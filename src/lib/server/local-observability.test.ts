import assert from 'node:assert/strict';
import { afterEach, describe, it } from 'node:test';
import { resetBrowserStorageCache } from '../storage/browser-storage';
import {
  failureSparklineSeries,
  incrementLocalObservability,
  loadLocalObservability,
  LOCAL_OBSERVABILITY_KEY,
  noteCampaignMaxStepMetric,
  noteCutFilmMetrics,
  noteFilmCutSourceMetric,
  noteQueueFailureMetric,
  summarizeLocalReliability,
  summarizePlayFunnel,
} from './local-observability';

describe('local-observability', () => {
  afterEach(() => {
    if (typeof globalThis.window !== 'undefined') {
      resetBrowserStorageCache();
    }
  });

  it('increments counters in browser storage', () => {
    const storage = new Map<string, string>();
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
    resetBrowserStorageCache();
    incrementLocalObservability('exactReplay');
    incrementLocalObservability('exactReplay');
    const snap = loadLocalObservability();
    assert.equal(snap.exactReplay, 2);
    assert.ok(storage.has(LOCAL_OBSERVABILITY_KEY) || snap.exactReplay === 2);

    noteQueueFailureMetric({ message: 'CUDA out of memory', href: '/settings?tab=comfyui' });
    const afterFail = loadLocalObservability();
    assert.equal(afterFail.queueFailures, 1);
    assert.match(afterFail.lastFailureMessage ?? '', /CUDA/);
    assert.equal(afterFail.failureTimeline?.length, 1);
    const summary = summarizeLocalReliability(afterFail);
    assert.match(summary.headline, /CUDA|failure/i);
    const spark = failureSparklineSeries(afterFail, { buckets: 7 });
    assert.equal(spark.length, 7);
    assert.ok(spark.reduce((sum, value) => sum + value, 0) >= 1);
  });

  it('summarizes play funnel conversion rates', () => {
    const storage = new Map<string, string>();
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
    resetBrowserStorageCache();
    incrementLocalObservability('firstPlayCampaign');
    incrementLocalObservability('firstPlayCampaign');
    incrementLocalObservability('firstFilmCut');
    incrementLocalObservability('saveToCast');
    incrementLocalObservability('keepTryOn');
    noteFilmCutSourceMetric('day');
    noteFilmCutSourceMetric('roleplay');
    noteCampaignMaxStepMetric(3);
    noteCampaignMaxStepMetric(2);
    const rates = summarizePlayFunnel();
    assert.equal(rates.cutRate, 0.5);
    assert.equal(rates.saveRate, 1);
    assert.equal(rates.keepToCutRate, 1);
    assert.equal(rates.dayShare, 0.5);
    assert.equal(rates.roleplayShare, 0.5);
    assert.equal(rates.maxStep, 3);
  });

  // Issue #289: Cut keeps the film on the Cast itself; that is a Save to Cast.
  describe('noteCutFilmMetrics', () => {
    function freshStorage(): void {
      const storage = new Map<string, string>();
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
      resetBrowserStorageCache();
    }

    it('counts one Save to Cast when the cut film was kept on the Cast', () => {
      freshStorage();
      noteCutFilmMetrics({ sources: ['story'], keptOnCast: true });
      const snap = loadLocalObservability();
      assert.equal(snap.saveToCast, 1);
      assert.equal(snap.filmCutRoleplay, 1);
      assert.equal(snap.filmCutDay, 0);
    });

    it('counts no Save to Cast when the film was only downloaded', () => {
      freshStorage();
      noteCutFilmMetrics({ sources: ['day'], keptOnCast: false });
      const snap = loadLocalObservability();
      assert.equal(snap.saveToCast, 0);
      assert.equal(snap.filmCutDay, 1);
    });

    it('counts the save once per cut, not once per source', () => {
      freshStorage();
      noteCutFilmMetrics({ sources: ['day', 'story', 'scenes'], keptOnCast: true });
      const snap = loadLocalObservability();
      assert.equal(snap.saveToCast, 1);
      assert.equal(snap.filmCutDay, 1);
      assert.equal(snap.filmCutRoleplay, 1);
    });

    it('counts a Scenes-only film kept on the Cast as a save but not as a source cut', () => {
      freshStorage();
      noteCutFilmMetrics({ sources: ['scenes'], keptOnCast: true });
      const snap = loadLocalObservability();
      assert.equal(snap.saveToCast, 1);
      assert.equal(snap.filmCutDay, 0);
      assert.equal(snap.filmCutRoleplay, 0);
    });
  });
});

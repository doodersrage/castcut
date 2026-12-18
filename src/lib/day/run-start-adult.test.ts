import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { pageAdultBundleSetting, runBundleIsAdult, withServerAdultSetting, type RunBundle } from './run-bundle';
import { captureRunBundleWhenAdultKnown } from './run-start-adult';
import { dayAdultQueueBlocked } from './still-prompt';

type Status = { enabled: boolean; ready: boolean; checked: boolean };
const LOADING: Status = { enabled: false, ready: false, checked: false };

/** The page's bundle as captureRunBundle makes it, from its Adult status at the time. */
const captureFrom = (status: () => Status) => () =>
  ({
    settings: { dayMood: 'intimate', ...pageAdultBundleSetting(status()) },
    scenes: [{ id: 's1', slot: {} }],
  }) as unknown as RunBundle;

describe('pageAdultBundleSetting: Adult as the page sends it', () => {
  it('on, off as the server said, or not known', () => {
    assert.deepEqual(pageAdultBundleSetting({ enabled: true, ready: true, checked: true }), {
      intimateEnabled: true,
    });
    assert.deepEqual(pageAdultBundleSetting({ enabled: false, ready: true, checked: true }), {
      intimateEnabled: false,
    });
    for (const status of [LOADING, { enabled: false, ready: true, checked: false }]) {
      assert.deepEqual(pageAdultBundleSetting(status), { intimateEnabled: false, intimateUnknown: true });
    }
  });
});

describe('a run started before the page’s Adult status loaded (Render the short)', () => {
  it('waits for the status and sends what it says', async () => {
    let status = LOADING;
    let ticks = 0;
    const waiting: boolean[] = [];
    const sent = await captureRunBundleWhenAdultKnown({
      onWaiting: next => waiting.push(next),
      capture: captureFrom(() => status),
      isAdult: runBundleIsAdult,
      ready: () => status.ready,
      left: () => false,
      sleep: async () => {
        // Health answers on the second tick: Adult on.
        if (++ticks === 2) status = { enabled: true, ready: true, checked: true };
      },
    });
    assert.equal(sent?.settings.intimateEnabled, true);
    assert.equal('intimateUnknown' in sent!.settings, false);
    // The controls say it is checking for as long as it waits.
    assert.deepEqual(waiting, [true, false]);
    assert.equal(dayAdultQueueBlocked('intimate', withServerAdultSetting(sent!, true).settings.intimateEnabled), null);
  });

  it('still not known after the wait: sent as not known, and the server’s on renders it', async () => {
    let clock = 0;
    const sent = await captureRunBundleWhenAdultKnown({
      capture: captureFrom(() => LOADING),
      isAdult: runBundleIsAdult,
      ready: () => false,
      left: () => false,
      timeoutMs: 1000,
      now: () => clock,
      sleep: async ms => {
        clock += ms;
      },
    });
    assert.equal(sent?.settings.intimateUnknown, true);
    const served = withServerAdultSetting(sent!, true);
    assert.equal(dayAdultQueueBlocked('intimate', served.settings.intimateEnabled), null);
    assert.equal(withServerAdultSetting(sent!, false).settings.intimateEnabled, false);
  });

  it('a page left while it waits sends nothing; a run that isn’t adult never waits', async () => {
    assert.equal(
      await captureRunBundleWhenAdultKnown({
        capture: captureFrom(() => LOADING),
        isAdult: runBundleIsAdult,
        ready: () => false,
        left: () => true,
        sleep: async () => undefined,
      }),
      null
    );
    let slept = false;
    const everyday = { settings: { dayMood: 'everyday' }, scenes: [] } as unknown as RunBundle;
    const sent = await captureRunBundleWhenAdultKnown({
      capture: () => everyday,
      isAdult: runBundleIsAdult,
      ready: () => false,
      left: () => false,
      sleep: async () => {
        slept = true;
      },
    });
    assert.equal(sent, everyday);
    assert.equal(slept, false);
  });

  it('an Intimate Scene tool counts as adult, whatever settings.dayMood says (Render the short)', () => {
    assert.equal(
      runBundleIsAdult({
        settings: { dayMood: 'everyday' },
        scenes: [],
        page: { sceneTool: { dayMood: 'intimate' } },
      } as unknown as RunBundle),
      true
    );
  });

  it('an adult Scene in an everyday run counts as adult', () => {
    assert.equal(
      runBundleIsAdult({
        settings: { dayMood: 'everyday' },
        scenes: [{ id: 'a', slot: {}, dayMood: 'raunchy' }],
      } as unknown as RunBundle),
      true
    );
  });
});

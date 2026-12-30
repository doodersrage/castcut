import assert from 'node:assert/strict';
import { afterEach, describe, it } from 'node:test';
import { RUN_BUNDLE_JSON_MAX } from '../sqlite/scene-run-bundles';
import { describeOversizedQueueSettings, describeOversizedRunBundle, isOversizedRunBundleMessage } from './run-bundle-size';
import { notStartedTrayText } from './run-start-cutout';
import { sendRunBundleWithReason } from './run-patches-client';

const realFetch = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = realFetch;
});

describe('describeOversizedRunBundle (Part of #823)', () => {
  it('names what takes the room in an oversized run bundle', () => {
    const bigLocations = Array.from({ length: 400 }, (_, i) => ({
      id: `loc-${i}`,
      name: `Place ${i}`,
      description: 'x'.repeat(11_000),
    }));
    const bundle = {
      cast: [{ id: 'c1', name: 'Mara' }],
      page: {
        locations: bigLocations,
        gallery: [],
      },
    };
    const message = describeOversizedRunBundle(bundle);
    assert.match(message, /too large/i);
    assert.match(message, /locations/i);
    assert.match(message, new RegExp(`${(RUN_BUNDLE_JSON_MAX / 1_000_000).toFixed(1)} MB`));
  });

  it('reports whole-run size accurately when kept without queueSettings (under limit on their own)', async () => {
    const bundle = {
      queue: { workflows: 'w'.repeat(1_200_000) },
      page: { locations: 'l'.repeat(3_500_000) },
    } as never;
    globalThis.fetch = (async () =>
      Response.json({ ok: true, queueSettings: 'too large' })) as typeof fetch;
    const queueMsg = await sendRunBundleWithReason(bundle);
    assert.ok(queueMsg);
    assert.match(queueMsg, /4\.7 MB/);
    assert.match(queueMsg, /limit 4\.0 MB/);
    assert.match(queueMsg, /kept without its queue settings/i);
    assert.match(queueMsg, /server can’t render it/i);
    assert.doesNotMatch(queueMsg, /queue settings are too large/i);

    globalThis.fetch = (async () =>
      Response.json({ error: describeOversizedRunBundle(bundle) }, { status: 413 })) as typeof fetch;
    const wholeMsg = await sendRunBundleWithReason(bundle);
    assert.ok(wholeMsg);
    assert.match(wholeMsg, /This run’s data is too large/);
    assert.doesNotMatch(wholeMsg, /kept without its queue settings/i);
  });
});

  it('whole tray notice has no double full stop and does not say Start tries again (#823)', () => {
    const bundle = {
      queue: 'q'.repeat(1_200_000),
      page: { locations: 'l'.repeat(3_500_000) },
    };
    for (const msg of [
      describeOversizedRunBundle(bundle, 4_000_000),
      describeOversizedQueueSettings(bundle, 4_000_000),
    ]) {
      assert.equal(isOversizedRunBundleMessage(msg), true);
      const notice = notStartedTrayText('My run', msg, {
        startRetries: !isOversizedRunBundleMessage(msg),
      });
      assert.doesNotMatch(notice, /\.\./);
      assert.doesNotMatch(notice, /Start tries again/i);
    }
  });

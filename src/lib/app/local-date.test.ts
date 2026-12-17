import assert from 'node:assert/strict';
import { afterEach, describe, it } from 'node:test';
import { localDateStamp } from './local-date';

describe('localDateStamp: the local date, not the UTC one (#480)', () => {
  const tz = process.env.TZ;
  afterEach(() => {
    if (tz === undefined) delete process.env.TZ;
    else process.env.TZ = tz;
  });

  it('evening in New York, already the next day in UTC: the local day', () => {
    process.env.TZ = 'America/New_York';
    const at = new Date('2026-12-17T00:17:00Z');
    assert.equal(at.toISOString().slice(0, 10), '2026-12-17');
    assert.equal(localDateStamp(at), '2026-12-16');
  });

  it('morning in Tokyo, still the day before in UTC: the local day', () => {
    process.env.TZ = 'Asia/Tokyo';
    const at = new Date('2026-12-16T20:00:00Z');
    assert.equal(localDateStamp(at), '2026-12-17');
  });

  it('pads month and day', () => {
    assert.equal(localDateStamp(new Date(2026, 0, 5, 12)), '2026-01-05');
  });
});

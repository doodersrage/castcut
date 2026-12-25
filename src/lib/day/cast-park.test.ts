import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { swapDayForCast } from './cast-park';
import type { DayToolCache } from '../play/settings';

const still = (slotId: string) => ({ slotId, status: 'completed', imageUrl: `/${slotId}.png` }) as never;

describe('each Cast keeps its own Day', () => {
  it('parks the Day on a switch and brings it back', () => {
    const nora: DayToolCache = {
      slots: [{ id: 'morning', label: 'morning', sceneHints: 'café' }] as never,
      stills: [still('morning')],
      stillsCharacterId: 'nora',
      dayMood: 'everyday',
    };
    const toMateo = swapDayForCast(nora, 'nora', 'mateo', 1);
    assert.deepEqual(toMateo.stills, []);
    assert.equal(toMateo.stillsCharacterId, undefined);
    assert.ok(toMateo.parkedDays?.nora);
    const mateoDay: DayToolCache = { ...nora, ...toMateo };
    const back = swapDayForCast(mateoDay, 'mateo', 'nora', 2);
    assert.equal(back.stills?.length, 1);
    assert.equal(back.stillsCharacterId, 'nora');
    assert.equal(back.parkedDays, undefined);
  });

  it('does not park an empty Day', () => {
    assert.equal(swapDayForCast({ stills: [] }, 'a', 'b').parkedDays, undefined);
  });

  for (const count of [7, 8, 20]) {
    it(`keeps the Day of each of ${count} Casts, and brings each back whole (#690)`, () => {
      const dayOf = (index: number) => ({
        slots: [{ id: 'morning', label: 'Morning', sceneHints: `beat ${index}`, line: `line ${index}` }],
        stills: [{ ...(still('morning') as object), promptId: `p${index}`, clipUrl: `/clip-${index}.mp4` }],
        ...(index % 2
          ? { shortLink: { castId: `cast-${index}`, scriptId: `s${index}`, fingerprint: 'f', syncedAt: 1 } }
          : {}),
      });
      let day: DayToolCache = {};
      for (let index = 0; index < count; index += 1) {
        day = {
          ...day,
          shortLink: undefined,
          ...dayOf(index),
          stillsCharacterId: `cast-${index}`,
        } as unknown as DayToolCache;
        day = { ...day, ...swapDayForCast(day, `cast-${index}`, 'nobody', index) };
      }
      assert.equal(Object.keys(day.parkedDays ?? {}).length, count);
      let open = 'nobody';
      for (let index = 0; index < count; index += 1) {
        day = { ...day, ...swapDayForCast(day, open, `cast-${index}`, count + index) };
        open = `cast-${index}`;
        const { slots, stills, shortLink } = day;
        assert.deepEqual({ slots, stills, ...(shortLink ? { shortLink } : {}) }, dayOf(index));
        assert.equal(Object.keys(day.parkedDays ?? {}).length, count - 1);
      }
    });
  }

  it('parks a Short with its link, stills or not, and brings it back linked', () => {
    const link = { castId: 'nora', scriptId: 'script-n', fingerprint: 'f', syncedAt: 1 };
    const short: DayToolCache = {
      slots: [{ id: 'morning', label: 'morning', sceneHints: 'café' }] as never,
      stills: [],
      stillsCharacterId: 'nora',
      shortLink: link as never,
    };
    const away = swapDayForCast(short, 'nora', 'mateo', 1);
    assert.deepEqual(away.parkedDays?.nora?.shortLink, link);
    const back = swapDayForCast({ ...short, ...away, shortLink: undefined }, 'mateo', 'nora', 2);
    assert.deepEqual(back.shortLink, link);
    // A Cast whose parked Day has no short gets none (not the one on the page before).
    const other = swapDayForCast({ ...short, parkedDays: { mateo: { at: 1, slots: [] } } }, 'nora', 'mateo', 3);
    assert.ok('shortLink' in other && other.shortLink === undefined);
    // Another Cast's link isn't parked with this Day.
    const stray = swapDayForCast({ ...short, stills: [still('morning')], shortLink: { ...link, castId: 'x' } as never }, 'nora', 'mateo', 4);
    assert.equal(stray.parkedDays?.nora?.shortLink, undefined);
  });
});

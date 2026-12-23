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

  it('stores nothing for a Cast with nothing', () => {
    assert.equal(swapDayForCast({ stills: [] }, 'a', 'b').parkedDays, undefined);
    const bare = { stills: [], slots: [{ id: 'morning', label: 'Morning' }] } as DayToolCache;
    assert.equal(swapDayForCast(bare, 'a', 'b').parkedDays, undefined);
  });

  it('keeps every Cast’s Day, linked or not, however many there are', () => {
    let day: DayToolCache = {};
    for (let index = 0; index < 12; index += 1) {
      const cast = `cast-${index}`;
      day = {
        ...day,
        slots: [{ id: 'morning', label: 'Morning', sceneHints: `beat ${index}` }] as never,
        stills: [still('morning')],
        stillsCharacterId: cast,
        shortLink:
          index % 2 ? ({ castId: cast, scriptId: `s${index}`, fingerprint: 'f' } as never) : undefined,
      };
      day = { ...day, ...swapDayForCast(day, cast, `cast-${index + 1}`, index) };
    }
    assert.equal(Object.keys(day.parkedDays ?? {}).length, 12);
    const back = swapDayForCast(day, 'cast-12', 'cast-0', 99);
    assert.equal(back.slots?.[0]?.sceneHints, 'beat 0');
    assert.equal(back.stills?.length, 1);
  });

  it('parks a plan with no stills and no short, as a Cast file brings it', () => {
    const plan = (beat: string) => [{ id: 'morning', label: 'Morning', sceneHints: beat }] as never;
    let day: DayToolCache = {
      parkedDays: { ada: { slots: plan('ada plan'), stills: [], at: 1 }, bea: { slots: plan('bea plan'), stills: [], at: 2 } },
    };
    day = { ...day, ...swapDayForCast(day, 'x', 'ada', 3) };
    day = { ...day, ...swapDayForCast(day, 'ada', 'bea', 4) };
    assert.equal(day.slots?.[0]?.sceneHints, 'bea plan');
    assert.equal(day.parkedDays?.ada?.slots?.[0]?.sceneHints, 'ada plan');
    // Each kind of text counts on its own.
    for (const text of [{ location: 'pier' }, { sceneHints: 'waits' }, { line: 'Hello.' }]) {
      const one = { slots: [{ id: 'morning', label: 'Morning', ...text }] } as DayToolCache;
      assert.ok(swapDayForCast(one, 'a', 'b').parkedDays?.a, Object.keys(text)[0]);
    }
  });

  it('keeps the plan of each of two Casts with the same one', () => {
    const slots = [{ id: 'morning', label: 'Morning', sceneHints: 'waits' }] as never;
    const other = [{ id: 'morning', label: 'Morning', sceneHints: 'leaves' }] as never;
    let day: DayToolCache = {
      parkedDays: { ada: { slots, at: 1 }, bea: { slots, at: 1 }, cy: { slots: other, at: 1 } },
    };
    day = { ...day, ...swapDayForCast(day, '', 'ada', 2) };
    day = { ...day, ...swapDayForCast(day, 'ada', 'cy', 3) };
    assert.deepEqual(Object.keys(day.parkedDays ?? {}).sort(), ['ada', 'bea']);
    assert.equal(swapDayForCast(day, 'cy', 'ada', 4).slots?.[0]?.sceneHints, 'waits');
  });

  it('does not store a plan carried over from another Cast as this Cast’s', () => {
    const slots = [{ id: 'morning', label: 'Morning', sceneHints: 'waits' }] as never;
    let day: DayToolCache = { slots, stills: [], parkedDays: { cy: { slots: [], at: 1 } } };
    day = { ...day, ...swapDayForCast(day, 'ada', 'bea', 2) };
    assert.equal(day.slots?.[0]?.sceneHints, 'waits', 'still on the board, as before');
    const away = swapDayForCast(day, 'bea', 'cy', 3);
    assert.deepEqual(Object.keys(away.parkedDays ?? {}), ['ada']);
    // Changed since, it is this Cast's own.
    const edited = { ...day, slots: [{ id: 'morning', label: 'Morning', sceneHints: 'leaves' }] as never };
    const both = swapDayForCast(edited, 'bea', 'cy', 3).parkedDays;
    assert.equal(both?.ada?.slots?.[0]?.sceneHints, 'waits');
    assert.equal(both?.bea?.slots?.[0]?.sceneHints, 'leaves');
  });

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

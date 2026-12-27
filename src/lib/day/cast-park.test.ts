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

  const plan = (beat: string, more = {}) =>
    ({ slots: [{ id: 'morning', label: 'Morning', sceneHints: beat, ...more }], stills: [] }) as DayToolCache;

  it('parks a plan with no stills and no short: a place, a beat or a line', () => {
    for (const text of [{ location: 'pier' }, { sceneHints: 'waits' }, { line: 'Hello.' }]) {
      const parked = swapDayForCast(plan('', text), 'a', 'b').parkedDays;
      assert.ok(parked?.a, Object.keys(text)[0]);
    }
    assert.equal(swapDayForCast(plan(''), 'a', 'b').parkedDays, undefined);
    assert.equal(swapDayForCast(plan('waits'), '', 'b').parkedDays, undefined, 'nobody’s');
  });

  it('a plan never takes the place of a Day already parked for its Cast', () => {
    for (const there of [plan('older'), { ...plan('older'), stills: [still('morning')] }]) {
      const day = { ...plan('newer'), parkedDays: { a: { ...there, at: 1 } } } as DayToolCache;
      assert.deepEqual(swapDayForCast(day, 'a', 'b').parkedDays?.a, { ...there, at: 1 });
    }
  });

  it('keeps the plan of each of two Casts with the same one', () => {
    const parkedDays = {
      ada: { ...plan('waits'), at: 1 },
      bea: { ...plan('waits'), at: 1 },
      cy: { ...plan('leaves'), at: 1 },
    };
    let day = { parkedDays } as DayToolCache;
    day = { ...day, ...swapDayForCast(day, '', 'ada', 2) };
    day = { ...day, ...swapDayForCast(day, 'ada', 'cy', 3) };
    assert.deepEqual(Object.keys(day.parkedDays ?? {}).sort(), ['ada', 'bea']);
    assert.equal(swapDayForCast(day, 'cy', 'ada', 4).slots?.[0]?.sceneHints, 'waits');
  });

  it('a left-over plan whose clothes changed is stored once more: a copy, nothing else', () => {
    let day: DayToolCache = { ...plan('waits'), parkedDays: { cy: { ...plan('own'), at: 1 } } };
    day = { ...day, ...swapDayForCast(day, 'ada', 'bea', 2) };
    const ada = day.parkedDays?.ada;
    day = { ...day, slots: day.slots!.map(slot => ({ ...slot, wardrobeId: 'coat' })) };
    const away = swapDayForCast(day, 'bea', 'cy', 3);
    assert.deepEqual(away.parkedDays?.ada, ada, 'the one it came from is as it was');
    assert.deepEqual(away.parkedDays?.bea?.slots?.map(slot => slot.sceneHints), ['waits']);
    assert.equal(away.slots?.[0]?.sceneHints, 'own');
  });

  it('only a pose, only clothes picked by hand, only an event: kept too; clothes the app picked are not', () => {
    const only = (more: object) => ({ slots: [{ id: 'morning', label: 'Morning', ...more }] }) as unknown as DayToolCache;
    for (const day of [only({ poseLayout: 'sit' }), only({ wardrobeId: 'coat' }), { ...only({}), dayEvent: { kind: 'party' } as never }])
      assert.ok(swapDayForCast(day, 'a', 'b').parkedDays?.a);
    assert.equal(swapDayForCast(only({ wardrobeId: 'coat', wardrobeAuto: true }), 'a', 'b').parkedDays, undefined);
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
